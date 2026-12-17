package com.atrishub.atrisstream.core.sourceengine.schedule

import com.atrishub.atrisstream.core.model.AnimeScheduleItem
import com.atrishub.atrisstream.core.model.AnimeSeason
import com.atrishub.atrisstream.core.model.ExternalIds
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.WatchlistItem
import com.atrishub.atrisstream.core.network.AtrisNetworkClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AnimeScheduleServiceTest {

    private val service = AnimeScheduleService(AtrisNetworkClient())

    @Test
    fun `parseAniListWeeklyJson extracts cleaned synopsis and metadata`() {
        val json = """
            {
              "data": {
                "Page": {
                  "airingSchedules": [
                    {
                      "episode": 1125,
                      "airingAt": 1760000000,
                      "media": {
                        "id": 21,
                        "idMal": 21,
                        "isAdult": false,
                        "title": {
                          "romaji": "ONE PIECE",
                          "english": "ONE PIECE",
                          "native": "ONE PIECE"
                        },
                        "synonyms": ["OP"],
                        "coverImage": {
                          "extraLarge": "https://cdn.example.com/op.jpg"
                        },
                        "description": "Gol D. Roger was known as the Pirate King.<br><br>Monkey D. Luffy sets sail.",
                        "genres": ["Action", "Adventure"],
                        "averageScore": 88,
                        "episodes": null,
                        "status": "RELEASING",
                        "season": "FALL",
                        "seasonYear": 1999,
                        "studios": {
                          "nodes": [{"name": "Toei Animation"}]
                        }
                      }
                    }
                  ]
                }
              }
            }
        """.trimIndent()

        val items = service.parseAniListWeeklyJson(json)
        assertEquals(1, items.size)
        val item = items.first()
        assertEquals("ONE PIECE", item.title)
        assertTrue(item.synopsis!!.contains("Gol D. Roger"))
        assertFalse(item.synopsis!!.contains("<br>"))
        assertEquals(listOf("Action", "Adventure"), item.genres)
        assertEquals(listOf("Toei Animation"), item.studios)
        assertEquals(8.8, item.rating!!, 0.01)
        assertEquals(1125, item.nextEpisode)
        assertEquals(1760000000L * 1000L, item.nextAiringAt)
        assertEquals(21L, item.externalIds?.anilistId)
    }

    @Test
    fun `parseLiveChartSeasonalHtml extracts multi-paragraph synopsis and totalEpisodes`() {
        val html = """
            <article class="anime" data-anime-id="9001" data-romaji="Sousou no Frieren" data-english="Frieren: Beyond Journey's End">
              <h3 class="main-title"><a href="/anime/9001">Frieren: Beyond Journey's End</a></h3>
              <div class="poster-container"><img data-src="https://cdn.example.com/frieren.jpg" /></div>
              <ol class="anime-tags"><li><a>Adventure</a></li><li><a>Fantasy</a></li></ol>
              <ul class="anime-studios"><li><a>Madhouse</a></li></ul>
              <div class="anime-episodes">28 eps × 24m</div>
              <div class="anime-synopsis"><p>First paragraph.</p><p>Second paragraph.</p></div>
              <div class="anime-avg-user-rating">9.2</div>
              <div class="release-schedule-info">EP 12 <time data-timestamp="1760003600"></time></div>
              <a class="anilist-icon" href="https://anilist.co/anime/154587">AL</a>
              <a class="mal-icon" href="https://myanimelist.net/anime/52991">MAL</a>
            </article>
        """.trimIndent()

        val items = service.parseLiveChartSeasonalHtml(html, AnimeSeason.FALL, 2025)
        assertEquals(1, items.size)
        val item = items.first()
        assertEquals("First paragraph.\n\nSecond paragraph.", item.synopsis)
        assertEquals(28, item.totalEpisodes)
        assertEquals(12, item.nextEpisode)
        assertEquals(154587L, item.externalIds?.anilistId)
        assertEquals(52991L, item.externalIds?.malId)
        assertEquals(9001L, item.externalIds?.livechartId)
    }

    @Test
    fun `weekly LiveChart item merges missing synopsis and metadata without losing airing time`() {
        val weeklyHtml = """
            <div class="lc-timetable-day">
              <div class="lc-timetable-anime-block" data-timestamp="1760100000">
                <a class="lc-tt-anime-title" href="/anime/9001">Frieren: Beyond Journey's End</a>
                <span>EP 15</span>
                <img src="https://cdn.example.com/lc.jpg" />
              </div>
            </div>
        """.trimIndent()

        val weeklyItems = service.parseLiveChartWeeklyHtml(weeklyHtml)
        assertEquals(1, weeklyItems.size)
        val lcItem = weeklyItems.first()
        assertNull(lcItem.synopsis)

        val metadataPool = listOf(
            AnimeScheduleItem(
                id = "al_154587",
                title = "Frieren: Beyond Journey's End",
                synopsis = "After the party of heroes defeated the Demon King...",
                genres = listOf("Adventure", "Drama"),
                studios = listOf("Madhouse"),
                rating = 9.1,
                totalEpisodes = 28,
                season = AnimeSeason.FALL,
                year = 2023,
                externalIds = ExternalIds(anilistId = 154587L, malId = 52991L)
            )
        )

        val matched = service.findMetadataMatch(lcItem, metadataPool)
        assertNotNull(matched)
        val merged = service.mergeScheduleMetadata(lcItem, matched!!)
        assertEquals("lc_9001", merged.id)
        assertEquals(15, merged.nextEpisode)
        assertEquals(1760100000L * 1000L, merged.nextAiringAt)
        assertEquals("After the party of heroes defeated the Demon King...", merged.synopsis)
        assertEquals(listOf("Adventure", "Drama"), merged.genres)
        assertEquals(listOf("Madhouse"), merged.studios)
        assertEquals(154587L, merged.externalIds?.anilistId)
        assertEquals(9001L, merged.externalIds?.livechartId)
    }

    @Test
    fun `conservative matcher rejects wrong season part format and year`() {
        val season1Watchlist = WatchlistItem(
            mediaId = "oshi-no-ko",
            sourceId = "reanime",
            type = MediaType.ANIME,
            title = "Oshi no Ko",
            year = 2023
        )
        val season2Schedule = AnimeScheduleItem(
            id = "al_166531",
            title = "Oshi no Ko Season 2",
            altTitles = listOf("【Oshi no Ko】 2nd Season"),
            year = 2024,
            externalIds = ExternalIds(anilistId = 166531L)
        )
        assertFalse(ConservativeAnimeMatcher.matches(season1Watchlist, season2Schedule))

        val aotPart1 = WatchlistItem(
            mediaId = "aot-final",
            sourceId = "reanime",
            type = MediaType.ANIME,
            title = "Attack on Titan Final Season",
            year = 2020
        )
        val aotPart2 = AnimeScheduleItem(
            id = "al_131681",
            title = "Attack on Titan Final Season Part 2",
            year = 2022
        )
        assertFalse(ConservativeAnimeMatcher.matches(aotPart1, aotPart2))

        val movieCandScore = ConservativeAnimeMatcher.scoreCandidate(
            wlTitle = "Gintama",
            wlYear = 2006,
            wlExt = null,
            wlMediaId = "gintama",
            candTitles = listOf("Gintama: The Final"),
            candYear = 2021,
            candExt = ExternalIds(anilistId = 114129L),
            candFormat = "MOVIE"
        )
        assertNull(movieCandScore)
    }

    @Test
    fun `parseAniListWatchlistSearchJson resolves non-seasonal anime conservatively`() {
        val watchlistItem = WatchlistItem(
            mediaId = "detective-conan",
            sourceId = "reanime",
            type = MediaType.ANIME,
            title = "Detective Conan",
            year = 1996
        )
        val searchJson = """
            {
              "data": {
                "Page": {
                  "media": [
                    {
                      "id": 235,
                      "idMal": 235,
                      "isAdult": false,
                      "format": "TV",
                      "status": "RELEASING",
                      "seasonYear": 1996,
                      "title": {
                        "romaji": "Meitantei Conan",
                        "english": "Case Closed",
                        "native": "名探偵コナン"
                      },
                      "synonyms": ["Detective Conan"],
                      "nextAiringEpisode": {
                        "episode": 1150,
                        "airingAt": 1760200000
                      }
                    },
                    {
                      "id": 999999,
                      "idMal": 999999,
                      "isAdult": false,
                      "format": "MOVIE",
                      "status": "FINISHED",
                      "seasonYear": 2024,
                      "title": {
                        "romaji": "Meitantei Conan Movie",
                        "english": "Detective Conan Movie"
                      },
                      "synonyms": [],
                      "nextAiringEpisode": null
                    }
                  ]
                }
              }
            }
        """.trimIndent()

        val resolved = service.parseAniListWatchlistSearchJson(watchlistItem, searchJson)
        assertNotNull(resolved)
        assertEquals(1760200000L * 1000L, resolved?.nextAiringAt)
        assertEquals(1150, resolved?.nextAiringEpisode)
        assertEquals(235L, resolved?.externalIds?.anilistId)
        assertFalse(resolved!!.isConfirmedFinished)
    }
}
