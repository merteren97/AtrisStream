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
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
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
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "builtin_movy_sx")

    val primaryTvSourceId: StateFlow<String> = preferencesRepository.primaryTvSourceId
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "builtin_movy_sx")

    val primaryAnimeSourceId: StateFlow<String> = preferencesRepository.primaryAnimeSourceId
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "builtin_reanime")

    val trackSeriesNewEpisodes: StateFlow<Boolean> = preferencesRepository.trackSeriesNewEpisodes
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), false)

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
