package com.atrishub.atrisstream.feature.player

/**
 * Selectable video quality option derived from ExoPlayer's active video tracks.
 */
data class VideoQualityOption(
    val id: String,
    val label: String,
    val height: Int,
    val bitrate: Int,
    val groupIndex: Int = -1,
    val trackIndex: Int = -1,
    val isAuto: Boolean = false
)

/**
 * Raw video track candidate before deduplication and sorting.
 */
data class VideoQualityCandidate(
    val height: Int,
    val bitrate: Int,
    val groupIndex: Int,
    val trackIndex: Int
)

/**
 * Selectable text/subtitle track derived from ExoPlayer's active text tracks.
 */
data class PlayerTextTrack(
    val id: String,
    val label: String,
    val language: String?,
    val groupIndex: Int = -1,
    val trackIndex: Int = -1,
    val isOff: Boolean = false,
    val isExternal: Boolean = false
)

/**
 * Selectable audio track derived from ExoPlayer's active audio tracks.
 */
data class PlayerAudioTrack(
    val id: String,
    val label: String,
    val language: String?,
    val groupIndex: Int,
    val trackIndex: Int,
    val isOriginal: Boolean = false
)

/**
 * Player HUD control layouts (v0.2.29 parity adapted for 10-foot Android TV).
 */
enum class PlayerLayout(val key: String) {
    CENTER("center"),
    DOCK("dock"),
    RAIL("rail");

    companion object {
        fun fromKey(key: String?): PlayerLayout {
            val normalized = key?.trim()?.lowercase()
            return entries.firstOrNull { it.key == normalized } ?: CENTER
        }
    }
}

/**
 * Active side-drawer panel in the player HUD.
 */
enum class PlayerDrawerType {
    NONE,
    PLAYBACK_SETTINGS,
    QUALITY,
    SUBTITLES,
    SUBTITLE_STYLE,
    ADD_SUBTITLE_URL,
    SUBTITLE_SEARCH,
    SERVERS,
    AUDIO,
    SPEED,
    ASPECT
}

enum class PlayerAspectMode {
    FIT,
    FILL,
    ZOOM
}

/**
 * Predefined playback speed options.
 */
val PLAYBACK_SPEED_OPTIONS: List<Pair<Float, String>> = listOf(
    0.75f to "0.75x",
    1.0f to "1.0x",
    1.25f to "1.25x",
    1.5f to "1.5x",
    2.0f to "2.0x"
)

/**
 * Supported preferred audio language codes (in addition to "" = source default, "original", "dub").
 */
val AUDIO_LANGUAGE_CODES: List<String> = listOf(
    "",
    "original",
    "dub",
    "tr",
    "en",
    "ja",
    "de",
    "fr",
    "es",
    "ko"
)
