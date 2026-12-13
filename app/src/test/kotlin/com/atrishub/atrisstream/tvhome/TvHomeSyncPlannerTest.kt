package com.atrishub.atrisstream.tvhome

import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.WatchProgress
import com.atrishub.atrisstream.core.model.WatchlistItem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class TvHomeSyncPlannerTest {

    @Test
    fun deepLinkRoundTripsPlayAndDetailsTargets() {
        val playTarget = TvDeepLinkTarget(
            sourceId = "movy",
            mediaId = "movie/1515392",
            type = MediaType.MOVIE,
            action = TvDeepLinkAction.PLAY,
            title = "Hayatımın En Kötü Günü",
            posterUrl = "https://img.example.com/p.jpg?w=500&h=281",
            seasonNumber = 1,
            episodeNumber = 4,
            resumePositionMs = 425_000L
        )
        val uri = TvDeepLink.buildUri(playTarget)
        val parsed = TvDeepLink.parseUri(uri)

        assertNotNull(parsed)
        assertEquals(playTarget, parsed)

        assertNull(TvDeepLink.parseUri("https://example.com/open?sourceId=a&mediaId=b"))
        assertNull(TvDeepLink.parseUri("atrisstream://open?sourceId=a"))
    }

    @Test
    fun watchNextPrioritizesContinueWatchingThenNewEpisodesThenWatchlistAndDeduplicates() {
        val continueList = listOf(
            // Below MIN_RESUME_POSITION_MS -> ignored
            WatchProgress(
                mediaId = "too_short",
                sourceId = "movy",
                type = MediaType.MOVIE,
                title = "Too Short",
                positionMs = 2_000L,
                durationMs = 600_000L,
                updatedAt = 9_000L
            ),
            // Completed -> ignored
            WatchProgress(
                mediaId = "done",
                sourceId = "movy",
                type = MediaType.MOVIE,
                title = "Done",
                positionMs = 590_000L,
                durationMs = 600_000L,
                updatedAt = 8_000L,
                isCompleted = true
            ),
            // Active Continue Watching (shares canonicalId with watchlist item)
            WatchProgress(
                mediaId = "ep1",
                sourceId = "animex",
                type = MediaType.ANIME,
                title = "Black Clover",
                seasonNumber = 1,
                episodeNumber = 3,
                positionMs = 300_000L,
                durationMs = 1_440_000L,
                updatedAt = 5_000L,
                canonicalId = "anilist:97940"
            )
        )

        val watchlist = listOf(
            // Same canonicalId as active Continue Watching -> deduplicated
            WatchlistItem(
                mediaId = "bc_other",
                sourceId = "reanime",
                type = MediaType.ANIME,
                title = "Black Clover",
                addedAt = 4_000L,
                hasNewEpisode = true,
                latestAvailableSeason = 1,
                latestAvailableEpisode = 10,
                canonicalId = "anilist:97940"
            ),
            // New episode watchlist item -> priority 2
            WatchlistItem(
                mediaId = "overgeared",
                sourceId = "animex",
                type = MediaType.ANIME,
                title = "Overgeared",
                addedAt = 1_000L,
                lastCheckedAt = 6_000L,
                hasNewEpisode = true,
                latestAvailableSeason = 1,
                latestAvailableEpisode = 9
            ),
            // Regular watchlist item -> priority 3
            WatchlistItem(
                mediaId = "hobbit",
                sourceId = "movy",
                type = MediaType.MOVIE,
                title = "The Hobbit",
                addedAt = 3_000L
            )
        )

        val entries = TvHomeSyncPlanner.buildWatchNextEntries(
            continueWatching = continueList,
            watchlist = watchlist,
            includeWatchlist = true
        )

        assertEquals(3, entries.size)
        assertEquals("Black Clover", entries[0].title)
        assertEquals(TvHomeSyncPlanner.WATCH_NEXT_TYPE_CONTINUE, entries[0].watchNextType)
        assertEquals(300_000L, entries[0].lastPlaybackPositionMs)
        assertEquals(1_440_000L, entries[0].durationMs)
        assertEquals(TvDeepLinkAction.PLAY, TvDeepLink.parseUri(entries[0].deepLinkUri)?.action)

        assertEquals("Overgeared", entries[1].title)
        assertEquals(TvHomeSyncPlanner.WATCH_NEXT_TYPE_NEW, entries[1].watchNextType)
        assertEquals("S1 E9", entries[1].episodeTitle)
        assertEquals(TvDeepLinkAction.DETAILS, TvDeepLink.parseUri(entries[1].deepLinkUri)?.action)

        assertEquals("The Hobbit", entries[2].title)
        assertEquals(TvHomeSyncPlanner.WATCH_NEXT_TYPE_WATCHLIST, entries[2].watchNextType)
    }

    @Test
    fun watchNextExcludesWatchlistWhenDisabled() {
        val entries = TvHomeSyncPlanner.buildWatchNextEntries(
            continueWatching = emptyList(),
            watchlist = listOf(
                WatchlistItem(
                    mediaId = "hobbit",
                    sourceId = "movy",
                    type = MediaType.MOVIE,
                    title = "The Hobbit",
                    addedAt = 3_000L
                )
            ),
            includeWatchlist = false
        )
        assertEquals(0, entries.size)
    }

    @Test
    fun channelEntriesOrderNewEpisodesFirstWithDescendingWeights() {
        val entries = TvHomeSyncPlanner.buildWatchlistChannelEntries(
            listOf(
                WatchlistItem(mediaId = "a", sourceId = "movy", type = MediaType.MOVIE, title = "Old Movie", addedAt = 100L),
                WatchlistItem(mediaId = "b", sourceId = "animex", type = MediaType.ANIME, title = "New Ep Anime", addedAt = 50L, hasNewEpisode = true, latestAvailableEpisode = 12),
                WatchlistItem(mediaId = "c", sourceId = "movy", type = MediaType.MOVIE, title = "Newer Movie", addedAt = 200L)
            )
        )
        assertEquals(listOf("New Ep Anime", "Newer Movie", "Old Movie"), entries.map { it.title })
        assertEquals(listOf(3, 2, 1), entries.map { it.weight })
        assertEquals("E12", entries[0].description)
    }
}
