package com.atrishub.atrisstream.ui.screens.browse

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.atrishub.atrisstream.core.database.preferences.UserPreferencesRepository
import com.atrishub.atrisstream.core.database.repository.AtrisRepository
import com.atrishub.atrisstream.core.model.AddScheduleAnimeResult
import com.atrishub.atrisstream.core.model.AnimeScheduleItem
import com.atrishub.atrisstream.core.model.AnimeScheduleResponse
import com.atrishub.atrisstream.core.model.AnimeSeason
import com.atrishub.atrisstream.core.model.BrowseFilter
import com.atrishub.atrisstream.core.model.BrowsePreset
import com.atrishub.atrisstream.core.model.MediaCard
import com.atrishub.atrisstream.core.model.MediaProvider
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.WatchlistItem
import com.atrishub.atrisstream.core.sourceengine.SourceManager
import com.atrishub.atrisstream.core.sourceengine.schedule.AnimeScheduleService
import com.atrishub.atrisstream.core.sourceengine.schedule.ConservativeAnimeMatcher
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

enum class BrowseTab {
    DISCOVER,
    SEASONAL,
    SCHEDULE
}

data class BrowseUiState(
    val mediaType: MediaType = MediaType.MOVIE,
    val activeTab: BrowseTab = BrowseTab.DISCOVER,
    val providers: List<MediaProvider> = emptyList(),
    val selectedSourceId: String? = null,
    val presets: List<BrowsePreset> = emptyList(),
    val selectedPresetId: String? = null,
    val items: List<MediaCard> = emptyList(),
    val currentPage: Int = 1,
    val hasNextPage: Boolean = false,
    val isLoading: Boolean = true,
    val isLoadingMore: Boolean = false,
    val error: String? = null,
    // Anime Seasonal & Weekly Schedule state
    val selectedSeason: AnimeSeason = AnimeScheduleService.currentSeasonAndYear().first,
    val selectedSeasonYear: Int = AnimeScheduleService.currentSeasonAndYear().second,
    val seasonalItems: List<AnimeScheduleItem> = emptyList(),
    val isLoadingSeasonal: Boolean = false,
    val seasonalError: String? = null,
    val scheduleItems: List<AnimeScheduleItem> = emptyList(),
    val isLoadingSchedule: Boolean = false,
    val scheduleError: String? = null,
    val selectedDayOfWeek: Int? = null, // null = All, 1..7 = Mon..Sun
    val onlyWatchlistSchedule: Boolean = false,
    val addingScheduleItemId: String? = null,
    val lastFocusedScheduleItemId: String? = null,
    val lastFocusedDiscoverKey: String? = null
)

class BrowseViewModel(
    private val mediaType: MediaType,
    private val observeProviders: () -> Flow<List<MediaProvider>>,
    private val observePrimarySourceId: () -> Flow<String> = { flowOf("") },
    private val fetchSeasonalAnime: suspend (AnimeSeason, Int, Boolean) -> AnimeScheduleResponse = { s, y, _ ->
        AnimeScheduleResponse(season = s, year = y)
    },
    private val fetchWeeklySchedule: suspend (Boolean) -> AnimeScheduleResponse = { AnimeScheduleResponse() },
    private val addScheduleAnime: suspend (AnimeScheduleItem, String?) -> AddScheduleAnimeResult = { _, _ ->
        AddScheduleAnimeResult(added = false)
    },
    private val removeScheduleAnime: suspend (AnimeScheduleItem) -> Boolean = { false },
    private val observeWatchlist: () -> Flow<List<WatchlistItem>> = { emptyFlow() }
) : ViewModel() {

    constructor(
        mediaType: MediaType,
        sourceManager: SourceManager,
        preferencesRepository: UserPreferencesRepository,
        repository: AtrisRepository
    ) : this(
        mediaType = mediaType,
        observeProviders = sourceManager::observeEnabledProviders,
        observePrimarySourceId = { preferencesRepository.getPrimarySourceIdFlow(mediaType) },
        fetchSeasonalAnime = sourceManager::getSeasonalAnime,
        fetchWeeklySchedule = sourceManager::getWeeklyAnimeSchedule,
        addScheduleAnime = sourceManager::addScheduleAnimeToWatchlist,
        removeScheduleAnime = { item ->
            removeScheduleItemFromRepository(repository, item)
        },
        observeWatchlist = repository::observeWatchlist
    )

    private val _uiState = MutableStateFlow(BrowseUiState(mediaType = mediaType))
    val uiState: StateFlow<BrowseUiState> = _uiState.asStateFlow()

    private var userSelectedSourceId: String? = null
    private var seasonalLoaded = false
    private var scheduleLoaded = false
    private var hasWatchlistSnapshot = false
    private var latestAnimeWatchlist: List<WatchlistItem> = emptyList()

    init {
        if (mediaType == MediaType.ANIME) {
            viewModelScope.launch {
                observeWatchlist().collectLatest { allWatchlist ->
                    val animeWatchlist = allWatchlist.filter { it.type == MediaType.ANIME }
                    latestAnimeWatchlist = animeWatchlist
                    hasWatchlistSnapshot = true
                    _uiState.value = _uiState.value.copy(
                        seasonalItems = applyWatchlistState(_uiState.value.seasonalItems, animeWatchlist),
                        scheduleItems = applyWatchlistState(_uiState.value.scheduleItems, animeWatchlist)
                    )
                }
            }
        }
        viewModelScope.launch {
            combine(observeProviders(), observePrimarySourceId()) { allProviders, primaryId ->
                allProviders to primaryId
            }.collectLatest { (allProviders, primaryId) ->
                val candidates = allProviders.filter { mediaType in it.manifest.supportedTypes }
                val nextId = candidates.firstOrNull { it.manifest.id == userSelectedSourceId }?.manifest?.id
                    ?: candidates.firstOrNull { it.manifest.id == primaryId }?.manifest?.id
                    ?: candidates.firstOrNull()?.manifest?.id
                val activeProvider = candidates.firstOrNull { it.manifest.id == nextId }
                val presets = activeProvider?.let { runCatching { it.getBrowsePresets(mediaType) }.getOrDefault(emptyList()) }
                    .orEmpty()
                val defaultPreset = presets.firstOrNull { it.isDefault }?.id ?: presets.firstOrNull()?.id
                _uiState.value = _uiState.value.copy(
                    providers = candidates,
                    selectedSourceId = nextId,
                    presets = presets,
                    selectedPresetId = defaultPreset
                )
                loadPage(candidates, nextId, presetId = defaultPreset, page = 1, append = false)
            }
        }
    }

    fun selectTab(tab: BrowseTab) {
        if (_uiState.value.activeTab == tab) return
        _uiState.value = _uiState.value.copy(activeTab = tab)
        if (tab == BrowseTab.SEASONAL && !seasonalLoaded) {
            loadSeasonal(forceRefresh = false)
        } else if (tab == BrowseTab.SCHEDULE && !scheduleLoaded) {
            loadSchedule(forceRefresh = false)
        }
    }

    fun selectSource(sourceId: String) {
        userSelectedSourceId = sourceId
        if (_uiState.value.selectedSourceId == sourceId) return
        val provider = _uiState.value.providers.firstOrNull { it.manifest.id == sourceId }
        val presets = provider?.let { runCatching { it.getBrowsePresets(mediaType) }.getOrDefault(emptyList()) }
            .orEmpty()
        val defaultPreset = presets.firstOrNull { it.isDefault }?.id ?: presets.firstOrNull()?.id
        _uiState.value = _uiState.value.copy(
            selectedSourceId = sourceId,
            presets = presets,
            selectedPresetId = defaultPreset
        )
        viewModelScope.launch {
            loadPage(_uiState.value.providers, sourceId, presetId = defaultPreset, page = 1, append = false)
        }
    }

    fun selectPreset(presetId: String) {
        if (_uiState.value.selectedPresetId == presetId) return
        _uiState.value = _uiState.value.copy(selectedPresetId = presetId)
        viewModelScope.launch {
            loadPage(
                providers = _uiState.value.providers,
                sourceId = _uiState.value.selectedSourceId,
                presetId = presetId,
                page = 1,
                append = false
            )
        }
    }

    fun loadMore() {
        val state = _uiState.value
        if (state.isLoading || state.isLoadingMore || !state.hasNextPage) return
        viewModelScope.launch {
            loadPage(
                providers = state.providers,
                sourceId = state.selectedSourceId,
                presetId = state.selectedPresetId,
                page = state.currentPage + 1,
                append = true
            )
        }
    }

    fun retry() {
        val state = _uiState.value
        when (state.activeTab) {
            BrowseTab.DISCOVER -> viewModelScope.launch {
                loadPage(
                    providers = state.providers,
                    sourceId = state.selectedSourceId,
                    presetId = state.selectedPresetId,
                    page = 1,
                    append = false
                )
            }
            BrowseTab.SEASONAL -> loadSeasonal(forceRefresh = true)
            BrowseTab.SCHEDULE -> loadSchedule(forceRefresh = true)
        }
    }

    fun selectSeason(season: AnimeSeason, year: Int = _uiState.value.selectedSeasonYear) {
        if (_uiState.value.selectedSeason == season && _uiState.value.selectedSeasonYear == year && seasonalLoaded) return
        _uiState.value = _uiState.value.copy(
            selectedSeason = season,
            selectedSeasonYear = year
        )
        loadSeasonal(forceRefresh = false)
    }

    fun selectDayOfWeek(day: Int?) {
        _uiState.value = _uiState.value.copy(selectedDayOfWeek = day)
    }

    fun toggleOnlyWatchlistSchedule() {
        _uiState.value = _uiState.value.copy(
            onlyWatchlistSchedule = !_uiState.value.onlyWatchlistSchedule
        )
    }

    fun setLastFocusedScheduleItem(itemId: String?) {
        if (_uiState.value.lastFocusedScheduleItemId == itemId) return
        _uiState.value = _uiState.value.copy(lastFocusedScheduleItemId = itemId)
    }

    fun setLastFocusedDiscoverKey(key: String?) {
        if (_uiState.value.lastFocusedDiscoverKey == key) return
        _uiState.value = _uiState.value.copy(lastFocusedDiscoverKey = key)
    }

    fun toggleScheduleWatchlist(item: AnimeScheduleItem) {
        if (item.inWatchlist) {
            removeScheduleItemFromWatchlist(item)
        } else {
            addScheduleItemToWatchlist(item)
        }
    }

    fun removeScheduleItemFromWatchlist(item: AnimeScheduleItem) {
        if (_uiState.value.addingScheduleItemId != null) return
        _uiState.value = _uiState.value.copy(addingScheduleItemId = item.id)
        viewModelScope.launch {
            runCatching {
                removeScheduleAnime(item)
            }.onSuccess {
                // The repository flow is authoritative, including other saved sources.
                _uiState.value = _uiState.value.copy(addingScheduleItemId = null)
            }.onFailure { err ->
                if (err is CancellationException) throw err
                _uiState.value = _uiState.value.copy(addingScheduleItemId = null)
            }
        }
    }

    fun addScheduleItemToWatchlist(item: AnimeScheduleItem) {
        if (_uiState.value.addingScheduleItemId != null) return
        _uiState.value = _uiState.value.copy(addingScheduleItemId = item.id)
        viewModelScope.launch {
            runCatching {
                addScheduleAnime(item, _uiState.value.selectedSourceId)
            }.onSuccess { result ->
                if (result.added) {
                    val markAdded: (AnimeScheduleItem) -> AnimeScheduleItem = { cur ->
                        if (cur.id == item.id) {
                            cur.copy(
                                inWatchlist = true,
                                linkedSourceId = result.linkedSourceId,
                                linkedMediaId = result.linkedMediaId
                            )
                        } else cur
                    }
                    _uiState.value = _uiState.value.copy(
                        seasonalItems = _uiState.value.seasonalItems.map(markAdded),
                        scheduleItems = _uiState.value.scheduleItems.map(markAdded),
                        addingScheduleItemId = null
                    )
                } else {
                    _uiState.value = _uiState.value.copy(addingScheduleItemId = null)
                }
            }.onFailure { err ->
                if (err is CancellationException) throw err
                _uiState.value = _uiState.value.copy(addingScheduleItemId = null)
            }
        }
    }

    private var seasonalJob: kotlinx.coroutines.Job? = null

    private fun loadSeasonal(forceRefresh: Boolean) {
        seasonalJob?.cancel()
        val state = _uiState.value
        _uiState.value = state.copy(isLoadingSeasonal = true, seasonalError = null)
        seasonalJob = viewModelScope.launch {
            runCatching {
                fetchSeasonalAnime(state.selectedSeason, state.selectedSeasonYear, forceRefresh)
            }.onSuccess { response ->
                if (!kotlinx.coroutines.currentCoroutineContext().isActive) return@launch
                seasonalLoaded = true
                val annotatedItems = if (hasWatchlistSnapshot) {
                    applyWatchlistState(response.items, latestAnimeWatchlist)
                } else {
                    response.items
                }
                _uiState.value = _uiState.value.copy(
                    seasonalItems = annotatedItems,
                    isLoadingSeasonal = false,
                    seasonalError = null
                )
            }.onFailure { err ->
                if (err is CancellationException) throw err
                _uiState.value = _uiState.value.copy(
                    isLoadingSeasonal = false,
                    seasonalError = err.message ?: "Failed to load seasonal anime"
                )
            }
        }
    }

    private fun loadSchedule(forceRefresh: Boolean) {
        _uiState.value = _uiState.value.copy(isLoadingSchedule = true, scheduleError = null)
        viewModelScope.launch {
            runCatching {
                fetchWeeklySchedule(forceRefresh)
            }.onSuccess { response ->
                scheduleLoaded = true
                val annotatedItems = if (hasWatchlistSnapshot) {
                    applyWatchlistState(response.items, latestAnimeWatchlist)
                } else {
                    response.items
                }
                _uiState.value = _uiState.value.copy(
                    scheduleItems = annotatedItems,
                    isLoadingSchedule = false,
                    scheduleError = null
                )
            }.onFailure { err ->
                if (err is CancellationException) throw err
                _uiState.value = _uiState.value.copy(
                    isLoadingSchedule = false,
                    scheduleError = err.message ?: "Failed to load airing schedule"
                )
            }
        }
    }

    private suspend fun loadPage(
        providers: List<MediaProvider>,
        sourceId: String?,
        presetId: String?,
        page: Int,
        append: Boolean
    ) {
        val provider = providers.firstOrNull { it.manifest.id == sourceId }
        if (provider == null) {
            _uiState.value = _uiState.value.copy(
                items = emptyList(),
                isLoading = false,
                isLoadingMore = false,
                hasNextPage = false,
                error = null
            )
            return
        }

        _uiState.value = if (append) {
            _uiState.value.copy(isLoadingMore = true, error = null)
        } else {
            _uiState.value.copy(isLoading = true, items = emptyList(), error = null)
        }

        runCatching {
            if (presetId.isNullOrBlank()) {
                provider.browse(mediaType, page)
            } else {
                provider.browseFiltered(mediaType, page, BrowseFilter(presetId = presetId))
            }
        }.onSuccess { paged ->
            val combined = if (append) {
                (_uiState.value.items + paged.items)
                    .distinctBy { "${it.sourceId}_${it.type.name}_${it.id}" }
                    .take(MAX_BROWSE_ITEMS)
            } else {
                paged.items
                    .distinctBy { "${it.sourceId}_${it.type.name}_${it.id}" }
                    .take(MAX_BROWSE_ITEMS)
            }
            _uiState.value = _uiState.value.copy(
                items = combined,
                currentPage = paged.page,
                hasNextPage = paged.hasNextPage && combined.size < MAX_BROWSE_ITEMS,
                isLoading = false,
                isLoadingMore = false,
                error = null
            )
        }.onFailure { throwable ->
            if (throwable is CancellationException) throw throwable
            _uiState.value = _uiState.value.copy(
                isLoading = false,
                isLoadingMore = false,
                error = throwable.message ?: "Failed to load catalog"
            )
        }
    }

    companion object {
        const val MAX_BROWSE_ITEMS = 200

        private fun applyWatchlistState(
            items: List<AnimeScheduleItem>,
            watchlist: List<WatchlistItem>
        ): List<AnimeScheduleItem> {
            if (items.isEmpty()) return items
            return items.map { item ->
                val matched = watchlist.firstOrNull { wl -> matchesScheduleItem(wl, item) }
                if (matched != null) {
                    val linkedSource = matched.sourceId.takeIf { it != SourceManager.PENDING_SCHEDULE_SOURCE_ID }
                    val linkedMedia = matched.mediaId.takeIf { matched.sourceId != SourceManager.PENDING_SCHEDULE_SOURCE_ID }
                    item.copy(
                        inWatchlist = true,
                        linkedSourceId = linkedSource,
                        linkedMediaId = linkedMedia
                    )
                } else if (item.inWatchlist || item.linkedSourceId != null || item.linkedMediaId != null) {
                    item.copy(
                        inWatchlist = false,
                        linkedSourceId = null,
                        linkedMediaId = null
                    )
                } else {
                    item
                }
            }
        }

        private fun matchesScheduleItem(wl: WatchlistItem, item: AnimeScheduleItem): Boolean =
            ConservativeAnimeMatcher.matches(wl, item)

        private suspend fun removeScheduleItemFromRepository(
            repository: AtrisRepository,
            item: AnimeScheduleItem
        ): Boolean {
            val allAnime = repository.getAllWatchlistItems().filter { it.type == MediaType.ANIME }
            val target = allAnime.firstOrNull { wl ->
                wl.sourceId == item.linkedSourceId && wl.mediaId == item.linkedMediaId
            } ?: allAnime.singleOrNull { wl -> matchesScheduleItem(wl, item) }
                ?: return false
            repository.removeFromWatchlist(target.sourceId, target.mediaId)
            return true
        }
    }

    class Factory(
        private val mediaType: MediaType,
        private val sourceManager: SourceManager,
        private val preferencesRepository: UserPreferencesRepository,
        private val repository: AtrisRepository
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            BrowseViewModel(mediaType, sourceManager, preferencesRepository, repository) as T
    }
}
