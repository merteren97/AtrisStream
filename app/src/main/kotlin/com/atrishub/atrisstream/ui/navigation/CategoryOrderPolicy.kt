package com.atrishub.atrisstream.ui.navigation

import com.atrishub.atrisstream.core.model.InstalledSource
import com.atrishub.atrisstream.core.model.MediaType

/**
 * Resolves the display order of top-level media categories (`MOVIE`, `TV`, `ANIME`)
 * from user preferences or installed/enabled source installation order (`addedAt ASC`).
 */
object CategoryOrderPolicy {
    val DEFAULT_ORDER: List<String> = listOf(
        MediaType.MOVIE.name,
        MediaType.TV.name,
        MediaType.ANIME.name
    )

    private val VALID_CATEGORIES = DEFAULT_ORDER.toSet()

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
        } else {
            val sortedSources = enabledSources.sortedBy { it.addedAt }
            for (source in sortedSources) {
                for (type in source.supportedTypes) {
                    val key = type.name
                    if (key in VALID_CATEGORIES && key !in result) {
                        result += key
                    }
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
