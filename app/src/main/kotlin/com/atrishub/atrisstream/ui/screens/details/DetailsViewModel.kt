package com.atrishub.atrisstream.ui.screens.details

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.atrishub.atrisstream.core.database.repository.AtrisRepository
import com.atrishub.atrisstream.core.model.Episode
import com.atrishub.atrisstream.core.model.InstalledSource
import com.atrishub.atrisstream.core.model.MediaDetails
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.SourceSwitchCandidate
import com.atrishub.atrisstream.core.model.WatchProgress
import com.atrishub.atrisstream.core.model.WatchlistItem
import com.atrishub.atrisstream.core.model.WatchlistTrackingPolicy
import com.atrishub.atrisstream.core.sourceengine.SourceManager
import com.atrishub.atrisstream.sync.CloudSyncManager
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class DetailsUiState(
    val details: MediaDetails? = null,
    val sourceName: String = "",
    val selectedSeasonNumber: Int = 1,
    val episodes: List<Episode> = emptyList(),
    val isLoadingEpisodes: Boolean = false,
    val latestProgress: WatchProgress? = null,
    val episodeProgressMap: Map<Pair<Int, Int>, WatchProgress> = emptyMap(),
    val isLoading: Boolean = true,
    val error: String? = null,
    // Source Switcher Overlay state
    val showSourceSwitcher: Boolean = false,
    val availableSwitchSources: List<InstalledSource> = emptyList(),
    val selectedTargetSourceId: String? = null,
    val switchQuery: String = "",
    val switchCandidates: List<SourceSwitchCandidate> = emptyList(),
    val isSearchingCandidates: Boolean = false,
    val isSwitchingSource: Boolean = false,
    val switchBanner: String? = null
)

@OptIn(ExperimentalCoroutinesApi::class)
class DetailsViewModel(
    initialSourceId: String,
    initialMediaId: String,
    private val mediaType: MediaType,
    private val sourceManager: SourceManager,
    private val repository: AtrisRepository,
    private val cloudSyncManager: CloudSyncManager? = null
) : ViewModel() {

    private val activeKey = MutableStateFlow(initialSourceId to initialMediaId)
    private val sourceId: String get() = activeKey.value.first
    private val mediaId: String get() = activeKey.value.second

    private val _uiState = MutableStateFlow(DetailsUiState())
    val uiState: StateFlow<DetailsUiState> = _uiState.asStateFlow()

    val isSavedToWatchlist: StateFlow<Boolean> = activeKey
        .flatMapLatest { (srcId, mId) -> repository.observeIsSaved(srcId, mId) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), false)

    init {
        loadDetails()
    }

    fun loadDetails() {
        _uiState.value = _uiState.value.copy(isLoading = true, error = null)
        viewModelScope.launch {
            runCatching {
                val curSourceId = sourceId
                val curMediaId = mediaId
                val sourceMeta = repository.getSourceById(curSourceId)
                if (curSourceId == SourceManager.PENDING_SCHEDULE_SOURCE_ID) {
                    val wl = repository.getWatchlistItem(curSourceId, curMediaId)
                        ?: error("Pending schedule item not found")
                    val stub = MediaDetails(
                        id = wl.mediaId,
                        sourceId = curSourceId,
                        title = wl.title,
                        type = wl.type,
                        posterUrl = wl.posterUrl,
                        year = wl.year,
                        rating = wl.rating,
                        externalIds = wl.externalIds
                    )
                    return@runCatching Triple(stub, null as WatchProgress?, emptyMap<Pair<Int, Int>, WatchProgress>()) to
                        "Takvim (Kaynak Seç)"
                }
                val provider = sourceManager.getProvider(curSourceId)
                    ?: error("Source '$curSourceId' not found or disabled")
                val details = provider.getDetails(curMediaId, mediaType)
                val latestProgress = repository.getLatestProgressForMedia(curSourceId, curMediaId)
                val episodeProgressMap = repository.getAllProgressForMedia(curSourceId, curMediaId)
                    .associateBy { (it.seasonNumber ?: -1) to (it.episodeNumber ?: -1) }
                Triple(details, latestProgress, episodeProgressMap) to (sourceMeta?.name ?: provider.manifest.name)
            }.onSuccess { (triple, resolvedSourceName) ->
                val (rawDetails, latestProgress, episodeProgressMap) = triple
                val isEpisodic = rawDetails.type == MediaType.TV || rawDetails.type == MediaType.ANIME
                val details = if (isEpisodic && rawDetails.seasons.isEmpty()) {
                    rawDetails.copy(
                        seasons = listOf(
                            com.atrishub.atrisstream.core.model.Season(
                                seasonNumber = 1,
                                name = "Season 1"
                            )
                        )
                    )
                } else {
                    rawDetails
                }
                val targetSeason = latestProgress?.seasonNumber?.let { s ->
                    details.seasons.firstOrNull { it.seasonNumber == s }
                } ?: details.seasons.firstOrNull()
                val initialSeasonNum = targetSeason?.seasonNumber ?: 1
                val initialEpisodes = targetSeason?.episodes.orEmpty()

                _uiState.value = _uiState.value.copy(
                    details = details,
                    sourceName = resolvedSourceName,
                    selectedSeasonNumber = initialSeasonNum,
                    episodes = initialEpisodes,
                    latestProgress = latestProgress,
                    episodeProgressMap = episodeProgressMap,
                    isLoading = false,
                    error = null
                )

                if (details.sourceId == SourceManager.PENDING_SCHEDULE_SOURCE_ID) {
                    openSourceSwitcher()
                } else if (isEpisodic && initialEpisodes.isEmpty()) {
                    loadEpisodesForSeason(initialSeasonNum)
                }
            }.onFailure { throwable ->
                if (throwable is CancellationException) throw throwable
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    error = throwable.message ?: "Failed to load details"
                )
            }
        }
    }

    fun openSourceSwitcher() {
        val details = _uiState.value.details ?: return
        viewModelScope.launch {
            val allSources = repository.getAllSources().filter {
                it.enabled && details.type in it.supportedTypes && it.id != sourceId
            }
            _uiState.value = _uiState.value.copy(
                showSourceSwitcher = true,
                availableSwitchSources = allSources,
                selectedTargetSourceId = null,
                switchQuery = details.title,
                switchCandidates = emptyList(),
                isSearchingCandidates = true
            )
            searchSwitchCandidates(targetSourceId = null, query = details.title)
        }
    }

    fun dismissSourceSwitcher() {
        if (_uiState.value.isSwitchingSource) return
        _uiState.value = _uiState.value.copy(showSourceSwitcher = false)
    }

    fun selectSwitchTargetSource(targetSourceId: String?) {
        val q = _uiState.value.switchQuery.ifBlank { _uiState.value.details?.title.orEmpty() }
        _uiState.value = _uiState.value.copy(
            selectedTargetSourceId = targetSourceId,
            isSearchingCandidates = true
        )
        viewModelScope.launch {
            searchSwitchCandidates(targetSourceId = targetSourceId, query = q)
        }
    }

    fun selectSwitchQuery(query: String) {
        _uiState.value = _uiState.value.copy(
            switchQuery = query,
            isSearchingCandidates = true
        )
        viewModelScope.launch {
            searchSwitchCandidates(
                targetSourceId = _uiState.value.selectedTargetSourceId,
                query = query
            )
        }
    }

    private suspend fun searchSwitchCandidates(targetSourceId: String?, query: String) {
        val details = _uiState.value.details ?: return
        runCatching {
            sourceManager.searchSourceSwitchCandidates(
                currentSourceId = sourceId,
                currentMediaId = mediaId,
                mediaType = details.type,
                title = details.title,
                altTitles = details.altTitles,
                externalIds = details.externalIds,
                year = details.year,
                targetSourceId = targetSourceId,
                customQuery = query
            )
        }.onSuccess { list ->
            _uiState.value = _uiState.value.copy(
                switchCandidates = list,
                isSearchingCandidates = false
            )
        }.onFailure { err ->
            if (err is CancellationException) throw err
            _uiState.value = _uiState.value.copy(
                switchCandidates = emptyList(),
                isSearchingCandidates = false
            )
        }
    }

    fun switchToCandidate(candidate: SourceSwitchCandidate) {
        val details = _uiState.value.details ?: return
        if (_uiState.value.isSwitchingSource) return
        _uiState.value = _uiState.value.copy(isSwitchingSource = true)
        viewModelScope.launch {
            runCatching {
                sourceManager.switchMediaSource(
                    oldSourceId = sourceId,
                    oldMediaId = mediaId,
                    newSourceId = candidate.sourceId,
                    newMediaId = candidate.mediaId,
                    mediaType = details.type,
                    title = details.title,
                    altTitles = details.altTitles,
                    posterUrl = details.posterUrl ?: candidate.posterUrl,
                    year = details.year ?: candidate.year,
                    externalIds = details.externalIds
                )
            }.onSuccess { result ->
                activeKey.value = candidate.sourceId to candidate.mediaId
                _uiState.value = _uiState.value.copy(
                    showSourceSwitcher = false,
                    isSwitchingSource = false,
                    switchBanner = "${candidate.sourceName} (${result.preservedEpisodeCount})"
                )
                loadDetails()
            }.onFailure { err ->
                if (err is CancellationException) throw err
                _uiState.value = _uiState.value.copy(isSwitchingSource = false)
            }
        }
    }

    fun refreshWatchProgress() {
        viewModelScope.launch {
            runCatching {
                val latestProgress = repository.getLatestProgressForMedia(sourceId, mediaId)
                val episodeProgressMap = repository.getAllProgressForMedia(sourceId, mediaId)
                    .associateBy { (it.seasonNumber ?: -1) to (it.episodeNumber ?: -1) }
                latestProgress to episodeProgressMap
            }.onSuccess { (latestProgress, episodeProgressMap) ->
                _uiState.value = _uiState.value.copy(
                    latestProgress = latestProgress,
                    episodeProgressMap = episodeProgressMap
                )
            }.onFailure { throwable ->
                if (throwable is CancellationException) throw throwable
            }
        }
    }

    fun selectSeason(seasonNumber: Int) {
        val details = _uiState.value.details ?: return
        val seasonObj = details.seasons.firstOrNull { it.seasonNumber == seasonNumber }
        _uiState.value = _uiState.value.copy(selectedSeasonNumber = seasonNumber)

        if (seasonObj != null && seasonObj.episodes.isNotEmpty()) {
            _uiState.value = _uiState.value.copy(episodes = seasonObj.episodes)
        } else {
            loadEpisodesForSeason(seasonNumber)
        }
    }

    private fun loadEpisodesForSeason(seasonNumber: Int) {
        _uiState.value = _uiState.value.copy(isLoadingEpisodes = true)
        viewModelScope.launch {
            runCatching {
                val provider = sourceManager.getProvider(sourceId)
                    ?: error("Source '$sourceId' unavailable")
                provider.getEpisodes(mediaId, seasonNumber)
            }.onSuccess { episodes ->
                _uiState.value = _uiState.value.copy(
                    episodes = episodes,
                    isLoadingEpisodes = false
                )
            }.onFailure { throwable ->
                if (throwable is CancellationException) throw throwable
                _uiState.value = _uiState.value.copy(
                    episodes = emptyList(),
                    isLoadingEpisodes = false
                )
            }
        }
    }

    fun toggleWatchlist() {
        val details = _uiState.value.details ?: return
        viewModelScope.launch {
            if (isSavedToWatchlist.value) {
                repository.removeFromWatchlist(sourceId, mediaId)
            } else {
                val hasCompleteSeasonEpisodes = if (details.seasons.isNotEmpty()) {
                    details.seasons.all { it.episodes.isNotEmpty() }
                } else {
                    _uiState.value.episodes.isNotEmpty()
                }
                val allEpisodes = if (hasCompleteSeasonEpisodes) {
                    details.seasons
                        .flatMap { it.episodes }
                        .ifEmpty { _uiState.value.episodes }
                } else {
                    emptyList()
                }
                val releasedPairs = WatchlistTrackingPolicy.normalizeReleasedEpisodes(allEpisodes)
                val progressList = _uiState.value.episodeProgressMap.values.toList()
                val highestCompleted = WatchlistTrackingPolicy.highestCompletedEpisode(progressList)
                val nowMs = System.currentTimeMillis()
                val baseItem = WatchlistItem(
                    mediaId = details.id,
                    sourceId = details.sourceId,
                    type = details.type,
                    title = details.title,
                    posterUrl = details.posterUrl,
                    year = details.year,
                    rating = details.rating,
                    addedAt = nowMs,
                    lastWatchedSeason = highestCompleted?.first,
                    lastWatchedEpisode = highestCompleted?.second
                )
                val itemToSave = if (releasedPairs.isNotEmpty()) {
                    WatchlistTrackingPolicy.evaluateWatchlistFromCachedPairs(
                        item = baseItem,
                        releasedPairs = releasedPairs,
                        progressList = progressList,
                        nowMs = 0L
                    )
                } else {
                    baseItem
                }
                repository.upsertWatchlistItem(itemToSave)
                if (releasedPairs.isNotEmpty()) {
                    repository.saveWatchlistCachedEpisodes(details.sourceId, details.id, releasedPairs)
                }
            }
            (cloudSyncManager ?: CloudSyncManager.getActiveInstance())?.scheduleAutoSync("watchlist_toggle")
        }
    }

    fun toggleEpisodeCompleted(episode: Episode) {
        val details = _uiState.value.details ?: return
        val currentlyCompleted = _uiState.value.episodeProgressMap[
            episode.seasonNumber to episode.episodeNumber
        ]?.isCompleted == true
        val allEpisodes = details.seasons
            .flatMap { it.episodes }
            .ifEmpty { _uiState.value.episodes }
        val releasedCount = allEpisodes.count { it.isReleased }.takeIf { it > 0 }

        viewModelScope.launch {
            repository.setEpisodeCompleted(
                sourceId = details.sourceId,
                mediaId = details.id,
                type = details.type,
                title = details.title,
                posterUrl = details.posterUrl,
                seasonNumber = episode.seasonNumber,
                episodeNumber = episode.episodeNumber,
                completed = !currentlyCompleted,
                releasedCount = releasedCount
            )
            refreshWatchProgress()
            (cloudSyncManager ?: CloudSyncManager.getActiveInstance())?.scheduleAutoSync("episode_completed")
        }
    }

    fun markCurrentEpisodeCompleted() {
        val details = _uiState.value.details ?: return
        val latest = _uiState.value.latestProgress ?: return
        val season = latest.seasonNumber ?: return
        val episode = latest.episodeNumber ?: return
        val allEpisodes = details.seasons
            .flatMap { it.episodes }
            .ifEmpty { _uiState.value.episodes }
        val releasedCount = allEpisodes.count { it.isReleased }.takeIf { it > 0 }

        viewModelScope.launch {
            repository.setEpisodeCompleted(
                sourceId = details.sourceId,
                mediaId = details.id,
                type = details.type,
                title = details.title,
                posterUrl = details.posterUrl,
                seasonNumber = season,
                episodeNumber = episode,
                completed = true,
                releasedCount = releasedCount
            )
            refreshWatchProgress()
            (cloudSyncManager ?: CloudSyncManager.getActiveInstance())?.scheduleAutoSync("episode_completed")
        }
    }

    class Factory(
        private val sourceId: String,
        private val mediaId: String,
        private val mediaType: MediaType,
        private val sourceManager: SourceManager,
        private val repository: AtrisRepository,
        private val cloudSyncManager: CloudSyncManager? = null
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            DetailsViewModel(sourceId, mediaId, mediaType, sourceManager, repository, cloudSyncManager) as T
    }
}
