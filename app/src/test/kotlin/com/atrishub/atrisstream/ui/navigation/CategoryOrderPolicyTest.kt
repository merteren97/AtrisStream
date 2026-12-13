package com.atrishub.atrisstream.ui.navigation

import com.atrishub.atrisstream.core.model.InstalledSource
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.SourceDriverType
import org.junit.Assert.assertEquals
import org.junit.Test

class CategoryOrderPolicyTest {

    private fun source(
        id: String,
        types: List<MediaType>,
        addedAt: Long
    ): InstalledSource = InstalledSource(
        id = id,
        name = id,
        version = "1.0.0",
        baseUrl = "https://example.com",
        driverType = SourceDriverType.JS_PLUGIN,
        enabled = true,
        isBuiltIn = false,
        supportedTypes = types,
        languages = listOf("en"),
        addedAt = addedAt
    )

    @Test
    fun `unset custom order defaults to movie tv anime regardless of source install order`() {
        val sources = listOf(
            source("movy", listOf(MediaType.MOVIE, MediaType.TV), addedAt = 200L),
            source("reanime", listOf(MediaType.ANIME), addedAt = 100L)
        )
        assertEquals(
            listOf("MOVIE", "TV", "ANIME"),
            CategoryOrderPolicy.resolveOrder(sources, null)
        )
    }

    @Test
    fun `custom order overrides install order and fills missing defaults`() {
        val sources = listOf(
            source("reanime", listOf(MediaType.ANIME), addedAt = 100L),
            source("movy", listOf(MediaType.MOVIE, MediaType.TV), addedAt = 200L)
        )
        assertEquals(
            listOf("TV", "MOVIE", "ANIME"),
            CategoryOrderPolicy.resolveOrder(sources, listOf("TV", "MOVIE"))
        )
    }

    @Test
    fun `empty sources and empty custom order falls back to default order`() {
        assertEquals(
            listOf("MOVIE", "TV", "ANIME"),
            CategoryOrderPolicy.resolveOrder(emptyList(), emptyList())
        )
    }
}
