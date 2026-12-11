package com.atrishub.atrisstream.core.model

import kotlinx.serialization.Serializable

/**
 * Dynamic accent themes shared with Desktop & Mobile (v0.2.10+).
 */
@Serializable
enum class AtrisAccentThemeId(val id: String) {
    CYAN("cyan"),
    CRIMSON("crimson"),
    VIOLET("violet"),
    CORAL("coral"),
    EMERALD("emerald"),
    GOLD("gold");

    companion object {
        fun fromId(raw: String?): AtrisAccentThemeId {
            val normalized = raw?.trim()?.lowercase().orEmpty()
            return entries.firstOrNull { it.id == normalized } ?: CYAN
        }
    }
}

data class AtrisAccentSpec(
    val themeId: AtrisAccentThemeId,
    val nameEn: String,
    val nameTr: String,
    val descEn: String,
    val descTr: String,
    val primaryArgb: Long,
    val secondaryArgb: Long,
    val frontGradStartArgb: Long,
    val frontGradMidArgb: Long,
    val frontGradEndArgb: Long,
    val echoColorArgb: Long,
    val tileTintArgb: Long
) {
    val id: String get() = themeId.id
}

object AtrisAccentThemes {
    val CYAN = AtrisAccentSpec(
        themeId = AtrisAccentThemeId.CYAN,
        nameEn = "Electric Cyan",
        nameTr = "Electric Cyan",
        descEn = "Sky Cyan -> Indigo • Signature",
        descTr = "Sky Cyan -> Indigo • Klasik",
        primaryArgb = 0xFF38BDF8L,
        secondaryArgb = 0xFF818CF8L,
        frontGradStartArgb = 0xFF7DD3FCL,
        frontGradMidArgb = 0xFF38BDF8L,
        frontGradEndArgb = 0xFF4F46E5L,
        echoColorArgb = 0xFF5865F2L,
        tileTintArgb = 0xFF161F33L
    )

    val CRIMSON = AtrisAccentSpec(
        themeId = AtrisAccentThemeId.CRIMSON,
        nameEn = "Crimson Pulse",
        nameTr = "Crimson Pulse",
        descEn = "Rose -> Cinema Red",
        descTr = "Rose -> Sinema Kırmızısı",
        primaryArgb = 0xFFF43F5EL,
        secondaryArgb = 0xFFFB7185L,
        frontGradStartArgb = 0xFFFDA4AFL,
        frontGradMidArgb = 0xFFF43F5EL,
        frontGradEndArgb = 0xFFBE123CL,
        echoColorArgb = 0xFFE11D48L,
        tileTintArgb = 0xFF26121AL
    )

    val VIOLET = AtrisAccentSpec(
        themeId = AtrisAccentThemeId.VIOLET,
        nameEn = "Violet Aurora",
        nameTr = "Violet Aurora",
        descEn = "Amethyst -> Magenta",
        descTr = "Ametist -> Magenta",
        primaryArgb = 0xFFA855F7L,
        secondaryArgb = 0xFFEC4899L,
        frontGradStartArgb = 0xFFE879F9L,
        frontGradMidArgb = 0xFFA855F7L,
        frontGradEndArgb = 0xFF6D28D9L,
        echoColorArgb = 0xFFEC4899L,
        tileTintArgb = 0xFF1F132CL
    )

    val CORAL = AtrisAccentSpec(
        themeId = AtrisAccentThemeId.CORAL,
        nameEn = "Sunset Coral",
        nameTr = "Sunset Coral",
        descEn = "Amber -> Coral -> Rose",
        descTr = "Kehribar -> Mercan",
        primaryArgb = 0xFFFB7185L,
        secondaryArgb = 0xFFF97316L,
        frontGradStartArgb = 0xFFFDBA74L,
        frontGradMidArgb = 0xFFFB7185L,
        frontGradEndArgb = 0xFFE11D48L,
        echoColorArgb = 0xFFF97316L,
        tileTintArgb = 0xFF271814L
    )

    val EMERALD = AtrisAccentSpec(
        themeId = AtrisAccentThemeId.EMERALD,
        nameEn = "Emerald Neon",
        nameTr = "Emerald Neon",
        descEn = "Mint -> Teal -> Deep Sky",
        descTr = "Turkuaz -> Siber Mavi",
        primaryArgb = 0xFF14B8A6L,
        secondaryArgb = 0xFF38BDF8L,
        frontGradStartArgb = 0xFF5EEAD4L,
        frontGradMidArgb = 0xFF14B8A6L,
        frontGradEndArgb = 0xFF0284C7L,
        echoColorArgb = 0xFF0EA5E9L,
        tileTintArgb = 0xFF102426L
    )

    val GOLD = AtrisAccentSpec(
        themeId = AtrisAccentThemeId.GOLD,
        nameEn = "Obsidian Gold",
        nameTr = "Obsidian Gold",
        descEn = "Champagne -> Amber Gold",
        descTr = "Şampanya -> Altın VIP",
        primaryArgb = 0xFFF59E0BL,
        secondaryArgb = 0xFFFBBF24L,
        frontGradStartArgb = 0xFFFDE68AL,
        frontGradMidArgb = 0xFFF59E0BL,
        frontGradEndArgb = 0xFFB45309L,
        echoColorArgb = 0xFFF59E0BL,
        tileTintArgb = 0xFF231C11L
    )

    val ALL: List<AtrisAccentSpec> = listOf(CYAN, CRIMSON, VIOLET, CORAL, EMERALD, GOLD)

    fun resolve(id: String?): AtrisAccentSpec = when (AtrisAccentThemeId.fromId(id)) {
        AtrisAccentThemeId.CYAN -> CYAN
        AtrisAccentThemeId.CRIMSON -> CRIMSON
        AtrisAccentThemeId.VIOLET -> VIOLET
        AtrisAccentThemeId.CORAL -> CORAL
        AtrisAccentThemeId.EMERALD -> EMERALD
        AtrisAccentThemeId.GOLD -> GOLD
    }
}
