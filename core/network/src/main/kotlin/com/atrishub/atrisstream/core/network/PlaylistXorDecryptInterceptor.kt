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
        if (isExcludedAsset(path, contentType)) {
            return response
        }

        val isHlsCandidate = path.endsWith(".m3u8") ||
            contentType.contains("mpegurl") ||
            contentType.contains("m3u8") ||
            contentType.isBlank() ||
            contentType.contains("text/plain") ||
            contentType.contains("application/octet-stream")
        if (!isHlsCandidate) {
            return response
        }

        val body = response.body ?: return response
        if (body.contentLength() > MAX_DECRYPT_PLAYLIST_BYTES) {
            return response
        }

        val headBytes = response.peekBody(PEEK_HEADER_BYTES).bytes()
        if (!looksLikePlaylistOrBase64(headBytes)) {
            return response
        }

        val rawBody = response.peekBody(MAX_DECRYPT_PLAYLIST_BYTES).string()
        val decrypted = maybeDecryptHlsPlaylist(rawBody, xorKeyB64)
        if (!decrypted.trimStart().startsWith("#EXTM3U")) {
            return response
        }

        body.close()
        val mediaType = "application/vnd.apple.mpegurl; charset=utf-8".toMediaType()
        return response.newBuilder()
            .header("Content-Type", "application/vnd.apple.mpegurl")
            .body(decrypted.toResponseBody(mediaType))
            .removeHeader("Content-Length")
            .build()
    }

    companion object {
        const val XOR_KEY_HEADER = "X-Atris-Playlist-Xor-Key"
        private const val INTERNAL_HEADER_PREFIX = "x-atris-"
        private const val PEEK_HEADER_BYTES = 128L
        private const val MAX_DECRYPT_PLAYLIST_BYTES = 2 * 1024 * 1024L

        internal fun looksLikePlaylistOrBase64(head: ByteArray): Boolean {
            if (head.isEmpty()) return false
            val prefix = String(head, StandardCharsets.US_ASCII)
            if (prefix.trimStart().startsWith("#EXTM3U")) return true
            var nonWhitespace = 0
            for (b in head) {
                val c = b.toInt() and 0xFF
                val isWhitespace = c == ' '.code || c == '\t'.code || c == '\r'.code || c == '\n'.code
                if (isWhitespace) continue
                val isBase64Char = (c in 'A'.code..'Z'.code) ||
                    (c in 'a'.code..'z'.code) ||
                    (c in '0'.code..'9'.code) ||
                    c == '+'.code || c == '/'.code || c == '-'.code || c == '_'.code || c == '='.code
                if (!isBase64Char) return false
                nonWhitespace++
            }
            return nonWhitespace >= 4
        }

        private val EXCLUDED_EXTENSIONS = listOf(
            ".ts", ".m4s", ".mp4", ".aac",
            ".png", ".jpg", ".jpeg", ".webp",
            ".vtt", ".srt", ".ass", ".ssa", ".key"
        )

        private fun isExcludedAsset(path: String, contentType: String): Boolean {
            if (EXCLUDED_EXTENSIONS.any { path.endsWith(it) }) return true
            return contentType.startsWith("image/") ||
                contentType.startsWith("video/") ||
                contentType.startsWith("audio/")
        }

        fun maybeDecryptHlsPlaylist(playlistText: String, keyRaw: String?): String {
            if (playlistText.trimStart().startsWith("#EXTM3U")) {
                return playlistText
            }
            if (keyRaw.isNullOrBlank()) return playlistText
            val trimmedKey = keyRaw.trim()
            val candidateKeys = buildList {
                if (isHexString(trimmedKey)) {
                    decodeHex(trimmedKey)?.takeIf { it.isNotEmpty() }?.let(::add)
                }
                decodeBase64(trimmedKey)?.takeIf { it.isNotEmpty() }?.let(::add)
            }
            if (candidateKeys.isEmpty()) return playlistText

            val cipher = decodeBase64(playlistText) ?: return playlistText
            if (cipher.isEmpty()) return playlistText

            for (key in candidateKeys) {
                val out = ByteArray(cipher.size) { i ->
                    (cipher[i].toInt() xor key[i % key.size].toInt()).toByte()
                }
                val plain = String(out, StandardCharsets.UTF_8)
                if (plain.trimStart().startsWith("#EXTM3U")) {
                    return plain
                }
            }
            return playlistText
        }

        private fun isHexString(raw: String): Boolean {
            if (raw.isEmpty() || raw.length % 2 != 0) return false
            for (ch in raw) {
                val isHexChar = ch in '0'..'9' || ch in 'a'..'f' || ch in 'A'..'F'
                if (!isHexChar) return false
            }
            return true
        }

        private fun decodeHex(raw: String): ByteArray? {
            if (!isHexString(raw)) return null
            return runCatching {
                ByteArray(raw.length / 2) { idx ->
                    raw.substring(idx * 2, idx * 2 + 2).toInt(16).toByte()
                }
            }.getOrNull()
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
