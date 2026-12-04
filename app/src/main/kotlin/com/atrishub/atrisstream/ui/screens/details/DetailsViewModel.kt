package com.atrishub.atrisstream.ui.screens.details

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.atrishub.atrisstream.core.database.repository.AtrisRepository
import com.atrishub.atrisstream.core.model.Episode
import com.atrishub.atrisstream.core.model.MediaDetails
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.WatchProgress
import com.atrishub.atrisstream.core.model.WatchlistItem
import com.atrishub.atrisstream.core.model.WatchlistTrackingPolicy
import com.atrishub.atrisstream.core.sourceengine.SourceManager
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class DetailsUiState(
    val details: MediaDetails? = null,
    val selectedSeasonNumber: Int = 1,
    val episodes: List<Episode> = emptyList(),
    val isLoadingEpisodes: Boolean = false,
    val latestProgress: WatchProgress? = null,
    val episodeProgressMap: Map<Pair<Int, Int>, WatchProgress> = emptyMap(),
    val isLoading: Boolean = true,
    val error: String? = null
)

class DetailsViewModel(
    private val sourceId: String,
    private val mediaId: String,
    private val mediaType: MediaType,
    private val sourceManager: SourceManager,
    private val repository: AtrisRepository
) : ViewModel() {

    private val _uiState = MutableStateFlow(DetailsUiState())
    val uiState: StateFlow<DetailsUiState> = _uiState.asStateFlow()

    val isSavedToWatchlist: StateFlow<Boolean> = repository.observeIsSaved(sourceId, mediaId)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), false)

    init {
        loadDetails()
    }

    fun loadDetails() {
        _uiState.value = _uiState.value.copy(isLoading = true, error = null)
        viewModelScope.launch {
            runCatching {
                val provider = sourceManager.getProvider(sourceId)
                    ?: error("Source '$sourceId' not found or disabled")
                val details = provider.getDetails(mediaId, mediaType)
                val latestProgress = repository.getLatestProgressForMedia(sourceId, mediaId)
                val episodeProgressMap = repository.getAllProgressForMedia(sourceId, mediaId)
                    .associateBy { (it.seasonNumber ?: -1) to (it.episodeNumber ?: -1) }
                Triple(details, latestProgress, episodeProgressMap)
            }.onSuccess { (details, latestProgress, episodeProgressMap) ->
                val targetSeason = latestProgress?.seasonNumber?.let { s ->
                    details.seasons.firstOrNull { it.seasonNumber == s }
                } ?: details.seasons.firstOrNull()
                val initialSeasonNum = targetSeason?.seasonNumber ?: 1
                val initialEpisodes = targetSeason?.episodes.orEmpty()

                _uiState.value = _uiState.value.copy(
                    details = details,
                    selectedSeasonNumber = initialSeasonNum,
                    episodes = initialEpisodes,
                    latestProgress = latestProgress,
                    episodeProgressMap = episodeProgressMap,
                    isLoading = false,
                    error = null
                )

                if ((details.type == MediaType.TV || details.type == MediaType.ANIME) &&
                    initialEpisodes.isEmpty() && details.seasons.isNotEmpty()
                ) {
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
        }
    }

    class Factory(
        private val sourceId: String,
        private val mediaId: String,
        private val mediaType: MediaType,
        private val sourceManager: SourceManager,
        private val repository: AtrisRepository
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            DetailsViewModel(sourceId, mediaId, mediaType, sourceManager, repository) as T
    }
}
