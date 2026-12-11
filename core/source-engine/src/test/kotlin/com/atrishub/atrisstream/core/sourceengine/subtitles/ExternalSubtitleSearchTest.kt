package com.atrishub.atrisstream.core.sourceengine.subtitles

import com.atrishub.atrisstream.core.model.SubtitleFormat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ExternalSubtitleSearchTest {

    @Test
    fun `normalizeImdbId validates tt prefix and digits`() {
        assertEquals("tt1234567", ExternalSubtitleSearch.normalizeImdbId(" tt1234567 "))
        assertNull(ExternalSubtitleSearch.normalizeImdbId("1234567"))
        assertNull(ExternalSubtitleSearch.normalizeImdbId("ttabc"))
    }

    @Test
    fun `parseAniZipImdbId and parseCinemetaImdbId extract expected imdb ids`() {
        val aniZipJson = """{"mappings":{"anilist_id":154587,"imdb_id":"tt29285420"}}"""
        assertEquals("tt29285420", ExternalSubtitleSearch.parseAniZipImdbId(aniZipJson))

        val cinemetaJson = """
            {
              "metas": [
                {"id": "tt0000001", "name": "Other Title"},
                {"id": "tt0944947", "name": "Game of Thrones"}
              ]
            }
        """.trimIndent()
        assertEquals("tt0944947", ExternalSubtitleSearch.parseCinemetaImdbId(cinemetaJson, "game of thrones"))
    }

    @Test
    fun `parseOpenSubtitles and parseVidy filter by language and detect formats`() {
        val openSubRaw = """
            {
              "subtitles": [
                {"url": "https://subs.example/tr.srt", "lang": "tur", "SubFileName": "Episode.1.WEB.srt"},
                {"url": "https://subs.example/en.vtt", "lang": "eng", "SubFileName": "Episode.1.EN.vtt"}
              ]
            }
        """.trimIndent()
        val trOnly = ExternalSubtitleSearch.parseOpenSubtitles(openSubRaw, "tr")
        assertEquals(1, trOnly.size)
        assertEquals("tr", trOnly.first().language)
        assertEquals(SubtitleFormat.SRT, trOnly.first().format)

        val allLangs = ExternalSubtitleSearch.parseOpenSubtitles(openSubRaw, "all")
        assertEquals(2, allLangs.size)

        val vidyRaw = """
            [
              {"url": "https://vidy.example/sub.ass", "language": "Türkçe", "format": "ass", "release": "Fansub"}
            ]
        """.trimIndent()
        val vidyTr = ExternalSubtitleSearch.parseVidy(vidyRaw, "tr")
        assertEquals(1, vidyTr.size)
        assertEquals(SubtitleFormat.ASS, vidyTr.first().format)
    }
}
