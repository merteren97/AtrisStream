package com.atrishub.atrisstream.core.sourceengine

import com.atrishub.atrisstream.core.database.preferences.UserPreferencesRepository
import com.atrishub.atrisstream.core.database.repository.AtrisRepository
import com.atrishub.atrisstream.core.model.AddScheduleAnimeResult
import com.atrishub.atrisstream.core.model.AnimeScheduleItem
import com.atrishub.atrisstream.core.model.AnimeScheduleResponse
import com.atrishub.atrisstream.core.model.AnimeSeason
import com.atrishub.atrisstream.core.model.BrowseFilter
import com.atrishub.atrisstream.core.model.BrowsePreset
import com.atrishub.atrisstream.core.model.Episode
import com.atrishub.atrisstream.core.model.ExternalIds
import com.atrishub.atrisstream.core.model.InstalledSource
import com.atrishub.atrisstream.core.model.MediaCard
import com.atrishub.atrisstream.core.model.MediaProvider
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.PagedResult
import com.atrishub.atrisstream.core.model.ProviderManifest
import com.atrishub.atrisstream.core.model.RepoCatalogSource
import com.atrishub.atrisstream.core.model.RepoSourceInstallState
import com.atrishub.atrisstream.core.model.Season
import com.atrishub.atrisstream.core.model.SourceDriverType
import com.atrishub.atrisstream.core.model.SourceRepository
import com.atrishub.atrisstream.core.model.SourceRepositoryView
import com.atrishub.atrisstream.core.model.SourceSwitchCandidate
import com.atrishub.atrisstream.core.model.SourceSwitchResult
import com.atrishub.atrisstream.core.model.WatchlistItem
import com.atrishub.atrisstream.core.model.WatchlistTrackingPolicy
import com.atrishub.atrisstream.core.network.AtrisNetworkClient
import com.atrishub.atrisstream.core.sourceengine.animex.AnimeXProvider
import com.atrishub.atrisstream.core.sourceengine.driver.JsPluginProvider
import com.atrishub.atrisstream.core.sourceengine.driver.JsonManifestProvider
import com.atrishub.atrisstream.core.sourceengine.movy.MovyProvider
import com.atrishub.atrisstream.core.sourceengine.reanime.ReAnimeProvider
import com.atrishub.atrisstream.core.sourceengine.schedule.AnimeScheduleService
import com.atrishub.atrisstream.core.sourceengine.schedule.ConservativeAnimeMatcher
import com.atrishub.atrisstream.core.sourceengine.subtitles.ExternalSubtitleSearch
import com.atrishub.atrisstream.core.sourceengine.schedule.TitleMatcher
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import java.io.Closeable
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

data class SourceHealthResult(
    val ok: Boolean,
    val latencyMs: Long,
    val itemCount: Int,
    val error: String? = null
)

class SourceManager(
    private val networkClient: AtrisNetworkClient,
    private val repository: AtrisRepository,
    private val preferencesRepository: UserPreferencesRepository? = null,
    private val isLowRamDevice: Boolean = false
) {
    private data class CachedProvider(
        val configKey: String,
        val provider: MediaProvider,
        val isJsPlugin: Boolean = false,
        @Volatile var lastUsedAtMs: Long = System.currentTimeMillis()
    )

    private val cacheLock = Any()
    private val providerCache = ConcurrentHashMap<String, CachedProvider>()
    private val scheduleService = AnimeScheduleService(networkClient, repository)
    internal val maxCachedJsProviders: Int = if (isLowRamDevice) 3 else 6

    suspend fun initialize() {
        val prefs = preferencesRepository
        if (prefs == null || !prefs.legacyBuiltInsMigrated.first()) {
            repository.migrateLegacyBuiltInSources(LEGACY_BUILTIN_ID_MAP)
            prefs?.setLegacyBuiltInsMigrated(true)
        }
        migrateLegacyPrimaryPreferences()
        seedDefaultRepositoryIfNeeded()
        runCatching { hydrateMissingRawConfigs() }
    }

    private suspend fun migrateLegacyPrimaryPreferences() {
        val prefs = preferencesRepository ?: return
        val moviePrimary = prefs.primaryMovieSourceId.first()
        LEGACY_BUILTIN_ID_MAP[moviePrimary]?.let { prefs.setPrimaryMovieSourceId(it) }

        val tvPrimary = prefs.primaryTvSourceId.first()
        LEGACY_BUILTIN_ID_MAP[tvPrimary]?.let { prefs.setPrimaryTvSourceId(it) }

        val animePrimary = prefs.primaryAnimeSourceId.first()
        LEGACY_BUILTIN_ID_MAP[animePrimary]?.let { prefs.setPrimaryAnimeSourceId(it) }
    }

    private suspend fun seedDefaultRepositoryIfNeeded() {
        val prefs = preferencesRepository ?: return
        if (prefs.defaultRepoSeeded.first()) return
        if (repository.getSourceRepositories().isNotEmpty()) {
            prefs.setDefaultRepoSeeded(true)
            return
        }
        val result = addSourceRepository(OFFICIAL_REPO_URL)
        result.onFailure { err ->
            if (err is CancellationException) throw err
            repository.upsertSourceRepository(
                SourceRepository(
                    url = OFFICIAL_REPO_URL,
                    name = "AtrisStream Official Sources",
                    addedAt = System.currentTimeMillis(),
                    lastSyncedAt = 0L,
                    lastError = err.message ?: err::class.simpleName ?: "Sync failed"
                ),
                cachedIndexJson = null
            )
        }
        prefs.setDefaultRepoSeeded(true)
    }

    fun observeSources(): Flow<List<InstalledSource>> =
        repository.observeAllSourcesMetadata().flowOn(Dispatchers.Default)

    fun observeSourceRepositories(): Flow<List<SourceRepositoryView>> =
        combine(
            repository.observeSourceRepositoriesWithCache(),
            repository.observeAllSourcesMetadata()
        ) { repos, sources ->
            val installedMap = sources.associateBy { it.id }
            repos.map { (repo, cachedJson) ->
                buildRepositoryView(repo, cachedJson, installedMap)
            }
        }.flowOn(Dispatchers.Default)

    fun observeEnabledProviders(): Flow<List<MediaProvider>> =
        repository.observeEnabledSources().map { sources ->
            sources.mapNotNull { buildProvider(it) }
        }.flowOn(Dispatchers.Default)

    suspend fun getProvider(sourceId: String): MediaProvider? = withContext(Dispatchers.IO) {
        val source = repository.getSourceById(sourceId) ?: return@withContext null
        val hydrated = if (needsRawConfigHydration(source)) {
            hydrateSourceIfNeeded(source) ?: source
        } else {
            source
        }
        buildProvider(hydrated)
    }

    private fun needsRawConfigHydration(source: InstalledSource): Boolean =
        !source.isBuiltIn &&
            source.driverType != SourceDriverType.BUILTIN &&
            source.rawConfig.isNullOrBlank() &&
            (!source.manifestUrl.isNullOrBlank() || !source.repoUrl.isNullOrBlank())

    /**
     * Re-downloads missing plugin scripts / JSON configs for sources synced via Cloud Sync or LAN
     * without rawConfig payloads, preserving each source's enabled state and repo metadata.
     */
    suspend fun hydrateMissingRawConfigs(): Int = withContext(Dispatchers.IO) {
        val missing = repository.getAllSources().filter(::needsRawConfigHydration)
        if (missing.isEmpty()) return@withContext 0
        val semaphore = Semaphore(3)
        coroutineScope {
            missing.map { source ->
                async {
                    semaphore.withPermit {
                        if (hydrateSourceIfNeeded(source) != null) 1 else 0
                    }
                }
            }.awaitAll().sum()
        }
    }

    private suspend fun hydrateSourceIfNeeded(source: InstalledSource): InstalledSource? {
        if (!needsRawConfigHydration(source)) return source

        val repoUrl = source.repoUrl?.trim()?.takeIf { it.isNotEmpty() }
        val manifestUrl = source.manifestUrl?.trim()?.takeIf { it.isNotEmpty() }

        var hydrated: InstalledSource? = null
        if (repoUrl != null) {
            hydrated = installSourceFromRepo(repoUrl, source.id).getOrNull()
        }
        if (hydrated == null && manifestUrl != null) {
            hydrated = addSourceFromUrl(manifestUrl).getOrNull()
                ?.firstOrNull { it.id == source.id }
        }
        if (hydrated == null || hydrated.rawConfig.isNullOrBlank()) {
            return null
        }

        val needsMetadataRestore =
            hydrated.enabled != source.enabled ||
                (hydrated.repoUrl.isNullOrBlank() && repoUrl != null) ||
                (hydrated.manifestUrl.isNullOrBlank() && manifestUrl != null)
        if (needsMetadataRestore) {
            val restored = hydrated.copy(
                enabled = source.enabled,
                repoUrl = hydrated.repoUrl?.takeIf { it.isNotBlank() } ?: repoUrl,
                manifestUrl = hydrated.manifestUrl?.takeIf { it.isNotBlank() } ?: manifestUrl
            )
            repository.upsertSource(restored)
            return restored
        }
        return hydrated
    }

    suspend fun getBrowsePresets(sourceId: String, type: MediaType): List<BrowsePreset> =
        withContext(Dispatchers.Default) {
            val provider = getProvider(sourceId) ?: return@withContext emptyList()
            runCatching { provider.getBrowsePresets(type) }.getOrDefault(emptyList())
        }

    suspend fun browseFiltered(
        sourceId: String,
        type: MediaType,
        page: Int = 1,
        filter: BrowseFilter? = null
    ): PagedResult<MediaCard> = withContext(Dispatchers.IO) {
        val provider = getProvider(sourceId) ?: return@withContext PagedResult(emptyList(), page, false)
        provider.browseFiltered(type, page, filter)
    }

    suspend fun searchSourceSwitchCandidates(
        currentSourceId: String,
        currentMediaId: String,
        mediaType: MediaType,
        title: String,
        altTitles: List<String> = emptyList(),
        externalIds: ExternalIds? = null,
        year: Int? = null,
        targetSourceId: String? = null,
        customQuery: String? = null
    ): List<SourceSwitchCandidate> = coroutineScope {
        val enabledSources = repository.getAllSources().filter { src ->
            src.enabled &&
                mediaType in src.supportedTypes &&
                (targetSourceId == null || src.id == targetSourceId) &&
                (targetSourceId != null || src.id != currentSourceId)
        }
        if (enabledSources.isEmpty()) return@coroutineScope emptyList()

        val referenceTitles = (listOf(title) + altTitles)
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .distinct()
        val query = customQuery?.trim()?.takeIf { it.isNotEmpty() } ?: title.trim()
        if (query.isBlank()) return@coroutineScope emptyList()

        val semaphore = Semaphore(3)
        val candidates = enabledSources.map { source ->
            async {
                semaphore.withPermit {
                    runCatching {
                        val provider = buildProvider(source) ?: return@withPermit emptyList()
                        val searchResult = provider.search(query, 1)
                        searchResult.items
                            .filter { it.type == mediaType }
                            .filterNot { it.sourceId == currentSourceId && it.id == currentMediaId }
                            .take(10)
                            .map { card ->
                                val (score, isExactTitle) = TitleMatcher.bestMatchScore(
                                    referenceTitles = referenceTitles,
                                    referenceYear = year,
                                    candidateTitle = card.title,
                                    candidateYear = card.year
                                )
                                val anilistExact = externalIds?.anilistId != null &&
                                    card.id == externalIds.anilistId.toString()
                                val tmdbExact = externalIds?.tmdbId != null &&
                                    card.id == externalIds.tmdbId.toString()
                                val isExact = anilistExact || tmdbExact || isExactTitle
                                val finalScore = if (anilistExact || tmdbExact) 1.0 else score
                                val matchedBy = when {
                                    anilistExact -> "anilist_id"
                                    tmdbExact -> "tmdb_id"
                                    isExactTitle -> "title_exact"
                                    else -> "title_fuzzy"
                                }
                                SourceSwitchCandidate(
                                    sourceId = source.id,
                                    sourceName = source.name,
                                    mediaId = card.id,
                                    title = card.title,
                                    type = card.type,
                                    posterUrl = card.posterUrl,
                                    year = card.year,
                                    rating = card.rating,
                                    matchScore = finalScore,
                                    isExactMatch = isExact,
                                    matchedBy = matchedBy
                                )
                            }
                    }.getOrElse { err ->
                        if (err is CancellationException) throw err
                        emptyList()
                    }
                }
            }
        }.awaitAll().flatten()

        candidates.sortedWith(
            compareByDescending<SourceSwitchCandidate> { it.isExactMatch }
                .thenByDescending { it.matchScore }
                .thenByDescending { it.rating ?: 0.0 }
        )
    }

    suspend fun switchMediaSource(
        oldSourceId: String,
        oldMediaId: String,
        newSourceId: String,
        newMediaId: String,
        mediaType: MediaType,
        title: String,
        altTitles: List<String> = emptyList(),
        posterUrl: String? = null,
        year: Int? = null,
        externalIds: ExternalIds? = null
    ): SourceSwitchResult = repository.switchMediaSource(
        oldSourceId = oldSourceId,
        oldMediaId = oldMediaId,
        newSourceId = newSourceId,
        newMediaId = newMediaId,
        mediaType = mediaType,
        title = title,
        altTitles = altTitles,
        posterUrl = posterUrl,
        year = year,
        externalIds = externalIds
    )

    suspend fun searchExternalSubtitles(
        title: String,
        mediaType: MediaType,
        season: Int? = null,
        episode: Int? = null,
        anilistId: Long? = null,
        imdbId: String? = null,
        lang: String = "tr"
    ): List<com.atrishub.atrisstream.core.model.SubtitleTrack> =
        ExternalSubtitleSearch.search(
            networkClient = networkClient,
            title = title,
            mediaType = mediaType,
            season = season,
            episode = episode,
            anilistId = anilistId,
            imdbId = imdbId,
            lang = lang
        )

    fun sniffDisguisedHlsStream(stream: com.atrishub.atrisstream.core.model.StreamSource): com.atrishub.atrisstream.core.model.StreamSource {
        if (stream.format != com.atrishub.atrisstream.core.model.StreamFormat.UNKNOWN) return stream
        val cleanPath = stream.url.substringBefore('?').substringBefore('#').lowercase()
        if (cleanPath.endsWith(".m3u8") || cleanPath.endsWith(".mpd") || cleanPath.endsWith(".mp4") || cleanPath.endsWith(".mkv")) {
            return stream
        }
        val cleanUrl = stream.url.trim()
        if (!cleanUrl.startsWith("http://") && !cleanUrl.startsWith("https://")) return stream
        return runCatching {
            val reqBuilder = okhttp3.Request.Builder()
                .url(cleanUrl)
                .header("Range", "bytes=0-255")
            for ((k, v) in stream.headers) {
                if (!k.equals("X-Atris-Playlist-Xor-Key", ignoreCase = true)) {
                    reqBuilder.header(k, v)
                }
            }
            networkClient.baseClient.newCall(reqBuilder.build()).execute().use { resp ->
                val contentType = resp.header("Content-Type").orEmpty().lowercase()
                if (contentType.contains("mpegurl") || contentType.contains("m3u8")) {
                    return@use stream.copy(format = com.atrishub.atrisstream.core.model.StreamFormat.HLS)
                }
                val preview = resp.peekBody(256).string().trimStart()
                if (preview.startsWith("#EXTM3U")) {
                    stream.copy(format = com.atrishub.atrisstream.core.model.StreamFormat.HLS)
                } else {
                    stream
                }
            }
        }.getOrDefault(stream)
    }

    suspend fun getSeasonalAnime(
        season: AnimeSeason,
        year: Int,
        forceRefresh: Boolean = false
    ): AnimeScheduleResponse {
        val response = scheduleService.getSeasonalAnime(season, year, forceRefresh)
        return annotateScheduleWithWatchlist(response)
    }

    suspend fun getWeeklyAnimeSchedule(forceRefresh: Boolean = false): AnimeScheduleResponse {
        val response = scheduleService.getWeeklySchedule(forceRefresh)
        return annotateScheduleWithWatchlist(response)
    }

    private suspend fun annotateScheduleWithWatchlist(
        response: AnimeScheduleResponse
    ): AnimeScheduleResponse {
        val watchlist = repository.getAllWatchlistItems().filter { it.type == MediaType.ANIME }
        if (watchlist.isEmpty() || response.items.isEmpty()) return response

        val annotated = response.items.map { item ->
            val matched = watchlist.firstOrNull { wl ->
                matchesScheduleItem(wl, item)
            }
            if (matched != null) {
                item.copy(
                    inWatchlist = true,
                    linkedSourceId = matched.sourceId.takeIf { it != PENDING_SCHEDULE_SOURCE_ID },
                    linkedMediaId = matched.mediaId.takeIf { matched.sourceId != PENDING_SCHEDULE_SOURCE_ID }
                )
            } else {
                item
            }
        }
        return response.copy(items = annotated)
    }

    private fun matchesScheduleItem(wl: WatchlistItem, item: AnimeScheduleItem): Boolean =
        ConservativeAnimeMatcher.matches(wl, item)

    suspend fun addScheduleAnimeToWatchlist(
        item: AnimeScheduleItem,
        preferredSourceId: String? = null
    ): AddScheduleAnimeResult {
        val nowMs = System.currentTimeMillis()
        val existingWatchlist = repository.getAllWatchlistItems().filter { it.type == MediaType.ANIME }
        val existingPending = existingWatchlist.firstOrNull {
            it.sourceId == PENDING_SCHEDULE_SOURCE_ID && it.mediaId == item.id
        }
        val existingLinked = existingWatchlist.firstOrNull {
            it.sourceId != PENDING_SCHEDULE_SOURCE_ID && matchesScheduleItem(it, item)
        }

        if (existingLinked != null) {
            val updated = existingLinked.copy(
                externalIds = item.externalIds ?: existingLinked.externalIds,
                nextAiringAt = item.nextAiringAt ?: existingLinked.nextAiringAt,
                nextAiringEpisode = item.nextEpisode ?: existingLinked.nextAiringEpisode,
                posterUrl = existingLinked.posterUrl ?: item.posterUrl,
                year = existingLinked.year ?: item.year,
                rating = existingLinked.rating ?: item.rating
            )
            if (existingPending != null) {
                repository.removeFromWatchlist(PENDING_SCHEDULE_SOURCE_ID, item.id)
            }
            repository.upsertWatchlistItem(updated)
            return AddScheduleAnimeResult(
                added = true,
                watchlistItem = updated,
                linkedSourceId = updated.sourceId,
                linkedMediaId = updated.mediaId,
                isPending = false,
                candidates = emptyList(),
                status = AddScheduleAnimeResult.STATUS_MATCHED
            )
        }

        // Slow providers must not hold up a schedule-only save.
        suspend fun search(sourceId: String?) = searchSourceSwitchCandidates(
            currentSourceId = PENDING_SCHEDULE_SOURCE_ID,
            currentMediaId = item.id,
            mediaType = MediaType.ANIME,
            title = item.title,
            altTitles = item.altTitles,
            externalIds = item.externalIds,
            year = item.year,
            targetSourceId = sourceId
        )
        val candidates = withTimeoutOrNull(6_000L) {
            search(preferredSourceId).ifEmpty {
                if (preferredSourceId != null) search(null) else emptyList()
            }
        }.orEmpty()

        val bestExact = candidates.firstOrNull { it.isExactMatch }
        if (bestExact != null) {
            val saved = if (existingPending != null) {
                val switchResult = repository.switchMediaSource(
                    oldSourceId = PENDING_SCHEDULE_SOURCE_ID,
                    oldMediaId = item.id,
                    newSourceId = bestExact.sourceId,
                    newMediaId = bestExact.mediaId,
                    mediaType = MediaType.ANIME,
                    title = item.title,
                    altTitles = item.altTitles,
                    posterUrl = item.posterUrl ?: bestExact.posterUrl,
                    year = item.year ?: bestExact.year,
                    externalIds = item.externalIds
                )
                val migrated = repository.getWatchlistItem(bestExact.sourceId, bestExact.mediaId)
                (migrated ?: WatchlistItem(
                    mediaId = bestExact.mediaId,
                    sourceId = bestExact.sourceId,
                    type = MediaType.ANIME,
                    title = item.title,
                    posterUrl = item.posterUrl ?: bestExact.posterUrl,
                    year = item.year ?: bestExact.year,
                    rating = item.rating ?: bestExact.rating,
                    addedAt = existingPending.addedAt.takeIf { it > 0L } ?: nowMs,
                    canonicalId = switchResult.canonicalId,
                    externalIds = item.externalIds
                )).copy(
                    canonicalId = switchResult.canonicalId,
                    nextAiringAt = item.nextAiringAt,
                    nextAiringEpisode = item.nextEpisode,
                    externalIds = item.externalIds ?: migrated?.externalIds
                )
            } else {
                val canonicalId = repository.findCanonicalId(bestExact.sourceId, bestExact.mediaId)
                WatchlistItem(
                    mediaId = bestExact.mediaId,
                    sourceId = bestExact.sourceId,
                    type = MediaType.ANIME,
                    title = item.title,
                    posterUrl = item.posterUrl ?: bestExact.posterUrl,
                    year = item.year ?: bestExact.year,
                    rating = item.rating ?: bestExact.rating,
                    addedAt = nowMs,
                    canonicalId = canonicalId,
                    externalIds = item.externalIds,
                    nextAiringAt = item.nextAiringAt,
                    nextAiringEpisode = item.nextEpisode
                )
            }
            repository.upsertWatchlistItem(saved)
            return AddScheduleAnimeResult(
                added = true,
                watchlistItem = saved,
                linkedSourceId = bestExact.sourceId,
                linkedMediaId = bestExact.mediaId,
                isPending = false,
                candidates = candidates,
                status = AddScheduleAnimeResult.STATUS_MATCHED
            )
        }

        val pendingItem = (existingPending ?: WatchlistItem(
            mediaId = item.id,
            sourceId = PENDING_SCHEDULE_SOURCE_ID,
            type = MediaType.ANIME,
            title = item.title,
            posterUrl = item.posterUrl,
            year = item.year,
            rating = item.rating,
            addedAt = nowMs,
            externalIds = item.externalIds,
            nextAiringAt = item.nextAiringAt,
            nextAiringEpisode = item.nextEpisode
        )).copy(
            title = item.title,
            posterUrl = item.posterUrl ?: existingPending?.posterUrl,
            year = item.year ?: existingPending?.year,
            rating = item.rating ?: existingPending?.rating,
            externalIds = item.externalIds ?: existingPending?.externalIds,
            nextAiringAt = item.nextAiringAt ?: existingPending?.nextAiringAt,
            nextAiringEpisode = item.nextEpisode ?: existingPending?.nextAiringEpisode
        )
        repository.upsertWatchlistItem(pendingItem)
        val status = if (candidates.isNotEmpty()) {
            AddScheduleAnimeResult.STATUS_NEEDS_SELECTION
        } else {
            AddScheduleAnimeResult.STATUS_SAVED_PENDING
        }
        return AddScheduleAnimeResult(
            added = true,
            watchlistItem = pendingItem,
            isPending = true,
            candidates = candidates,
            status = status
        )
    }

    suspend fun linkScheduleAnimeCandidate(
        scheduleItem: AnimeScheduleItem,
        candidate: SourceSwitchCandidate
    ): SourceSwitchResult {
        val allWatchlist = repository.getAllWatchlistItems()
        val pendingRow = allWatchlist.firstOrNull {
            it.sourceId == PENDING_SCHEDULE_SOURCE_ID && it.mediaId == scheduleItem.id
        }
        val matchingRow = pendingRow ?: allWatchlist.firstOrNull {
            it.type == MediaType.ANIME && matchesScheduleItem(it, scheduleItem)
        }
        val oldSourceId = matchingRow?.sourceId ?: PENDING_SCHEDULE_SOURCE_ID
        val oldMediaId = matchingRow?.mediaId ?: scheduleItem.id

        val result = repository.switchMediaSource(
            oldSourceId = oldSourceId,
            oldMediaId = oldMediaId,
            newSourceId = candidate.sourceId,
            newMediaId = candidate.mediaId,
            mediaType = MediaType.ANIME,
            title = scheduleItem.title,
            altTitles = scheduleItem.altTitles,
            posterUrl = scheduleItem.posterUrl ?: candidate.posterUrl,
            year = scheduleItem.year ?: candidate.year,
            externalIds = scheduleItem.externalIds
        )
        if (pendingRow != null && (oldSourceId != PENDING_SCHEDULE_SOURCE_ID || oldMediaId != scheduleItem.id)) {
            repository.removeFromWatchlist(PENDING_SCHEDULE_SOURCE_ID, scheduleItem.id)
        }
        val existing = repository.getWatchlistItem(candidate.sourceId, candidate.mediaId)
        if (existing != null) {
            repository.upsertWatchlistItem(
                existing.copy(
                    canonicalId = result.canonicalId,
                    nextAiringAt = scheduleItem.nextAiringAt ?: existing.nextAiringAt,
                    nextAiringEpisode = scheduleItem.nextEpisode ?: existing.nextAiringEpisode,
                    externalIds = scheduleItem.externalIds ?: existing.externalIds
                )
            )
        } else {
            repository.upsertWatchlistItem(
                WatchlistItem(
                    mediaId = candidate.mediaId,
                    sourceId = candidate.sourceId,
                    type = MediaType.ANIME,
                    title = scheduleItem.title,
                    posterUrl = scheduleItem.posterUrl ?: candidate.posterUrl,
                    year = scheduleItem.year ?: candidate.year,
                    rating = scheduleItem.rating ?: candidate.rating,
                    addedAt = matchingRow?.addedAt?.takeIf { it > 0L } ?: System.currentTimeMillis(),
                    canonicalId = result.canonicalId,
                    externalIds = scheduleItem.externalIds,
                    nextAiringAt = scheduleItem.nextAiringAt,
                    nextAiringEpisode = scheduleItem.nextEpisode
                )
            )
        }
        return result
    }

    suspend fun refreshWatchlistNewEpisodes(trackSeries: Boolean): Int = coroutineScope {
        val items = repository.getAllWatchlistItems()
        val targets = items.filter { item ->
            item.type == MediaType.ANIME || (item.type == MediaType.TV && trackSeries)
        }
        if (targets.isEmpty()) return@coroutineScope 0

        val nowMs = System.currentTimeMillis()
        val weeklyScheduleItems = if (targets.any { it.type == MediaType.ANIME }) {
            runCatching { scheduleService.getWeeklySchedule(forceRefresh = false).items }
                .getOrDefault(emptyList())
        } else {
            emptyList()
        }

        val semaphore = Semaphore(3)
        val results = targets.map { item ->
            async {
                semaphore.withPermit {
                    runCatching {
                        val provider = getProvider(item.sourceId)
                        var hasNewFound = false
                        if (provider != null) {
                            val progressList = repository.getAllProgressForMedia(item.sourceId, item.mediaId)
                            val anchor = WatchlistTrackingPolicy.highestCompletedEpisode(progressList)
                                ?: item.lastWatchedEpisode?.let { (item.lastWatchedSeason ?: 1) to it }
                            val episodes = fetchRelevantEpisodesForWatchlist(
                                provider = provider,
                                mediaId = item.mediaId,
                                mediaType = item.type,
                                anchorSeason = anchor?.first,
                                anchorEpisode = anchor?.second
                            )
                            val updated = WatchlistTrackingPolicy.evaluateWatchlistUpdate(
                                item = item,
                                releasedEpisodes = episodes,
                                progressList = progressList,
                                nowMs = nowMs
                            )
                            if (updated != item) {
                                repository.upsertWatchlistItem(updated)
                            }
                            val pairs = WatchlistTrackingPolicy.normalizeReleasedEpisodes(episodes)
                            repository.saveWatchlistCachedEpisodes(item.sourceId, item.mediaId, pairs)
                            hasNewFound = updated.hasNewEpisode && !item.hasNewEpisode
                        }

                        if (item.type == MediaType.ANIME && (item.nextAiringAt ?: 0L) <= nowMs) {
                            val resolved = scheduleService.resolveWatchlistNextAiring(item, weeklyScheduleItems)
                            if (resolved != null) {
                                repository.updateWatchlistNextAiring(
                                    sourceId = item.sourceId,
                                    mediaId = item.mediaId,
                                    nextAiringAt = resolved.nextAiringAt,
                                    nextAiringEpisode = resolved.nextAiringEpisode,
                                    externalIds = resolved.externalIds,
                                    nowMs = nowMs,
                                    clearPastAiring = resolved.isConfirmedFinished
                                )
                            }
                        }

                        hasNewFound
                    }.getOrElse { err ->
                        if (err is CancellationException) throw err
                        false
                    }
                }
            }
        }.awaitAll()

        results.count { it }
    }

    /**
     * Refreshes `nextAiringAt` and `nextAiringEpisode` for watchlist anime whose airing time
     * is missing or already in the past, using conservative matching without overwriting
     * episode progress or watchlist metadata.
     */
    suspend fun refreshWatchlistAiringSchedule(forceRefresh: Boolean = false): Int = coroutineScope {
        val nowMs = System.currentTimeMillis()
        val targets = repository.getAllWatchlistItems().filter { item ->
            item.type == MediaType.ANIME && (item.nextAiringAt ?: 0L) <= nowMs
        }
        if (targets.isEmpty()) return@coroutineScope 0

        val weeklyScheduleItems = runCatching {
            scheduleService.getWeeklySchedule(forceRefresh = forceRefresh).items
        }.getOrDefault(emptyList())

        val semaphore = Semaphore(3)
        val updatedCounts = targets.map { item ->
            async {
                semaphore.withPermit {
                    runCatching {
                        val resolved = scheduleService.resolveWatchlistNextAiring(item, weeklyScheduleItems)
                            ?: return@withPermit false
                        repository.updateWatchlistNextAiring(
                            sourceId = item.sourceId,
                            mediaId = item.mediaId,
                            nextAiringAt = resolved.nextAiringAt,
                            nextAiringEpisode = resolved.nextAiringEpisode,
                            externalIds = resolved.externalIds,
                            nowMs = nowMs,
                            clearPastAiring = resolved.isConfirmedFinished
                        )
                    }.getOrElse { err ->
                        if (err is CancellationException) throw err
                        false
                    }
                }
            }
        }.awaitAll()

        updatedCounts.count { it }
    }

    private suspend fun getSeasonEpisodesStrict(
        provider: MediaProvider,
        mediaId: String,
        season: Season
    ): List<Episode> {
        if (season.episodes.isNotEmpty()) return season.episodes
        return provider.getEpisodes(mediaId, season.seasonNumber)
    }

    private suspend fun fetchRelevantEpisodesForWatchlist(
        provider: MediaProvider,
        mediaId: String,
        mediaType: MediaType,
        anchorSeason: Int?,
        anchorEpisode: Int?
    ): List<Episode> {
        val details = provider.getDetails(mediaId, mediaType)
        val seasons = details.seasons
            .filter { it.seasonNumber > 0 }
            .sortedBy { it.seasonNumber }

        if (seasons.isEmpty()) {
            return provider.getEpisodes(mediaId, 1)
        }

        val episodes = mutableListOf<Episode>()
        val ws = anchorSeason?.takeIf { it > 0 }
        if (ws != null) {
            val idx = seasons.indexOfFirst { it.seasonNumber == ws }
            if (idx >= 0) {
                val seasonEps = getSeasonEpisodesStrict(provider, mediaId, seasons[idx])
                val anchorEp = anchorEpisode ?: 0
                val hasNextInSameSeason = seasonEps.any {
                    it.isReleased && it.seasonNumber == ws && it.episodeNumber > anchorEp
                }
                episodes += seasonEps
                if (!hasNextInSameSeason && idx + 1 < seasons.size) {
                    episodes += getSeasonEpisodesStrict(provider, mediaId, seasons[idx + 1])
                }
            } else {
                val nextSeason = seasons.firstOrNull { it.seasonNumber > ws }
                if (nextSeason != null) {
                    episodes += getSeasonEpisodesStrict(provider, mediaId, nextSeason)
                }
            }
        } else {
            episodes += getSeasonEpisodesStrict(provider, mediaId, seasons.first())
        }

        return episodes
    }

    private suspend fun fetchTextWithLimit(url: String, maxBytes: Int): String {
        val content = networkClient.getText(url)
        val byteSize = content.toByteArray(Charsets.UTF_8).size
        require(byteSize <= maxBytes) {
            "Response size ($byteSize bytes) exceeds limit of $maxBytes bytes for $url"
        }
        return content
    }

    suspend fun addSourceFromUrl(url: String): Result<List<InstalledSource>> = runCatching {
        val trimmedUrl = url.trim()
        validateRemoteSourceUrl(trimmedUrl)
        val content = fetchTextWithLimit(trimmedUrl, MAX_REPO_INDEX_BYTES)
        val kind = detectSourceKind(trimmedUrl, content)
        if (kind != DetectedSourceKind.REPO_INDEX) {
            val byteSize = content.toByteArray(Charsets.UTF_8).size
            require(byteSize <= MAX_PLUGIN_BYTES) {
                "Plugin size ($byteSize bytes) exceeds limit of $MAX_PLUGIN_BYTES bytes for $trimmedUrl"
            }
        }
        val nowMs = System.currentTimeMillis()
        if (kind == DetectedSourceKind.REPO_INDEX) {
            val dto = parseRepoIndex(content)
            val repoRecord = SourceRepository(
                url = trimmedUrl,
                name = dto.name?.trim()?.takeIf { it.isNotEmpty() } ?: deriveRepoName(trimmedUrl),
                description = dto.description?.trim()?.takeIf { it.isNotEmpty() },
                homepage = dto.homepage?.trim()?.takeIf { it.isNotEmpty() },
                version = dto.version?.trim()?.takeIf { it.isNotEmpty() },
                addedAt = nowMs,
                lastSyncedAt = nowMs,
                lastError = null
            )
            repository.upsertSourceRepository(repoRecord, content)
        }
        val parsed = parseSourcesFromContent(
            url = trimmedUrl,
            content = content,
            fetchChild = { childUrl ->
                validateRemoteSourceUrl(childUrl)
                fetchTextWithLimit(childUrl, MAX_PLUGIN_BYTES)
            },
            nowMs = nowMs
        )
        require(parsed.isNotEmpty()) { "No valid sources found at $trimmedUrl" }
        for (source in parsed) {
            repository.upsertSource(source)
            providerCache.remove(source.id)?.let { cached ->
                runCatching { (cached.provider as? Closeable)?.close() }
            }
        }
        parsed
    }

    suspend fun getSourceRepositories(): List<SourceRepositoryView> {
        val repos = repository.getSourceRepositoriesWithCache()
        val installedMap = repository.getAllSources().associateBy { it.id }
        return repos.map { (repo, cachedJson) ->
            buildRepositoryView(repo, cachedJson, installedMap)
        }
    }

    suspend fun addSourceRepository(url: String): Result<SourceRepositoryView> = runCatching {
        val trimmed = url.trim()
        validateRemoteSourceUrl(trimmed)
        val existing = repository.getSourceRepositoryByUrl(trimmed)?.first
        val content = fetchTextWithLimit(trimmed, MAX_REPO_INDEX_BYTES)
        val dto = parseRepoIndex(content)
        val now = System.currentTimeMillis()
        val repo = SourceRepository(
            url = trimmed,
            name = dto.name?.trim()?.takeIf { it.isNotEmpty() } ?: deriveRepoName(trimmed),
            description = dto.description?.trim()?.takeIf { it.isNotEmpty() },
            homepage = dto.homepage?.trim()?.takeIf { it.isNotEmpty() },
            version = dto.version?.trim()?.takeIf { it.isNotEmpty() },
            addedAt = existing?.addedAt ?: now,
            lastSyncedAt = now,
            lastError = null
        )
        repository.upsertSourceRepository(repo, content)
        val installedMap = repository.getAllSources().associateBy { it.id }
        buildRepositoryView(repo, content, installedMap)
    }

    suspend fun refreshSourceRepository(url: String): Result<SourceRepositoryView> = runCatching {
        val trimmed = url.trim()
        validateRemoteSourceUrl(trimmed)
        val existingPair = repository.getSourceRepositoryByUrl(trimmed)
            ?: throw NoSuchElementException("Repository not found: $trimmed")
        var repo = existingPair.first
        val existingCached = existingPair.second

        val cachedToUse: String? = try {
            val content = fetchTextWithLimit(trimmed, MAX_REPO_INDEX_BYTES)
            val dto = parseRepoIndex(content)
            repo = repo.copy(
                name = dto.name?.trim()?.takeIf { it.isNotEmpty() } ?: repo.name,
                description = dto.description?.trim()?.takeIf { it.isNotEmpty() },
                homepage = dto.homepage?.trim()?.takeIf { it.isNotEmpty() },
                version = dto.version?.trim()?.takeIf { it.isNotEmpty() },
                lastSyncedAt = System.currentTimeMillis(),
                lastError = null
            )
            repository.upsertSourceRepository(repo, content)
            content
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            repo = repo.copy(lastError = e.message ?: e::class.simpleName ?: "Sync failed")
            repository.upsertSourceRepository(repo, existingCached)
            existingCached
        }

        val installedMap = repository.getAllSources().associateBy { it.id }
        buildRepositoryView(repo, cachedToUse, installedMap)
    }

    suspend fun refreshAllSourceRepositories(
        staleThresholdMs: Long = 0L
    ): Result<List<SourceRepositoryView>> = runCatching {
        val now = System.currentTimeMillis()
        val repos = repository.getSourceRepositories()
        repos.map { repo ->
            val isFresh = staleThresholdMs > 0L &&
                repo.lastSyncedAt > 0L &&
                (now - repo.lastSyncedAt) < staleThresholdMs
            if (isFresh) {
                val cached = repository.getSourceRepositoryByUrl(repo.url)?.second
                val installedMap = repository.getAllSources().associateBy { it.id }
                buildRepositoryView(repo, cached, installedMap)
            } else {
                refreshSourceRepository(repo.url).getOrThrow()
            }
        }
    }

    suspend fun removeSourceRepository(url: String, removeInstalledSources: Boolean = false): Boolean {
        val trimmed = url.trim()
        if (removeInstalledSources) {
            val matchingIds = repository.getAllSources()
                .filter { !it.isBuiltIn && it.repoUrl == trimmed }
                .map { it.id }
            repository.deleteSourcesByRepoUrl(trimmed)
            for (id in matchingIds) {
                providerCache.remove(id)?.let { cached ->
                    runCatching { (cached.provider as? Closeable)?.close() }
                }
            }
        }
        return repository.deleteSourceRepository(trimmed)
    }

    suspend fun installSourceFromRepo(repoUrl: String, sourceId: String): Result<InstalledSource> = runCatching {
        val trimmedRepo = repoUrl.trim()
        validateRemoteSourceUrl(trimmedRepo)

        var entry = repository.getSourceRepositoryByUrl(trimmedRepo)
            ?.second
            ?.let { runCatching { parseRepoIndex(it) }.getOrNull() }
            ?.let { findRepoEntry(it, sourceId) }

        if (entry == null) {
            val refreshed = refreshSourceRepository(trimmedRepo).getOrThrow()
            refreshed.repository.lastError?.let { throw IllegalStateException(it) }
            entry = repository.getSourceRepositoryByUrl(trimmedRepo)
                ?.second
                ?.let { runCatching { parseRepoIndex(it) }.getOrNull() }
                ?.let { findRepoEntry(it, sourceId) }
        }

        val resolvedEntry = entry
            ?: throw NoSuchElementException("Source '$sourceId' not found in repository $trimmedRepo")

        val manifestUrl = (resolvedEntry.manifestUrl ?: resolvedEntry.scriptUrl ?: resolvedEntry.url)
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?: throw IllegalArgumentException("Repository entry '$sourceId' is missing manifestUrl")

        validateRemoteSourceUrl(manifestUrl)
        val content = fetchTextWithLimit(manifestUrl, MAX_PLUGIN_BYTES)
        resolvedEntry.sha256?.trim()?.takeIf { it.isNotEmpty() }?.let { expectedHash ->
            verifySha256(content, expectedHash)
        }

        val now = System.currentTimeMillis()
        val parsed = parseSourcesFromContent(
            url = manifestUrl,
            content = content,
            fetchChild = { childUrl ->
                validateRemoteSourceUrl(childUrl)
                fetchTextWithLimit(childUrl, MAX_PLUGIN_BYTES)
            },
            nowMs = now
        ).firstOrNull() ?: throw IllegalArgumentException("Failed to parse plugin from $manifestUrl")

        require(parsed.id == sourceId) {
            "Manifest id '${parsed.id}' does not match requested source '$sourceId'"
        }

        val existing = repository.getSourceById(parsed.id)
        if (existing != null && existing.isBuiltIn) {
            throw IllegalArgumentException("Cannot overwrite built-in source '${parsed.id}'")
        }

        val finalSource = parsed.copy(
            enabled = existing?.enabled ?: true,
            addedAt = now,
            repoUrl = trimmedRepo,
            sha256 = resolvedEntry.sha256?.trim()?.takeIf { it.isNotEmpty() },
            status = resolvedEntry.status?.trim()?.takeIf { it.isNotEmpty() },
            playbackMode = resolvedEntry.playbackMode?.trim()?.takeIf { it.isNotEmpty() }
        )

        repository.upsertSource(finalSource)
        providerCache.remove(finalSource.id)?.let { cached ->
            runCatching { (cached.provider as? Closeable)?.close() }
        }
        finalSource
    }

    suspend fun updateAllSourcesFromRepo(repoUrl: String): Result<List<InstalledSource>> = runCatching {
        val trimmedRepo = repoUrl.trim()
        val view = refreshSourceRepository(trimmedRepo).getOrThrow()
        view.repository.lastError?.let { throw IllegalStateException(it) }

        val updated = mutableListOf<InstalledSource>()
        for (cat in view.sources) {
            if (cat.installState == RepoSourceInstallState.UPDATE_AVAILABLE) {
                updated += installSourceFromRepo(trimmedRepo, cat.id).getOrThrow()
            }
        }
        updated
    }

    suspend fun installAllSourcesFromRepo(repoUrl: String): Result<List<InstalledSource>> = runCatching {
        val trimmedRepo = repoUrl.trim()
        val view = refreshSourceRepository(trimmedRepo).getOrThrow()
        view.repository.lastError?.let { throw IllegalStateException(it) }

        val installed = mutableListOf<InstalledSource>()
        for (cat in view.sources) {
            if (cat.installState == RepoSourceInstallState.NOT_INSTALLED) {
                installed += installSourceFromRepo(trimmedRepo, cat.id).getOrThrow()
            }
        }
        installed
    }

    suspend fun setSourceEnabled(id: String, enabled: Boolean) {
        repository.setSourceEnabled(id, enabled)
        if (!enabled) {
            providerCache.remove(id)?.let { cached ->
                runCatching { (cached.provider as? Closeable)?.close() }
            }
        }
    }

    fun trimMemory() {
        val toClose = mutableListOf<Closeable>()
        val jsToRelease = mutableListOf<JsPluginProvider>()
        synchronized(cacheLock) {
            val iterator = providerCache.entries.iterator()
            while (iterator.hasNext()) {
                val entry = iterator.next()
                val provider = entry.value.provider
                if (provider is MovyProvider) {
                    provider.trimMemory()
                } else if (provider is JsPluginProvider) {
                    // Release only the native QuickJS VM + worker thread when idle; keep the
                    // lightweight wrapper alive so ViewModel references stay usable on resume.
                    if (!provider.hasActiveEvaluations() && provider.hasLoadedRuntime()) {
                        jsToRelease += provider
                    }
                } else if (provider is Closeable) {
                    toClose += provider
                    iterator.remove()
                }
            }
        }
        for (jsProvider in jsToRelease) {
            runCatching { jsProvider.releaseRuntime() }
        }
        for (closeable in toClose) {
            runCatching { closeable.close() }
        }
    }

    fun close() {
        val toClose = mutableListOf<Closeable>()
        synchronized(cacheLock) {
            val iterator = providerCache.entries.iterator()
            while (iterator.hasNext()) {
                val entry = iterator.next()
                (entry.value.provider as? Closeable)?.let { toClose += it }
                iterator.remove()
            }
        }
        for (closeable in toClose) {
            runCatching { closeable.close() }
        }
    }

    suspend fun removeSource(id: String): Boolean {
        val existing = repository.getSourceById(id) ?: return false
        if (existing.isBuiltIn) return false
        repository.deleteSource(id)
        providerCache.remove(id)?.let { cached ->
            (cached.provider as? Closeable)?.close()
        }
        return true
    }

    suspend fun testSource(id: String): SourceHealthResult {
        val provider = getProvider(id)
            ?: return SourceHealthResult(ok = false, latencyMs = 0L, itemCount = 0, error = "Source not found: $id")
        val startMs = System.currentTimeMillis()
        return try {
            val sections = provider.getHome()
            val elapsed = System.currentTimeMillis() - startMs
            val count = sections.sumOf { it.items.size }
            SourceHealthResult(ok = true, latencyMs = elapsed, itemCount = count)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            val elapsed = System.currentTimeMillis() - startMs
            SourceHealthResult(
                ok = false,
                latencyMs = elapsed,
                itemCount = 0,
                error = e.message ?: e::class.simpleName ?: "Unknown error"
            )
        }
    }

    internal fun buildProvider(source: InstalledSource): MediaProvider? {
        val key = computeProviderConfigKey(source.driverType, source.version, source.rawConfig)
        val isJs = source.driverType == SourceDriverType.JS_PLUGIN
        val toClose = mutableListOf<Closeable>()

        val result = synchronized(cacheLock) {
            val existing = providerCache[source.id]
            if (existing != null) {
                if (existing.configKey == key) {
                    existing.lastUsedAtMs = System.currentTimeMillis()
                    return@synchronized existing.provider
                }
                providerCache.remove(source.id)
                (existing.provider as? Closeable)?.let { toClose += it }
            }

            val created: MediaProvider? = when (source.driverType) {
                SourceDriverType.BUILTIN -> createBuiltInProvider(source.id)
                SourceDriverType.JSON_MANIFEST -> {
                    val raw = source.rawConfig ?: return@synchronized null
                    runCatching {
                        JsonManifestProvider(JsonManifestProvider.parseConfig(raw), networkClient)
                    }.getOrNull()
                }
                SourceDriverType.JS_PLUGIN -> {
                    val raw = source.rawConfig ?: return@synchronized null
                    val manifest = ProviderManifest(
                        id = source.id,
                        name = source.name,
                        version = source.version,
                        baseUrl = source.baseUrl,
                        supportedTypes = source.supportedTypes,
                        languages = source.languages
                    )
                    JsPluginProvider(
                        manifest = manifest,
                        script = raw,
                        networkClient = networkClient,
                        onRuntimeActivated = { id -> trimExcessJsRuntimes(keepId = id) }
                    )
                }
            }

            if (created != null) {
                providerCache[source.id] = CachedProvider(
                    configKey = key,
                    provider = created,
                    isJsPlugin = isJs,
                    lastUsedAtMs = System.currentTimeMillis()
                )
            }
            created
        }

        for (closeable in toClose) {
            runCatching { closeable.close() }
        }
        return result
    }

    internal fun cachedProviderCount(): Int = synchronized(cacheLock) { providerCache.size }

    internal fun cachedConfigKey(sourceId: String): String? = synchronized(cacheLock) {
        providerCache[sourceId]?.configKey
    }

    private fun trimExcessJsRuntimes(keepId: String) {
        val toRelease = synchronized(cacheLock) {
            providerCache[keepId]?.lastUsedAtMs = System.currentTimeMillis()
            val loadedJsEntries = providerCache.entries
                .filter { entry ->
                    entry.value.isJsPlugin &&
                        entry.key != keepId &&
                        (entry.value.provider as? JsPluginProvider)?.hasLoadedRuntime() == true
                }
                .sortedBy { it.value.lastUsedAtMs }
            val excessCount = (loadedJsEntries.size + 1) - maxCachedJsProviders
            if (excessCount <= 0) {
                emptyList()
            } else {
                loadedJsEntries
                    .take(excessCount)
                    .mapNotNull { it.value.provider as? JsPluginProvider }
                    .filter { !it.hasActiveEvaluations() }
            }
        }
        for (jsProvider in toRelease) {
            runCatching { jsProvider.releaseRuntime() }
        }
    }

    private fun createBuiltInProvider(sourceId: String): MediaProvider? = when (sourceId) {
        MovyProvider.SOURCE_ID -> MovyProvider(networkClient)
        ReAnimeProvider.SOURCE_ID -> ReAnimeProvider(networkClient)
        AnimeXProvider.SOURCE_ID -> AnimeXProvider(networkClient)
        else -> null
    }

    @Serializable
    internal data class RepoIndexDto(
        val schemaVersion: Int? = null,
        val name: String? = null,
        val description: String? = null,
        val version: String? = null,
        val homepage: String? = null,
        val sources: List<RepoEntryDto> = emptyList()
    )

    @Serializable
    internal data class RepoEntryDto(
        val id: String? = null,
        val name: String? = null,
        val description: String? = null,
        val version: String? = null,
        val driverType: String? = null,
        val manifestUrl: String? = null,
        val scriptUrl: String? = null,
        val url: String? = null,
        val iconUrl: String? = null,
        val supportedTypes: List<String> = emptyList(),
        val languages: List<String> = emptyList(),
        val status: String? = null,
        val playbackMode: String? = null,
        val minAppVersion: String? = null,
        val sha256: String? = null
    )

    internal enum class DetectedSourceKind {
        REPO_INDEX,
        JSON_MANIFEST,
        JS_PLUGIN
    }

    companion object {
        const val OFFICIAL_REPO_URL =
            "https://raw.githubusercontent.com/merteren97/AtrisStream-Sources/main/repo.json"
        val LEGACY_BUILTIN_ID_MAP = mapOf(
            "builtin_movy_sx" to "movy",
            "builtin_reanime" to "reanime",
            "builtin_animex" to "animex"
        )
        const val PENDING_SCHEDULE_SOURCE_ID = "schedule_pending"
        const val MAX_REPO_INDEX_BYTES = 2 * 1024 * 1024
        const val MAX_PLUGIN_BYTES = 512 * 1024

        internal fun computeProviderConfigKey(
            driverType: SourceDriverType,
            version: String,
            rawConfig: String?
        ): String {
            val raw = rawConfig.orEmpty()
            val configHash = if (raw.isEmpty()) {
                "empty"
            } else {
                val digest = MessageDigest.getInstance("SHA-256")
                    .digest(raw.toByteArray(Charsets.UTF_8))
                digest.joinToString("") { "%02x".format(it) }
            }
            return "$driverType:$version:${raw.length}:$configHash"
        }

        private val json = Json {
            ignoreUnknownKeys = true
            isLenient = true
        }

        fun validateRemoteSourceUrl(url: String) {
            val trimmed = url.trim()
            if (trimmed.isEmpty() || trimmed.any { it.isWhitespace() || it.isISOControl() }) {
                throw IllegalArgumentException("Invalid source URL: $url")
            }
            if (trimmed.startsWith("https://")) {
                val host = trimmed.removePrefix("https://").substringBefore('/')
                if (host.isEmpty() || host.startsWith('.')) {
                    throw IllegalArgumentException("Invalid HTTPS host in URL: $url")
                }
                return
            }
            if (trimmed.startsWith("http://")) {
                val hostPort = trimmed.removePrefix("http://").substringBefore('/')
                val host = hostPort.substringBefore(':')
                if (host == "localhost" || host == "127.0.0.1") {
                    return
                }
            }
            throw IllegalArgumentException(
                "URL must use https:// (or http://localhost / http://127.0.0.1 for local dev): $url"
            )
        }

        fun compareSemver(a: String, b: String): Int {
            fun parse(s: String): Triple<Long, Long, Long> {
                val core = s.trim()
                    .trimStart('v', 'V')
                    .substringBefore('-')
                    .substringBefore('+')
                val parts = core.split('.').map { it.toLongOrNull() ?: 0L }
                return Triple(
                    parts.getOrElse(0) { 0L },
                    parts.getOrElse(1) { 0L },
                    parts.getOrElse(2) { 0L }
                )
            }
            val pa = parse(a)
            val pb = parse(b)
            return compareValuesBy(pa, pb, { it.first }, { it.second }, { it.third })
        }

        fun verifySha256(content: String, expectedHex: String) {
            val expected = expectedHex.trim()
            require(expected.isNotEmpty()) { "Empty SHA-256 expectation" }
            val digest = MessageDigest.getInstance("SHA-256")
                .digest(content.toByteArray(Charsets.UTF_8))
            val actual = digest.joinToString("") { "%02x".format(it) }
            if (!actual.equals(expected, ignoreCase = true)) {
                throw IllegalArgumentException(
                    "SHA-256 integrity check failed: expected $expected, got $actual"
                )
            }
        }

        internal fun parseRepoIndex(content: String): RepoIndexDto {
            val obj = runCatching { json.parseToJsonElement(content.trim()) as? JsonObject }.getOrNull()
                ?: throw IllegalArgumentException("Repository index must be a JSON object")
            require(obj.containsKey("sources")) { "Repository index missing 'sources' array" }
            return json.decodeFromString(RepoIndexDto.serializer(), content.trim())
        }

        private fun resolveEntryId(entry: RepoEntryDto): String? {
            entry.id?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
            val url = entry.manifestUrl ?: entry.scriptUrl ?: entry.url ?: return null
            val file = url.substringAfterLast('/').substringBefore('?')
            val stem = file.removeSuffix(".js").removeSuffix(".json").trim()
            return stem.takeIf { it.isNotEmpty() }
        }

        private fun findRepoEntry(dto: RepoIndexDto, sourceId: String): RepoEntryDto? =
            dto.sources.firstOrNull { resolveEntryId(it) == sourceId }

        private fun parseDriverType(raw: String?, manifestUrl: String): SourceDriverType =
            when (raw?.trim()?.uppercase()) {
                "JSON_MANIFEST" -> SourceDriverType.JSON_MANIFEST
                "JS_PLUGIN" -> SourceDriverType.JS_PLUGIN
                "BUILTIN" -> SourceDriverType.BUILTIN
                else -> {
                    val path = manifestUrl.substringBefore('?').lowercase()
                    if (path.endsWith(".json")) SourceDriverType.JSON_MANIFEST else SourceDriverType.JS_PLUGIN
                }
            }

        private fun parseMediaTypes(raw: List<String>): List<MediaType> =
            raw.mapNotNull { runCatching { MediaType.valueOf(it.trim().uppercase()) }.getOrNull() }
                .ifEmpty { listOf(MediaType.MOVIE, MediaType.TV) }

        private fun deriveRepoName(url: String): String =
            url.removePrefix("https://")
                .removePrefix("http://")
                .substringBefore('/')
                .takeIf { it.isNotEmpty() }
                ?: "Custom Repository"

        internal fun buildRepositoryView(
            repository: SourceRepository,
            cachedIndexJson: String?,
            installedMap: Map<String, InstalledSource>
        ): SourceRepositoryView {
            val sources = mutableListOf<RepoCatalogSource>()
            var updateCount = 0

            if (!cachedIndexJson.isNullOrBlank()) {
                val dto = runCatching { parseRepoIndex(cachedIndexJson) }.getOrNull()
                if (dto != null) {
                    for (entry in dto.sources) {
                        val id = resolveEntryId(entry) ?: continue
                        val manifestUrl = (entry.manifestUrl ?: entry.scriptUrl ?: entry.url)?.trim().orEmpty()
                        if (manifestUrl.isEmpty()) continue
                        val version = entry.version?.trim()?.takeIf { it.isNotEmpty() } ?: "1.0.0"
                        val name = entry.name?.trim()?.takeIf { it.isNotEmpty() } ?: id
                        val driverType = parseDriverType(entry.driverType, manifestUrl)

                        val inst = installedMap[id]
                        val installState: RepoSourceInstallState
                        val installedVersion: String?
                        val enabled: Boolean?
                        if (inst != null) {
                            installedVersion = inst.version
                            enabled = inst.enabled
                            if (compareSemver(version, inst.version) > 0) {
                                updateCount += 1
                                installState = RepoSourceInstallState.UPDATE_AVAILABLE
                            } else {
                                installState = RepoSourceInstallState.INSTALLED
                            }
                        } else {
                            installState = RepoSourceInstallState.NOT_INSTALLED
                            installedVersion = null
                            enabled = null
                        }

                        sources += RepoCatalogSource(
                            id = id,
                            name = name,
                            description = entry.description,
                            version = version,
                            driverType = driverType,
                            manifestUrl = manifestUrl,
                            iconUrl = entry.iconUrl,
                            supportedTypes = parseMediaTypes(entry.supportedTypes),
                            languages = entry.languages.ifEmpty { listOf("en") },
                            status = entry.status,
                            playbackMode = entry.playbackMode,
                            minAppVersion = entry.minAppVersion,
                            sha256 = entry.sha256,
                            installState = installState,
                            installedVersion = installedVersion,
                            enabled = enabled
                        )
                    }
                }
            }

            return SourceRepositoryView(
                repository = repository,
                sources = sources,
                updateCount = updateCount
            )
        }

        internal fun detectSourceKind(url: String, content: String): DetectedSourceKind {
            val trimmed = content.trim()
            if (trimmed.startsWith("{")) {
                val obj = runCatching { json.parseToJsonElement(trimmed) as? JsonObject }.getOrNull()
                if (obj != null) {
                    if (obj.containsKey("sources")) {
                        return DetectedSourceKind.REPO_INDEX
                    }
                    val driverType = obj["driverType"]?.jsonPrimitive?.contentOrNull?.uppercase()
                    if (driverType == "JS_PLUGIN" || obj.containsKey("scriptUrl")) {
                        return DetectedSourceKind.JS_PLUGIN
                    }
                    if (driverType == "JSON_MANIFEST" || obj.containsKey("selectors") || obj.containsKey("endpoints")) {
                        return DetectedSourceKind.JSON_MANIFEST
                    }
                }
            }
            if (url.substringBefore('?').endsWith(".js", ignoreCase = true) ||
                trimmed.contains("function getHome") ||
                trimmed.contains("var manifest")
            ) {
                return DetectedSourceKind.JS_PLUGIN
            }
            return DetectedSourceKind.JSON_MANIFEST
        }

        internal suspend fun parseSourcesFromContent(
            url: String,
            content: String,
            fetchChild: suspend (String) -> String,
            nowMs: Long = System.currentTimeMillis()
        ): List<InstalledSource> {
            return when (detectSourceKind(url, content)) {
                DetectedSourceKind.REPO_INDEX -> {
                    val repo = parseRepoIndex(content)
                    val installed = mutableListOf<InstalledSource>()
                    for (entry in repo.sources) {
                        val childUrl = (entry.manifestUrl ?: entry.scriptUrl ?: entry.url)?.trim()?.takeIf { it.isNotEmpty() }
                            ?: continue
                        val childContent = fetchChild(childUrl)
                        entry.sha256?.trim()?.takeIf { it.isNotEmpty() }?.let { expected ->
                            verifySha256(childContent, expected)
                        }
                        val childSources = parseSourcesFromContent(childUrl, childContent, fetchChild, nowMs)
                        installed += childSources.map { child ->
                            child.copy(
                                repoUrl = url,
                                sha256 = entry.sha256?.trim()?.takeIf { it.isNotEmpty() },
                                status = entry.status?.trim()?.takeIf { it.isNotEmpty() },
                                playbackMode = entry.playbackMode?.trim()?.takeIf { it.isNotEmpty() }
                            )
                        }
                    }
                    installed
                }
                DetectedSourceKind.JSON_MANIFEST -> {
                    val config = JsonManifestProvider.parseConfig(content)
                    listOf(
                        InstalledSource(
                            id = config.id,
                            name = config.name,
                            version = config.version,
                            baseUrl = config.baseUrl,
                            manifestUrl = url,
                            driverType = SourceDriverType.JSON_MANIFEST,
                            enabled = true,
                            isBuiltIn = false,
                            supportedTypes = parseMediaTypes(config.supportedTypes),
                            languages = config.languages.ifEmpty { listOf("en") },
                            rawConfig = content,
                            addedAt = nowMs
                        )
                    )
                }
                DetectedSourceKind.JS_PLUGIN -> {
                    val trimmed = content.trim()
                    val (scriptUrl, scriptContent) = if (trimmed.startsWith("{")) {
                        val obj = json.parseToJsonElement(trimmed) as JsonObject
                        val sUrl = obj["scriptUrl"]?.jsonPrimitive?.contentOrNull
                            ?: obj["manifestUrl"]?.jsonPrimitive?.contentOrNull
                            ?: throw IllegalArgumentException("JS plugin manifest missing scriptUrl")
                        sUrl to fetchChild(sUrl)
                    } else {
                        url to content
                    }
                    val manifest = JsPluginProvider.extractManifest(scriptContent, fallbackUrl = scriptUrl)
                    listOf(
                        InstalledSource(
                            id = manifest.id,
                            name = manifest.name,
                            version = manifest.version,
                            baseUrl = manifest.baseUrl,
                            manifestUrl = scriptUrl,
                            driverType = SourceDriverType.JS_PLUGIN,
                            enabled = true,
                            isBuiltIn = false,
                            supportedTypes = manifest.supportedTypes,
                            languages = manifest.languages,
                            rawConfig = scriptContent,
                            addedAt = nowMs
                        )
                    )
                }
            }
        }
    }
}
