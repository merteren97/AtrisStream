package com.atrishub.atrisstream.feature.player

import androidx.media3.common.MimeTypes
import com.atrishub.atrisstream.core.model.StreamFormat
import com.atrishub.atrisstream.core.model.SubtitleFormat
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.buffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayerMediaBuilderTest {

    @Test
    fun `subtitleMimeType maps VTT SRT and ASS accurately`() {
        assertEquals(MimeTypes.TEXT_VTT, PlayerMediaBuilder.subtitleMimeType(SubtitleFormat.VTT))
        assertEquals(MimeTypes.APPLICATION_SUBRIP, PlayerMediaBuilder.subtitleMimeType(SubtitleFormat.SRT))
        assertEquals(MimeTypes.TEXT_SSA, PlayerMediaBuilder.subtitleMimeType(SubtitleFormat.ASS))
    }

    @Test
    fun `detectSubtitleFormat infers format ignoring query params`() {
        assertEquals(
            SubtitleFormat.SRT,
            PlayerMediaBuilder.detectSubtitleFormat("https://cdn.example.com/subs/movie.srt?token=123")
        )
        assertEquals(
            SubtitleFormat.ASS,
            PlayerMediaBuilder.detectSubtitleFormat("https://cdn.example.com/subs/anime.ASS#track1")
        )
        assertEquals(
            SubtitleFormat.ASS,
            PlayerMediaBuilder.detectSubtitleFormat("https://cdn.example.com/subs/anime.ssa")
        )
        assertEquals(
            SubtitleFormat.VTT,
            PlayerMediaBuilder.detectSubtitleFormat("https://cdn.example.com/subs/movie.vtt")
        )
    }

    @Test
    fun `detectStreamFormat identifies HLS DASH MP4 and respects explicit format`() {
        assertEquals(
            StreamFormat.HLS,
            PlayerMediaBuilder.detectStreamFormat("https://cdn.example.com/master.m3u8?hdnea=abc")
        )
        assertEquals(
            StreamFormat.DASH,
            PlayerMediaBuilder.detectStreamFormat("https://cdn.example.com/manifest.mpd")
        )
        assertEquals(
            StreamFormat.MP4,
            PlayerMediaBuilder.detectStreamFormat("https://cdn.example.com/video_1080.mp4?dl=1")
        )
        assertEquals(
            StreamFormat.UNKNOWN,
            PlayerMediaBuilder.detectStreamFormat("https://cdn.example.com/stream/12345")
        )
        assertEquals(
            StreamFormat.HLS,
            PlayerMediaBuilder.detectStreamFormat(
                url = "https://cdn.example.com/stream/12345",
                explicit = StreamFormat.HLS
            )
        )
    }

    @Test
    fun `formatTimeMs formats MM_SS and HH_MM_SS and clamps negatives`() {
        assertEquals("00:00", PlayerMediaBuilder.formatTimeMs(-500L))
        assertEquals("00:00", PlayerMediaBuilder.formatTimeMs(0L))
        assertEquals("01:05", PlayerMediaBuilder.formatTimeMs(65_000L))
        assertEquals("59:59", PlayerMediaBuilder.formatTimeMs(3_599_000L))
        assertEquals("01:00:00", PlayerMediaBuilder.formatTimeMs(3_600_000L))
        assertEquals("02:15:30", PlayerMediaBuilder.formatTimeMs((2 * 3600 + 15 * 60 + 30) * 1000L))
    }

    @Test
    fun `buildQualityOptionsFromCandidates deduplicates keeps highest bitrate and sorts descending`() {
        val candidates = listOf(
            VideoQualityCandidate(height = 480, bitrate = 800_000, groupIndex = 0, trackIndex = 0),
            VideoQualityCandidate(height = 1080, bitrate = 3_500_000, groupIndex = 0, trackIndex = 1),
            VideoQualityCandidate(height = 1080, bitrate = 5_000_000, groupIndex = 0, trackIndex = 2),
            VideoQualityCandidate(height = 720, bitrate = 2_000_000, groupIndex = 0, trackIndex = 3),
            VideoQualityCandidate(height = 2160, bitrate = 12_000_000, groupIndex = 0, trackIndex = 4),
            VideoQualityCandidate(height = -1, bitrate = 100_000, groupIndex = 0, trackIndex = 5)
        )

        val options = PlayerMediaBuilder.buildQualityOptionsFromCandidates(candidates)

        assertEquals(listOf("Auto", "2160p", "1080p", "720p", "480p"), options.map { it.label })
        assertTrue(options.first().isAuto)

        val opt1080 = options.first { it.label == "1080p" }
        assertEquals(5_000_000, opt1080.bitrate)
        assertEquals(2, opt1080.trackIndex)
    }

    @Test
    fun `PlaylistTransformInterceptor sniffs disguised m3u8 and leaves png vtt key untouched`() {
        val m3u8Body = "#EXTM3U\n#EXTINF:5.0,\nseg0.ts\n"
        val pngBytes = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
        val vttBody = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHi\n"
        val keyBytes = byteArrayOf(1, 2, 3, 4, 5, 6, 7, 8)

        val client = OkHttpClient.Builder()
            .addInterceptor(PlayerMediaBuilder.PlaylistTransformInterceptor())
            .addInterceptor { chain ->
                val path = chain.request().url.encodedPath
                val (ct, bytes) = when {
                    path.endsWith("/playlist") -> "text/plain" to m3u8Body.toByteArray()
                    path.endsWith(".png") -> "application/octet-stream" to pngBytes
                    path.endsWith(".vtt") -> "text/plain" to vttBody.toByteArray()
                    else -> "application/octet-stream" to keyBytes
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

        val m3u8Resp = client.newCall(Request.Builder().url("https://cdn.example.com/playlist").build()).execute()
        assertEquals("application/vnd.apple.mpegurl", m3u8Resp.header("Content-Type"))
        assertEquals(m3u8Body, m3u8Resp.body?.string())

        val pngResp = client.newCall(Request.Builder().url("https://cdn.example.com/frame.png").build()).execute()
        assertEquals("application/octet-stream", pngResp.header("Content-Type"))
        assertArrayEquals(pngBytes, pngResp.body?.bytes())

        val vttResp = client.newCall(Request.Builder().url("https://cdn.example.com/sub.vtt").build()).execute()
        assertEquals("text/plain", vttResp.header("Content-Type"))
        assertEquals(vttBody, vttResp.body?.string())

        val keyResp = client.newCall(Request.Builder().url("https://cdn.example.com/aes.key").build()).execute()
        assertEquals("application/octet-stream", keyResp.header("Content-Type"))
        assertArrayEquals(keyBytes, keyResp.body?.bytes())
    }

    @Test
    fun `PlaylistTransformInterceptor skips buffering 2MB body for binary non-playlist payloads`() {
        val payloadSize = 512 * 1024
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
                                0 -> 0x47.toByte()
                                1 -> 0x00.toByte()
                                2 -> 0xFF.toByte()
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
            .addInterceptor(PlayerMediaBuilder.PlaylistTransformInterceptor())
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

        val resp = client.newCall(Request.Builder().url("https://cdn.example.com/chunk").build()).execute()
        assertEquals(200, resp.code)
        assertTrue("Expected <= 16KB read, got $bytesRead", bytesRead <= 16_384L)
        resp.close()
    }

    @Test
    fun `getOrCreatePlaybackClient reuses cached client per base OkHttpClient`() {
        val base = OkHttpClient()
        val first = PlayerMediaBuilder.getOrCreatePlaybackClient(base)
        val second = PlayerMediaBuilder.getOrCreatePlaybackClient(base)
        assertTrue("Expected same cached playback client instance", first === second)
    }
}
