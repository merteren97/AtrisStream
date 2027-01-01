package com.atrishub.atrisstream.ui.screens.player

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.atrishub.atrisstream.core.database.preferences.UserPreferencesRepository
import com.atrishub.atrisstream.core.database.repository.AtrisRepository
import com.atrishub.atrisstream.core.model.Episode
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.PlayerLaunchArgs
import com.atrishub.atrisstream.core.model.StreamFormat
import com.atrishub.atrisstream.core.model.StreamResult
import com.atrishub.atrisstream.core.model.SubtitleAppearance
import com.atrishub.atrisstream.core.model.SubtitleTrack
import com.atrishub.atrisstream.core.model.WatchProgress
import com.atrishub.atrisstream.core.model.WatchProgressPolicy
import com.atrishub.atrisstream.core.sourceengine.SourceManager
import com.atrishub.atrisstream.sync.CloudSyncManager
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull

data class PlayerUiState(
    val launchArgs: PlayerLaunchArgs,
    val streamResult: StreamResult? = null,
    val isLoading: Boolean = true,
    val error: String? = null,
    val hasNextEpisode: Boolean = false,
    val isSearchingSubtitles: Boolean = false,
    val externalSubtitles: List<SubtitleTrack> = emptyList(),
    val subtitleSearchLang: String = "tr"
)

class PlayerViewModel(
    initialArgs: PlayerLaunchArgs,
    private val sourceManager: SourceManager,
    private val repository: AtrisRepository,
    private val preferencesRepository: UserPreferencesRepository,
    private val appScope: CoroutineScope,
    private val cloudSyncManager: CloudSyncManager? = null
) : ViewModel() {

    private var hasUnsyncedProgress: Boolean = false

    private fun resolveCloudSync(): CloudSyncManager? =
        cloudSyncManager ?: CloudSyncManager.getActiveInstance()

    private val _uiState = MutableStateFlow(PlayerUiState(launchArgs = initialArgs))
    val uiState: StateFlow<PlayerUiState> = _uiState.asStateFlow()

    val subtitleAppearance: StateFlow<SubtitleAppearance> = preferencesRepository.subtitleAppearance
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), SubtitleAppearance())

    val preferredQuality: StateFlow<String> = preferencesRepository.preferredQuality
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "Auto")

    val preferredSubtitleLang: StateFlow<String> = preferencesRepository.preferredSubtitleLang
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "tr")

    val playerLayout: StateFlow<String> = preferencesRepository.playerLayout
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "center")

    val ambientVideo: StateFlow<Boolean> = preferencesRepository.ambientVideo
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), false)

    val autoPlayNext: StateFlow<Boolean> = preferencesRepository.autoPlayNext
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), true)

    val preferredAudioLang: StateFlow<String> = preferencesRepository.preferredAudioLang
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), "")

    private var seasonEpisodes: List<Episode> = emptyList()
    private var loadJob: Job? = null

    init {
        loadStreams(initialArgs)
    }

    fun retry() {
        loadStreams(_uiState.value.launchArgs)
    }

    fun updateSubtitleAppearance(appearance: SubtitleAppearance) {
        viewModelScope.launch {
            preferencesRepository.setSubtitleAppearance(appearance)
        }
    }

    fun rememberSubtitleLang(lang: String) {
        val clean = lang.trim().lowercase()
        if (clean.isEmpty() || clean == "und") return
        viewModelScope.launch {
            preferencesRepository.setPreferredSubtitleLang(clean)
        }
    }

    fun updatePlayerLayout(layoutKey: String) {
        viewModelScope.launch {
            preferencesRepository.setPlayerLayout(layoutKey)
        }
    }

    fun updateAmbientVideo(enabled: Boolean) {
        viewModelScope.launch {
            preferencesRepository.setAmbientVideo(enabled)
        }
    }

    fun updateAutoPlayNext(enabled: Boolean) {
        viewModelScope.launch {
            preferencesRepository.setAutoPlayNext(enabled)
        }
    }

    fun updatePreferredAudioLang(lang: String) {
        viewModelScope.launch {
            preferencesRepository.setPreferredAudioLang(lang.trim().lowercase())
        }
    }

    fun searchExternalSubtitles(lang: String = _uiState.value.subtitleSearchLang) {
        val args = _uiState.value.launchArgs
        val baseTitle = args.title.substringBefore(" • S").trim().ifEmpty { args.title }
        _uiState.value = _uiState.value.copy(
            isSearchingSubtitles = true,
            subtitleSearchLang = lang
        )
        viewModelScope.launch {
            val found = runCatching {
                val canonical = repository.findCanonicalId(args.sourceId, args.mediaId)?.let { cid ->
                    repository.getAllCanonicalMedia().firstOrNull { it.canonicalId == cid }
                }
                val watchlistItem = repository.getWatchlistItem(args.sourceId, args.mediaId)
                val extIds = canonical?.externalIds ?: watchlistItem?.externalIds
                sourceManager.searchExternalSubtitles(
                    title = baseTitle,
                    mediaType = args.type,
                    season = args.seasonNumber,
                    episode = args.episodeNumber,
                    anilistId = extIds?.anilistId,
                    imdbId = extIds?.imdbId,
                    lang = lang
                )
            }.getOrDefault(emptyList())

            _uiState.value = _uiState.value.copy(
                isSearchingSubtitles = false,
                externalSubtitles = found
            )
        }
    }

    fun saveProgress(positionMs: Long, durationMs: Long, isEnded: Boolean = false) {
        val args = _uiState.value.launchArgs
        if (durationMs <= 0L || args.type == MediaType.LIVE) return

        val completed = WatchProgressPolicy.isPlaybackCompleted(positionMs, durationMs, isEnded)
        if (!completed && positionMs < WatchProgressPolicy.MIN_RESUME_POSITION_MS) return

        val savedPositionMs = if (isEnded) durationMs else positionMs
        hasUnsyncedProgress = true
        appScope.launch {
            repository.upsertWatchProgress(
                WatchProgress(
                    mediaId = args.mediaId,
                    sourceId = args.sourceId,
                    type = args.type,
                    title = args.title,
                    posterUrl = args.posterUrl,
                    seasonNumber = args.seasonNumber,
                    episodeNumber = args.episodeNumber,
                    positionMs = savedPositionMs,
                    durationMs = durationMs,
                    isCompleted = completed,
                    updatedAt = System.currentTimeMillis()
                )
            )
            if (isEnded || completed) {
                hasUnsyncedProgress = false
                resolveCloudSync()?.scheduleAutoSync("player_completed")
            }
        }
    }

    override fun onCleared() {
        if (hasUnsyncedProgress) {
            hasUnsyncedProgress = false
            resolveCloudSync()?.scheduleAutoSync("player_exit", delayMs = 1_500L)
        }
        super.onCleared()
    }

    fun playNextEpisode() {
        val current = _uiState.value.launchArgs
        val currentEpNum = current.episodeNumber ?: return
        val nextEp = seasonEpisodes.firstOrNull { it.isReleased && it.episodeNumber == currentEpNum + 1 }
            ?: seasonEpisodes.firstOrNull { it.isReleased && it.episodeNumber > currentEpNum }
            ?: return

        hasUnsyncedProgress = false
        appScope.launch {
            repository.markWatchProgressCompleted(
                sourceId = current.sourceId,
                mediaId = current.mediaId,
                seasonNumber = current.seasonNumber,
                episodeNumber = current.episodeNumber
            )
            resolveCloudSync()?.scheduleAutoSync("player_next_episode")
        }

        val baseTitle = current.title.substringBefore(" • S")
        val nextArgs = current.copy(
            title = "$baseTitle • S${nextEp.seasonNumber}E${nextEp.episodeNumber}",
            posterUrl = nextEp.thumbnailUrl ?: current.posterUrl,
            seasonNumber = nextEp.seasonNumber,
            episodeNumber = nextEp.episodeNumber,
            resumePositionMs = 0L
        )
        loadStreams(nextArgs)
    }

    private fun loadStreams(args: PlayerLaunchArgs) {
        loadJob?.cancel()
        _uiState.value = _uiState.value.copy(
            launchArgs = args,
            streamResult = null,
            isLoading = true,
            error = null
        )

        loadJob = viewModelScope.launch {
            runCatching {
                val provider = sourceManager.getProvider(args.sourceId)
                    ?: error("Source '${args.sourceId}' not available")

                val seasonNum = args.seasonNumber
                val episodeNum = args.episodeNumber
                if ((args.type == MediaType.TV || args.type == MediaType.ANIME) &&
                    seasonNum != null && seasonEpisodes.isEmpty()
                ) {
                    seasonEpisodes = try {
                        withTimeoutOrNull(EPISODES_FETCH_TIMEOUT_MS) {
                            provider.getEpisodes(args.mediaId, seasonNum)
                        }.orEmpty()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Throwable) {
                        emptyList()
                    }
                }

                val hasNext = episodeNum != null &&
                    seasonEpisodes.any { it.isReleased && it.episodeNumber > episodeNum }

                val rawResult = withTimeout(STREAM_FETCH_TIMEOUT_MS) {
                    provider.getStreams(
                        mediaId = args.mediaId,
                        type = args.type,
                        season = args.seasonNumber,
                        episode = args.episodeNumber
                    )
                }
                if (rawResult.streams.isEmpty()) {
                    error("No playable streams returned by source.")
                }
                val sniffedStreams = if (rawResult.streams.any { it.format == StreamFormat.UNKNOWN }) {
                    coroutineScope {
                        rawResult.streams.map { stream ->
                            async(Dispatchers.IO) {
                                withTimeoutOrNull(SNIFF_TIMEOUT_MS) {
                                    sourceManager.sniffDisguisedHlsStream(stream)
                                } ?: stream
                            }
                        }.awaitAll()
                    }
                } else {
                    rawResult.streams
                }
                val result = rawResult.copy(streams = sniffedStreams)
                result to hasNext
            }.onSuccess { (result, hasNext) ->
                _uiState.value = _uiState.value.copy(
                    streamResult = result,
                    isLoading = false,
                    error = null,
                    hasNextEpisode = hasNext
                )
            }.onFailure { throwable ->
                if (throwable is CancellationException && throwable !is TimeoutCancellationException) {
                    throw throwable
                }
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    error = if (throwable is TimeoutCancellationException) {
                        "Source timed out while loading streams. Please retry."
                    } else {
                        throwable.message ?: "Failed to load stream"
                    }
                )
            }
        }
    }

    companion object {
        internal const val STREAM_FETCH_TIMEOUT_MS = 30_000L
        internal const val EPISODES_FETCH_TIMEOUT_MS = 10_000L
        internal const val SNIFF_TIMEOUT_MS = 8_000L
    }

    class Factory(
        private val initialArgs: PlayerLaunchArgs,
        private val sourceManager: SourceManager,
        private val repository: AtrisRepository,
        private val preferencesRepository: UserPreferencesRepository,
        private val appScope: CoroutineScope,
        private val cloudSyncManager: CloudSyncManager? = null
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            PlayerViewModel(initialArgs, sourceManager, repository, preferencesRepository, appScope, cloudSyncManager) as T
    }
}
