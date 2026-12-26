package com.atrishub.atrisstream.core.network

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.buffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.nio.charset.StandardCharsets
import java.util.Base64

class PlaylistXorDecryptInterceptorTest {

    private fun xorEncryptToBase64(plain: String, key: ByteArray): String {
        val plainBytes = plain.toByteArray(StandardCharsets.UTF_8)
        val cipher = ByteArray(plainBytes.size) { i ->
            (plainBytes[i].toInt() xor key[i % key.size].toInt()).toByte()
        }
        return Base64.getEncoder().encodeToString(cipher)
    }

    @Test
    fun `decrypts Base64 XOR key and Base64 ciphertext M3U8 and strips X-Atris headers`() {
        val plainM3u8 = "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:10.0,\nsegment0.ts\n#EXT-X-ENDLIST\n"
        val keyBytes = "reanime-secret-key".toByteArray(StandardCharsets.UTF_8)
        val keyBase64 = Base64.getEncoder().encodeToString(keyBytes)
        val cipherBase64 = xorEncryptToBase64(plainM3u8, keyBytes)

        var upstreamRequest: Request? = null
        val client = OkHttpClient.Builder()
            .addInterceptor(PlaylistXorDecryptInterceptor())
            .addInterceptor { chain ->
                upstreamRequest = chain.request()
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "text/plain")
                    .body(cipherBase64.toResponseBody("text/plain".toMediaType()))
                    .build()
            }
            .build()

        val request = Request.Builder()
            .url("https://cdn.example.com/stream/master.m3u8")
            .header(PlaylistXorDecryptInterceptor.XOR_KEY_HEADER, keyBase64)
            .header("X-Atris-Internal", "secret")
            .build()

        val response = client.newCall(request).execute()
        val bodyText = response.body?.string()

        assertEquals(plainM3u8, bodyText)
        assertNull(upstreamRequest?.header(PlaylistXorDecryptInterceptor.XOR_KEY_HEADER))
        assertNull(upstreamRequest?.header("X-Atris-Internal"))
    }

    @Test
    fun `decrypts Hex XOR key and Base64 ciphertext M3U8`() {
        val plainM3u8 = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg_1.ts\n"
        val keyBytes = byteArrayOf(0x0A, 0x1B, 0x2C, 0x3D, 0x4E, 0x5F, 0x70, 0x81.toByte())
        val keyHex = keyBytes.joinToString("") { "%02x".format(it) }
        val cipherBase64 = xorEncryptToBase64(plainM3u8, keyBytes)

        val decrypted = PlaylistXorDecryptInterceptor.maybeDecryptHlsPlaylist(cipherBase64, keyHex)
        assertEquals(plainM3u8, decrypted)
    }

    @Test
    fun `passes through png vtt and key assets untouched without corruption`() {
        val keyBase64 = Base64.getEncoder().encodeToString("secret-key".toByteArray(StandardCharsets.UTF_8))
        val pngBytes = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
        val vttText = "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello world\n"
        val aesKeyBytes = byteArrayOf(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16)

        val client = OkHttpClient.Builder()
            .addInterceptor(PlaylistXorDecryptInterceptor())
            .addInterceptor { chain ->
                val path = chain.request().url.encodedPath
                val (ct, bytes) = when {
                    path.endsWith(".png") -> "image/png" to pngBytes
                    path.endsWith(".vtt") -> "text/vtt" to vttText.toByteArray(StandardCharsets.UTF_8)
                    else -> "application/octet-stream" to aesKeyBytes
                }
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", ct)
                    .body(bytes.toResponseBody(ct.toMediaType()))
                    .build()
            }
            .build()

        val pngResp = client.newCall(
            Request.Builder()
                .url("https://cdn.example.com/thumb.png")
                .header(PlaylistXorDecryptInterceptor.XOR_KEY_HEADER, keyBase64)
                .build()
        ).execute()
        assertArrayEquals(pngBytes, pngResp.body?.bytes())

        val vttResp = client.newCall(
            Request.Builder()
                .url("https://cdn.example.com/subs/en.vtt")
                .header(PlaylistXorDecryptInterceptor.XOR_KEY_HEADER, keyBase64)
                .build()
        ).execute()
        assertEquals(vttText, vttResp.body?.string())

        val keyResp = client.newCall(
            Request.Builder()
                .url("https://cdn.example.com/enc.key")
                .header(PlaylistXorDecryptInterceptor.XOR_KEY_HEADER, keyBase64)
                .build()
        ).execute()
        assertArrayEquals(aesKeyBytes, keyResp.body?.bytes())
    }

    @Test
    fun `skips buffering 2MB body for binary non-playlist payloads`() {
        val keyBase64 = Base64.getEncoder().encodeToString("secret-key".toByteArray(StandardCharsets.UTF_8))
        val payloadSize = 512 * 1024 // 512 KB binary segment disguised as octet-stream
        var bytesRead = 0L

        val countingBody = object : okhttp3.ResponseBody() {
            override fun contentType() = "application/octet-stream".toMediaType()
            override fun contentLength() = payloadSize.toLong()
            override fun source(): okio.BufferedSource {
                val source = object : okio.Source {
                    private var pos = 0L
                    override fun read(sink: okio.Buffer, byteCount: Long): Long {
                        val remaining = payloadSize - pos
                        if (remaining <= 0L) return -1L
                        val toRead = minOf(byteCount, remaining).toInt()
                        val chunk = ByteArray(toRead) { idx ->
                            when (idx % 4) {
                                0 -> 0x47.toByte() // MPEG-TS sync byte
                                1 -> 0x00.toByte() // null byte (non-base64 binary)
                                2 -> 0xFF.toByte() // high byte (non-base64 binary)
                                else -> 0x10.toByte()
                            }
                        }
                        sink.write(chunk)
                        pos += toRead
                        bytesRead += toRead
                        return toRead.toLong()
                    }
                    override fun timeout() = okio.Timeout.NONE
                    override fun close() {}
                }
                return source.buffer()
            }
        }

        val client = OkHttpClient.Builder()
            .addInterceptor(PlaylistXorDecryptInterceptor())
            .addInterceptor { chain ->
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/octet-stream")
                    .body(countingBody)
                    .build()
            }
            .build()

        val resp = client.newCall(
            Request.Builder()
                .url("https://cdn.example.com/disguised/segment")
                .header(PlaylistXorDecryptInterceptor.XOR_KEY_HEADER, keyBase64)
                .build()
        ).execute()
        assertEquals(200, resp.code)
        // Must only peek a small header chunk (not read the entire 512 KB payload)
        org.junit.Assert.assertTrue("Expected <= 16KB read, got $bytesRead", bytesRead <= 16_384L)
        resp.close()
    }
}
