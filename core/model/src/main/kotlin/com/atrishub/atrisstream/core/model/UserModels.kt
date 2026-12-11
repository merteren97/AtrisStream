package com.atrishub.atrisstream.core.model

import kotlinx.serialization.Serializable

/**
 * Tracks playback position for resume-watching functionality.
 */
@Serializable
data class WatchProgress(
    val mediaId: String,
    val sourceId: String,
    val type: MediaType,
    val title: String,
    val posterUrl: String? = null,
    val seasonNumber: Int? = null,
    val episodeNumber: Int? = null,
    val positionMs: Long = 0L,
    val durationMs: Long = 0L,
    val updatedAt: Long = 0L,
    val isCompleted: Boolean = false,
    val canonicalId: String? = null
)

/**
 * Policy constants and completion heuristics for watch progress and Continue Watching.
 */
object WatchProgressPolicy {
    const val MIN_RESUME_POSITION_MS: Long = 10_000L

    fun isPlaybackCompleted(
        positionMs: Long,
        durationMs: Long,
        isEnded: Boolean = false
    ): Boolean {
        if (isEnded) return true
        if (durationMs <= 0L || positionMs <= 0L) return false
        val fraction = positionMs.toFloat() / durationMs.toFloat()
        val remainingMs = (durationMs - positionMs).coerceAtLeast(0L)
        return when {
            durationMs < 30 * 60_000L ->
                fraction >= 0.88f || (remainingMs <= 150_000L && fraction >= 0.80f)
            durationMs < 75 * 60_000L ->
                fraction >= 0.90f || (remainingMs <= 600_000L && fraction >= 0.80f)
            else ->
                fraction >= 0.92f || (remainingMs <= 720_000L && fraction >= 0.85f)
        }
    }

    /**
     * Resolves the best progress entry for a media item:
     * 1) Most recently updated incomplete episode (`!isCompleted && positionMs >= MIN_RESUME_POSITION_MS`)
     * 2) Highest completed `(seasonNumber, episodeNumber)` (ignoring Season 0 specials if normal seasons exist)
     * 3) Fallback to most recently updated entry if only short (<10s) incomplete rows exist.
     */
    fun resolveResumeOrHighestCompleted(progressList: List<WatchProgress>): WatchProgress? {
        val inProgress = progressList
            .filter { !it.isCompleted && it.positionMs >= MIN_RESUME_POSITION_MS }
            .maxWithOrNull(
                compareBy<WatchProgress>(
                    { it.updatedAt },
                    { it.seasonNumber ?: 1 },
                    { it.episodeNumber ?: 0 }
                )
            )
        if (inProgress != null) return inProgress

        val hasNormalCompleted = progressList.any { it.isCompleted && (it.seasonNumber ?: 1) > 0 }
        val highestCompleted = progressList
            .filter { it.isCompleted && (!hasNormalCompleted || (it.seasonNumber ?: 1) > 0) }
            .maxWithOrNull(
                compareBy<WatchProgress>(
                    { it.seasonNumber ?: 1 },
                    { it.episodeNumber ?: 0 },
                    { it.updatedAt }
                )
            )
        if (highestCompleted != null) return highestCompleted

        return progressList.maxByOrNull { it.updatedAt }
    }
}

/**
 * Represents a media item saved in the user's watchlist.
 */
@Serializable
data class WatchlistItem(
    val mediaId: String,
    val sourceId: String,
    val type: MediaType,
    val title: String,
    val posterUrl: String? = null,
    val year: Int? = null,
    val rating: Double? = null,
    val addedAt: Long = 0L,
    val lastWatchedSeason: Int? = null,
    val lastWatchedEpisode: Int? = null,
    val knownEpisodeCount: Int = 0,
    val latestAvailableSeason: Int? = null,
    val latestAvailableEpisode: Int? = null,
    val latestEpisodeCount: Int = 0,
    val hasNewEpisode: Boolean = false,
    val unwatchedAheadCount: Int = 0,
    val lastCheckedAt: Long = 0L,
    val canonicalId: String? = null,
    val externalIds: ExternalIds? = null,
    val nextAiringAt: Long? = null,
    val nextAiringEpisode: Int? = null
)

/**
 * Policy for tracking newly released episodes on saved Watchlist items.
 */
object WatchlistTrackingPolicy {

    fun normalizeReleasedEpisodes(episodes: List<Episode>): List<Pair<Int, Int>> =
        episodes
            .asSequence()
            .filter { it.isReleased && it.seasonNumber > 0 }
            .map { it.seasonNumber to it.episodeNumber }
            .distinct()
            .sortedWith(compareBy({ it.first }, { it.second }))
            .toList()

    fun highestCompletedEpisode(progressList: List<WatchProgress>): Pair<Int, Int>? =
        progressList
            .asSequence()
            .filter { it.isCompleted }
            .mapNotNull { p ->
                val ep = p.episodeNumber ?: return@mapNotNull null
                val season = p.seasonNumber ?: 1
                if (season > 0) season to ep else null
            }
            .maxWithOrNull(compareBy({ it.first }, { it.second }))

    fun findNextReleasedAfter(
        released: List<Pair<Int, Int>>,
        anchor: Pair<Int, Int>
    ): Pair<Pair<Int, Int>?, Int> {
        var nextEp: Pair<Int, Int>? = null
        var aheadCount = 0
        for (pair in released) {
            if (compareEpisodeOrder(pair.first, pair.second, anchor.first, anchor.second) > 0) {
                aheadCount += 1
                if (nextEp == null || compareEpisodeOrder(pair.first, pair.second, nextEp.first, nextEp.second) < 0) {
                    nextEp = pair
                }
            }
        }
        return nextEp to aheadCount
    }

    fun evaluateWatchlistFromCachedPairs(
        item: WatchlistItem,
        releasedPairs: List<Pair<Int, Int>>,
        progressList: List<WatchProgress>,
        nowMs: Long
    ): WatchlistItem {
        val released = releasedPairs
            .asSequence()
            .filter { it.first > 0 }
            .distinct()
            .sortedWith(compareBy({ it.first }, { it.second }))
            .toList()

        val highestCompleted = highestCompletedEpisode(progressList)
        var lastWatchedSeason: Int?
        var lastWatchedEpisode: Int?
        val lastWatched: Pair<Int, Int>? = if (highestCompleted != null) {
            lastWatchedSeason = highestCompleted.first
            lastWatchedEpisode = highestCompleted.second
            highestCompleted
        } else if (progressList.isNotEmpty()) {
            lastWatchedSeason = null
            lastWatchedEpisode = null
            null
        } else {
            val we = item.lastWatchedEpisode
            if (we != null) {
                val ws = item.lastWatchedSeason ?: 1
                if (ws > 0) {
                    lastWatchedSeason = item.lastWatchedSeason
                    lastWatchedEpisode = we
                    ws to we
                } else {
                    lastWatchedSeason = null
                    lastWatchedEpisode = null
                    null
                }
            } else {
                lastWatchedSeason = null
                lastWatchedEpisode = null
                null
            }
        }

        if (released.isEmpty()) {
            return item.copy(
                lastWatchedSeason = lastWatchedSeason,
                lastWatchedEpisode = lastWatchedEpisode,
                knownEpisodeCount = 0,
                latestEpisodeCount = 0,
                hasNewEpisode = false,
                unwatchedAheadCount = 0,
                lastCheckedAt = nowMs
            )
        }

        val total = released.size

        return if (lastWatched != null) {
            val (nextEp, aheadCount) = findNextReleasedAfter(released, lastWatched)
            if (nextEp != null) {
                item.copy(
                    lastWatchedSeason = lastWatchedSeason,
                    lastWatchedEpisode = lastWatchedEpisode,
                    knownEpisodeCount = total,
                    latestAvailableSeason = nextEp.first,
                    latestAvailableEpisode = nextEp.second,
                    latestEpisodeCount = total,
                    hasNewEpisode = true,
                    unwatchedAheadCount = aheadCount,
                    lastCheckedAt = nowMs
                )
            } else {
                item.copy(
                    lastWatchedSeason = lastWatchedSeason,
                    lastWatchedEpisode = lastWatchedEpisode,
                    knownEpisodeCount = total,
                    latestAvailableSeason = lastWatched.first,
                    latestAvailableEpisode = lastWatched.second,
                    latestEpisodeCount = total,
                    hasNewEpisode = false,
                    unwatchedAheadCount = 0,
                    lastCheckedAt = nowMs
                )
            }
        } else {
            val premiereJustAired = item.lastCheckedAt > 0L && item.knownEpisodeCount == 0
            if (premiereJustAired) {
                item.copy(
                    lastWatchedSeason = null,
                    lastWatchedEpisode = null,
                    knownEpisodeCount = total,
                    latestAvailableSeason = released.first().first,
                    latestAvailableEpisode = released.first().second,
                    latestEpisodeCount = total,
                    hasNewEpisode = true,
                    unwatchedAheadCount = total,
                    lastCheckedAt = nowMs
                )
            } else {
                item.copy(
                    lastWatchedSeason = null,
                    lastWatchedEpisode = null,
                    knownEpisodeCount = total,
                    latestAvailableSeason = null,
                    latestAvailableEpisode = null,
                    latestEpisodeCount = total,
                    hasNewEpisode = false,
                    unwatchedAheadCount = 0,
                    lastCheckedAt = nowMs
                )
            }
        }
    }

    fun evaluateWatchlistUpdate(
        item: WatchlistItem,
        releasedEpisodes: List<Episode>,
        progressList: List<WatchProgress>,
        nowMs: Long
    ): WatchlistItem {
        val released = normalizeReleasedEpisodes(releasedEpisodes)
        return evaluateWatchlistFromCachedPairs(item, released, progressList, nowMs)
    }

    fun onEpisodeMarkedCompleted(
        item: WatchlistItem,
        season: Int?,
        episode: Int?,
        releasedCount: Int?,
        nowMs: Long
    ): WatchlistItem = onEpisodeMarkedCompletedWithEpisodes(
        item = item,
        season = season,
        episode = episode,
        releasedCount = releasedCount,
        cachedReleased = null,
        progressList = emptyList(),
        nowMs = nowMs
    )

    fun onEpisodeMarkedCompletedWithEpisodes(
        item: WatchlistItem,
        season: Int?,
        episode: Int?,
        releasedCount: Int?,
        cachedReleased: List<Pair<Int, Int>>?,
        progressList: List<WatchProgress>,
        nowMs: Long
    ): WatchlistItem {
        var updated = item
        if (episode != null) {
            val s = season ?: 1
            if (s > 0) {
                val curS = updated.lastWatchedSeason ?: 0
                val curE = updated.lastWatchedEpisode ?: 0
                if (compareEpisodeOrder(s, episode, curS, curE) >= 0) {
                    updated = updated.copy(
                        lastWatchedSeason = s,
                        lastWatchedEpisode = episode
                    )
                }
            }
        }

        if (!cachedReleased.isNullOrEmpty()) {
            return evaluateWatchlistFromCachedPairs(updated, cachedReleased, progressList, nowMs)
        }

        if (releasedCount != null) {
            updated = updated.copy(
                knownEpisodeCount = maxOf(updated.knownEpisodeCount, releasedCount),
                latestEpisodeCount = maxOf(updated.latestEpisodeCount, releasedCount)
            )
        }

        if (updated.hasNewEpisode) {
            val completedLatest = when {
                updated.latestAvailableSeason != null && updated.latestAvailableEpisode != null && season != null && episode != null ->
                    compareEpisodeOrder(season, episode, updated.latestAvailableSeason, updated.latestAvailableEpisode) >= 0
                updated.latestAvailableSeason != null && updated.latestAvailableEpisode != null && season == null && episode != null ->
                    compareEpisodeOrder(1, episode, updated.latestAvailableSeason, updated.latestAvailableEpisode) >= 0
                updated.latestAvailableSeason == null && updated.latestAvailableEpisode != null && episode != null ->
                    episode >= updated.latestAvailableEpisode
                updated.latestAvailableEpisode == null -> true
                else -> false
            }
            if (completedLatest) {
                updated = updated.copy(
                    hasNewEpisode = false,
                    unwatchedAheadCount = 0,
                    knownEpisodeCount = maxOf(updated.knownEpisodeCount, updated.latestEpisodeCount)
                )
            }
        }

        return updated.copy(lastCheckedAt = maxOf(updated.lastCheckedAt, nowMs))
    }

    fun onEpisodeUnmarked(
        item: WatchlistItem,
        remainingProgress: List<WatchProgress>,
        nowMs: Long
    ): WatchlistItem = onEpisodeUnmarkedWithEpisodes(
        item = item,
        remainingProgress = remainingProgress,
        cachedReleased = null,
        nowMs = nowMs
    )

    fun onEpisodeUnmarkedWithEpisodes(
        item: WatchlistItem,
        remainingProgress: List<WatchProgress>,
        cachedReleased: List<Pair<Int, Int>>?,
        nowMs: Long
    ): WatchlistItem {
        val highestCompleted = highestCompletedEpisode(remainingProgress)
        val updated = item.copy(
            lastWatchedSeason = highestCompleted?.first,
            lastWatchedEpisode = highestCompleted?.second
        )

        if (!cachedReleased.isNullOrEmpty()) {
            return evaluateWatchlistFromCachedPairs(updated, cachedReleased, remainingProgress, nowMs)
        }

        val latestEp = updated.latestAvailableEpisode
        if (latestEp != null) {
            val latestSeason = updated.latestAvailableSeason ?: 1
            val watchedGeLatest = when {
                updated.lastWatchedSeason != null && updated.lastWatchedEpisode != null ->
                    compareEpisodeOrder(updated.lastWatchedSeason, updated.lastWatchedEpisode, latestSeason, latestEp) >= 0
                updated.lastWatchedSeason == null && updated.lastWatchedEpisode != null ->
                    compareEpisodeOrder(1, updated.lastWatchedEpisode, latestSeason, latestEp) >= 0
                else -> false
            }
            val hasNew = updated.latestEpisodeCount > updated.knownEpisodeCount && !watchedGeLatest
            return updated.copy(
                hasNewEpisode = hasNew,
                lastCheckedAt = maxOf(updated.lastCheckedAt, nowMs)
            )
        }

        return updated.copy(
            hasNewEpisode = false,
            unwatchedAheadCount = 0,
            lastCheckedAt = maxOf(updated.lastCheckedAt, nowMs)
        )
    }

    fun sortWatchlistWithPriority(items: List<WatchlistItem>): List<WatchlistItem> =
        items.sortedWith(
            compareByDescending<WatchlistItem> { it.hasNewEpisode }
                .thenByDescending { if (it.hasNewEpisode) maxOf(it.lastCheckedAt, it.addedAt) else it.addedAt }
        )

    private fun compareEpisodeOrder(s1: Int, e1: Int, s2: Int, e2: Int): Int =
        if (s1 != s2) s1.compareTo(s2) else e1.compareTo(e2)
}

/**
 * User-configurable subtitle rendering preferences.
 */
@Serializable
data class SubtitleAppearance(
    val fontSizeSp: Float = 20f,
    val textColorArgb: Long = 0xFFFFFFFFL,
    val backgroundColorArgb: Long = 0x80000000L,
    val edgeType: Int = 1,
    val bottomOffsetPct: Float = 8f
)

/**
 * Navigation payload required to launch the video player for a title or episode.
 */
@Serializable
data class PlayerLaunchArgs(
    val sourceId: String,
    val mediaId: String,
    val type: MediaType,
    val title: String,
    val posterUrl: String? = null,
    val seasonNumber: Int? = null,
    val episodeNumber: Int? = null,
    val resumePositionMs: Long = 0L
)

/**
 * Canonical cross-source media identity uniting multiple source entries for the same title.
 */
@Serializable
data class CanonicalMedia(
    val canonicalId: String,
    val type: MediaType,
    val title: String,
    val altTitles: List<String> = emptyList(),
    val posterUrl: String? = null,
    val year: Int? = null,
    val externalIds: ExternalIds? = null,
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L
)

/**
 * Links a specific `(sourceId, mediaId)` pair to a [CanonicalMedia] record.
 */
@Serializable
data class MediaSourceLink(
    val sourceId: String,
    val mediaId: String,
    val canonicalId: String,
    val type: MediaType,
    val title: String? = null,
    val linkedAt: Long = 0L
)

/**
 * Candidate match returned when switching sources for a title.
 */
@Serializable
data class SourceSwitchCandidate(
    val sourceId: String,
    val sourceName: String,
    val mediaId: String,
    val title: String,
    val type: MediaType,
    val posterUrl: String? = null,
    val year: Int? = null,
    val rating: Double? = null,
    val matchScore: Double = 0.0,
    val isExactMatch: Boolean = false,
    val matchedBy: String? = null
)

/**
 * Outcome of atomically switching a title's active source while preserving watch progress.
 */
@Serializable
data class SourceSwitchResult(
    val canonicalId: String,
    val oldSourceId: String,
    val oldMediaId: String,
    val newSourceId: String,
    val newMediaId: String,
    val preservedEpisodeCount: Int = 0,
    val watchlistUpdated: Boolean = false
)

/**
 * Anime broadcast season enum.
 */
@Serializable
enum class AnimeSeason {
    WINTER,
    SPRING,
    SUMMER,
    FALL
}

/**
 * Seasonal or weekly airing schedule entry for an anime.
 */
@Serializable
data class AnimeScheduleItem(
    val id: String,
    val title: String,
    val altTitles: List<String> = emptyList(),
    val posterUrl: String? = null,
    val synopsis: String? = null,
    val genres: List<String> = emptyList(),
    val studios: List<String> = emptyList(),
    val rating: Double? = null,
    val totalEpisodes: Int? = null,
    val nextEpisode: Int? = null,
    val nextAiringAt: Long? = null,
    val dayOfWeek: Int? = null, // 1 = Monday .. 7 = Sunday
    val season: AnimeSeason? = null,
    val year: Int? = null,
    val status: String? = null,
    val externalIds: ExternalIds? = null,
    val inWatchlist: Boolean = false,
    val linkedSourceId: String? = null,
    val linkedMediaId: String? = null
)

/**
 * Wrapper returned by seasonal or weekly anime schedule queries.
 */
@Serializable
data class AnimeScheduleResponse(
    val items: List<AnimeScheduleItem> = emptyList(),
    val provider: String = "anilist",
    val season: AnimeSeason? = null,
    val year: Int? = null,
    val fetchedAt: Long = 0L,
    val fromCache: Boolean = false
)

/**
 * Result of adding a schedule anime to the user's watchlist (linked or pending).
 */
@Serializable
data class AddScheduleAnimeResult(
    val added: Boolean,
    val watchlistItem: WatchlistItem? = null,
    val linkedSourceId: String? = null,
    val linkedMediaId: String? = null,
    val isPending: Boolean = false,
    val candidates: List<SourceSwitchCandidate> = emptyList(),
    val status: String = when {
        !added -> STATUS_NEEDS_SELECTION
        isPending -> STATUS_SAVED_PENDING
        else -> STATUS_MATCHED
    }
) {
    companion object {
        const val STATUS_MATCHED = "MATCHED"
        const val STATUS_NEEDS_SELECTION = "NEEDS_SELECTION"
        const val STATUS_SAVED_PENDING = "SAVED_PENDING"
    }
}
