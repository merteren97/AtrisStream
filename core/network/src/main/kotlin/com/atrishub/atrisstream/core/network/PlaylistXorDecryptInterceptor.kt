package com.atrishub.atrisstream.core.network

import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import java.nio.charset.StandardCharsets

/**
 * Strips internal `X-Atris-Playlist-Xor-Key` headers before sending upstream requests
 * and XOR-decrypts obfuscated HLS `.m3u8` playlists (e.g. FlixCloud for AnimeX / ReAnime).
 */
internal class PlaylistXorDecryptInterceptor : Interceptor {

    override fun intercept(chain: Interceptor.Chain): Response {
        val original = chain.request()
        val xorKeyB64 = original.header(XOR_KEY_HEADER)
        val hasInternalHeaders = original.headers.names().any {
            it.startsWith(INTERNAL_HEADER_PREFIX, ignoreCase = true)
        }

        val cleanedRequest = if (hasInternalHeaders) {
            val builder = original.newBuilder()
            for (name in original.headers.names()) {
                if (name.startsWith(INTERNAL_HEADER_PREFIX, ignoreCase = true)) {
                    builder.removeHeader(name)
                }
            }
            builder.build()
        } else {
            original
        }

        val response = chain.proceed(cleanedRequest)
        if (xorKeyB64.isNullOrBlank() || !response.isSuccessful) {
            return response
        }

        val contentType = response.header("Content-Type").orEmpty().lowercase()
        val path = response.request.url.encodedPath.lowercase()
        val isHlsCandidate = path.endsWith(".m3u8") ||
            contentType.contains("mpegurl") ||
            contentType.contains("m3u8")
        if (!isHlsCandidate) {
            return response
        }

        val rawBody = response.body?.string() ?: return response
        val decrypted = maybeDecryptHlsPlaylist(rawBody, xorKeyB64)
        val mediaType = "application/vnd.apple.mpegurl; charset=utf-8".toMediaType()
        return response.newBuilder()
            .body(decrypted.toResponseBody(mediaType))
            .removeHeader("Content-Length")
            .build()
    }

    companion object {
        const val XOR_KEY_HEADER = "X-Atris-Playlist-Xor-Key"
        private const val INTERNAL_HEADER_PREFIX = "x-atris-"

        fun maybeDecryptHlsPlaylist(playlistText: String, keyB64: String?): String {
            if (playlistText.trimStart().startsWith("#EXTM3U")) {
                return playlistText
            }
            if (keyB64.isNullOrBlank()) return playlistText
            val key = decodeBase64(keyB64) ?: return playlistText
            if (key.isEmpty()) return playlistText
            val cipher = decodeBase64(playlistText) ?: return playlistText
            if (cipher.isEmpty()) return playlistText
            for (i in cipher.indices) {
                cipher[i] = (cipher[i].toInt() xor key[i % key.size].toInt()).toByte()
            }
            val plain = String(cipher, StandardCharsets.UTF_8)
            return if (plain.trimStart().startsWith("#EXTM3U")) plain else playlistText
        }

        private fun decodeBase64(raw: String): ByteArray? {
            val cleaned = buildString(raw.length) {
                for (ch in raw) {
                    when (ch) {
                        ' ', '\t', '\r', '\n' -> Unit
                        '-' -> append('+')
                        '_' -> append('/')
                        else -> append(ch)
                    }
                }
            }
            if (cleaned.isEmpty()) return null

            val out = ByteArray((cleaned.length * 3) / 4 + 3)
            var outIdx = 0
            var buf = 0
            var bits = 0
            for (ch in cleaned) {
                if (ch == '=') break
                val v = when (ch) {
                    in 'A'..'Z' -> ch - 'A'
                    in 'a'..'z' -> ch - 'a' + 26
                    in '0'..'9' -> ch - '0' + 52
                    '+' -> 62
                    '/' -> 63
                    else -> return null
                }
                buf = (buf shl 6) or v
                bits += 6
                if (bits >= 8) {
                    bits -= 8
                    out[outIdx++] = ((buf ushr bits) and 0xFF).toByte()
                }
            }
            return out.copyOf(outIdx)
        }
    }
}
