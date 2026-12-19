package com.atrishub.atrisstream.feature.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayerLayoutAndAmbientTest {

    @Test
    fun `PlayerLayout fromKey parses valid keys case-insensitively and falls back to CENTER`() {
        assertEquals(PlayerLayout.CENTER, PlayerLayout.fromKey("center"))
        assertEquals(PlayerLayout.DOCK, PlayerLayout.fromKey("DOCK"))
        assertEquals(PlayerLayout.RAIL, PlayerLayout.fromKey("  rail "))
        assertEquals(PlayerLayout.CENTER, PlayerLayout.fromKey("unknown"))
        assertEquals(PlayerLayout.CENTER, PlayerLayout.fromKey(null))
        assertEquals(PlayerLayout.CENTER, PlayerLayout.fromKey(""))
    }

    @Test
    fun `computeAmbientBarGeometry detects pillarbox bars for 4by3 inside 16by9`() {
        val geom = computeAmbientBarGeometry(containerWidth = 1920f, containerHeight = 1080f, videoAspect = 4f / 3f)
        assertNotNull(geom)
        assertTrue(geom!!.isVertical)
        assertEquals(240, geom.barSizePx)
    }

    @Test
    fun `computeAmbientBarGeometry detects letterbox bars for 2_39 scope inside 16by9`() {
        val geom = computeAmbientBarGeometry(containerWidth = 1920f, containerHeight = 1080f, videoAspect = 2.39f)
        assertNotNull(geom)
        assertFalse(geom!!.isVertical)
        assertTrue(geom.barSizePx in 130..145)
    }

    @Test
    fun `computeAmbientBarGeometry returns null for exact fill or invalid inputs`() {
        assertNull(computeAmbientBarGeometry(1920f, 1080f, 16f / 9f))
        assertNull(computeAmbientBarGeometry(0f, 1080f, 1.5f))
        assertNull(computeAmbientBarGeometry(1920f, 1080f, 0f))
        assertNull(computeAmbientBarGeometry(1920f, 1080f, Float.NaN))
    }

    @Test
    fun `normalizeAudioLanguage maps common 3-letter and localized names`() {
        assertEquals("tr", PlayerMediaBuilder.normalizeAudioLanguage("tur"))
        assertEquals("tr", PlayerMediaBuilder.normalizeAudioLanguage("Turkish"))
        assertEquals("en", PlayerMediaBuilder.normalizeAudioLanguage("en-US"))
        assertEquals("ja", PlayerMediaBuilder.normalizeAudioLanguage("jpn"))
        assertEquals("", PlayerMediaBuilder.normalizeAudioLanguage(null))
    }

    @Test
    fun `selectPreferredAudioTrack handles original, dub, anime fallback, and lang codes`() {
        val tracks = listOf(
            PlayerAudioTrack(id = "a1", label = "Türkçe Dublaj", language = "tr", groupIndex = 0, trackIndex = 0),
            PlayerAudioTrack(id = "a2", label = "Japanese", language = "ja", groupIndex = 0, trackIndex = 1),
            PlayerAudioTrack(id = "a3", label = "English Original", language = "en", groupIndex = 0, trackIndex = 2, isOriginal = true)
        )

        assertNull(PlayerMediaBuilder.selectPreferredAudioTrack(tracks, "", isAnime = false))
        assertEquals("a1", PlayerMediaBuilder.selectPreferredAudioTrack(tracks, "dub", isAnime = false)?.id)
        assertEquals("a3", PlayerMediaBuilder.selectPreferredAudioTrack(tracks, "original", isAnime = false)?.id)
        assertEquals("a1", PlayerMediaBuilder.selectPreferredAudioTrack(tracks, "tr", isAnime = false)?.id)
        assertEquals("a2", PlayerMediaBuilder.selectPreferredAudioTrack(tracks, "jpn", isAnime = true)?.id)

        val animeNoFlag = listOf(
            PlayerAudioTrack(id = "b1", label = "English Dub", language = "en", groupIndex = 0, trackIndex = 0),
            PlayerAudioTrack(id = "b2", label = "Japanese", language = "ja", groupIndex = 0, trackIndex = 1)
        )
        assertEquals("b2", PlayerMediaBuilder.selectPreferredAudioTrack(animeNoFlag, "original", isAnime = true)?.id)
        assertNull(PlayerMediaBuilder.selectPreferredAudioTrack(animeNoFlag, "original", isAnime = false))
    }
}
