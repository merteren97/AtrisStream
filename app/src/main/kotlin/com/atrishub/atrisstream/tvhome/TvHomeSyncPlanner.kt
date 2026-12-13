package com.atrishub.atrisstream.tvhome

import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.WatchProgress
import com.atrishub.atrisstream.core.model.WatchProgressPolicy
import com.atrishub.atrisstream.core.model.WatchlistItem

/**
 * Platform-agnostic Watch Next entry matching `TvContractCompat.WatchNextPrograms` fields.
 */
data class TvWatchNextEntry(
    val internalProviderId: String,
    val watchNextType: Int,
    val mediaType: MediaType,
    val title: String,
    val episodeTitle: String? = null,
    val description: String? = null,
    val posterUrl: String? = null,
    val seasonNumber: Int? = null,
    val episodeNumber: Int? = null,
    val lastPlaybackPositionMs: Long = 0L,
    val durationMs: Long = 0L,
    val lastEngagementTimeUtcMillis: Long = 0L,
    val deepLinkUri: String
)

/**
 * Platform-agnostic Preview Channel program entry for classic Android TV / custom launchers.
 */
data class TvChannelProgramEntry(
    val internalProviderId: String,
    val mediaType: MediaType,
    val title: String,
    val description: String? = null,
    val posterUrl: String? = null,
    val seasonNumber: Int? = null,
    val episodeNumber: Int? = null,
    val weight: Int = 0,
    val deepLinkUri: String
)

/**
 * Pure Kotlin planner that prioritizes Continue Watching + Watchlist items for Android TV / Google TV.
 */
object TvHomeSyncPlanner {
    // Values mirror androidx.tvprovider.media.tv.TvContractCompat.WatchNextPrograms
    const val WATCH_NEXT_TYPE_CONTINUE = 0
    const val WATCH_NEXT_TYPE_NEXT = 1
    const val WATCH_NEXT_TYPE_NEW = 2
    const val WATCH_NEXT_TYPE_WATCHLIST = 3

    const val DEFAULT_MAX_WATCH_NEXT = 12
    const val DEFAULT_MAX_CHANNEL_ITEMS = 20

    fun buildWatchNextEntries(
        continueWatching: List<WatchProgress>,
        watchlist: List<WatchlistItem>,
        includeWatchlist: Boolean,
        maxItems: Int = DEFAULT_MAX_WATCH_NEXT
    ): List<TvWatchNextEntry> {
        if (maxItems <= 0) return emptyList()

        val entries = mutableListOf<TvWatchNextEntry>()
        val seenKeys = mutableSetOf<String>()

        // 1. Active Continue Watching items (highest priority, with playback progress bar)
        val sortedContinue = continueWatching
            .filter { item ->
                !item.isCompleted &&
                    item.positionMs >= WatchProgressPolicy.MIN_RESUME_POSITION_MS &&
                    item.title.isNotBlank()
            }
            .sortedByDescending { it.updatedAt }

        for (item in sortedContinue) {
            if (entries.size >= maxItems) break
            val dedupKey = dedupKey(item.canonicalId, item.sourceId, item.mediaId)
            if (!seenKeys.add(dedupKey)) continue

            val epLabel = formatEpisodeLabel(item.seasonNumber, item.episodeNumber)
            val deepLink = TvDeepLink.buildUri(
                TvDeepLinkTarget(
                    sourceId = item.sourceId,
                    mediaId = item.mediaId,
                    type = item.type,
                    action = TvDeepLinkAction.PLAY,
                    title = item.title,
                    posterUrl = item.posterUrl,
                    seasonNumber = item.seasonNumber,
                    episodeNumber = item.episodeNumber,
                    resumePositionMs = item.positionMs
                )
            )

            entries += TvWatchNextEntry(
                internalProviderId = "atris:continue:${item.sourceId}:${item.mediaId}",
                watchNextType = WATCH_NEXT_TYPE_CONTINUE,
                mediaType = item.type,
                title = item.title,
                episodeTitle = epLabel,
                description = epLabel,
                posterUrl = item.posterUrl,
                seasonNumber = item.seasonNumber,
                episodeNumber = item.episodeNumber,
                lastPlaybackPositionMs = item.positionMs,
                durationMs = item.durationMs,
                lastEngagementTimeUtcMillis = item.updatedAt,
                deepLinkUri = deepLink
            )
        }

        if (!includeWatchlist || entries.size >= maxItems) {
            return entries
        }

        // 2. Watchlist items with newly released episodes (shown as WATCH_NEXT_TYPE_NEW)
        val newEpisodeItems = watchlist
            .filter { it.hasNewEpisode && it.title.isNotBlank() }
            .sortedByDescending { maxOf(it.lastCheckedAt, it.addedAt) }

        for (item in newEpisodeItems) {
            if (entries.size >= maxItems) break
            val dedupKey = dedupKey(item.canonicalId, item.sourceId, item.mediaId)
            if (!seenKeys.add(dedupKey)) continue

            val epLabel = formatEpisodeLabel(item.latestAvailableSeason, item.latestAvailableEpisode)
            val deepLink = TvDeepLink.buildUri(
                TvDeepLinkTarget(
                    sourceId = item.sourceId,
                    mediaId = item.mediaId,
                    type = item.type,
                    action = TvDeepLinkAction.DETAILS,
                    title = item.title,
                    posterUrl = item.posterUrl
                )
            )

            entries += TvWatchNextEntry(
                internalProviderId = "atris:watchlist:${item.sourceId}:${item.mediaId}",
                watchNextType = WATCH_NEXT_TYPE_NEW,
                mediaType = item.type,
                title = item.title,
                episodeTitle = epLabel,
                description = epLabel,
                posterUrl = item.posterUrl,
                seasonNumber = item.latestAvailableSeason,
                episodeNumber = item.latestAvailableEpisode,
                lastEngagementTimeUtcMillis = maxOf(item.lastCheckedAt, item.addedAt),
                deepLinkUri = deepLink
            )
        }

        // 3. Remaining Watchlist items (shown as WATCH_NEXT_TYPE_WATCHLIST)
        val remainingWatchlist = watchlist
            .filter { !it.hasNewEpisode && it.title.isNotBlank() }
            .sortedByDescending { it.addedAt }

        for (item in remainingWatchlist) {
            if (entries.size >= maxItems) break
            val dedupKey = dedupKey(item.canonicalId, item.sourceId, item.mediaId)
            if (!seenKeys.add(dedupKey)) continue

            val deepLink = TvDeepLink.buildUri(
                TvDeepLinkTarget(
                    sourceId = item.sourceId,
                    mediaId = item.mediaId,
                    type = item.type,
                    action = TvDeepLinkAction.DETAILS,
                    title = item.title,
                    posterUrl = item.posterUrl
                )
            )

            entries += TvWatchNextEntry(
                internalProviderId = "atris:watchlist:${item.sourceId}:${item.mediaId}",
                watchNextType = WATCH_NEXT_TYPE_WATCHLIST,
                mediaType = item.type,
                title = item.title,
                posterUrl = item.posterUrl,
                lastEngagementTimeUtcMillis = item.addedAt,
                deepLinkUri = deepLink
            )
        }

        return entries
    }

    fun buildWatchlistChannelEntries(
        watchlist: List<WatchlistItem>,
        maxItems: Int = DEFAULT_MAX_CHANNEL_ITEMS
    ): List<TvChannelProgramEntry> {
        if (maxItems <= 0) return emptyList()

        val ordered = watchlist
            .filter { it.title.isNotBlank() }
            .sortedWith(
                compareByDescending<WatchlistItem> { it.hasNewEpisode }
                    .thenByDescending { it.addedAt }
            )
            .take(maxItems)

        val total = ordered.size
        return ordered.mapIndexed { idx, item ->
            val epLabel = if (item.hasNewEpisode) {
                formatEpisodeLabel(item.latestAvailableSeason, item.latestAvailableEpisode)
            } else {
                null
            }
            TvChannelProgramEntry(
                internalProviderId = "atris:channel:${item.sourceId}:${item.mediaId}",
                mediaType = item.type,
                title = item.title,
                description = epLabel,
                posterUrl = item.posterUrl,
                seasonNumber = if (item.hasNewEpisode) item.latestAvailableSeason else item.lastWatchedSeason,
                episodeNumber = if (item.hasNewEpisode) item.latestAvailableEpisode else item.lastWatchedEpisode,
                weight = total - idx,
                deepLinkUri = TvDeepLink.buildUri(
                    TvDeepLinkTarget(
                        sourceId = item.sourceId,
                        mediaId = item.mediaId,
                        type = item.type,
                        action = TvDeepLinkAction.DETAILS,
                        title = item.title,
                        posterUrl = item.posterUrl
                    )
                )
            )
        }
    }

    private fun dedupKey(canonicalId: String?, sourceId: String, mediaId: String): String =
        canonicalId?.takeIf { it.isNotBlank() } ?: "$sourceId:$mediaId"

    private fun formatEpisodeLabel(season: Int?, episode: Int?): String? = when {
        season != null && season > 0 && episode != null && episode > 0 -> "S${season} E${episode}"
        episode != null && episode > 0 -> "E${episode}"
        else -> null
    }
}
