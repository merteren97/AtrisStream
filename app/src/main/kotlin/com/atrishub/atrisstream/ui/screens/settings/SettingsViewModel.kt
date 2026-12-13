package com.atrishub.atrisstream.ui.screens.settings

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.atrishub.atrisstream.core.database.preferences.UserPreferencesRepository
import com.atrishub.atrisstream.core.model.InstalledSource
import com.atrishub.atrisstream.core.model.SubtitleAppearance
import com.atrishub.atrisstream.core.sourceengine.SourceManager
import com.atrishub.atrisstream.update.AppUpdateManager
import com.atrishub.atrisstream.update.UpdateReleaseInfo
import com.atrishub.atrisstream.update.UpdateUiState
import com.atrishub.atrisstream.ui.navigation.CategoryOrderPolicy
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.io.File

class SettingsViewModel(
    private val preferencesRepository: UserPreferencesRepository,
    private val sourceManager: SourceManager,
    private val updateManager: AppUpdateManager
) : ViewModel() {

    val currentVersion: String = updateManager.currentVersion
    val updateState: StateFlow<UpdateUiState> = updateManager.state
    val autoCheckUpdates: StateFlow<Boolean> = updateManager.autoCheckUpdates

    val enabledSources: StateFlow<List<InstalledSource>> = sourceManager.observeSources()
        .map { list -> list.filter { it.enabled } }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    val appLanguage: StateFlow<String> = preferencesRepository.appLanguage
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "system")

    val accentTheme: StateFlow<String> = preferencesRepository.accentTheme
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "cyan")

    val preferredQuality: StateFlow<String> = preferencesRepository.preferredQuality
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "Auto")

    val preferredSubtitleLang: StateFlow<String> = preferencesRepository.preferredSubtitleLang
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "tr")

    val subtitleAppearance: StateFlow<SubtitleAppearance> = preferencesRepository.subtitleAppearance
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), SubtitleAppearance())

    val primaryMovieSourceId: StateFlow<String> = preferencesRepository.primaryMovieSourceId
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "")

    val primaryTvSourceId: StateFlow<String> = preferencesRepository.primaryTvSourceId
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "")

    val primaryAnimeSourceId: StateFlow<String> = preferencesRepository.primaryAnimeSourceId
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "")

    val trackSeriesNewEpisodes: StateFlow<Boolean> = preferencesRepository.trackSeriesNewEpisodes
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), false)

    val tvHomeWatchNextEnabled: StateFlow<Boolean> = preferencesRepository.tvHomeWatchNextEnabled
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), true)

    val tvHomeIncludeWatchlist: StateFlow<Boolean> = preferencesRepository.tvHomeIncludeWatchlist
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), true)

    val categoryOrder: StateFlow<List<String>?> = preferencesRepository.categoryOrder
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    val effectiveCategoryOrder: StateFlow<List<String>> = combine(
        enabledSources,
        categoryOrder
    ) { sources, custom ->
        CategoryOrderPolicy.resolveOrder(sources, custom)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), CategoryOrderPolicy.DEFAULT_ORDER)

    val defaultCategory: StateFlow<String?> = preferencesRepository.defaultCategory
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    fun setAppLanguage(lang: String) {
        viewModelScope.launch { preferencesRepository.setAppLanguage(lang) }
    }

    fun setAccentTheme(themeId: String) {
        viewModelScope.launch { preferencesRepository.setAccentTheme(themeId) }
    }

    fun setPreferredQuality(quality: String) {
        viewModelScope.launch { preferencesRepository.setPreferredQuality(quality) }
    }

    fun setPreferredSubtitleLang(lang: String) {
        viewModelScope.launch { preferencesRepository.setPreferredSubtitleLang(lang) }
    }

    fun updateSubtitleAppearance(appearance: SubtitleAppearance) {
        viewModelScope.launch { preferencesRepository.setSubtitleAppearance(appearance) }
    }

    fun setPrimaryMovieSourceId(sourceId: String) {
        viewModelScope.launch { preferencesRepository.setPrimaryMovieSourceId(sourceId) }
    }

    fun setPrimaryTvSourceId(sourceId: String) {
        viewModelScope.launch { preferencesRepository.setPrimaryTvSourceId(sourceId) }
    }

    fun setPrimaryAnimeSourceId(sourceId: String) {
        viewModelScope.launch { preferencesRepository.setPrimaryAnimeSourceId(sourceId) }
    }

    fun setTrackSeriesNewEpisodes(enabled: Boolean) {
        viewModelScope.launch { preferencesRepository.setTrackSeriesNewEpisodes(enabled) }
    }

    fun setTvHomeWatchNextEnabled(enabled: Boolean) {
        viewModelScope.launch { preferencesRepository.setTvHomeWatchNextEnabled(enabled) }
    }

    fun setTvHomeIncludeWatchlist(enabled: Boolean) {
        viewModelScope.launch { preferencesRepository.setTvHomeIncludeWatchlist(enabled) }
    }

    fun moveCategoryUp(category: String) {
        val current = effectiveCategoryOrder.value.toMutableList()
        val idx = current.indexOf(category)
        if (idx <= 0) return
        current[idx] = current[idx - 1].also { current[idx - 1] = current[idx] }
        viewModelScope.launch { preferencesRepository.setCategoryOrder(current) }
    }

    fun moveCategoryDown(category: String) {
        val current = effectiveCategoryOrder.value.toMutableList()
        val idx = current.indexOf(category)
        if (idx < 0 || idx >= current.lastIndex) return
        current[idx] = current[idx + 1].also { current[idx + 1] = current[idx] }
        viewModelScope.launch { preferencesRepository.setCategoryOrder(current) }
    }

    fun resetCategoryOrder() {
        viewModelScope.launch { preferencesRepository.setCategoryOrder(null) }
    }

    fun setDefaultCategory(category: String?) {
        viewModelScope.launch { preferencesRepository.setDefaultCategory(category) }
    }

    fun setAutoCheckUpdates(enabled: Boolean) {
        updateManager.setAutoCheckUpdates(enabled)
    }

    fun checkForUpdates() {
        viewModelScope.launch { updateManager.checkForUpdates(manual = true) }
    }

    fun downloadUpdate(release: UpdateReleaseInfo) {
        viewModelScope.launch { updateManager.downloadAndVerify(release) }
    }

    fun installApk(context: Context, apkFile: File, release: UpdateReleaseInfo) {
        updateManager.installApk(context, apkFile, release)
    }

    fun openUnknownSourcesSettings(context: Context): Boolean =
        runCatching {
            context.startActivity(updateManager.createUnknownSourcesIntent(context))
        }.isSuccess

    fun uninstallApp(context: Context): Boolean =
        runCatching {
            context.startActivity(updateManager.createUninstallIntent(context))
        }.isSuccess

    fun dismissUpdateState() {
        updateManager.dismissPrompt()
    }

    fun cancelInstalling() {
        updateManager.cancelInstalling()
    }

    class Factory(
        private val preferencesRepository: UserPreferencesRepository,
        private val sourceManager: SourceManager,
        private val updateManager: AppUpdateManager
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            SettingsViewModel(preferencesRepository, sourceManager, updateManager) as T
    }
}
