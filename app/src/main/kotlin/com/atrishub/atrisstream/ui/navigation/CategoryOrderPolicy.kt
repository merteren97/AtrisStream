package com.atrishub.atrisstream.ui.navigation

import com.atrishub.atrisstream.core.model.InstalledSource
import com.atrishub.atrisstream.core.model.MediaType

/**
 * Resolves the display order of top-level media categories (`MOVIE`, `TV`, `ANIME`)
 * from user preferences, defaulting to Movies -> Series -> Anime.
 */
object CategoryOrderPolicy {
    val DEFAULT_ORDER: List<String> = listOf(
        MediaType.MOVIE.name,
        MediaType.TV.name,
        MediaType.ANIME.name
    )

    private val VALID_CATEGORIES = DEFAULT_ORDER.toSet()

    @Suppress("UNUSED_PARAMETER")
    fun resolveOrder(
        enabledSources: List<InstalledSource>,
        customOrder: List<String>?
    ): List<String> {
        val result = mutableListOf<String>()
        if (!customOrder.isNullOrEmpty()) {
            for (item in customOrder) {
                if (item in VALID_CATEGORIES && item !in result) {
                    result += item
                }
            }
        }
        for (fallback in DEFAULT_ORDER) {
            if (fallback !in result) {
                result += fallback
            }
        }
        return result
    }
}
