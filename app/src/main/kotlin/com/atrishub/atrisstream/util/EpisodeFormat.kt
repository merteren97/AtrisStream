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
