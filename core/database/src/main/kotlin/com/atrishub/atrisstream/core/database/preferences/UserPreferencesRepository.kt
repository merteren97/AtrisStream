package com.atrishub.atrisstream.core.database.preferences

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.floatPreferencesKey
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.SubtitleAppearance
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

private val Context.atrisPreferencesDataStore: DataStore<Preferences> by preferencesDataStore(
    name = "atris_user_preferences"
)

/**
 * DataStore-backed user preferences for language, playback quality, and subtitle styling.
 */
class UserPreferencesRepository(
    private val dataStore: DataStore<Preferences>
) {
    constructor(context: Context) : this(context.applicationContext.atrisPreferencesDataStore)

    val appLanguage: Flow<String> = dataStore.data.map { prefs ->
        prefs[KEY_APP_LANGUAGE] ?: DEFAULT_APP_LANGUAGE
    }

    val accentTheme: Flow<String> = dataStore.data.map { prefs ->
        prefs[KEY_ACCENT_THEME] ?: DEFAULT_ACCENT_THEME
    }

    val preferredQuality: Flow<String> = dataStore.data.map { prefs ->
        prefs[KEY_PREFERRED_QUALITY] ?: DEFAULT_PREFERRED_QUALITY
    }

    val preferredSubtitleLang: Flow<String> = dataStore.data.map { prefs ->
        prefs[KEY_PREFERRED_SUBTITLE_LANG] ?: DEFAULT_PREFERRED_SUBTITLE_LANG
    }

    val subtitleAppearance: Flow<SubtitleAppearance> = dataStore.data.map { prefs ->
        val defaults = SubtitleAppearance()
        SubtitleAppearance(
            fontSizeSp = prefs[KEY_SUBTITLE_FONT_SIZE_SP] ?: defaults.fontSizeSp,
            textColorArgb = prefs[KEY_SUBTITLE_TEXT_COLOR_ARGB] ?: defaults.textColorArgb,
            backgroundColorArgb = prefs[KEY_SUBTITLE_BG_COLOR_ARGB] ?: defaults.backgroundColorArgb,
            edgeType = prefs[KEY_SUBTITLE_EDGE_TYPE] ?: defaults.edgeType,
            bottomOffsetPct = prefs[KEY_SUBTITLE_BOTTOM_OFFSET_PCT] ?: defaults.bottomOffsetPct
        )
    }

    val primaryMovieSourceId: Flow<String> = dataStore.data.map { prefs ->
        prefs[KEY_PRIMARY_MOVIE_SOURCE_ID] ?: DEFAULT_PRIMARY_MOVIE_SOURCE_ID
    }

    val primaryTvSourceId: Flow<String> = dataStore.data.map { prefs ->
        prefs[KEY_PRIMARY_TV_SOURCE_ID] ?: DEFAULT_PRIMARY_TV_SOURCE_ID
    }

    val primaryAnimeSourceId: Flow<String> = dataStore.data.map { prefs ->
        prefs[KEY_PRIMARY_ANIME_SOURCE_ID] ?: DEFAULT_PRIMARY_ANIME_SOURCE_ID
    }

    val trackSeriesNewEpisodes: Flow<Boolean> = dataStore.data.map { prefs ->
        prefs[KEY_TRACK_SERIES_NEW_EPISODES] ?: DEFAULT_TRACK_SERIES_NEW_EPISODES
    }

    val categoryOrder: Flow<List<String>?> = dataStore.data.map { prefs ->
        prefs[KEY_CATEGORY_ORDER]
            ?.split(",")
            ?.map { it.trim() }
            ?.filter { it.isNotEmpty() }
            ?.takeIf { it.isNotEmpty() }
    }

    val defaultCategory: Flow<String?> = dataStore.data.map { prefs ->
        prefs[KEY_DEFAULT_CATEGORY]?.takeIf { it.isNotBlank() }
    }

    val hasSeenCategoryOrderHint: Flow<Boolean> = dataStore.data.map { prefs ->
        prefs[KEY_HAS_SEEN_CATEGORY_ORDER_HINT] ?: false
    }

    val defaultRepoSeeded: Flow<Boolean> = dataStore.data.map { prefs ->
        prefs[KEY_DEFAULT_REPO_SEEDED] ?: false
    }

    val legacyBuiltInsMigrated: Flow<Boolean> = dataStore.data.map { prefs ->
        prefs[KEY_LEGACY_BUILTINS_MIGRATED] ?: false
    }

    val tvHomeWatchNextEnabled: Flow<Boolean> = dataStore.data.map { prefs ->
        prefs[KEY_TV_HOME_WATCH_NEXT_ENABLED] ?: DEFAULT_TV_HOME_WATCH_NEXT_ENABLED
    }

    val tvHomeIncludeWatchlist: Flow<Boolean> = dataStore.data.map { prefs ->
        prefs[KEY_TV_HOME_INCLUDE_WATCHLIST] ?: DEFAULT_TV_HOME_INCLUDE_WATCHLIST
    }

    val playerLayout: Flow<String> = dataStore.data.map { prefs ->
        prefs[KEY_PLAYER_LAYOUT] ?: DEFAULT_PLAYER_LAYOUT
    }

    val ambientVideo: Flow<Boolean> = dataStore.data.map { prefs ->
        prefs[KEY_AMBIENT_VIDEO] ?: DEFAULT_AMBIENT_VIDEO
    }

    val autoPlayNext: Flow<Boolean> = dataStore.data.map { prefs ->
        prefs[KEY_AUTO_PLAY_NEXT] ?: DEFAULT_AUTO_PLAY_NEXT
    }

    val preferredAudioLang: Flow<String> = dataStore.data.map { prefs ->
        prefs[KEY_PREFERRED_AUDIO_LANG] ?: DEFAULT_PREFERRED_AUDIO_LANG
    }

    fun getPrimarySourceIdFlow(type: MediaType): Flow<String> = when (type) {
        MediaType.MOVIE -> primaryMovieSourceId
        MediaType.TV -> primaryTvSourceId
        MediaType.ANIME -> primaryAnimeSourceId
        MediaType.LIVE -> primaryTvSourceId
    }

    suspend fun setAppLanguage(language: String) {
        dataStore.edit { prefs ->
            prefs[KEY_APP_LANGUAGE] = language
        }
    }

    suspend fun setAccentTheme(themeId: String) {
        dataStore.edit { prefs ->
            prefs[KEY_ACCENT_THEME] = themeId
        }
    }

    suspend fun setPreferredQuality(quality: String) {
        dataStore.edit { prefs ->
            prefs[KEY_PREFERRED_QUALITY] = quality
        }
    }

    suspend fun setPreferredSubtitleLang(language: String) {
        dataStore.edit { prefs ->
            prefs[KEY_PREFERRED_SUBTITLE_LANG] = language
        }
    }

    suspend fun setSubtitleAppearance(appearance: SubtitleAppearance) {
        dataStore.edit { prefs ->
            prefs[KEY_SUBTITLE_FONT_SIZE_SP] = appearance.fontSizeSp
            prefs[KEY_SUBTITLE_TEXT_COLOR_ARGB] = appearance.textColorArgb
            prefs[KEY_SUBTITLE_BG_COLOR_ARGB] = appearance.backgroundColorArgb
            prefs[KEY_SUBTITLE_EDGE_TYPE] = appearance.edgeType
            prefs[KEY_SUBTITLE_BOTTOM_OFFSET_PCT] = appearance.bottomOffsetPct
        }
    }

    suspend fun setPrimaryMovieSourceId(sourceId: String) {
        dataStore.edit { prefs ->
            prefs[KEY_PRIMARY_MOVIE_SOURCE_ID] = sourceId
        }
    }

    suspend fun setPrimaryTvSourceId(sourceId: String) {
        dataStore.edit { prefs ->
            prefs[KEY_PRIMARY_TV_SOURCE_ID] = sourceId
        }
    }

    suspend fun setPrimaryAnimeSourceId(sourceId: String) {
        dataStore.edit { prefs ->
            prefs[KEY_PRIMARY_ANIME_SOURCE_ID] = sourceId
        }
    }

    suspend fun setTrackSeriesNewEpisodes(enabled: Boolean) {
        dataStore.edit { prefs ->
            prefs[KEY_TRACK_SERIES_NEW_EPISODES] = enabled
        }
    }

    suspend fun setCategoryOrder(order: List<String>?) {
        dataStore.edit { prefs ->
            val cleaned = order?.map { it.trim() }?.filter { it.isNotEmpty() }.orEmpty()
            if (cleaned.isEmpty()) {
                prefs.remove(KEY_CATEGORY_ORDER)
            } else {
                prefs[KEY_CATEGORY_ORDER] = cleaned.joinToString(",")
            }
        }
    }

    suspend fun setDefaultCategory(category: String?) {
        dataStore.edit { prefs ->
            val trimmed = category?.trim()?.takeIf { it.isNotEmpty() }
            if (trimmed == null) {
                prefs.remove(KEY_DEFAULT_CATEGORY)
            } else {
                prefs[KEY_DEFAULT_CATEGORY] = trimmed
            }
        }
    }

    suspend fun setHasSeenCategoryOrderHint(seen: Boolean) {
        dataStore.edit { prefs ->
            prefs[KEY_HAS_SEEN_CATEGORY_ORDER_HINT] = seen
        }
    }

    suspend fun setDefaultRepoSeeded(seeded: Boolean) {
        dataStore.edit { prefs ->
            prefs[KEY_DEFAULT_REPO_SEEDED] = seeded
        }
    }

    suspend fun setLegacyBuiltInsMigrated(migrated: Boolean) {
        dataStore.edit { prefs ->
            prefs[KEY_LEGACY_BUILTINS_MIGRATED] = migrated
        }
    }

    suspend fun setTvHomeWatchNextEnabled(enabled: Boolean) {
        dataStore.edit { prefs ->
            prefs[KEY_TV_HOME_WATCH_NEXT_ENABLED] = enabled
        }
    }

    suspend fun setTvHomeIncludeWatchlist(enabled: Boolean) {
        dataStore.edit { prefs ->
            prefs[KEY_TV_HOME_INCLUDE_WATCHLIST] = enabled
        }
    }

    suspend fun setPlayerLayout(layout: String) {
        dataStore.edit { prefs ->
            prefs[KEY_PLAYER_LAYOUT] = layout
        }
    }

    suspend fun setAmbientVideo(enabled: Boolean) {
        dataStore.edit { prefs ->
            prefs[KEY_AMBIENT_VIDEO] = enabled
        }
    }

    suspend fun setAutoPlayNext(enabled: Boolean) {
        dataStore.edit { prefs ->
            prefs[KEY_AUTO_PLAY_NEXT] = enabled
        }
    }

    suspend fun setPreferredAudioLang(language: String) {
        dataStore.edit { prefs ->
            prefs[KEY_PREFERRED_AUDIO_LANG] = language
        }
    }

    private companion object {
        const val DEFAULT_APP_LANGUAGE = "system"
        const val DEFAULT_ACCENT_THEME = "cyan"
        const val DEFAULT_PREFERRED_QUALITY = "Auto"
        const val DEFAULT_PREFERRED_SUBTITLE_LANG = "tr"
        const val DEFAULT_PRIMARY_MOVIE_SOURCE_ID = ""
        const val DEFAULT_PRIMARY_TV_SOURCE_ID = ""
        const val DEFAULT_PRIMARY_ANIME_SOURCE_ID = ""
        const val DEFAULT_TRACK_SERIES_NEW_EPISODES = true
        const val DEFAULT_TV_HOME_WATCH_NEXT_ENABLED = true
        const val DEFAULT_TV_HOME_INCLUDE_WATCHLIST = true
        const val DEFAULT_PLAYER_LAYOUT = "center"
        const val DEFAULT_AMBIENT_VIDEO = false
        const val DEFAULT_AUTO_PLAY_NEXT = true
        const val DEFAULT_PREFERRED_AUDIO_LANG = ""

        val KEY_APP_LANGUAGE = stringPreferencesKey("app_language")
        val KEY_ACCENT_THEME = stringPreferencesKey("accent_theme")
        val KEY_PREFERRED_QUALITY = stringPreferencesKey("preferred_quality")
        val KEY_PREFERRED_SUBTITLE_LANG = stringPreferencesKey("preferred_subtitle_lang")
        val KEY_SUBTITLE_FONT_SIZE_SP = floatPreferencesKey("subtitle_font_size_sp")
        val KEY_SUBTITLE_TEXT_COLOR_ARGB = longPreferencesKey("subtitle_text_color_argb")
        val KEY_SUBTITLE_BG_COLOR_ARGB = longPreferencesKey("subtitle_bg_color_argb")
        val KEY_SUBTITLE_EDGE_TYPE = intPreferencesKey("subtitle_edge_type")
        val KEY_SUBTITLE_BOTTOM_OFFSET_PCT = floatPreferencesKey("subtitle_bottom_offset_pct")
        val KEY_PRIMARY_MOVIE_SOURCE_ID = stringPreferencesKey("primary_movie_source_id")
        val KEY_PRIMARY_TV_SOURCE_ID = stringPreferencesKey("primary_tv_source_id")
        val KEY_PRIMARY_ANIME_SOURCE_ID = stringPreferencesKey("primary_anime_source_id")
        val KEY_TRACK_SERIES_NEW_EPISODES = booleanPreferencesKey("track_series_new_episodes")
        val KEY_CATEGORY_ORDER = stringPreferencesKey("category_order")
        val KEY_DEFAULT_CATEGORY = stringPreferencesKey("default_category")
        val KEY_HAS_SEEN_CATEGORY_ORDER_HINT = booleanPreferencesKey("has_seen_category_order_hint")
        val KEY_DEFAULT_REPO_SEEDED = booleanPreferencesKey("default_repo_seeded")
        val KEY_LEGACY_BUILTINS_MIGRATED = booleanPreferencesKey("legacy_builtins_migrated")
        val KEY_TV_HOME_WATCH_NEXT_ENABLED = booleanPreferencesKey("tv_home_watch_next_enabled")
        val KEY_TV_HOME_INCLUDE_WATCHLIST = booleanPreferencesKey("tv_home_include_watchlist")
        val KEY_PLAYER_LAYOUT = stringPreferencesKey("player_layout")
        val KEY_AMBIENT_VIDEO = booleanPreferencesKey("ambient_video")
        val KEY_AUTO_PLAY_NEXT = booleanPreferencesKey("auto_play_next")
        val KEY_PREFERRED_AUDIO_LANG = stringPreferencesKey("preferred_audio_lang")
    }
}
