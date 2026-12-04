package com.atrishub.atrisstream.core.database

import com.atrishub.atrisstream.core.database.mapper.toEntity
import com.atrishub.atrisstream.core.database.mapper.toModel
import com.atrishub.atrisstream.core.model.Episode
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.WatchProgress
import com.atrishub.atrisstream.core.model.WatchProgressPolicy
import com.atrishub.atrisstream.core.model.WatchlistItem
import com.atrishub.atrisstream.core.model.WatchlistTrackingPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WatchlistTrackingPolicyTest {

    private fun baseItem(knownEpisodeCount: Int = 0) = WatchlistItem(
        mediaId = "frieren",
        sourceId = "builtin_reanime",
        type = MediaType.ANIME,
        title = "Frieren",
        addedAt = 1_000L,
        knownEpisodeCount = knownEpisodeCount
    )

    private fun ep(num: Int, released: Boolean = true, season: Int = 1) = Episode(
        id = "s$season-ep-$num",
        seasonNumber = season,
        episodeNumber = num,
        title = "Episode $num",
        isReleased = released
    )

    @Test
    fun `initializes knownEpisodeCount without false alarm when zero`() {
        val episodes = listOf(ep(1), ep(2), ep(3), ep(4, released = false))
        val updated = WatchlistTrackingPolicy.evaluateWatchlistUpdate(
            item = baseItem(knownEpisodeCount = 0),
            releasedEpisodes = episodes,
            progressList = emptyList(),
            nowMs = 5_000L
        )
        assertEquals(3, updated.knownEpisodeCount)
        assertEquals(3, updated.latestEpisodeCount)
        assertNull(updated.latestAvailableSeason)
        assertNull(updated.latestAvailableEpisode)
        assertEquals(0, updated.unwatchedAheadCount)
        assertFalse(updated.hasNewEpisode)
        assertEquals(5_000L, updated.lastCheckedAt)
    }

    @Test
    fun `flags hasNewEpisode when released count exceeds knownEpisodeCount`() {
        val initial = baseItem(knownEpisodeCount = 3).copy(
            lastWatchedSeason = 1,
            lastWatchedEpisode = 3
        )
        val episodes = listOf(ep(1), ep(2), ep(3), ep(4), ep(5, released = false))
        val progress = listOf(
            WatchProgress(
                mediaId = "frieren",
                sourceId = "builtin_reanime",
                type = MediaType.ANIME,
                title = "Frieren",
                seasonNumber = 1,
                episodeNumber = 3,
                isCompleted = true
            )
        )
        val updated = WatchlistTrackingPolicy.evaluateWatchlistUpdate(
            item = initial,
            releasedEpisodes = episodes,
            progressList = progress,
            nowMs = 10_000L
        )
        assertTrue(updated.hasNewEpisode)
        assertEquals(1, updated.latestAvailableSeason)
        assertEquals(4, updated.latestAvailableEpisode)
        assertEquals(4, updated.latestEpisodeCount)
        assertEquals(4, updated.knownEpisodeCount)
        assertEquals(1, updated.unwatchedAheadCount)
    }

    @Test
    fun `onEpisodeMarkedCompleted advances progress and clears hasNewEpisode`() {
        val flagged = baseItem(knownEpisodeCount = 3).copy(
            lastWatchedSeason = 1,
            lastWatchedEpisode = 3,
            latestAvailableSeason = 1,
            latestAvailableEpisode = 4,
            latestEpisodeCount = 4,
            hasNewEpisode = true
        )
        val updated = WatchlistTrackingPolicy.onEpisodeMarkedCompleted(
            item = flagged,
            season = 1,
            episode = 4,
            releasedCount = 4,
            nowMs = 12_000L
        )
        assertFalse(updated.hasNewEpisode)
        assertEquals(1, updated.lastWatchedSeason)
        assertEquals(4, updated.lastWatchedEpisode)
        assertEquals(4, updated.knownEpisodeCount)
    }

    @Test
    fun `sortWatchlistWithPriority places hasNewEpisode items first`() {
        val normalNewer = baseItem().copy(mediaId = "a", addedAt = 5_000L, hasNewEpisode = false)
        val flaggedOlder = baseItem().copy(mediaId = "b", addedAt = 1_000L, hasNewEpisode = true, lastCheckedAt = 2_000L)
        val normalOlder = baseItem().copy(mediaId = "c", addedAt = 2_000L, hasNewEpisode = false)

        val sorted = WatchlistTrackingPolicy.sortWatchlistWithPriority(
            listOf(normalOlder, normalNewer, flaggedOlder)
        )
        assertEquals(listOf("b", "a", "c"), sorted.map { it.mediaId })
    }

    @Test
    fun `watchlist entity round-trips all tracking columns`() {
        val item = WatchlistItem(
            mediaId = "solo-leveling",
            sourceId = "builtin_animex",
            type = MediaType.ANIME,
            title = "Solo Leveling",
            addedAt = 100L,
            lastWatchedSeason = 1,
            lastWatchedEpisode = 10,
            knownEpisodeCount = 10,
            latestAvailableSeason = 1,
            latestAvailableEpisode = 12,
            latestEpisodeCount = 12,
            hasNewEpisode = true,
            lastCheckedAt = 999L
        )
        assertEquals(item, item.toEntity().toModel())
    }

    @Test
    fun `onEpisodeUnmarked recalculates lastWatched from remaining progress and restores hasNewEpisode`() {
        val flaggedThenCompleted = baseItem(knownEpisodeCount = 3).copy(
            lastWatchedSeason = 1,
            lastWatchedEpisode = 4,
            latestAvailableSeason = 1,
            latestAvailableEpisode = 4,
            latestEpisodeCount = 4,
            hasNewEpisode = false
        )
        val remainingWithEp3 = listOf(
            WatchProgress(
                mediaId = "frieren",
                sourceId = "builtin_reanime",
                type = MediaType.ANIME,
                title = "Frieren",
                seasonNumber = 1,
                episodeNumber = 3,
                isCompleted = true
            )
        )
        val unmarked = WatchlistTrackingPolicy.onEpisodeUnmarked(
            item = flaggedThenCompleted,
            remainingProgress = remainingWithEp3,
            nowMs = 15_000L
        )
        assertEquals(1, unmarked.lastWatchedSeason)
        assertEquals(3, unmarked.lastWatchedEpisode)
        assertTrue(unmarked.hasNewEpisode)

        val unmarkedAll = WatchlistTrackingPolicy.onEpisodeUnmarked(
            item = unmarked,
            remainingProgress = emptyList(),
            nowMs = 16_000L
        )
        assertEquals(null, unmarkedAll.lastWatchedSeason)
        assertEquals(null, unmarkedAll.lastWatchedEpisode)
        assertTrue(unmarkedAll.hasNewEpisode)
    }

    @Test
    fun `evaluateWatchlistUpdate clears stale lastWatched when progressList has no completed episodes`() {
        val stale = baseItem(knownEpisodeCount = 3).copy(
            lastWatchedSeason = 1,
            lastWatchedEpisode = 3
        )
        val uncompleted = listOf(
            WatchProgress(
                mediaId = "frieren",
                sourceId = "builtin_reanime",
                type = MediaType.ANIME,
                title = "Frieren",
                seasonNumber = 1,
                episodeNumber = 1,
                positionMs = 30_000L,
                isCompleted = false
            )
        )
        val evaluated = WatchlistTrackingPolicy.evaluateWatchlistUpdate(
            item = stale,
            releasedEpisodes = listOf(ep(1), ep(2), ep(3)),
            progressList = uncompleted,
            nowMs = 20_000L
        )
        assertNull(evaluated.lastWatchedSeason)
        assertNull(evaluated.lastWatchedEpisode)
    }

    @Test
    fun `percy jackson skipped seasons tracks 2 unwatched ahead and advances step by step`() {
        val tvItem = WatchlistItem(
            mediaId = "percy-jackson",
            sourceId = "builtin_movy_sx",
            type = MediaType.TV,
            title = "Percy Jackson",
            addedAt = 1_000L
        )
        val releasedS3 = listOf(
            ep(1, season = 3),
            ep(2, season = 3),
            ep(3, season = 3),
            ep(4, season = 3),
            ep(5, season = 3),
            ep(6, season = 3)
        )
        val cachedPairs = WatchlistTrackingPolicy.normalizeReleasedEpisodes(releasedS3)
        val progress = mutableListOf(
            WatchProgress(
                mediaId = "percy-jackson",
                sourceId = "builtin_movy_sx",
                type = MediaType.TV,
                title = "Percy Jackson",
                seasonNumber = 3,
                episodeNumber = 4,
                isCompleted = true
            )
        )

        val evaluated = WatchlistTrackingPolicy.evaluateWatchlistUpdate(
            item = tvItem,
            releasedEpisodes = releasedS3,
            progressList = progress,
            nowMs = 10_000L
        )
        assertTrue(evaluated.hasNewEpisode)
        assertEquals(3, evaluated.lastWatchedSeason)
        assertEquals(4, evaluated.lastWatchedEpisode)
        assertEquals(3, evaluated.latestAvailableSeason)
        assertEquals(5, evaluated.latestAvailableEpisode)
        assertEquals(2, evaluated.unwatchedAheadCount)

        // Complete S3 E5 -> next is S3 E6, ahead = 1
        progress += WatchProgress(
            mediaId = "percy-jackson",
            sourceId = "builtin_movy_sx",
            type = MediaType.TV,
            title = "Percy Jackson",
            seasonNumber = 3,
            episodeNumber = 5,
            isCompleted = true
        )
        val afterE5 = WatchlistTrackingPolicy.onEpisodeMarkedCompletedWithEpisodes(
            item = evaluated,
            season = 3,
            episode = 5,
            releasedCount = cachedPairs.size,
            cachedReleased = cachedPairs,
            progressList = progress,
            nowMs = 11_000L
        )
        assertTrue(afterE5.hasNewEpisode)
        assertEquals(3, afterE5.latestAvailableSeason)
        assertEquals(6, afterE5.latestAvailableEpisode)
        assertEquals(1, afterE5.unwatchedAheadCount)

        // Complete S3 E6 -> caught up
        progress += WatchProgress(
            mediaId = "percy-jackson",
            sourceId = "builtin_movy_sx",
            type = MediaType.TV,
            title = "Percy Jackson",
            seasonNumber = 3,
            episodeNumber = 6,
            isCompleted = true
        )
        val afterE6 = WatchlistTrackingPolicy.onEpisodeMarkedCompletedWithEpisodes(
            item = afterE5,
            season = 3,
            episode = 6,
            releasedCount = cachedPairs.size,
            cachedReleased = cachedPairs,
            progressList = progress,
            nowMs = 12_000L
        )
        assertFalse(afterE6.hasNewEpisode)
        assertEquals(0, afterE6.unwatchedAheadCount)
        assertEquals(3, afterE6.lastWatchedSeason)
        assertEquals(6, afterE6.lastWatchedEpisode)
    }

    @Test
    fun `unmarking S3 E4 restores S3 E4 as next episode`() {
        val tvItem = WatchlistItem(
            mediaId = "percy-jackson",
            sourceId = "builtin_movy_sx",
            type = MediaType.TV,
            title = "Percy Jackson",
            addedAt = 1_000L,
            lastWatchedSeason = 3,
            lastWatchedEpisode = 4,
            hasNewEpisode = false
        )
        val cachedPairs = listOf(3 to 1, 3 to 2, 3 to 3, 3 to 4)
        val remainingProgress = listOf(
            WatchProgress(
                mediaId = "percy-jackson",
                sourceId = "builtin_movy_sx",
                type = MediaType.TV,
                title = "Percy Jackson",
                seasonNumber = 3,
                episodeNumber = 3,
                isCompleted = true
            )
        )
        val unmarked = WatchlistTrackingPolicy.onEpisodeUnmarkedWithEpisodes(
            item = tvItem,
            remainingProgress = remainingProgress,
            cachedReleased = cachedPairs,
            nowMs = 15_000L
        )
        assertTrue(unmarked.hasNewEpisode)
        assertEquals(3, unmarked.lastWatchedSeason)
        assertEquals(3, unmarked.lastWatchedEpisode)
        assertEquals(3, unmarked.latestAvailableSeason)
        assertEquals(4, unmarked.latestAvailableEpisode)
        assertEquals(1, unmarked.unwatchedAheadCount)
    }

    @Test
    fun `season rollover S3 E8 to S4 E1`() {
        val tvItem = WatchlistItem(
            mediaId = "rollover-show",
            sourceId = "builtin_movy_sx",
            type = MediaType.TV,
            title = "Rollover Show",
            addedAt = 1_000L
        )
        val episodes = listOf(
            ep(8, season = 3),
            ep(1, season = 4)
        )
        val progress = listOf(
            WatchProgress(
                mediaId = "rollover-show",
                sourceId = "builtin_movy_sx",
                type = MediaType.TV,
                title = "Rollover Show",
                seasonNumber = 3,
                episodeNumber = 8,
                isCompleted = true
            )
        )
        val updated = WatchlistTrackingPolicy.evaluateWatchlistUpdate(
            item = tvItem,
            releasedEpisodes = episodes,
            progressList = progress,
            nowMs = 20_000L
        )
        assertTrue(updated.hasNewEpisode)
        assertEquals(4, updated.latestAvailableSeason)
        assertEquals(1, updated.latestAvailableEpisode)
        assertEquals(1, updated.unwatchedAheadCount)
    }

    @Test
    fun `invincible unstarted show does not false alarm and upcoming premiere flags S1 E1`() {
        val invincible = WatchlistItem(
            mediaId = "invincible",
            sourceId = "builtin_movy_sx",
            type = MediaType.TV,
            title = "INVINCIBLE",
            addedAt = 1_000L,
            knownEpisodeCount = 0,
            lastCheckedAt = 0L
        )
        val s1 = (1..8).map { ep(it, season = 1) }
        val firstCheck = WatchlistTrackingPolicy.evaluateWatchlistUpdate(
            item = invincible,
            releasedEpisodes = s1,
            progressList = emptyList(),
            nowMs = 5_000L
        )
        assertFalse(firstCheck.hasNewEpisode)
        assertNull(firstCheck.latestAvailableSeason)
        assertNull(firstCheck.latestAvailableEpisode)
        assertEquals(0, firstCheck.unwatchedAheadCount)
        assertEquals(8, firstCheck.knownEpisodeCount)

        // Upcoming show: checked once with 0 released, then premiere airs
        val upcomingChecked = WatchlistTrackingPolicy.evaluateWatchlistUpdate(
            item = invincible,
            releasedEpisodes = emptyList(),
            progressList = emptyList(),
            nowMs = 6_000L
        )
        assertFalse(upcomingChecked.hasNewEpisode)
        assertEquals(0, upcomingChecked.knownEpisodeCount)
        assertEquals(6_000L, upcomingChecked.lastCheckedAt)

        val premiereAired = WatchlistTrackingPolicy.evaluateWatchlistUpdate(
            item = upcomingChecked,
            releasedEpisodes = listOf(ep(1, season = 1)),
            progressList = emptyList(),
            nowMs = 7_000L
        )
        assertTrue(premiereAired.hasNewEpisode)
        assertEquals(1, premiereAired.latestAvailableSeason)
        assertEquals(1, premiereAired.latestAvailableEpisode)
        assertEquals(1, premiereAired.unwatchedAheadCount)
    }

    @Test
    fun `season 0 specials are excluded from released normalization and progress resolution`() {
        val episodes = listOf(
            ep(1, season = 0),
            ep(1, season = 1),
            ep(2, season = 1)
        )
        val normalized = WatchlistTrackingPolicy.normalizeReleasedEpisodes(episodes)
        assertEquals(listOf(1 to 1, 1 to 2), normalized)

        val progress = listOf(
            WatchProgress(
                mediaId = "show",
                sourceId = "builtin_movy_sx",
                type = MediaType.TV,
                title = "Show",
                seasonNumber = 0,
                episodeNumber = 1,
                updatedAt = 9_000L,
                isCompleted = true
            ),
            WatchProgress(
                mediaId = "show",
                sourceId = "builtin_movy_sx",
                type = MediaType.TV,
                title = "Show",
                seasonNumber = 1,
                episodeNumber = 1,
                updatedAt = 5_000L,
                isCompleted = true
            )
        )
        assertEquals(1 to 1, WatchlistTrackingPolicy.highestCompletedEpisode(progress))
        val resolved = WatchProgressPolicy.resolveResumeOrHighestCompleted(progress)
        assertEquals(1, resolved?.seasonNumber)
        assertEquals(1, resolved?.episodeNumber)
    }
}
