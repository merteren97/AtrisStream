package com.atrishub.atrisstream.ui.screens.resources

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.atrishub.atrisstream.core.database.preferences.UserPreferencesRepository
import com.atrishub.atrisstream.core.model.InstalledSource
import com.atrishub.atrisstream.core.model.SourceRepositoryView
import com.atrishub.atrisstream.core.sourceengine.SourceHealthResult
import com.atrishub.atrisstream.core.sourceengine.SourceManager
import com.atrishub.atrisstream.server.LanPasteServer
import com.atrishub.atrisstream.server.LanServerState
import com.atrishub.atrisstream.sync.CloudSyncManager
import com.atrishub.atrisstream.sync.CloudSyncState
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class ResourcesUiState(
    val isAdding: Boolean = false,
    val addFeedback: String? = null,
    val addError: String? = null,
    val testingSourceIds: Set<String> = emptySet(),
    val healthResults: Map<String, SourceHealthResult> = emptyMap(),
    val isRefreshingAllRepos: Boolean = false,
    val refreshingRepoUrls: Set<String> = emptySet(),
    val updatingAllRepoUrls: Set<String> = emptySet(),
    val installingAllRepoUrls: Set<String> = emptySet(),
    val isUpdatingAllAcrossRepos: Boolean = false,
    val busyCatalogKeys: Set<String> = emptySet(),
    val repoError: String? = null
)

class ResourcesViewModel(
    private val sourceManager: SourceManager,
    private val lanPasteServer: LanPasteServer,
    private val preferencesRepository: UserPreferencesRepository,
    cloudSyncManager: CloudSyncManager? = null
) : ViewModel() {

    private var cloudSync: CloudSyncManager? = cloudSyncManager
    private var cloudObserverJob: Job? = null
    private val _cloudSyncState = MutableStateFlow(cloudSyncManager?.state?.value ?: CloudSyncState())
    val cloudSyncState: StateFlow<CloudSyncState> = _cloudSyncState.asStateFlow()

    init {
        cloudSyncManager?.let(::observeCloudSync)
    }

    fun attachCloudSyncManager(manager: CloudSyncManager) {
        if (cloudSync === manager) return
        cloudSync = manager
        observeCloudSync(manager)
    }

    private fun observeCloudSync(manager: CloudSyncManager) {
        manager.setLanStopCallback {
            lanPasteServer.setupVisible = false
            lanPasteServer.requestStop(debounceMs = 0L)
        }
        cloudObserverJob?.cancel()
        _cloudSyncState.value = manager.state.value
        cloudObserverJob = viewModelScope.launch {
            manager.state.collect { _cloudSyncState.value = it }
        }
    }

    fun setCloudSyncEnabled(enabled: Boolean) {
        if (enabled) {
            lanPasteServer.setupVisible = false
            lanPasteServer.requestStop(debounceMs = 0L)
        }
        cloudSync?.setCloudSyncEnabled(enabled)
    }

    fun setLanSyncEnabled(enabled: Boolean) {
        cloudSync?.setLanSyncEnabled(enabled)
        if (enabled) {
            lanPasteServer.setEnabled(true)
        } else {
            lanPasteServer.setupVisible = false
            lanPasteServer.requestStop(debounceMs = 0L)
        }
    }

    fun startCloudDeviceLogin() {
        val manager = cloudSync ?: return
        viewModelScope.launch {
            manager.startDeviceLogin()
        }
    }

    fun cancelCloudDeviceLogin() {
        cloudSync?.cancelDeviceLogin()
    }

    fun syncCloudNow() {
        val manager = cloudSync ?: return
        viewModelScope.launch {
            manager.syncNow()
        }
    }

    fun signOutCloud() {
        cloudSync?.signOut()
    }

    val sources: StateFlow<List<InstalledSource>> = sourceManager.observeSources()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    val repositories: StateFlow<List<SourceRepositoryView>> = sourceManager.observeSourceRepositories()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    val primaryMovieSourceId: StateFlow<String> = preferencesRepository.primaryMovieSourceId
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "")

    val primaryTvSourceId: StateFlow<String> = preferencesRepository.primaryTvSourceId
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "")

    val primaryAnimeSourceId: StateFlow<String> = preferencesRepository.primaryAnimeSourceId
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "")

    val isLanServerRunning: StateFlow<Boolean> = lanPasteServer.isRunning
    val isLanServerEnabled: StateFlow<Boolean> = lanPasteServer.isEnabled
    val lanServerState: StateFlow<LanServerState> = lanPasteServer.serverState
    val lanServerUrl: StateFlow<String?> = lanPasteServer.serverUrl
    val lanLastStatus: StateFlow<String?> = lanPasteServer.lastStatusMessage
    val lanPairingPin: StateFlow<String?> = lanPasteServer.pairingPin

    private val _uiState = MutableStateFlow(ResourcesUiState())
    val uiState: StateFlow<ResourcesUiState> = _uiState.asStateFlow()

    private var lanSetupWasOpened = false

    fun toggleLanServer() {
        val nextEnabled = !_cloudSyncState.value.lanSyncEnabled
        setLanSyncEnabled(nextEnabled)
    }

    fun setLanSetupVisible(visible: Boolean) {
        if (visible && !_cloudSyncState.value.lanSyncEnabled) {
            lanPasteServer.setupVisible = false
            lanPasteServer.requestStop(debounceMs = 0L)
            return
        }
        lanPasteServer.setupVisible = visible
        if (visible) {
            lanSetupWasOpened = true
            lanPasteServer.startIfEnabled()
        } else if (lanSetupWasOpened || lanPasteServer.isRunning.value) {
            lanPasteServer.requestStop(debounceMs = 500L)
        }
    }

    override fun onCleared() {
        if (lanSetupWasOpened || lanPasteServer.isRunning.value) {
            lanPasteServer.setupVisible = false
            lanPasteServer.requestStop(debounceMs = 500L)
        }
        super.onCleared()
    }

    fun regenerateLanPin() {
        lanPasteServer.regeneratePin()
    }

    fun addSourceUrl(url: String, onSuccess: () -> Unit) {
        val trimmed = url.trim()
        if (trimmed.isBlank()) return

        _uiState.value = _uiState.value.copy(isAdding = true, addFeedback = null, addError = null)
        viewModelScope.launch {
            sourceManager.addSourceFromUrl(trimmed).fold(
                onSuccess = { added ->
                    _uiState.value = _uiState.value.copy(
                        isAdding = false,
                        addFeedback = "Added ${added.size} source(s)",
                        addError = null
                    )
                    cloudSync?.scheduleAutoSync("source_add")
                    onSuccess()
                },
                onFailure = { err ->
                    _uiState.value = _uiState.value.copy(
                        isAdding = false,
                        addError = err.message ?: "Failed to add source"
                    )
                }
            )
        }
    }

    fun addRepositoryUrl(url: String, onSuccess: () -> Unit = {}) {
        val trimmed = url.trim()
        if (trimmed.isBlank()) return

        _uiState.value = _uiState.value.copy(isAdding = true, repoError = null, addError = null)
        viewModelScope.launch {
            sourceManager.addSourceRepository(trimmed).fold(
                onSuccess = {
                    _uiState.value = _uiState.value.copy(isAdding = false, repoError = null)
                    cloudSync?.scheduleAutoSync("repo_add")
                    onSuccess()
                },
                onFailure = { err ->
                    _uiState.value = _uiState.value.copy(
                        isAdding = false,
                        repoError = err.message ?: "Failed to add repository",
                        addError = err.message ?: "Failed to add repository"
                    )
                }
            )
        }
    }

    fun refreshAllRepositories() {
        if (_uiState.value.isRefreshingAllRepos) return
        _uiState.value = _uiState.value.copy(isRefreshingAllRepos = true, repoError = null)
        viewModelScope.launch {
            sourceManager.refreshAllSourceRepositories(staleThresholdMs = 0L).onFailure { err ->
                _uiState.value = _uiState.value.copy(repoError = err.message)
            }
            _uiState.value = _uiState.value.copy(isRefreshingAllRepos = false)
        }
    }

    fun refreshRepository(repoUrl: String) {
        if (repoUrl in _uiState.value.refreshingRepoUrls) return
        _uiState.value = _uiState.value.copy(
            refreshingRepoUrls = _uiState.value.refreshingRepoUrls + repoUrl,
            repoError = null
        )
        viewModelScope.launch {
            sourceManager.refreshSourceRepository(repoUrl).onFailure { err ->
                _uiState.value = _uiState.value.copy(repoError = err.message)
            }
            _uiState.value = _uiState.value.copy(
                refreshingRepoUrls = _uiState.value.refreshingRepoUrls - repoUrl
            )
        }
    }

    fun installOrUpdateCatalogSource(repoUrl: String, sourceId: String) {
        val key = "$repoUrl::$sourceId"
        if (key in _uiState.value.busyCatalogKeys) return
        _uiState.value = _uiState.value.copy(
            busyCatalogKeys = _uiState.value.busyCatalogKeys + key,
            repoError = null
        )
        viewModelScope.launch {
            sourceManager.installSourceFromRepo(repoUrl, sourceId).onSuccess {
                cloudSync?.scheduleAutoSync("source_install")
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(repoError = err.message)
            }
            _uiState.value = _uiState.value.copy(
                busyCatalogKeys = _uiState.value.busyCatalogKeys - key
            )
        }
    }

    fun updateAllFromRepo(repoUrl: String) {
        if (repoUrl in _uiState.value.updatingAllRepoUrls) return
        _uiState.value = _uiState.value.copy(
            updatingAllRepoUrls = _uiState.value.updatingAllRepoUrls + repoUrl,
            repoError = null
        )
        viewModelScope.launch {
            sourceManager.updateAllSourcesFromRepo(repoUrl).onSuccess {
                cloudSync?.scheduleAutoSync("repo_update_all")
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(repoError = err.message)
            }
            _uiState.value = _uiState.value.copy(
                updatingAllRepoUrls = _uiState.value.updatingAllRepoUrls - repoUrl
            )
        }
    }

    fun installAllFromRepo(repoUrl: String) {
        if (repoUrl in _uiState.value.installingAllRepoUrls) return
        _uiState.value = _uiState.value.copy(
            installingAllRepoUrls = _uiState.value.installingAllRepoUrls + repoUrl,
            repoError = null
        )
        viewModelScope.launch {
            sourceManager.installAllSourcesFromRepo(repoUrl).onSuccess {
                cloudSync?.scheduleAutoSync("repo_install_all")
            }.onFailure { err ->
                _uiState.value = _uiState.value.copy(repoError = err.message)
            }
            _uiState.value = _uiState.value.copy(
                installingAllRepoUrls = _uiState.value.installingAllRepoUrls - repoUrl
            )
        }
    }

    fun updateAllAcrossRepos() {
        if (_uiState.value.isUpdatingAllAcrossRepos) return
        val reposToUpdate = repositories.value.filter { it.updateCount > 0 }.map { it.repository.url }
        if (reposToUpdate.isEmpty()) return

        _uiState.value = _uiState.value.copy(isUpdatingAllAcrossRepos = true, repoError = null)
        viewModelScope.launch {
            for (repoUrl in reposToUpdate) {
                sourceManager.updateAllSourcesFromRepo(repoUrl).onFailure { err ->
                    _uiState.value = _uiState.value.copy(repoError = err.message)
                }
            }
            _uiState.value = _uiState.value.copy(isUpdatingAllAcrossRepos = false)
        }
    }

    fun removeRepository(repoUrl: String, removeInstalledSources: Boolean) {
        viewModelScope.launch {
            sourceManager.removeSourceRepository(repoUrl, removeInstalledSources)
            cloudSync?.scheduleAutoSync("repo_remove")
        }
    }

    fun clearAddMessages() {
        _uiState.value = _uiState.value.copy(addFeedback = null, addError = null, repoError = null)
    }

    fun setSourceEnabled(id: String, enabled: Boolean) {
        viewModelScope.launch {
            sourceManager.setSourceEnabled(id, enabled)
            cloudSync?.scheduleAutoSync("source_toggle")
        }
    }

    fun removeSource(id: String) {
        viewModelScope.launch {
            sourceManager.removeSource(id)
            cloudSync?.scheduleAutoSync("source_remove")
        }
    }

    fun testSource(id: String) {
        if (id in _uiState.value.testingSourceIds) return
        _uiState.value = _uiState.value.copy(
            testingSourceIds = _uiState.value.testingSourceIds + id
        )
        viewModelScope.launch {
            val result = sourceManager.testSource(id)
            _uiState.value = _uiState.value.copy(
                testingSourceIds = _uiState.value.testingSourceIds - id,
                healthResults = _uiState.value.healthResults + (id to result)
            )
        }
    }

    class Factory(
        private val sourceManager: SourceManager,
        private val lanPasteServer: LanPasteServer,
        private val preferencesRepository: UserPreferencesRepository,
        private val cloudSyncManager: CloudSyncManager? = null
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            ResourcesViewModel(sourceManager, lanPasteServer, preferencesRepository, cloudSyncManager) as T
    }
}
