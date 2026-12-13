package com.atrishub.atrisstream.tvhome

import com.atrishub.atrisstream.core.model.MediaType
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

enum class TvDeepLinkAction(val wireValue: String) {
    PLAY("play"),
    DETAILS("details");

    companion object {
        fun fromWire(raw: String?): TvDeepLinkAction =
            entries.firstOrNull { it.wireValue.equals(raw?.trim(), ignoreCase = true) } ?: DETAILS
    }
}

data class TvDeepLinkTarget(
    val sourceId: String,
    val mediaId: String,
    val type: MediaType,
    val action: TvDeepLinkAction = TvDeepLinkAction.DETAILS,
    val title: String? = null,
    val posterUrl: String? = null,
    val seasonNumber: Int? = null,
    val episodeNumber: Int? = null,
    val resumePositionMs: Long = 0L
)

/**
 * Pure Kotlin deep-link builder/parser for Android TV / Google TV home screen cards.
 * URI format: `atrisstream://open?sourceId=...&mediaId=...&type=...&action=play|details&...`
 */
object TvDeepLink {
    const val SCHEME = "atrisstream"
    const val HOST = "open"

    fun buildUri(target: TvDeepLinkTarget): String {
        val params = buildList {
            add("sourceId" to target.sourceId)
            add("mediaId" to target.mediaId)
            add("type" to target.type.name)
            add("action" to target.action.wireValue)
            target.title?.takeIf { it.isNotBlank() }?.let { add("title" to it) }
            target.posterUrl?.takeIf { it.isNotBlank() }?.let { add("posterUrl" to it) }
            target.seasonNumber?.takeIf { it > 0 }?.let { add("season" to it.toString()) }
            target.episodeNumber?.takeIf { it > 0 }?.let { add("episode" to it.toString()) }
            if (target.resumePositionMs > 0L) {
                add("resumeMs" to target.resumePositionMs.toString())
            }
        }
        val query = params.joinToString("&") { (k, v) ->
            "${encode(k)}=${encode(v)}"
        }
        return "$SCHEME://$HOST?$query"
    }

    fun parseUri(uriString: String?): TvDeepLinkTarget? {
        if (uriString.isNullOrBlank()) return null
        val uri = runCatching { URI(uriString.trim()) }.getOrNull() ?: return null
        if (!SCHEME.equals(uri.scheme, ignoreCase = true)) return null
        if (!HOST.equals(uri.host, ignoreCase = true)) return null

        val query = uri.rawQuery.orEmpty()
        if (query.isBlank()) return null

        val params = mutableMapOf<String, String>()
        for (pair in query.split("&")) {
            if (pair.isBlank()) continue
            val eqIdx = pair.indexOf('=')
            val key = decode(if (eqIdx >= 0) pair.substring(0, eqIdx) else pair)
            val value = if (eqIdx >= 0) decode(pair.substring(eqIdx + 1)) else ""
            if (key.isNotEmpty()) {
                params[key] = value
            }
        }

        val sourceId = params["sourceId"]?.trim().orEmpty()
        val mediaId = params["mediaId"]?.trim().orEmpty()
        if (sourceId.isEmpty() || mediaId.isEmpty()) return null

        val type = runCatching {
            MediaType.valueOf(params["type"]?.trim()?.uppercase().orEmpty())
        }.getOrDefault(MediaType.MOVIE)

        val action = TvDeepLinkAction.fromWire(params["action"])
        val title = params["title"]?.trim()?.takeIf { it.isNotEmpty() }
        val posterUrl = params["posterUrl"]?.trim()?.takeIf { it.isNotEmpty() }
        val season = params["season"]?.toIntOrNull()?.takeIf { it > 0 }
        val episode = params["episode"]?.toIntOrNull()?.takeIf { it > 0 }
        val resumeMs = params["resumeMs"]?.toLongOrNull()?.coerceAtLeast(0L) ?: 0L

        return TvDeepLinkTarget(
            sourceId = sourceId,
            mediaId = mediaId,
            type = type,
            action = action,
            title = title,
            posterUrl = posterUrl,
            seasonNumber = season,
            episodeNumber = episode,
            resumePositionMs = resumeMs
        )
    }

    private fun encode(value: String): String =
        URLEncoder.encode(value, StandardCharsets.UTF_8.name())

    private fun decode(value: String): String =
        runCatching { URLDecoder.decode(value, StandardCharsets.UTF_8.name()) }.getOrDefault(value)
}
