package com.atrishub.atrisstream.util

import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.WatchlistItem

/**
 * Formats an episode tag localized by language and media type.
 * - TV or multi-season (> 1): `S3 B5` (TR) / `S3 E5` (EN)
 * - Single-season / flat ANIME (season == 1 or null): `B5` (TR) / `E5` (EN)
 */
fun formatEpisodeTag(
    season: Int?,
    episode: Int?,
    mediaType: MediaType,
    isEnglish: Boolean
): String? {
    if (episode == null || episode <= 0) return null
    val epPrefix = if (isEnglish) "E" else "B"
    return if (mediaType == MediaType.TV || (season != null && season > 1)) {
        "S${season ?: 1} $epPrefix$episode"
    } else {
        "$epPrefix$episode"
    }
}

/**
 * Formats the new-episode badge for Watchlist and Home cards.
 */
fun formatNewEpisodeBadge(
    item: WatchlistItem,
    newLabel: String,
    isEnglish: Boolean
): String? {
    if (!item.hasNewEpisode) return null
    val tag = formatEpisodeTag(
        season = item.latestAvailableSeason,
        episode = item.latestAvailableEpisode,
        mediaType = item.type,
        isEnglish = isEnglish
    )
    return when {
        tag != null && item.unwatchedAheadCount > 1 ->
            "$newLabel · $tag (+${item.unwatchedAheadCount - 1})"
        tag != null -> "$newLabel · $tag"
        else -> newLabel
    }
}

/**
 * Formats the watched progress subtitle for Watchlist and Home cards.
 */
fun formatWatchedSubtitle(
    item: WatchlistItem,
    isEnglish: Boolean
): String? {
    val tag = formatEpisodeTag(
        season = item.lastWatchedSeason,
        episode = item.lastWatchedEpisode,
        mediaType = item.type,
        isEnglish = isEnglish
    ) ?: return null
    val watchedWord = if (isEnglish) "watched" else "izlendi"
    return "$tag $watchedWord"
}

/**
 * Formats an upcoming airing countdown badge (e.g. `Ep 8 · 1g 4s` or `Ep 8 · 1d 4h`).
 */
fun formatAiringCountdown(
    nextEpisode: Int?,
    nextAiringAtMs: Long?,
    isEnglish: Boolean,
    nowMs: Long = System.currentTimeMillis()
): String? {
    val epPart = nextEpisode?.takeIf { it > 0 }?.let { "Ep $it" }
    val diffMs = nextAiringAtMs?.let { it - nowMs }
    val timePart = if (diffMs != null && diffMs > 0L) {
        val totalMinutes = diffMs / 60_000L
        val days = totalMinutes / (60 * 24)
        val hours = (totalMinutes % (60 * 24)) / 60
        val mins = totalMinutes % 60
        val dUnit = if (isEnglish) "d" else "g"
        val hUnit = if (isEnglish) "h" else "s"
        val mUnit = if (isEnglish) "m" else "dk"
        when {
            days > 0 -> "${days}$dUnit ${hours}$hUnit"
            hours > 0 -> "${hours}$hUnit ${mins}$mUnit"
            else -> "${mins.coerceAtLeast(1)}$mUnit"
        }
    } else null

    return listOfNotNull(epPart, timePart).joinToString(" · ").takeIf { it.isNotBlank() }
}
