package com.atrishub.atrisstream.core.sourceengine

import com.atrishub.atrisstream.core.network.AtrisNetworkClient
import com.atrishub.atrisstream.core.sourceengine.animex.AnimeXProvider
import com.atrishub.atrisstream.core.sourceengine.movy.MovyProvider
import com.atrishub.atrisstream.core.sourceengine.reanime.ReAnimeProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AnimeProvidersAndMovyTest {

    private val client = AtrisNetworkClient()

    @Test
    fun `ReAnimeProvider parses live snake_case home, details, servers, and playable flags`() {
        val provider = ReAnimeProvider(client)
        val homeJson = """
            {
              "latest_aired": [{
                "anime_id": "dandadan",
                "title": {"english": "Dan Da Dan", "user_preferred": "Dandadan"},
                "cover_image": {"extra_large": "https://cdn.example.com/dandadan.jpg"},
                "season_year": 2024,
                "average_score": 87
              }],
              "trending": [{
                "anime_id": "frieren",
                "title": "Frieren",
                "cover_image": "https://cdn.example.com/frieren.jpg",
                "mal_score": 9.1
              }]
            }
        """.trimIndent()
        val sections = provider.parseHomeResponse(homeJson)
        assertEquals(2, sections.size)
        assertEquals("Latest Aired", sections[0].title)
        assertEquals("dandadan", sections[0].items[0].id)
        assertEquals("https://cdn.example.com/dandadan.jpg", sections[0].items[0].posterUrl)
        assertEquals(2024, sections[0].items[0].year)
        assertEquals(8.7, sections[0].items[0].rating ?: 0.0, 0.01)

        val watchDataJson = """
            {
              "type": "data",
              "nodes": [{
                "type": "data",
                "data": [
                  {"episodes": 1},
                  [2, 3],
                  {"id": 4, "number": 5, "title": 6, "playable": 7},
                  {"id": 8, "number": 9, "title": 10, "playable": 11},
                  "ep1", 1, "First Episode", true,
                  "ep2", 2, "Upcoming Episode", false
                ]
              }]
            }
        """.trimIndent()
        val episodes = provider.parseEpisodesFromWatchData(watchDataJson)
        assertEquals(2, episodes.size)
        assertTrue(episodes[0].isReleased)
        assertFalse(episodes[1].isReleased)

        val flixServersJson = """
            {
              "success": true,
              "servers": [
                {"serverName": "HD-1", "dataLink": "https://flixcloud.cc/e/abc?v=1", "dataType": "sub"},
                {"serverName": "HD-2", "dataLink": "https://flixcloud.cc/e/def?v=1", "dataType": "dub"}
              ]
            }
        """.trimIndent()
        val servers = provider.extractFlixServers(flixServersJson)
        assertEquals(2, servers.size)
        assertEquals("HD-1", servers[0].serverName)
        assertEquals("sub", servers[0].dataType)
        assertEquals("https://flixcloud.cc/e/abc?v=1", servers[0].dataLink)
    }

    @Test
    fun `AnimeXProvider parses live sectionsData, animeInfo, watchSlug, and NDJSON watch player_url`() {
        val provider = AnimeXProvider(client)
        val homeData = """
            {
              "type": "data",
              "nodes": [{
                "type": "data",
                "data": [
                  {"sectionsData": 1},
                  {"trendingAnime": 2},
                  [3],
                  {"anilistId": 4, "slug": 5, "title": 6, "coverImage": 7},
                  185660,
                  "solo-leveling-arise",
                  {"english": 8},
                  {"large": 9},
                  "Solo Leveling Season 2",
                  "https://cdn.example.com/sl2.jpg"
                ]
              }]
            }
        """.trimIndent()
        val homeSections = provider.parseHomeData(homeData)
        assertEquals(1, homeSections.size)
        assertEquals("Trending", homeSections[0].title)
        assertEquals("185660", homeSections[0].items[0].id)
        assertEquals("https://cdn.example.com/sl2.jpg", homeSections[0].items[0].posterUrl)

        val detailsData = """
            {
              "type": "data",
              "nodes": [{
                "type": "data",
                "data": [
                  {"animeInfo": 1, "anilistId": 6},
                  {"slug": 2, "title": 3, "totalEpisodes": 5, "nextAiringEpisode": 4},
                  "solo-leveling",
                  "Solo Leveling: Arise!",
                  {"episode": 5},
                  3,
                  185660
                ]
              }]
            }
        """.trimIndent()
        val details = provider.parseAnimeDetailsData("185660", detailsData)
        assertEquals("185660", details.id)
        val eps = details.seasons.first().episodes
        assertEquals(3, eps.size)
        assertTrue(eps[0].isReleased)
        assertTrue(eps[1].isReleased)
        assertFalse(eps[2].isReleased)

        assertEquals("solo-leveling-arise-185660", provider.computeWatchSlug("185660", detailsData))

        val ndjson = """
            {"type":"chunk","zen":{"data":[{"player_url":"https://flixcloud.cc/e/abc123?v=2"}]}}
        """.trimIndent()
        assertEquals("https://flixcloud.cc/e/abc123?v=2", provider.parseWatchNdjson(ndjson))
    }

    @Test
    fun `MovyProvider filters TMDB air_date against today`() {
        val movy = MovyProvider(client)
        assertTrue(movy.isTmdbAirDateReleased("2025-01-01", todayUtc = "2026-11-28"))
        assertTrue(movy.isTmdbAirDateReleased("2026-11-28", todayUtc = "2026-11-28"))
        assertFalse(movy.isTmdbAirDateReleased("2026-12-01", todayUtc = "2026-11-28"))
        assertTrue(movy.isTmdbAirDateReleased(null, todayUtc = "2026-11-28"))
    }
}
