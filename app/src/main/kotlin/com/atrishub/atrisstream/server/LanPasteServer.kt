package com.atrishub.atrisstream.server

import android.content.Context
import android.content.SharedPreferences
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.os.Build
import android.os.StatFs
import android.os.SystemClock
import android.util.Log
import com.atrishub.atrisstream.BuildConfig
import com.atrishub.atrisstream.core.database.AtrisDatabase
import com.atrishub.atrisstream.core.database.preferences.UserPreferencesRepository
import com.atrishub.atrisstream.core.database.repository.AtrisRepository
import com.atrishub.atrisstream.core.model.CanonicalMedia
import com.atrishub.atrisstream.core.model.ExternalIds
import com.atrishub.atrisstream.core.model.InstalledSource
import com.atrishub.atrisstream.core.model.MediaSourceLink
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.SourceRepository
import com.atrishub.atrisstream.core.model.SubtitleAppearance
import com.atrishub.atrisstream.core.model.WatchProgress
import com.atrishub.atrisstream.core.model.WatchlistItem
import com.atrishub.atrisstream.core.sourceengine.SourceManager
import com.atrishub.atrisstream.update.ApkCompatibilityResult
import com.atrishub.atrisstream.update.ApkPackageInspector
import com.atrishub.atrisstream.update.AppUpdateManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.BindException
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

// Desktop treats type/title as aliases, even when null. Omit unused aliases.
@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class SyncCanonicalMediaWire(
    val canonicalId: String,
    val mediaType: MediaType? = null,
    @EncodeDefault(EncodeDefault.Mode.NEVER) val type: MediaType? = null,
    val primaryTitle: String? = null,
    @EncodeDefault(EncodeDefault.Mode.NEVER) val title: String? = null,
    val altTitles: List<String> = emptyList(),
    val anilistId: Long? = null,
    val malId: Long? = null,
    val tmdbId: Long? = null,
    val imdbId: String? = null,
    val livechartId: Long? = null,
    val posterUrl: String? = null,
    val year: Int? = null,
    val externalIds: ExternalIds? = null,
    val preferredSourceId: String? = null,
    val preferredMediaId: String? = null,
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L
) {
    fun toModel(): CanonicalMedia {
        val mergedExternalIds = externalIds ?: ExternalIds(
            anilistId = anilistId,
            malId = malId,
            tmdbId = tmdbId,
            imdbId = imdbId,
            livechartId = livechartId
        ).takeIf {
            it.anilistId != null || it.malId != null || it.tmdbId != null || it.imdbId != null || it.livechartId != null
        }
        return CanonicalMedia(
            canonicalId = canonicalId,
            type = mediaType ?: type ?: MediaType.MOVIE,
            title = primaryTitle ?: title ?: canonicalId,
            altTitles = altTitles,
            posterUrl = posterUrl,
            year = year,
            externalIds = mergedExternalIds,
            createdAt = createdAt,
            updatedAt = updatedAt
        )
    }

    companion object {
        fun fromModel(model: CanonicalMedia): SyncCanonicalMediaWire = SyncCanonicalMediaWire(
            canonicalId = model.canonicalId,
            mediaType = model.type,
            primaryTitle = model.title,
            altTitles = model.altTitles,
            anilistId = model.externalIds?.anilistId,
            malId = model.externalIds?.malId,
            tmdbId = model.externalIds?.tmdbId,
            imdbId = model.externalIds?.imdbId,
            livechartId = model.externalIds?.livechartId,
            posterUrl = model.posterUrl,
            year = model.year,
            createdAt = model.createdAt,
            updatedAt = model.updatedAt
        )
    }
}

@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class SyncMediaSourceLinkWire(
    val sourceId: String,
    val mediaId: String,
    val canonicalId: String,
    val mediaType: MediaType? = null,
    @EncodeDefault(EncodeDefault.Mode.NEVER) val type: MediaType? = null,
    val sourceTitle: String? = null,
    @EncodeDefault(EncodeDefault.Mode.NEVER) val title: String? = null,
    val matchKind: String = "title",
    val episodeOffset: Int = 0,
    val linkedAt: Long = 0L
) {
    fun toModel(): MediaSourceLink = MediaSourceLink(
        sourceId = sourceId,
        mediaId = mediaId,
        canonicalId = canonicalId,
        type = mediaType ?: type ?: MediaType.MOVIE,
        title = sourceTitle ?: title,
        linkedAt = linkedAt
    )

    companion object {
        fun fromModel(model: MediaSourceLink): SyncMediaSourceLinkWire = SyncMediaSourceLinkWire(
            sourceId = model.sourceId,
            mediaId = model.mediaId,
            canonicalId = model.canonicalId,
            mediaType = model.type,
            sourceTitle = model.title.orEmpty(),
            matchKind = "title",
            episodeOffset = 0,
            linkedAt = model.linkedAt
        )
    }
}

@Serializable
data class SyncPayloadWire(
    val sources: List<InstalledSource> = emptyList(),
    val watchProgress: List<WatchProgress> = emptyList(),
    val watchlist: List<WatchlistItem> = emptyList(),
    val repositories: List<SourceRepository> = emptyList(),
    val canonicalMedia: List<SyncCanonicalMediaWire> = emptyList(),
    val mediaSourceLinks: List<SyncMediaSourceLinkWire> = emptyList()
) {
    fun toSyncPayload(): SyncPayload = SyncPayload(
        sources = sources,
        watchProgress = watchProgress,
        watchlist = watchlist,
        repositories = repositories,
        canonicalMedia = canonicalMedia.map { it.toModel() },
        mediaSourceLinks = mediaSourceLinks.map { it.toModel() }
    )

    companion object {
        fun fromSyncPayload(payload: SyncPayload): SyncPayloadWire = SyncPayloadWire(
            sources = payload.sources,
            watchProgress = payload.watchProgress,
            watchlist = payload.watchlist,
            repositories = payload.repositories,
            canonicalMedia = payload.canonicalMedia.map(SyncCanonicalMediaWire::fromModel),
            mediaSourceLinks = payload.mediaSourceLinks.map(SyncMediaSourceLinkWire::fromModel)
        )
    }
}

@Serializable
data class SyncPayload(
    val sources: List<InstalledSource> = emptyList(),
    val watchProgress: List<WatchProgress> = emptyList(),
    val watchlist: List<WatchlistItem> = emptyList(),
    val repositories: List<SourceRepository> = emptyList(),
    val canonicalMedia: List<CanonicalMedia> = emptyList(),
    val mediaSourceLinks: List<MediaSourceLink> = emptyList()
)

@Serializable
data class LanInfoResponse(
    val app: String,
    val version: String,
    val deviceName: String,
    val protocol: Int,
    val versionCode: Int = 1,
    val packageId: String = "com.atrishub.atrisstream",
    val signingCertSha256: String? = null,
    val platform: String = "android_tv"
)

@Serializable
data class LanApkReadyResponse(
    val status: String,
    val version: String,
    val bytes: Long
)

@Serializable
data class PairRequest(
    val pin: String,
    val deviceName: String = ""
)

@Serializable
data class PairResponse(
    val token: String,
    val deviceName: String,
    val platform: String = "android_tv"
)

@Serializable
data class LanErrorResponse(
    val error: String,
    val code: String? = null,
    val installedCertSha256: String? = null,
    val incomingCertSha256: String? = null
)

@Serializable
data class LanBackupPreferences(
    val appLanguage: String? = null,
    val preferredQuality: String? = null,
    val preferredSubtitleLang: String? = null,
    val subtitleAppearance: SubtitleAppearance? = null,
    val primaryMovieSourceId: String? = null,
    val primaryTvSourceId: String? = null,
    val primaryAnimeSourceId: String? = null,
    val trackSeriesNewEpisodes: Boolean? = null
)

@Serializable
data class LanBackupPayload(
    val version: Int = 1,
    val exportedAt: Long = 0L,
    val appVersion: String = "",
    val packageId: String = "",
    val sources: List<InstalledSource> = emptyList(),
    val watchProgress: List<WatchProgress> = emptyList(),
    val watchlist: List<WatchlistItem> = emptyList(),
    val repositories: List<SourceRepository> = emptyList(),
    val canonicalMedia: List<SyncCanonicalMediaWire> = emptyList(),
    val mediaSourceLinks: List<SyncMediaSourceLinkWire> = emptyList(),
    val preferences: LanBackupPreferences? = null
)

@Serializable
data class LanRestoreResponse(
    val status: String = "ok",
    val sourcesRestored: Int = 0,
    val repositoriesRestored: Int = 0,
    val watchlistRestored: Int = 0,
    val watchProgressRestored: Int = 0,
    val preferencesRestored: Boolean = false
)

data class MergeOutcome<T>(
    val toUpsert: List<T>,
    val merged: List<T>
)

/**
 * Pure, deterministic merge helper for two-way LAN sync between AtrisStream TV and Desktop.
 */
object LanSyncMerger {

    private data class ProgressKey(
        val sourceId: String,
        val mediaId: String,
        val seasonNumber: Int?,
        val episodeNumber: Int?
    )

    private data class WatchlistKey(
        val sourceId: String,
        val mediaId: String
    )

    fun mergeWatchProgress(
        local: List<WatchProgress>,
        incoming: List<WatchProgress>
    ): MergeOutcome<WatchProgress> {
        val byKey = LinkedHashMap<ProgressKey, WatchProgress>()
        for (item in local) {
            byKey[ProgressKey(item.sourceId, item.mediaId, item.seasonNumber, item.episodeNumber)] = item
        }
        val toUpsert = mutableListOf<WatchProgress>()
        for (candidate in incoming) {
            val key = ProgressKey(
                candidate.sourceId,
                candidate.mediaId,
                candidate.seasonNumber,
                candidate.episodeNumber
            )
            val existing = byKey[key]
            val shouldTakeIncoming = when {
                existing == null -> true
                candidate.updatedAt > existing.updatedAt -> true
                candidate.updatedAt == existing.updatedAt && candidate.isCompleted && !existing.isCompleted -> true
                else -> false
            }
            if (shouldTakeIncoming) {
                byKey[key] = candidate
                toUpsert += candidate
            }
        }
        return MergeOutcome(
            toUpsert = toUpsert,
            merged = byKey.values.toList()
        )
    }

    fun mergeSources(
        local: List<InstalledSource>,
        incoming: List<InstalledSource>
    ): MergeOutcome<InstalledSource> {
        val byId = LinkedHashMap<String, InstalledSource>()
        for (source in local) {
            byId[source.id] = source
        }
        val toUpsert = mutableListOf<InstalledSource>()
        for (candidate in incoming) {
            if (candidate.isBuiltIn) continue
            val existing = byId[candidate.id]
            if (existing?.isBuiltIn == true) continue
            val shouldTakeIncoming = when {
                existing == null -> true
                candidate.addedAt > existing.addedAt -> true
                SourceManager.compareSemver(candidate.version, existing.version) > 0 -> true
                else -> false
            }
            if (shouldTakeIncoming) {
                val merged = if (
                    candidate.rawConfig.isNullOrBlank() &&
                    existing?.rawConfig?.isNotBlank() == true
                ) {
                    candidate.copy(
                        rawConfig = existing.rawConfig,
                        sha256 = candidate.sha256?.takeIf { it.isNotBlank() } ?: existing.sha256
                    )
                } else {
                    candidate
                }
                byId[candidate.id] = merged
                toUpsert += merged
            }
        }
        return MergeOutcome(
            toUpsert = toUpsert,
            merged = byId.values.toList()
        )
    }

    private fun isPreferredWatchlistItem(candidate: WatchlistItem, existing: WatchlistItem): Boolean {
        val candidatePending = candidate.sourceId == SourceManager.PENDING_SCHEDULE_SOURCE_ID
        val existingPending = existing.sourceId == SourceManager.PENDING_SCHEDULE_SOURCE_ID
        if (candidatePending != existingPending) {
            return !candidatePending
        }
        if (candidate.lastCheckedAt != existing.lastCheckedAt) {
            return candidate.lastCheckedAt > existing.lastCheckedAt
        }
        return candidate.addedAt > existing.addedAt
    }

    fun mergeWatchlist(
        local: List<WatchlistItem>,
        incoming: List<WatchlistItem>
    ): MergeOutcome<WatchlistItem> {
        val byKey = LinkedHashMap<WatchlistKey, WatchlistItem>()
        val keyByCanonical = HashMap<String, WatchlistKey>()

        fun putItem(item: WatchlistItem) {
            val key = WatchlistKey(item.sourceId, item.mediaId)
            val canon = item.canonicalId?.trim()?.takeIf { it.isNotEmpty() }
            byKey[key] = item
            if (canon != null) {
                keyByCanonical[canon] = key
            }
        }

        fun findExistingKey(item: WatchlistItem): WatchlistKey? {
            val directKey = WatchlistKey(item.sourceId, item.mediaId)
            if (byKey.containsKey(directKey)) return directKey
            val canon = item.canonicalId?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            return keyByCanonical[canon]
        }

        for (item in local) {
            val existingKey = findExistingKey(item)
            val existing = existingKey?.let { byKey[it] }
            if (existing == null || isPreferredWatchlistItem(item, existing)) {
                val newKey = WatchlistKey(item.sourceId, item.mediaId)
                if (existingKey != null && existingKey != newKey) {
                    byKey.remove(existingKey)
                }
                putItem(item)
            }
        }

        val toUpsertByKey = LinkedHashMap<WatchlistKey, WatchlistItem>()
        for (rawCandidate in incoming) {
            val candidate = sanitizeWatchlistCandidate(rawCandidate)
            val newKey = WatchlistKey(candidate.sourceId, candidate.mediaId)
            val existingKey = findExistingKey(candidate)
            val existing = existingKey?.let { byKey[it] }
            val shouldTakeIncoming = existing == null || isPreferredWatchlistItem(candidate, existing)
            if (shouldTakeIncoming) {
                if (existingKey != null && existingKey != newKey) {
                    byKey.remove(existingKey)
                    toUpsertByKey.remove(existingKey)
                }
                val mergedCandidate = if (existing != null && existingKey != newKey) {
                    val existingCanon = existing.canonicalId?.trim()?.takeIf { it.isNotEmpty() }
                    val mergedAddedAt = when {
                        existing.addedAt > 0L && candidate.addedAt > 0L -> minOf(existing.addedAt, candidate.addedAt)
                        existing.addedAt > 0L -> existing.addedAt
                        else -> candidate.addedAt
                    }
                    candidate.copy(
                        addedAt = mergedAddedAt,
                        canonicalId = candidate.canonicalId?.takeIf { it.isNotBlank() } ?: existingCanon,
                        lastWatchedSeason = candidate.lastWatchedSeason ?: existing.lastWatchedSeason,
                        lastWatchedEpisode = candidate.lastWatchedEpisode ?: existing.lastWatchedEpisode,
                        knownEpisodeCount = maxOf(candidate.knownEpisodeCount, existing.knownEpisodeCount),
                        externalIds = candidate.externalIds ?: existing.externalIds
                    )
                } else {
                    candidate
                }
                putItem(mergedCandidate)
                toUpsertByKey[newKey] = mergedCandidate
            }
        }
        return MergeOutcome(
            toUpsert = toUpsertByKey.values.toList(),
            merged = byKey.values.toList()
        )
    }

    fun mergeCanonicalMedia(
        local: List<CanonicalMedia>,
        incoming: List<CanonicalMedia>
    ): MergeOutcome<CanonicalMedia> {
        val byId = LinkedHashMap<String, CanonicalMedia>()
        for (item in local) {
            byId[item.canonicalId] = item
        }
        val toUpsert = mutableListOf<CanonicalMedia>()
        for (candidate in incoming) {
            if (candidate.canonicalId.isBlank()) continue
            val existing = byId[candidate.canonicalId]
            val shouldTakeIncoming = existing == null || candidate.updatedAt > existing.updatedAt
            if (shouldTakeIncoming) {
                byId[candidate.canonicalId] = candidate
                toUpsert += candidate
            }
        }
        return MergeOutcome(toUpsert = toUpsert, merged = byId.values.toList())
    }

    fun mergeMediaSourceLinks(
        local: List<MediaSourceLink>,
        incoming: List<MediaSourceLink>
    ): MergeOutcome<MediaSourceLink> {
        val byKey = LinkedHashMap<Pair<String, String>, MediaSourceLink>()
        for (link in local) {
            byKey[link.sourceId to link.mediaId] = link
        }
        val toUpsert = mutableListOf<MediaSourceLink>()
        for (candidate in incoming) {
            if (candidate.sourceId.isBlank() || candidate.mediaId.isBlank() || candidate.canonicalId.isBlank()) continue
            val key = candidate.sourceId to candidate.mediaId
            val existing = byKey[key]
            val shouldTakeIncoming = existing == null || candidate.linkedAt > existing.linkedAt
            if (shouldTakeIncoming) {
                byKey[key] = candidate
                toUpsert += candidate
            }
        }
        return MergeOutcome(toUpsert = toUpsert, merged = byKey.values.toList())
    }

    private fun sanitizeWatchlistCandidate(item: WatchlistItem): WatchlistItem {
        val isPremiereS1E1 = item.latestAvailableSeason == 1 && item.latestAvailableEpisode == 1
        if (item.lastWatchedEpisode == null &&
            item.hasNewEpisode &&
            (item.lastCheckedAt == 0L || (item.knownEpisodeCount > 0 && !isPremiereS1E1))
        ) {
            return item.copy(
                hasNewEpisode = false,
                latestAvailableSeason = null,
                latestAvailableEpisode = null,
                unwatchedAheadCount = 0
            )
        }
        return item
    }

    fun mergeRepositories(
        local: List<SourceRepository>,
        incoming: List<SourceRepository>
    ): MergeOutcome<SourceRepository> {
        val byUrl = LinkedHashMap<String, SourceRepository>()
        for (repo in local) {
            byUrl[repo.url] = repo
        }
        val toUpsert = mutableListOf<SourceRepository>()
        for (candidate in incoming) {
            val existing = byUrl[candidate.url]
            val shouldTakeIncoming = existing == null ||
                candidate.lastSyncedAt > existing.lastSyncedAt ||
                (candidate.lastSyncedAt == existing.lastSyncedAt && candidate.addedAt > existing.addedAt)
            if (shouldTakeIncoming) {
                byUrl[candidate.url] = candidate
                toUpsert += candidate
            }
        }
        return MergeOutcome(
            toUpsert = toUpsert,
            merged = byUrl.values.toList()
        )
    }
}

enum class LanServerState {
    STOPPED,
    STARTING,
    RUNNING,
    STOPPING,
    ERROR
}

/**
 * Lightweight HTTP server on port 8787 allowing users on the same LAN to:
 * 1. Paste source or repository URLs from a phone/PC browser (`GET /`, `POST /add`).
 * 2. Discover, pair via 6-digit PIN, and two-way sync with AtrisStream Desktop
 *    (`GET /api/v1/info`, `POST /api/v1/pair`, `POST /api/v1/sync`).
 */
class LanPasteServer(
    private val sourceManager: SourceManager? = null,
    private val repository: AtrisRepository? = null,
    private val database: AtrisDatabase? = null,
    context: Context? = null,
    private val port: Int = DEFAULT_PORT,
    private val appUpdateManager: AppUpdateManager? = null,
    private val preferencesRepository: UserPreferencesRepository? = null,
    private val isLowRamDevice: Boolean = false
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lifecycleMutex = Mutex()
    private val syncMutex = Mutex()
    private val clientSemaphore = Semaphore(if (isLowRamDevice) 2 else 4)

    @Volatile
    private var serverSocket: ServerSocket? = null
    private var acceptJob: Job? = null
    @Volatile
    private var stopDebounceJob: Job? = null
    private val stopGeneration = AtomicLong(0L)

    @Volatile
    private var desiredRunning = false

    @Volatile
    private var enabledOverridden = false

    @Volatile
    private var currentIp: String? = null

    @Volatile
    private var initialized = false

    private val appContext = context?.applicationContext
    private var nsdAdvertiser: LanNsdAdvertiser? = null
    private var prefs: SharedPreferences? = null
    private var secureRandom: SecureRandom? = null
    private var cachedSigningCertSha256: String? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    private val authorizedTokens: MutableSet<String> = ConcurrentHashMap.newKeySet()

    // Pair rate-limiting state (matches Desktop: 5 failures / 60s).
    private val pairFailedAttempts = AtomicInteger(0)
    private val pairWindowStartMs = AtomicLong(0L)

    internal val json = Json {
        ignoreUnknownKeys = true
        coerceInputValues = true
        isLenient = true
        encodeDefaults = true
    }

    private val _serverState = MutableStateFlow(LanServerState.STOPPED)
    val serverState: StateFlow<LanServerState> = _serverState.asStateFlow()

    private val _isRunning = MutableStateFlow(false)
    val isRunning: StateFlow<Boolean> = _isRunning.asStateFlow()

    private val _isEnabled = MutableStateFlow(true)
    val isEnabled: StateFlow<Boolean> = _isEnabled.asStateFlow()

    private val _serverUrl = MutableStateFlow<String?>(null)
    val serverUrl: StateFlow<String?> = _serverUrl.asStateFlow()

    private val _lastStatusMessage = MutableStateFlow<String?>(null)
    val lastStatusMessage: StateFlow<String?> = _lastStatusMessage.asStateFlow()

    private val _lastErrorCode = MutableStateFlow<String?>(null)
    val lastErrorCode: StateFlow<String?> = _lastErrorCode.asStateFlow()

    private val _pairingPin = MutableStateFlow<String?>(null)
    val pairingPin: StateFlow<String?> = _pairingPin.asStateFlow()

    @Volatile
    var setupVisible = false

    private fun ensureInitialized() {
        if (initialized) return
        val ctx = appContext
        if (ctx != null) {
            val loadedPrefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            prefs = loadedPrefs
            loadedPrefs.getStringSet(KEY_AUTHORIZED_TOKENS, emptySet())?.let {
                authorizedTokens.addAll(it)
            }
            if (!enabledOverridden) {
                _isEnabled.value = loadedPrefs.getBoolean(KEY_ENABLED, true)
            }
            nsdAdvertiser = LanNsdAdvertiser(ctx) { registered, errorCode ->
                if (!registered && errorCode != null) {
                    _lastErrorCode.value = "NSD_$errorCode"
                    logW("NSD advert status errorCode=$errorCode")
                } else if (registered && _lastErrorCode.value?.startsWith("NSD_") == true) {
                    _lastErrorCode.value = null
                }
            }
            cachedSigningCertSha256 = runCatching {
                ApkPackageInspector.getInstalledSigningCertSha256(ctx)
            }.getOrNull()
        }
        if (secureRandom == null) {
            secureRandom = SecureRandom()
        }
        initialized = true
    }

    fun startIfEnabled() {
        stopGeneration.incrementAndGet()
        stopDebounceJob?.cancel()
        stopDebounceJob = null
        scope.launch {
            lifecycleMutex.withLock {
                ensureInitialized()
                if (!_isEnabled.value) return@withLock
                desiredRunning = true
                startLocked()
            }
        }
    }

    fun setEnabled(enabled: Boolean) {
        enabledOverridden = true
        _isEnabled.value = enabled
        stopGeneration.incrementAndGet()
        stopDebounceJob?.cancel()
        stopDebounceJob = null
        scope.launch {
            lifecycleMutex.withLock {
                ensureInitialized()
                prefs?.edit()?.putBoolean(KEY_ENABLED, enabled)?.apply()
                desiredRunning = enabled
                if (enabled) startLocked() else stopLocked()
            }
        }
    }

    fun start() {
        stopGeneration.incrementAndGet()
        stopDebounceJob?.cancel()
        stopDebounceJob = null
        desiredRunning = true
        scope.launch {
            lifecycleMutex.withLock {
                ensureInitialized()
                if (!desiredRunning) return@withLock
                startLocked()
            }
        }
    }

    fun stop() {
        stopGeneration.incrementAndGet()
        stopDebounceJob?.cancel()
        stopDebounceJob = null
        desiredRunning = false
        scope.launch {
            lifecycleMutex.withLock {
                stopLocked()
            }
        }
    }

    fun requestStop(debounceMs: Long = 1_500L) {
        if (debounceMs <= 0L) {
            stop()
            return
        }
        val gen = stopGeneration.incrementAndGet()
        stopDebounceJob?.cancel()
        stopDebounceJob = scope.launch {
            logI("Scheduling stop in ${debounceMs}ms")
            delay(debounceMs)
            lifecycleMutex.withLock {
                if (currentCoroutineContext().isActive && stopGeneration.get() == gen) {
                    desiredRunning = false
                    stopLocked()
                }
            }
        }
    }

    private suspend fun bindListener(): Pair<ServerSocket, Boolean> {
        if (port != DEFAULT_PORT) {
            val socket = ServerSocket().apply {
                reuseAddress = true
                bind(InetSocketAddress(port), LISTEN_BACKLOG)
            }
            return socket to false
        }

        // Desktop stores the paired endpoint. Prefer the last saved port, then DEFAULT_PORT.
        val preferred = prefs?.getInt(KEY_PORT, DEFAULT_PORT) ?: DEFAULT_PORT
        val candidates = listOf(preferred, DEFAULT_PORT).distinct()
        var lastError: BindException? = null

        for (candidate in candidates) {
            for (attempt in BIND_RETRY_DELAYS_MS.indices) {
                try {
                    val socket = ServerSocket().apply {
                        reuseAddress = true
                        bind(InetSocketAddress(candidate), LISTEN_BACKLOG)
                    }
                    return socket to false
                } catch (e: BindException) {
                    lastError = e
                    logW("Bind failed on port $candidate (attempt ${attempt + 1}): ${e.message}")
                    if (attempt < BIND_RETRY_DELAYS_MS.lastIndex) {
                        delay(BIND_RETRY_DELAYS_MS[attempt])
                    }
                }
            }
        }

        // Transient TIME_WAIT should not overwrite KEY_PORT.
        logW("Falling back to ephemeral port (lastError=${lastError?.message})")
        val fallback = ServerSocket().apply {
            reuseAddress = true
            bind(InetSocketAddress(0), LISTEN_BACKLOG)
        }
        return fallback to true
    }

    private suspend fun startLocked() {
        if (acceptJob?.isActive == true && serverSocket?.isClosed == false) {
            return
        }
        val startMs = runCatching { SystemClock.elapsedRealtime() }.getOrElse { System.currentTimeMillis() }
        _serverState.value = LanServerState.STARTING
        _lastErrorCode.value = null
        _pairingPin.value = generatePin()

        val (bound, usedFallback) = try {
            bindListener()
        } catch (e: Exception) {
            logE("Failed to bind listener: ${e.message}")
            _lastErrorCode.value = "BIND_FAILED"
            _lastStatusMessage.value = "Server error: ${e.message}"
            _serverState.value = LanServerState.ERROR
            _isRunning.value = false
            _serverUrl.value = null
            _pairingPin.value = null
            return
        }

        if (!desiredRunning) {
            runCatching { bound.close() }
            _serverState.value = LanServerState.STOPPED
            _pairingPin.value = null
            return
        }

        val ip = getLocalIpAddress() ?: "127.0.0.1"
        currentIp = ip
        serverSocket = bound
        val boundPort = bound.localPort
        _serverUrl.value = "http://$ip:$boundPort"
        _isRunning.value = true
        _serverState.value = LanServerState.RUNNING
        _lastStatusMessage.value = if (usedFallback) {
            "Fallback port $boundPort (default port busy)"
        } else {
            null
        }
        nsdAdvertiser?.register(boundPort)
        registerNetworkCallback(boundPort)

        val elapsedMs = (runCatching { SystemClock.elapsedRealtime() }.getOrElse { System.currentTimeMillis() }) - startMs
        logI("LAN server running on $ip:$boundPort (startup=${elapsedMs}ms, fallback=$usedFallback)")

        val job = scope.launch {
            val owner = coroutineContext[Job]
            try {
                while (isActive && !bound.isClosed) {
                    val client = try {
                        bound.accept()
                    } catch (_: java.io.IOException) {
                        if (bound.isClosed || !isActive) break
                        continue
                    }
                    runCatching { client.soTimeout = CLIENT_SO_TIMEOUT_MS }
                    launch {
                        clientSemaphore.withPermit {
                            try {
                                handleClient(client)
                            } catch (_: java.io.IOException) {
                                // A disconnected peer must not stop the listener.
                            } catch (oom: OutOfMemoryError) {
                                logE("OOM handling LAN client: ${oom.message}")
                                _lastErrorCode.value = "OOM"
                                _lastStatusMessage.value = "Out of memory handling request"
                            } catch (t: Throwable) {
                                logW("Unexpected error handling LAN client: ${t.message}")
                            } finally {
                                runCatching { client.close() }
                            }
                        }
                    }
                }
            } catch (oom: OutOfMemoryError) {
                logE("OOM in accept loop: ${oom.message}")
                _lastErrorCode.value = "OOM"
                _lastStatusMessage.value = "Server out of memory"
                _serverState.value = LanServerState.ERROR
            } catch (t: Throwable) {
                if (isActive && !bound.isClosed) {
                    logE("Accept loop failed: ${t.message}")
                    _lastErrorCode.value = "ACCEPT_FAILED"
                    _lastStatusMessage.value = "Server error: ${t.message}"
                    _serverState.value = LanServerState.ERROR
                }
            } finally {
                lifecycleMutex.withLock {
                    if (acceptJob === owner) {
                        clearListenerLocked()
                    }
                }
            }
        }
        acceptJob = job
    }

    private fun stopLocked() {
        val hadActive = acceptJob != null || serverSocket != null || _isRunning.value
        if (hadActive) {
            _serverState.value = LanServerState.STOPPING
        }
        clearListenerLocked()
    }

    private fun clearListenerLocked() {
        val job = acceptJob
        acceptJob = null
        job?.cancel()
        unregisterNetworkCallback()
        nsdAdvertiser?.unregister()
        runCatching { serverSocket?.close() }
        serverSocket = null
        currentIp = null
        _isRunning.value = false
        _serverUrl.value = null
        _pairingPin.value = null
        if (_serverState.value != LanServerState.ERROR) {
            _serverState.value = LanServerState.STOPPED
        }
    }

    private fun registerNetworkCallback(boundPort: Int) {
        val ctx = appContext ?: return
        if (networkCallback != null) return
        runCatching {
            val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
            val callback = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    refreshNetworkAddress(boundPort)
                }

                override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
                    refreshNetworkAddress(boundPort)
                }
            }
            cm.registerDefaultNetworkCallback(callback)
            networkCallback = callback
        }.onFailure { err ->
            logW("registerDefaultNetworkCallback failed: ${err.message}")
        }
    }

    private fun unregisterNetworkCallback() {
        val callback = networkCallback ?: return
        networkCallback = null
        val ctx = appContext ?: return
        runCatching {
            val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            cm?.unregisterNetworkCallback(callback)
        }
    }

    private fun refreshNetworkAddress(boundPort: Int) {
        scope.launch {
            if (!_isRunning.value) return@launch
            val newIp = getLocalIpAddress() ?: return@launch
            if (newIp != currentIp) {
                logI("Network IP updated: ${currentIp ?: "none"} -> $newIp")
                currentIp = newIp
                _serverUrl.value = "http://$newIp:$boundPort"
                nsdAdvertiser?.reregister(boundPort)
            }
        }
    }

    fun regeneratePin() {
        if (_isRunning.value) {
            _pairingPin.value = generatePin()
        }
    }

    private fun generatePin(): String {
        val rng = secureRandom ?: SecureRandom().also { secureRandom = it }
        return rng.nextInt(1_000_000).toString().padStart(6, '0')
    }

    private suspend fun handleClient(socket: Socket) {
        withContext(Dispatchers.IO) {
            socket.use { client ->
                val input = BufferedInputStream(client.getInputStream())
                val requestLine = readAsciiLine(input) ?: return@withContext
                val parts = requestLine.split(" ")
                if (parts.size < 2) return@withContext
                val method = parts[0].uppercase()
                val path = parts[1].substringBefore("?")

                val headers = mutableMapOf<String, String>()
                while (true) {
                    val line = readAsciiLine(input) ?: break
                    if (line.isEmpty()) break
                    val colonIdx = line.indexOf(':')
                    if (colonIdx > 0) {
                        val name = line.substring(0, colonIdx).trim().lowercase()
                        val value = line.substring(colonIdx + 1).trim()
                        headers[name] = value
                    }
                }

                if (method == "POST" && path == "/api/v1/update/apk") {
                    handleApkUpload(client, headers, input)
                    return@withContext
                }

                val maxAllowedBody = if (method == "POST" && path == "/api/v1/restore") {
                    MAX_BACKUP_BYTES
                } else {
                    MAX_BODY_BYTES
                }
                val rawContentLength = headers["content-length"]?.toLongOrNull() ?: 0L
                if (rawContentLength > maxAllowedBody) {
                    writeJsonResponse(
                        client,
                        413,
                        "Payload Too Large",
                        json.encodeToString(LanErrorResponse("Request body exceeds maximum size"))
                    )
                    return@withContext
                }
                val contentLength = rawContentLength.toInt().coerceAtLeast(0)
                val body = if (contentLength > 0) {
                    val buffer = ByteArray(contentLength)
                    var totalRead = 0
                    while (totalRead < contentLength) {
                        val read = input.read(buffer, totalRead, contentLength - totalRead)
                        if (read == -1) break
                        totalRead += read
                    }
                    String(buffer, 0, totalRead, StandardCharsets.UTF_8)
                } else {
                    ""
                }

                // Automatic startup allows sync, but setup requires the LAN tab on TV.
                if (method == "POST" && (path == "/add" || path == "/api/v1/pair") && !setupVisible) {
                    writeJsonResponse(client, 403, "Forbidden",
                        json.encodeToString(LanErrorResponse("Open the LAN sync tab on TV first")))
                    return@withContext
                }

                when {
                    method == "GET" && path == "/" -> {
                        writeHttpResponse(client, 200, "OK", "text/html; charset=utf-8", renderHtmlPage())
                    }
                    method == "POST" && path == "/add" -> {
                        handleAddUrl(client, body)
                    }
                    method == "GET" && path == "/api/v1/info" -> {
                        val info = LanInfoResponse(
                            app = "AtrisStream",
                            version = APP_VERSION,
                            deviceName = getDeviceName(),
                            protocol = SYNC_PROTOCOL_VERSION,
                            versionCode = BuildConfig.VERSION_CODE,
                            packageId = appContext?.packageName ?: "com.atrishub.atrisstream",
                            signingCertSha256 = cachedSigningCertSha256,
                            platform = "android_tv"
                        )
                        writeJsonResponse(client, 200, "OK", json.encodeToString(info))
                    }
                    method == "POST" && path == "/api/v1/pair" -> {
                        handlePair(client, body)
                    }
                    method == "POST" && path == "/api/v1/sync" -> {
                        handleSync(client, headers, body)
                    }
                    method == "GET" && path == "/api/v1/backup" -> {
                        handleBackup(client, headers)
                    }
                    method == "POST" && path == "/api/v1/restore" -> {
                        handleRestore(client, headers, body)
                    }
                    else -> {
                        writeHttpResponse(client, 404, "Not Found", "text/plain", "Not Found")
                    }
                }
            }
        }
    }

    private suspend fun handleAddUrl(client: Socket, body: String) {
        val submittedUrl = extractUrlFromBody(body)
        if (submittedUrl.isNullOrBlank()) {
            writeHttpResponse(
                client,
                400,
                "Bad Request",
                "text/html; charset=utf-8",
                renderHtmlPage(error = "Please enter a valid URL.")
            )
            return
        }
        val result = sourceManager?.addSourceFromUrl(submittedUrl.trim())
            ?: Result.failure(IllegalStateException("SourceManager unavailable"))
        result.fold(
            onSuccess = { added ->
                val msg = "Added ${added.size} source(s) from $submittedUrl"
                _lastStatusMessage.value = msg
                writeHttpResponse(
                    client,
                    200,
                    "OK",
                    "text/html; charset=utf-8",
                    renderHtmlPage(success = msg)
                )
            },
            onFailure = { err ->
                val msg = "Failed: ${err.message ?: "Unknown error"}"
                _lastStatusMessage.value = msg
                val statusCode = if (err is IllegalArgumentException) 400 else 500
                val reason = if (statusCode == 400) "Bad Request" else "Internal Server Error"
                writeHttpResponse(
                    client,
                    statusCode,
                    reason,
                    "text/html; charset=utf-8",
                    renderHtmlPage(error = msg)
                )
            }
        )
    }

    private fun handlePair(client: Socket, body: String) {
        val now = System.currentTimeMillis()
        val windowStart = pairWindowStartMs.get()
        if (now - windowStart > PAIR_RATE_LIMIT_WINDOW_MS) {
            pairWindowStartMs.set(now)
            pairFailedAttempts.set(0)
        }
        if (pairFailedAttempts.get() >= PAIR_MAX_FAILED_ATTEMPTS) {
            writeJsonResponse(
                client,
                429,
                "Too Many Requests",
                json.encodeToString(LanErrorResponse("Too many pairing attempts. Try again shortly."))
            )
            return
        }

        val request = runCatching { json.decodeFromString<PairRequest>(body) }.getOrNull()
        val activePin = _pairingPin.value
        if (request == null || activePin.isNullOrBlank() || request.pin.trim() != activePin) {
            pairFailedAttempts.incrementAndGet()
            writeJsonResponse(
                client,
                403,
                "Forbidden",
                json.encodeToString(LanErrorResponse("Invalid PIN"))
            )
            return
        }

        pairFailedAttempts.set(0)
        val token = UUID.randomUUID().toString()
        authorizedTokens.add(token)
        prefs?.edit()?.putStringSet(KEY_AUTHORIZED_TOKENS, authorizedTokens.toSet())?.apply()

        val peerName = request.deviceName.trim().ifBlank { "Desktop" }
        _lastStatusMessage.value = "Paired with $peerName"

        val response = PairResponse(
            token = token,
            deviceName = getDeviceName(),
            platform = "android_tv"
        )
        writeJsonResponse(client, 200, "OK", json.encodeToString(response))
    }

    private suspend fun handleSync(
        client: Socket,
        headers: Map<String, String>,
        body: String
    ) {
        val token = headers["x-atris-token"]
        if (token.isNullOrBlank() || token !in authorizedTokens) {
            writeJsonResponse(
                client,
                401,
                "Unauthorized",
                json.encodeToString(LanErrorResponse("Unauthorized"))
            )
            return
        }

        val incomingResult = runCatching { json.decodeFromString<SyncPayloadWire>(body).toSyncPayload() }
        val incoming = incomingResult.getOrNull()
        if (incoming == null) {
            val err = incomingResult.exceptionOrNull()
            val detail = err?.message?.replace('\n', ' ')?.trim()?.take(120)
            val errorMessage = if (detail.isNullOrBlank()) {
                "Invalid sync payload"
            } else {
                "Invalid sync payload: $detail"
            }
            _lastStatusMessage.value = errorMessage
            writeJsonResponse(
                client,
                400,
                "Bad Request",
                json.encodeToString(LanErrorResponse(errorMessage))
            )
            return
        }

        syncMutex.withLock {
            val localSources = repository?.getAllSources().orEmpty()
            val localWatchProgress = readAllWatchProgress()
            val localWatchlist = repository?.getAllWatchlistItems().orEmpty()
            val localRepositories = repository?.getSourceRepositories().orEmpty()
            val localCanonical = repository?.getAllCanonicalMedia().orEmpty()
            val localLinks = repository?.getAllMediaSourceLinks().orEmpty()

            val progressMerge = LanSyncMerger.mergeWatchProgress(localWatchProgress, incoming.watchProgress)
            val sourceMerge = LanSyncMerger.mergeSources(localSources, incoming.sources)
            val watchlistMerge = LanSyncMerger.mergeWatchlist(localWatchlist, incoming.watchlist)
            val repoMerge = LanSyncMerger.mergeRepositories(localRepositories, incoming.repositories)
            val canonicalMerge = LanSyncMerger.mergeCanonicalMedia(
                localCanonical,
                incoming.canonicalMedia
            )
            val linkMerge = LanSyncMerger.mergeMediaSourceLinks(
                localLinks,
                incoming.mediaSourceLinks
            )

            val hasWrites = canonicalMerge.toUpsert.isNotEmpty() ||
                linkMerge.toUpsert.isNotEmpty() ||
                progressMerge.toUpsert.isNotEmpty() ||
                sourceMerge.toUpsert.isNotEmpty() ||
                watchlistMerge.toUpsert.isNotEmpty() ||
                repoMerge.toUpsert.isNotEmpty()

            if (repository != null && hasWrites) {
                val applyWrites: suspend () -> Unit = {
                    for (canonical in canonicalMerge.toUpsert) {
                        repository.upsertCanonicalMedia(canonical)
                    }
                    for (link in linkMerge.toUpsert) {
                        repository.upsertMediaSourceLink(link)
                    }
                    for (progress in progressMerge.toUpsert) {
                        repository.upsertWatchProgress(progress)
                    }
                    for (source in sourceMerge.toUpsert) {
                        repository.upsertSource(source)
                    }
                    for (item in watchlistMerge.toUpsert) {
                        repository.upsertWatchlistItem(item)
                    }
                    for (repo in repoMerge.toUpsert) {
                        repository.upsertSourceRepository(repo)
                    }
                }
                if (database != null) {
                    repository.runInTransaction { applyWrites() }
                } else {
                    applyWrites()
                }
                if (sourceMerge.toUpsert.any { it.rawConfig.isNullOrBlank() }) {
                    runCatching { sourceManager?.hydrateMissingRawConfigs() }
                }
            }

            val responsePayload = if (repository != null && hasWrites) {
                SyncPayload(
                    sources = repository.getAllSources(),
                    watchProgress = repository.getAllWatchProgress(),
                    watchlist = repository.getAllWatchlistItems(),
                    repositories = repository.getSourceRepositories(),
                    canonicalMedia = repository.getAllCanonicalMedia(),
                    mediaSourceLinks = repository.getAllMediaSourceLinks()
                )
            } else {
                SyncPayload(
                    sources = sourceMerge.merged,
                    watchProgress = progressMerge.merged,
                    watchlist = watchlistMerge.merged,
                    repositories = repoMerge.merged,
                    canonicalMedia = canonicalMerge.merged,
                    mediaSourceLinks = linkMerge.merged
                )
            }

            _lastStatusMessage.value = "Synced (${progressMerge.toUpsert.size} progress, ${sourceMerge.toUpsert.size} sources, ${watchlistMerge.toUpsert.size} watchlist, ${repoMerge.toUpsert.size} repos)"
            writeJsonResponse(client, 200, "OK", json.encodeToString(SyncPayloadWire.fromSyncPayload(responsePayload)))
        }
    }

    private suspend fun handleBackup(
        client: Socket,
        headers: Map<String, String>
    ) {
        val token = headers["x-atris-token"]
        if (token.isNullOrBlank() || token !in authorizedTokens) {
            writeJsonResponse(
                client,
                401,
                "Unauthorized",
                json.encodeToString(LanErrorResponse("Unauthorized"))
            )
            return
        }

        val prefsSnapshot = preferencesRepository?.let { repo ->
            LanBackupPreferences(
                appLanguage = repo.appLanguage.first(),
                preferredQuality = repo.preferredQuality.first(),
                preferredSubtitleLang = repo.preferredSubtitleLang.first(),
                subtitleAppearance = repo.subtitleAppearance.first(),
                primaryMovieSourceId = repo.primaryMovieSourceId.first(),
                primaryTvSourceId = repo.primaryTvSourceId.first(),
                primaryAnimeSourceId = repo.primaryAnimeSourceId.first(),
                trackSeriesNewEpisodes = repo.trackSeriesNewEpisodes.first()
            )
        }

        val payload = LanBackupPayload(
            version = 1,
            exportedAt = System.currentTimeMillis(),
            appVersion = APP_VERSION,
            packageId = appContext?.packageName ?: "com.atrishub.atrisstream",
            sources = repository?.getAllSources().orEmpty(),
            watchProgress = readAllWatchProgress(),
            watchlist = repository?.getAllWatchlistItems().orEmpty(),
            repositories = repository?.getSourceRepositories().orEmpty(),
            canonicalMedia = repository?.getAllCanonicalMedia().orEmpty().map(SyncCanonicalMediaWire::fromModel),
            mediaSourceLinks = repository?.getAllMediaSourceLinks().orEmpty().map(SyncMediaSourceLinkWire::fromModel),
            preferences = prefsSnapshot
        )

        _lastStatusMessage.value = "Exported backup (${payload.sources.size} sources, ${payload.watchProgress.size} progress)"
        writeJsonResponse(
            client,
            200,
            "OK",
            json.encodeToString(payload),
            extraHeaders = mapOf(
                "Content-Disposition" to "attachment; filename=\"atrisstream-backup.json\""
            )
        )
    }

    private suspend fun handleRestore(
        client: Socket,
        headers: Map<String, String>,
        body: String
    ) {
        val token = headers["x-atris-token"]
        if (token.isNullOrBlank() || token !in authorizedTokens) {
            writeJsonResponse(
                client,
                401,
                "Unauthorized",
                json.encodeToString(LanErrorResponse("Unauthorized"))
            )
            return
        }

        val incoming = runCatching { json.decodeFromString<LanBackupPayload>(body) }.getOrNull()
        if (incoming == null) {
            writeJsonResponse(
                client,
                400,
                "Bad Request",
                json.encodeToString(LanErrorResponse("Invalid backup payload"))
            )
            return
        }

        syncMutex.withLock {
            val localRepositories = repository?.getSourceRepositories().orEmpty()
            val localSources = repository?.getAllSources().orEmpty()
            val localWatchlist = repository?.getAllWatchlistItems().orEmpty()
            val localWatchProgress = readAllWatchProgress()
            val localCanonical = repository?.getAllCanonicalMedia().orEmpty()
            val localLinks = repository?.getAllMediaSourceLinks().orEmpty()

            val repoMerge = LanSyncMerger.mergeRepositories(
                localRepositories,
                incoming.repositories.filter { it.url.isNotBlank() }
            )
            val sourceMerge = LanSyncMerger.mergeSources(
                localSources,
                incoming.sources.filter { !it.isBuiltIn && it.id.isNotBlank() }
            )
            val watchlistMerge = LanSyncMerger.mergeWatchlist(
                localWatchlist,
                incoming.watchlist.filter { it.sourceId.isNotBlank() && it.mediaId.isNotBlank() }
            )
            val progressMerge = LanSyncMerger.mergeWatchProgress(
                localWatchProgress,
                incoming.watchProgress.filter { it.sourceId.isNotBlank() && it.mediaId.isNotBlank() }
            )
            val canonicalMerge = LanSyncMerger.mergeCanonicalMedia(
                localCanonical,
                incoming.canonicalMedia.map { it.toModel() }
            )
            val linkMerge = LanSyncMerger.mergeMediaSourceLinks(
                localLinks,
                incoming.mediaSourceLinks.map { it.toModel() }
            )

            // Merge repositories, sources, canonical links, watchlist, then watchProgress in order to respect WatchlistTrackingPolicy.
            if (repository != null) {
                val applyWrites: suspend () -> Unit = {
                    for (canonical in canonicalMerge.toUpsert) {
                        repository.upsertCanonicalMedia(canonical)
                    }
                    for (link in linkMerge.toUpsert) {
                        repository.upsertMediaSourceLink(link)
                    }
                    for (repo in repoMerge.toUpsert) {
                        repository.upsertSourceRepository(repo)
                    }
                    for (source in sourceMerge.toUpsert) {
                        repository.upsertSource(source)
                    }
                    for (item in watchlistMerge.toUpsert) {
                        repository.upsertWatchlistItem(item)
                    }
                    for (progress in progressMerge.toUpsert) {
                        repository.upsertWatchProgress(progress)
                    }
                }
                if (database != null) {
                    repository.runInTransaction { applyWrites() }
                } else {
                    applyWrites()
                }
                if (sourceMerge.toUpsert.any { it.rawConfig.isNullOrBlank() }) {
                    runCatching { sourceManager?.hydrateMissingRawConfigs() }
                }
            }

            var prefsRestored = false
            val incomingPrefs = incoming.preferences
            if (preferencesRepository != null && incomingPrefs != null) {
                incomingPrefs.appLanguage?.takeIf { it.isNotBlank() }?.let {
                    preferencesRepository.setAppLanguage(it)
                }
                incomingPrefs.preferredQuality?.takeIf { it.isNotBlank() }?.let {
                    preferencesRepository.setPreferredQuality(it)
                }
                incomingPrefs.preferredSubtitleLang?.takeIf { it.isNotBlank() }?.let {
                    preferencesRepository.setPreferredSubtitleLang(it)
                }
                incomingPrefs.subtitleAppearance?.let {
                    preferencesRepository.setSubtitleAppearance(it)
                }
                incomingPrefs.primaryMovieSourceId?.takeIf { it.isNotBlank() }?.let {
                    preferencesRepository.setPrimaryMovieSourceId(it)
                }
                incomingPrefs.primaryTvSourceId?.takeIf { it.isNotBlank() }?.let {
                    preferencesRepository.setPrimaryTvSourceId(it)
                }
                incomingPrefs.primaryAnimeSourceId?.takeIf { it.isNotBlank() }?.let {
                    preferencesRepository.setPrimaryAnimeSourceId(it)
                }
                incomingPrefs.trackSeriesNewEpisodes?.let {
                    preferencesRepository.setTrackSeriesNewEpisodes(it)
                }
                prefsRestored = true
            }

            val summary = LanRestoreResponse(
                status = "ok",
                sourcesRestored = sourceMerge.toUpsert.size,
                repositoriesRestored = repoMerge.toUpsert.size,
                watchlistRestored = watchlistMerge.toUpsert.size,
                watchProgressRestored = progressMerge.toUpsert.size,
                preferencesRestored = prefsRestored
            )
            _lastStatusMessage.value = "Restored backup (${summary.sourcesRestored} sources, ${summary.watchProgressRestored} progress, ${summary.watchlistRestored} watchlist)"
            writeJsonResponse(client, 200, "OK", json.encodeToString(summary))
        }
    }

    private fun handleApkUpload(
        client: Socket,
        headers: Map<String, String>,
        input: BufferedInputStream
    ) {
        val token = headers["x-atris-token"]
        if (token.isNullOrBlank() || token !in authorizedTokens) {
            writeJsonResponse(
                client,
                401,
                "Unauthorized",
                json.encodeToString(LanErrorResponse("Unauthorized"))
            )
            return
        }

        val incomingVersionCode = headers["x-atris-version-code"]?.trim()?.toLongOrNull()
        val currentVersionCode = (appUpdateManager?.currentVersionCode ?: BuildConfig.VERSION_CODE).toLong()
        if (incomingVersionCode != null && incomingVersionCode < currentVersionCode) {
            writeJsonResponse(
                client,
                409,
                "Conflict",
                json.encodeToString(
                    LanErrorResponse(
                        error = "Cannot downgrade from versionCode $currentVersionCode to $incomingVersionCode",
                        code = "VERSION_DOWNGRADE"
                    )
                )
            )
            return
        }

        val contentLength = headers["content-length"]?.toLongOrNull() ?: -1L
        if (contentLength <= 0L) {
            writeJsonResponse(
                client,
                400,
                "Bad Request",
                json.encodeToString(LanErrorResponse("Missing or invalid Content-Length"))
            )
            return
        }
        if (contentLength > MAX_APK_BYTES) {
            writeJsonResponse(
                client,
                413,
                "Payload Too Large",
                json.encodeToString(LanErrorResponse("APK exceeds maximum size"))
            )
            return
        }

        val updatesDir = appUpdateManager?.updatesDir
            ?: appContext?.cacheDir?.let { File(it, "updates") }
            ?: File(System.getProperty("java.io.tmpdir"), "atris_updates")
        updatesDir.mkdirs()

        val requiredBytes = contentLength + APK_SPACE_MARGIN_BYTES
        val availableBytes = runCatching { StatFs(updatesDir.absolutePath).availableBytes }.getOrNull()
        if (availableBytes != null && availableBytes < requiredBytes) {
            writeJsonResponse(
                client,
                507,
                "Insufficient Storage",
                json.encodeToString(LanErrorResponse("Insufficient storage space for APK update"))
            )
            return
        }

        val rawVersion = headers["x-atris-version"]?.trim().orEmpty()
        val displayVersion = rawVersion.ifBlank { "lan" }
        val safeVersion = AppUpdateManager.sanitizeFileName(displayVersion)
        val expectedSha = headers["x-atris-sha256"]?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
        val releaseNotes = headers["x-atris-release-notes"]?.let { encoded ->
            runCatching { URLDecoder.decode(encoded, "UTF-8") }.getOrDefault(encoded)
        }

        val partFile = File(updatesDir, "AtrisStream-lan-$safeVersion.apk.part")
        val finalFile = File(updatesDir, "AtrisStream-lan-$safeVersion.apk")
        if (partFile.exists()) partFile.delete()

        val digest = MessageDigest.getInstance("SHA-256")
        var totalRead = 0L
        val buffer = ByteArray(16 * 1024)

        try {
            FileOutputStream(partFile).use { output ->
                while (totalRead < contentLength) {
                    val toRead = minOf(buffer.size.toLong(), contentLength - totalRead).toInt()
                    val read = input.read(buffer, 0, toRead)
                    if (read == -1) break
                    output.write(buffer, 0, read)
                    digest.update(buffer, 0, read)
                    totalRead += read
                }
                output.flush()
            }
        } catch (e: Exception) {
            partFile.delete()
            writeJsonResponse(
                client,
                500,
                "Internal Server Error",
                json.encodeToString(LanErrorResponse("Failed to store APK: ${e.message ?: "I/O error"}"))
            )
            return
        }

        if (totalRead != contentLength) {
            partFile.delete()
            writeJsonResponse(
                client,
                400,
                "Bad Request",
                json.encodeToString(LanErrorResponse("Incomplete APK upload ($totalRead/$contentLength bytes)"))
            )
            return
        }

        val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
        if (!AppUpdateManager.isRequiredSha256Match(expectedSha, actualSha)) {
            partFile.delete()
            writeJsonResponse(
                client,
                400,
                "Bad Request",
                json.encodeToString(
                    LanErrorResponse(
                        if (expectedSha.isNullOrBlank()) "Missing or mismatched X-Atris-Sha256" else "SHA-256 mismatch"
                    )
                )
            )
            return
        }

        if (finalFile.exists()) finalFile.delete()
        if (!partFile.renameTo(finalFile)) {
            partFile.copyTo(finalFile, overwrite = true)
            partFile.delete()
        }

        if (appContext != null && appUpdateManager != null) {
            when (val compatibility = appUpdateManager.inspectApkForInstall(appContext, finalFile)) {
                is ApkCompatibilityResult.Compatible -> Unit
                is ApkCompatibilityResult.SigningConflict -> {
                    finalFile.delete()
                    writeJsonResponse(
                        client,
                        409,
                        "Conflict",
                        json.encodeToString(
                            LanErrorResponse(
                                error = "APK signing certificate does not match installed app",
                                code = "SIGNATURE_MISMATCH",
                                installedCertSha256 = compatibility.installedCertSha256s.firstOrNull(),
                                incomingCertSha256 = compatibility.incomingCertSha256s.firstOrNull()
                            )
                        )
                    )
                    return
                }
                is ApkCompatibilityResult.PackageMismatch -> {
                    finalFile.delete()
                    writeJsonResponse(
                        client,
                        409,
                        "Conflict",
                        json.encodeToString(
                            LanErrorResponse(
                                error = "Package ID mismatch: expected ${compatibility.expectedPackage}, got ${compatibility.actualPackage}",
                                code = "PACKAGE_MISMATCH"
                            )
                        )
                    )
                    return
                }
                is ApkCompatibilityResult.DowngradeBlocked -> {
                    finalFile.delete()
                    writeJsonResponse(
                        client,
                        409,
                        "Conflict",
                        json.encodeToString(
                            LanErrorResponse(
                                error = "Cannot downgrade from versionCode ${compatibility.installedVersionCode} to ${compatibility.incomingVersionCode}",
                                code = "VERSION_DOWNGRADE"
                            )
                        )
                    )
                    return
                }
                is ApkCompatibilityResult.ExpectedCertMismatch -> {
                    finalFile.delete()
                    writeJsonResponse(
                        client,
                        409,
                        "Conflict",
                        json.encodeToString(
                            LanErrorResponse(
                                error = "APK signing certificate does not match expected release certificate",
                                code = "SIGNATURE_MISMATCH",
                                installedCertSha256 = compatibility.expectedCertSha256,
                                incomingCertSha256 = compatibility.incomingCertSha256s.firstOrNull()
                            )
                        )
                    )
                    return
                }
                is ApkCompatibilityResult.InvalidApk -> {
                    finalFile.delete()
                    writeJsonResponse(
                        client,
                        400,
                        "Bad Request",
                        json.encodeToString(
                            LanErrorResponse(
                                error = compatibility.reason,
                                code = "INVALID_APK"
                            )
                        )
                    )
                    return
                }
            }
        }

        appUpdateManager?.onLanApkReceived(
            apkFile = finalFile,
            version = displayVersion,
            releaseNotes = releaseNotes,
            sha256 = expectedSha ?: actualSha
        )
        _lastStatusMessage.value = "Received APK update ($displayVersion, $totalRead bytes)"

        writeJsonResponse(
            client,
            200,
            "OK",
            json.encodeToString(
                LanApkReadyResponse(
                    status = "ready",
                    version = displayVersion,
                    bytes = totalRead
                )
            )
        )
    }

    internal fun addAuthorizedTokenForTest(token: String) {
        authorizedTokens.add(token)
    }

    internal fun boundPortForTest(): Int = serverSocket?.localPort ?: port

    private suspend fun readAllWatchProgress(): List<WatchProgress> =
        repository?.getAllWatchProgress().orEmpty()

    private fun readAsciiLine(input: BufferedInputStream): String? {
        val out = ByteArrayOutputStream(128)
        val scratch = ByteArray(256)
        var sawAny = false
        while (true) {
            input.mark(scratch.size)
            val n = input.read(scratch, 0, scratch.size)
            if (n == -1) {
                return if (sawAny) out.toString(StandardCharsets.UTF_8.name()) else null
            }
            sawAny = true
            var newlineIdx = -1
            for (i in 0 until n) {
                if (scratch[i] == '\n'.code.toByte()) {
                    newlineIdx = i
                    break
                }
            }
            if (newlineIdx >= 0) {
                val len = if (newlineIdx > 0 && scratch[newlineIdx - 1] == '\r'.code.toByte()) {
                    newlineIdx - 1
                } else {
                    newlineIdx
                }
                if (out.size() + len > MAX_HEADER_LINE_BYTES) {
                    return null
                }
                out.write(scratch, 0, len)
                // Rewind stream to byte immediately after '\n'.
                input.reset()
                var toSkip = (newlineIdx + 1).toLong()
                while (toSkip > 0L) {
                    val skipped = input.skip(toSkip)
                    if (skipped <= 0L) break
                    toSkip -= skipped
                }
                val bytes = out.toByteArray()
                val finalLen = if (bytes.isNotEmpty() && bytes[bytes.size - 1] == '\r'.code.toByte()) {
                    bytes.size - 1
                } else {
                    bytes.size
                }
                return String(bytes, 0, finalLen, StandardCharsets.UTF_8)
            }
            if (out.size() + n >= MAX_HEADER_LINE_BYTES) {
                return null
            }
            out.write(scratch, 0, n)
        }
    }

    private fun getDeviceName(): String =
        Build.MODEL?.takeIf { it.isNotBlank() } ?: "Android TV"

    private fun extractUrlFromBody(body: String): String? {
        val trimmed = body.trim()
        if (trimmed.startsWith("{")) {
            val match = Regex("\"url\"\\s*:\\s*\"([^\"]+)\"").find(trimmed)
            return match?.groupValues?.getOrNull(1)
        }
        return trimmed.split("&")
            .mapNotNull { pair ->
                val idx = pair.indexOf('=')
                if (idx <= 0) null else {
                    val key = URLDecoder.decode(pair.substring(0, idx), "UTF-8")
                    val value = URLDecoder.decode(pair.substring(idx + 1), "UTF-8")
                    key to value
                }
            }
            .firstOrNull { it.first == "url" }
            ?.second
    }

    private fun writeJsonResponse(
        socket: Socket,
        code: Int,
        reason: String,
        jsonBody: String,
        extraHeaders: Map<String, String> = emptyMap()
    ) {
        writeHttpResponse(socket, code, reason, "application/json; charset=utf-8", jsonBody, extraHeaders)
    }

    private fun writeHttpResponse(
        socket: Socket,
        code: Int,
        reason: String,
        contentType: String,
        body: String,
        extraHeaders: Map<String, String> = emptyMap()
    ) {
        val bodyBytes = body.toByteArray(StandardCharsets.UTF_8)
        val header = buildString {
            append("HTTP/1.1 $code $reason\r\n")
            append("Content-Type: $contentType\r\n")
            append("Content-Length: ${bodyBytes.size}\r\n")
            for ((k, v) in extraHeaders) {
                append("$k: $v\r\n")
            }
            append("Connection: close\r\n\r\n")
        }.toByteArray(StandardCharsets.UTF_8)

        val out = socket.getOutputStream()
        out.write(header)
        out.write(bodyBytes)
        out.flush()
    }

    private fun renderHtmlPage(success: String? = null, error: String? = null): String {
        val banner = when {
            success != null -> "<div class='msg ok'>${escapeHtml(success)}</div>"
            error != null -> "<div class='msg err'>${escapeHtml(error)}</div>"
            else -> ""
        }
        return """
            <!DOCTYPE html>
            <html lang="en">
            <head>
              <meta charset="UTF-8" />
              <meta name="viewport" content="width=device-width, initial-scale=1.0" />
              <title>AtrisStream • Add Resource</title>
              <style>
                body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#0B0E14; color:#F8FAFC; display:flex; align-items:center; justify-content:center; min-height:100vh; padding:20px; }
                .card { width:100%; max-width:460px; background:#141923; border:1px solid #263145; border-radius:16px; padding:24px; box-shadow:0 20px 50px rgba(0,0,0,.5); }
                h1 { margin:0 0 8px; font-size:22px; color:#38BDF8; }
                p { margin:0 0 20px; color:#94A3B8; font-size:14px; line-height:1.5; }
                input[type=url], input[type=text], input[type=file] { width:100%; box-sizing:border-box; padding:14px; border-radius:10px; border:1px solid #334155; background:#0B0E14; color:#F8FAFC; font-size:15px; margin-bottom:14px; }
                button { width:100%; padding:14px; border-radius:10px; border:none; background:#38BDF8; color:#0B0E14; font-weight:700; font-size:15px; cursor:pointer; }
                button.secondary { background:#1E293B; color:#E2E8F0; border:1px solid #334155; margin-top:8px; }
                button:disabled { opacity:.5; cursor:not-allowed; }
                .divider { border:none; border-top:1px solid #263145; margin:22px 0; }
                h2 { margin:0 0 8px; font-size:17px; color:#E2E8F0; }
                .row { display:flex; gap:8px; }
                .row input { margin-bottom:0; flex:1; }
                .row button { width:auto; padding:0 18px; }
                .hidden { display:none; }
                .msg { padding:12px; border-radius:10px; margin-bottom:16px; font-size:14px; }
                .ok { background:rgba(34,197,94,.15); border:1px solid #22C55E; color:#86EFAC; }
                .err { background:rgba(239,68,68,.15); border:1px solid #EF4444; color:#FCA5A5; }
                .footer { margin-top:18px; text-align:center; font-size:12px; color:#64748B; }
                a { color:#818CF8; text-decoration:none; }
              </style>
            </head>
            <body>
              <div class="card">
                <h1>AtrisStream TV</h1>
                <p>Paste a JSON source manifest, repository URL, or QuickJS plugin URL to send it directly to your TV.</p>
                $banner
                <form method="POST" action="/add">
                  <input type="url" name="url" placeholder="https://example.com/source.json" required autofocus />
                  <button type="submit">Send to TV</button>
                </form>

                <hr class="divider" />
                <h2>Backup &amp; Restore</h2>
                <p>Enter the 6-digit pairing PIN shown on your TV to export or restore your library, sources, and preferences.</p>
                <div id="backup-status"></div>
                <div id="pair-box" class="row">
                  <input type="text" id="pin-input" maxlength="6" inputmode="numeric" placeholder="6-digit PIN" />
                  <button type="button" id="pair-btn" onclick="pairDevice()">Pair</button>
                </div>
                <div id="backup-actions" class="hidden">
                  <button type="button" onclick="downloadBackup()">Download Backup JSON</button>
                  <input type="file" id="restore-file" accept=".json,application/json" style="margin-top:12px;" />
                  <button type="button" class="secondary" onclick="uploadRestore()">Upload &amp; Restore JSON</button>
                </div>

                <div class="footer">Powered by <a href="https://atrishub.com" target="_blank">atrishub.com</a></div>
              </div>
              <script>
                let authToken = null;
                function showBackupMsg(text, ok) {
                  const el = document.getElementById('backup-status');
                  el.className = 'msg ' + (ok ? 'ok' : 'err');
                  el.textContent = text;
                }
                async function pairDevice() {
                  const pin = document.getElementById('pin-input').value.trim();
                  if (!pin) { showBackupMsg('Please enter the 6-digit PIN.', false); return; }
                  try {
                    const res = await fetch('/api/v1/pair', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ pin, deviceName: 'Web Browser' })
                    });
                    const data = await res.json();
                    if (!res.ok) { showBackupMsg(data.error || 'Pairing failed', false); return; }
                    authToken = data.token;
                    document.getElementById('pair-box').classList.add('hidden');
                    document.getElementById('backup-actions').classList.remove('hidden');
                    showBackupMsg('Paired with ' + (data.deviceName || 'TV') + '.', true);
                  } catch (e) {
                    showBackupMsg('Pairing error: ' + e.message, false);
                  }
                }
                async function downloadBackup() {
                  if (!authToken) { showBackupMsg('Pair first.', false); return; }
                  try {
                    const res = await fetch('/api/v1/backup', {
                      headers: { 'X-Atris-Token': authToken }
                    });
                    if (!res.ok) {
                      const err = await res.json().catch(() => ({}));
                      showBackupMsg(err.error || 'Backup failed', false);
                      return;
                    }
                    const blob = await res.blob();
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = 'atrisstream-backup.json';
                    document.body.appendChild(a);
                    a.click();
                    a.remove();
                    URL.revokeObjectURL(url);
                    showBackupMsg('Backup downloaded.', true);
                  } catch (e) {
                    showBackupMsg('Download error: ' + e.message, false);
                  }
                }
                async function uploadRestore() {
                  if (!authToken) { showBackupMsg('Pair first.', false); return; }
                  const fileInput = document.getElementById('restore-file');
                  const file = fileInput.files && fileInput.files[0];
                  if (!file) { showBackupMsg('Select a backup JSON file first.', false); return; }
                  try {
                    const text = await file.text();
                    const res = await fetch('/api/v1/restore', {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                        'X-Atris-Token': authToken
                      },
                      body: text
                    });
                    const data = await res.json();
                    if (!res.ok) { showBackupMsg(data.error || 'Restore failed', false); return; }
                    showBackupMsg(
                      'Restored ' + data.sourcesRestored + ' sources, ' +
                      data.repositoriesRestored + ' repos, ' +
                      data.watchlistRestored + ' watchlist, ' +
                      data.watchProgressRestored + ' progress.',
                      true
                    );
                  } catch (e) {
                    showBackupMsg('Restore error: ' + e.message, false);
                  }
                }
              </script>
            </body>
            </html>
        """.trimIndent()
    }

    private fun escapeHtml(input: String): String =
        input.replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace("\"", "&quot;")

    private fun getLocalIpAddress(): String? = runCatching {
        NetworkInterface.getNetworkInterfaces()?.toList()
            ?.asSequence()
            ?.filter { it.isUp && !it.isLoopback }
            ?.flatMap { it.inetAddresses.toList().asSequence() }
            ?.filterIsInstance<Inet4Address>()
            ?.firstOrNull { !it.isLoopbackAddress && it.isSiteLocalAddress }
            ?.hostAddress
    }.getOrNull()

    private fun logI(msg: String) {
        runCatching { Log.i(TAG, msg) }
    }

    private fun logW(msg: String) {
        runCatching { Log.w(TAG, msg) }
    }

    private fun logE(msg: String) {
        runCatching { Log.e(TAG, msg) }
    }

    companion object {
        const val DEFAULT_PORT = 8787
        const val SYNC_PROTOCOL_VERSION = 1
        const val CLIENT_SO_TIMEOUT_MS = 15_000
        const val PAIR_MAX_FAILED_ATTEMPTS = 5
        const val PAIR_RATE_LIMIT_WINDOW_MS = 60_000L
        private const val LISTEN_BACKLOG = 16
        private const val APK_SPACE_MARGIN_BYTES = 16L * 1024 * 1024
        private val BIND_RETRY_DELAYS_MS = longArrayOf(100L, 300L, 800L)
        private const val TAG = "AtrisLanServer"
        val APP_VERSION: String get() = BuildConfig.VERSION_NAME
        private const val MAX_BODY_BYTES = 4 * 1024 * 1024
        private const val MAX_BACKUP_BYTES = 16 * 1024 * 1024
        private const val MAX_APK_BYTES = 200L * 1024 * 1024
        private const val MAX_HEADER_LINE_BYTES = 8 * 1024
        private const val KEY_PORT = "listener_port"
        private const val KEY_ENABLED = "enabled"
        private const val PREFS_NAME = "atris_lan_sync"
        private const val KEY_AUTHORIZED_TOKENS = "authorized_tokens"
    }
}
