package com.atrishub.atrisstream.sync

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import com.atrishub.atrisstream.core.database.repository.AtrisRepository
import com.atrishub.atrisstream.core.model.CanonicalMedia
import com.atrishub.atrisstream.core.model.ExternalIds
import com.atrishub.atrisstream.core.model.InstalledSource
import com.atrishub.atrisstream.core.model.MediaSourceLink
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.SourceDriverType
import com.atrishub.atrisstream.core.model.SourceRepository
import com.atrishub.atrisstream.core.model.WatchProgress
import com.atrishub.atrisstream.core.model.WatchlistItem
import com.atrishub.atrisstream.core.sourceengine.SourceManager
import com.atrishub.atrisstream.server.LanSyncMerger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.lang.ref.WeakReference
import java.security.MessageDigest
import java.security.SecureRandom
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

data class CloudSyncState(
    val isSignedIn: Boolean = false,
    val email: String? = null,
    val userId: String? = null,
    val lastSyncedAt: Long = 0L,
    val isSyncing: Boolean = false,
    val isDeviceLoginPending: Boolean = false,
    val deviceLoginCode: String? = null,
    val deviceLoginExpiresAt: Long = 0L,
    val remainingSeconds: Int = 0,
    val statusMessage: String? = null,
    val error: String? = null,
    val cloudSyncEnabled: Boolean = false,
    val lanSyncEnabled: Boolean = true
)

data class CloudSyncResult(
    val pushedProgress: Int,
    val pushedWatchlist: Int,
    val pushedSources: Int,
    val pulledProgress: Int,
    val pulledWatchlist: Int,
    val pulledSources: Int,
    val lastSyncedAt: Long
)

class CloudSyncManager(
    context: Context,
    private val okHttpClient: OkHttpClient,
    private val repository: AtrisRepository,
    private val appScope: CoroutineScope,
    private val sourceManager: SourceManager? = null
) {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        encodeDefaults = true
    }

    private val syncMutex = Mutex()
    private val random = SecureRandom()
    private var pollingJob: Job? = null
    private var autoSyncJob: Job? = null
    @Volatile
    private var lastForegroundSyncMs: Long = 0L
    @Volatile
    private var onLanSyncShouldStop: (() -> Unit)? = null

    private val _state = MutableStateFlow(loadInitialState())
    val state: StateFlow<CloudSyncState> = _state.asStateFlow()

    init {
        activeInstanceRef = WeakReference(this)
    }

    fun setLanStopCallback(callback: () -> Unit) {
        onLanSyncShouldStop = callback
    }

    private fun loadInitialState(): CloudSyncState {
        val accessToken = prefs.getString(KEY_ACCESS_TOKEN, null)
        val isSignedIn = !accessToken.isNullOrBlank()
        val cloudEnabled = if (prefs.contains(KEY_CLOUD_SYNC_ENABLED)) {
            prefs.getBoolean(KEY_CLOUD_SYNC_ENABLED, isSignedIn)
        } else {
            isSignedIn
        }
        val lanEnabled = if (prefs.contains(KEY_LAN_SYNC_ENABLED)) {
            prefs.getBoolean(KEY_LAN_SYNC_ENABLED, !isSignedIn)
        } else {
            !isSignedIn
        }
        return CloudSyncState(
            isSignedIn = isSignedIn,
            email = prefs.getString(KEY_EMAIL, null),
            userId = prefs.getString(KEY_USER_ID, null),
            lastSyncedAt = prefs.getLong(KEY_LAST_SYNCED_AT, 0L),
            cloudSyncEnabled = cloudEnabled,
            lanSyncEnabled = lanEnabled
        )
    }

    fun setCloudSyncEnabled(enabled: Boolean) {
        if (enabled) {
            prefs.edit()
                .putBoolean(KEY_CLOUD_SYNC_ENABLED, true)
                .putBoolean(KEY_LAN_SYNC_ENABLED, false)
                .apply()
            _state.value = _state.value.copy(
                cloudSyncEnabled = true,
                lanSyncEnabled = false,
                error = null
            )
            onLanSyncShouldStop?.invoke()
            if (_state.value.isSignedIn) {
                scheduleAutoSync("cloud_enabled", delayMs = 500L)
            }
        } else {
            cancelDeviceLogin()
            autoSyncJob?.cancel()
            autoSyncJob = null
            prefs.edit()
                .putBoolean(KEY_CLOUD_SYNC_ENABLED, false)
                .putBoolean(KEY_LAN_SYNC_ENABLED, true)
                .apply()
            _state.value = _state.value.copy(
                cloudSyncEnabled = false,
                lanSyncEnabled = true,
                error = null
            )
        }
    }

    fun setLanSyncEnabled(enabled: Boolean) {
        prefs.edit()
            .putBoolean(KEY_LAN_SYNC_ENABLED, enabled)
            .apply()
        _state.value = _state.value.copy(lanSyncEnabled = enabled)
        if (!enabled) {
            onLanSyncShouldStop?.invoke()
        }
    }

    fun scheduleAutoSync(reason: String, delayMs: Long = 2_000L) {
        val snapshot = _state.value
        if (!snapshot.isSignedIn || !snapshot.cloudSyncEnabled) return
        autoSyncJob?.cancel()
        autoSyncJob = appScope.launch(Dispatchers.IO) {
            delay(delayMs.coerceAtLeast(0L))
            val current = _state.value
            if (!current.isSignedIn || !current.cloudSyncEnabled) return@launch
            syncNow()
        }
    }

    fun syncOnForegroundIfStale(minIntervalMs: Long = 20_000L) {
        val snapshot = _state.value
        if (!snapshot.isSignedIn || !snapshot.cloudSyncEnabled) return
        val now = System.currentTimeMillis()
        val last = maxOf(snapshot.lastSyncedAt, lastForegroundSyncMs)
        if (last > 0L && now - last < minIntervalMs) return
        lastForegroundSyncMs = now
        appScope.launch(Dispatchers.IO) {
            val current = _state.value
            if (!current.isSignedIn || !current.cloudSyncEnabled) return@launch
            syncNow()
        }
    }

    private fun saveSession(
        email: String,
        userId: String,
        accessToken: String,
        refreshToken: String,
        expiresAtMs: Long,
        lastSyncedAt: Long = prefs.getLong(KEY_LAST_SYNCED_AT, 0L),
        activateCloudMode: Boolean = false
    ) {
        val editor = prefs.edit()
            .putString(KEY_EMAIL, email)
            .putString(KEY_USER_ID, userId)
            .putString(KEY_ACCESS_TOKEN, accessToken)
            .putString(KEY_REFRESH_TOKEN, refreshToken)
            .putLong(KEY_EXPIRES_AT, expiresAtMs)
            .putLong(KEY_LAST_SYNCED_AT, lastSyncedAt)

        val nextCloudEnabled = if (activateCloudMode) true else _state.value.cloudSyncEnabled
        val nextLanEnabled = if (activateCloudMode) false else _state.value.lanSyncEnabled
        if (activateCloudMode) {
            editor
                .putBoolean(KEY_CLOUD_SYNC_ENABLED, true)
                .putBoolean(KEY_LAN_SYNC_ENABLED, false)
        }
        editor.apply()

        _state.value = _state.value.copy(
            isSignedIn = true,
            email = email,
            userId = userId,
            lastSyncedAt = lastSyncedAt,
            cloudSyncEnabled = nextCloudEnabled,
            lanSyncEnabled = nextLanEnabled,
            error = null
        )

        if (activateCloudMode) {
            onLanSyncShouldStop?.invoke()
        }
    }

    fun signOut() {
        cancelDeviceLogin()
        autoSyncJob?.cancel()
        autoSyncJob = null
        prefs.edit()
            .clear()
            .putBoolean(KEY_CLOUD_SYNC_ENABLED, false)
            .putBoolean(KEY_LAN_SYNC_ENABLED, true)
            .apply()
        _state.value = CloudSyncState(
            cloudSyncEnabled = false,
            lanSyncEnabled = true
        )
    }

    fun cancelDeviceLogin() {
        pollingJob?.cancel()
        pollingJob = null
        _state.value = _state.value.copy(
            isDeviceLoginPending = false,
            deviceLoginCode = null,
            deviceLoginExpiresAt = 0L,
            remainingSeconds = 0
        )
    }

    suspend fun startDeviceLogin(): Result<String> = withContext(Dispatchers.IO) {
        cancelDeviceLogin()
        _state.value = _state.value.copy(error = null, statusMessage = null)

        val secretBytes = ByteArray(32)
        random.nextBytes(secretBytes)
        val secretHex = secretBytes.toHex()
        val secretHash = sha256Hex(secretHex)

        val body = buildJsonObject {
            put("p_device_secret_hash", secretHash)
            put("p_device_name", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
        }

        val resp = runCatching {
            postJson("/rest/v1/rpc/create_device_login_code", body, bearerToken = null)
        }.getOrElse { err ->
            val msg = err.message ?: "Failed to request device code"
            _state.value = _state.value.copy(error = msg)
            return@withContext Result.failure(err)
        }

        if (resp.first !in 200..299) {
            val msg = "Device code error (HTTP ${resp.first})"
            _state.value = _state.value.copy(error = msg)
            return@withContext Result.failure(IllegalStateException(msg))
        }

        val obj = resp.second
        val code = obj["code"]?.jsonPrimitive?.contentOrNull?.trim()?.uppercase()
        if (code.isNullOrBlank()) {
            val msg = "Invalid device code response"
            _state.value = _state.value.copy(error = msg)
            return@withContext Result.failure(IllegalStateException(msg))
        }

        val expiresAtMs = parseExpiresAtMs(obj["expiresAt"], defaultOffsetMs = 600_000L)
        val remainingSec = ((expiresAtMs - System.currentTimeMillis()) / 1000L).coerceAtLeast(0L).toInt()

        _state.value = _state.value.copy(
            isDeviceLoginPending = true,
            deviceLoginCode = code,
            deviceLoginExpiresAt = expiresAtMs,
            remainingSeconds = remainingSec,
            statusMessage = null,
            error = null
        )

        startPollingDeviceLogin(code = code, secretHash = secretHash, expiresAtMs = expiresAtMs)
        Result.success(code)
    }

    private fun startPollingDeviceLogin(code: String, secretHash: String, expiresAtMs: Long) {
        pollingJob?.cancel()
        pollingJob = appScope.launch(Dispatchers.IO) {
            var lastPollMs = 0L
            while (isActive) {
                val now = System.currentTimeMillis()
                val remaining = ((expiresAtMs - now) / 1000L).coerceAtLeast(0L).toInt()
                if (remaining <= 0) {
                    _state.value = _state.value.copy(
                        isDeviceLoginPending = false,
                        deviceLoginCode = null,
                        deviceLoginExpiresAt = 0L,
                        remainingSeconds = 0,
                        error = "Device code expired"
                    )
                    break
                }

                _state.value = _state.value.copy(remainingSeconds = remaining)

                if (now - lastPollMs >= 3_000L) {
                    lastPollMs = now
                    val pollBody = buildJsonObject {
                        put("p_code", code)
                        put("p_device_secret_hash", secretHash)
                    }
                    val pollResult = runCatching {
                        postJson("/rest/v1/rpc/poll_device_login_code", pollBody, bearerToken = null)
                    }.getOrNull()

                    if (pollResult != null && pollResult.first in 200..299) {
                        val status = pollResult.second["status"]?.jsonPrimitive?.contentOrNull
                        when (status) {
                            "approved" -> {
                                val sessionObj = pollResult.second["session"] as? JsonObject
                                if (sessionObj != null && applySessionJson(sessionObj, fallbackEmail = "", activateCloudMode = true)) {
                                    _state.value = _state.value.copy(
                                        isDeviceLoginPending = false,
                                        deviceLoginCode = null,
                                        deviceLoginExpiresAt = 0L,
                                        remainingSeconds = 0,
                                        statusMessage = "Signed in. Syncing...",
                                        error = null
                                    )
                                    syncNow()
                                    break
                                } else {
                                    _state.value = _state.value.copy(
                                        isDeviceLoginPending = false,
                                        deviceLoginCode = null,
                                        deviceLoginExpiresAt = 0L,
                                        remainingSeconds = 0,
                                        error = "Invalid session received"
                                    )
                                    break
                                }
                            }
                            "expired" -> {
                                _state.value = _state.value.copy(
                                    isDeviceLoginPending = false,
                                    deviceLoginCode = null,
                                    deviceLoginExpiresAt = 0L,
                                    remainingSeconds = 0,
                                    error = "Device code expired"
                                )
                                break
                            }
                        }
                    }
                }

                delay(1_000L)
            }
        }
    }

    suspend fun signInWithPassword(email: String, password: String): Result<Unit> =
        withContext(Dispatchers.IO) {
            val cleanEmail = email.trim()
            if (cleanEmail.isBlank() || password.isBlank()) {
                return@withContext Result.failure(IllegalArgumentException("Email and password are required"))
            }
            val body = buildJsonObject {
                put("email", cleanEmail)
                put("password", password)
            }
            val resp = runCatching {
                postJson("/auth/v1/token?grant_type=password", body, bearerToken = null)
            }.getOrElse { err ->
                _state.value = _state.value.copy(error = err.message ?: "Sign in failed")
                return@withContext Result.failure(err)
            }
            if (resp.first !in 200..299 || !applySessionJson(resp.second, fallbackEmail = cleanEmail, activateCloudMode = true)) {
                val msg = "Invalid email or password"
                _state.value = _state.value.copy(error = msg)
                return@withContext Result.failure(IllegalStateException(msg))
            }
            Result.success(Unit)
        }

    suspend fun refreshSessionIfNeeded(): Boolean = withContext(Dispatchers.IO) {
        val accessToken = prefs.getString(KEY_ACCESS_TOKEN, null)
        if (accessToken.isNullOrBlank()) return@withContext false

        val expiresAt = prefs.getLong(KEY_EXPIRES_AT, 0L)
        if (expiresAt > System.currentTimeMillis() + 60_000L) {
            return@withContext true
        }

        val refreshToken = prefs.getString(KEY_REFRESH_TOKEN, null)
        if (refreshToken.isNullOrBlank()) return@withContext false

        val body = buildJsonObject {
            put("refresh_token", refreshToken)
        }
        val resp = runCatching {
            postJson("/auth/v1/token?grant_type=refresh_token", body, bearerToken = null)
        }.getOrNull() ?: return@withContext false

        if (resp.first !in 200..299) {
            return@withContext false
        }

        val fallbackEmail = prefs.getString(KEY_EMAIL, "").orEmpty()
        applySessionJson(resp.second, fallbackEmail = fallbackEmail)
    }

    suspend fun syncNow(): Result<CloudSyncResult> = withContext(Dispatchers.IO) {
        syncMutex.withLock {
            _state.value = _state.value.copy(isSyncing = true, error = null)

            if (!refreshSessionIfNeeded()) {
                val msg = "Cloud session expired. Please sign in again."
                _state.value = _state.value.copy(isSyncing = false, error = msg)
                return@withContext Result.failure(IllegalStateException(msg))
            }

            val accessToken = prefs.getString(KEY_ACCESS_TOKEN, null).orEmpty()
            val sinceMs = prefs.getLong(KEY_LAST_SYNCED_AT, 0L)
            val nowMs = System.currentTimeMillis()

            val localProgress = repository.getAllWatchProgress()
            val localWatchlist = repository.getAllWatchlistItems()
            val localSources = repository.getAllSources().filter { !it.isBuiltIn }
            val localRepos = repository.getSourceRepositories()
            val localCanonical = repository.getAllCanonicalMedia()
            val localLinks = repository.getAllMediaSourceLinks()

            val pushPayload = buildJsonObject {
                put("watchProgress", buildJsonArray {
                    for (p in localProgress) {
                        add(buildJsonObject {
                            put("key_id", "${p.sourceId}:${p.mediaId}:${p.seasonNumber ?: -1}:${p.episodeNumber ?: -1}")
                            put("media_id", p.mediaId)
                            put("source_id", p.sourceId)
                            put("type", p.type.name)
                            put("title", p.title)
                            put("poster_url", p.posterUrl)
                            if (p.seasonNumber != null) put("season_number", p.seasonNumber) else put("season_number", JsonNull)
                            if (p.episodeNumber != null) put("episode_number", p.episodeNumber) else put("episode_number", JsonNull)
                            put("position_ms", p.positionMs)
                            put("duration_ms", p.durationMs)
                            put("is_completed", p.isCompleted)
                            put("canonical_id", p.canonicalId)
                            put("updated_at", if (p.updatedAt > 0L) p.updatedAt else nowMs)
                        })
                    }
                })
                put("watchlist", buildJsonArray {
                    for (w in localWatchlist) {
                        val updatedAt = maxOf(w.lastCheckedAt, w.addedAt).takeIf { it > 0L } ?: nowMs
                        add(buildJsonObject {
                            put("key_id", "${w.sourceId}:${w.mediaId}")
                            put("media_id", w.mediaId)
                            put("source_id", w.sourceId)
                            put("type", w.type.name)
                            put("title", w.title)
                            put("poster_url", w.posterUrl)
                            if (w.year != null) put("year", w.year) else put("year", JsonNull)
                            if (w.rating != null) put("rating", w.rating) else put("rating", JsonNull)
                            put("canonical_id", w.canonicalId)
                            put("external_ids_json", w.externalIds?.let { json.encodeToString(it) })
                            put("added_at", if (w.addedAt > 0L) w.addedAt else nowMs)
                            if (w.lastCheckedAt > 0L) put("last_checked_at", w.lastCheckedAt) else put("last_checked_at", JsonNull)
                            put("updated_at", updatedAt)
                        })
                    }
                })
                put("installedSources", buildJsonArray {
                    for (s in localSources) {
                        val ts = if (s.addedAt > 0L) s.addedAt else nowMs
                        add(buildJsonObject {
                            put("id", s.id)
                            put("name", s.name)
                            put("version", s.version)
                            put("base_url", s.baseUrl)
                            put("manifest_url", s.manifestUrl)
                            put("driver_type", s.driverType.name)
                            put("enabled", s.enabled)
                            put("supported_types_json", json.encodeToString(s.supportedTypes.map { it.name }))
                            put("languages_json", json.encodeToString(s.languages))
                            put("repo_url", s.repoUrl)
                            put("sha256", s.sha256)
                            put("status", s.status)
                            put("playback_mode", s.playbackMode)
                            put("added_at", ts)
                            put("updated_at", ts)
                        })
                    }
                })
                put("sourceRepositories", buildJsonArray {
                    for (r in localRepos) {
                        val updatedAt = maxOf(r.lastSyncedAt, r.addedAt).takeIf { it > 0L } ?: nowMs
                        add(buildJsonObject {
                            put("url", r.url)
                            put("name", r.name)
                            put("description", r.description)
                            put("homepage", r.homepage)
                            put("version", r.version)
                            put("added_at", if (r.addedAt > 0L) r.addedAt else nowMs)
                            put("updated_at", updatedAt)
                        })
                    }
                })
                put("canonicalMedia", buildJsonArray {
                    for (c in localCanonical) {
                        add(buildJsonObject {
                            put("canonical_id", c.canonicalId)
                            put("type", c.type.name)
                            put("title", c.title)
                            put("poster_url", c.posterUrl)
                            if (c.year != null) put("year", c.year) else put("year", JsonNull)
                            put("external_ids_json", c.externalIds?.let { json.encodeToString(it) })
                            put("updated_at", if (c.updatedAt > 0L) c.updatedAt else nowMs)
                        })
                    }
                })
                put("mediaSourceLinks", buildJsonArray {
                    for (l in localLinks) {
                        add(buildJsonObject {
                            put("source_id", l.sourceId)
                            put("media_id", l.mediaId)
                            put("canonical_id", l.canonicalId)
                            put("updated_at", if (l.linkedAt > 0L) l.linkedAt else nowMs)
                        })
                    }
                })
            }

            val pushResp = runCatching {
                postJson(
                    "/rest/v1/rpc/sync_push_batch",
                    buildJsonObject { put("payload", pushPayload) },
                    bearerToken = accessToken
                )
            }.getOrElse { err ->
                _state.value = _state.value.copy(isSyncing = false, error = err.message ?: "Cloud push failed")
                return@withContext Result.failure(err)
            }
            if (pushResp.first !in 200..299) {
                val msg = "Cloud push failed (HTTP ${pushResp.first})"
                _state.value = _state.value.copy(isSyncing = false, error = msg)
                return@withContext Result.failure(IllegalStateException(msg))
            }

            val pullResp = runCatching {
                postJson(
                    "/rest/v1/rpc/sync_pull_since",
                    buildJsonObject { put("since_ms", sinceMs) },
                    bearerToken = accessToken
                )
            }.getOrElse { err ->
                _state.value = _state.value.copy(isSyncing = false, error = err.message ?: "Cloud pull failed")
                return@withContext Result.failure(err)
            }
            if (pullResp.first !in 200..299) {
                val msg = "Cloud pull failed (HTTP ${pullResp.first})"
                _state.value = _state.value.copy(isSyncing = false, error = msg)
                return@withContext Result.failure(IllegalStateException(msg))
            }

            val pulled = pullResp.second
            val remoteProgress = parseProgress(pulled["watchProgress"] as? JsonArray)
            val remoteWatchlist = parseWatchlist(pulled["watchlist"] as? JsonArray)
            val remoteSources = parseSources(pulled["installedSources"] as? JsonArray)
            val remoteRepos = parseRepositories(pulled["sourceRepositories"] as? JsonArray)
            val remoteCanonical = parseCanonical(pulled["canonicalMedia"] as? JsonArray)
            val remoteLinks = parseLinks(pulled["mediaSourceLinks"] as? JsonArray)

            val canonicalMerge = LanSyncMerger.mergeCanonicalMedia(localCanonical, remoteCanonical)
            val linkMerge = LanSyncMerger.mergeMediaSourceLinks(localLinks, remoteLinks)
            val repoMerge = LanSyncMerger.mergeRepositories(localRepos, remoteRepos)
            val sourceMerge = LanSyncMerger.mergeSources(localSources, remoteSources)
            val watchlistMerge = LanSyncMerger.mergeWatchlist(localWatchlist, remoteWatchlist)
            val progressMerge = LanSyncMerger.mergeWatchProgress(localProgress, remoteProgress)

            repository.runInTransaction {
                for (c in canonicalMerge.toUpsert) repository.upsertCanonicalMedia(c)
                for (l in linkMerge.toUpsert) repository.upsertMediaSourceLink(l)
                for (r in repoMerge.toUpsert) repository.upsertSourceRepository(r)
                for (s in sourceMerge.toUpsert) repository.upsertSource(s)
                for (w in watchlistMerge.toUpsert) repository.upsertWatchlistItem(w)
                for (p in progressMerge.toUpsert) repository.upsertWatchProgress(p)
            }

            // Re-download plugin scripts for any synced sources missing rawConfig
            // (new sources from other devices or previously synced metadata-only rows).
            runCatching { sourceManager?.hydrateMissingRawConfigs() }

            val serverTimeMs = pulled["serverTimeMs"]?.jsonPrimitive?.longOrNull ?: nowMs
            prefs.edit().putLong(KEY_LAST_SYNCED_AT, serverTimeMs).apply()

            val summary = CloudSyncResult(
                pushedProgress = localProgress.size,
                pushedWatchlist = localWatchlist.size,
                pushedSources = localSources.size,
                pulledProgress = progressMerge.toUpsert.size,
                pulledWatchlist = watchlistMerge.toUpsert.size,
                pulledSources = sourceMerge.toUpsert.size,
                lastSyncedAt = serverTimeMs
            )

            _state.value = _state.value.copy(
                isSyncing = false,
                lastSyncedAt = serverTimeMs,
                statusMessage = "Synced (${summary.pulledProgress} progress, ${summary.pulledWatchlist} watchlist, ${summary.pulledSources} sources)",
                error = null
            )

            Result.success(summary)
        }
    }

    private fun applySessionJson(
        obj: JsonObject,
        fallbackEmail: String,
        activateCloudMode: Boolean = false
    ): Boolean {
        val accessToken = obj["access_token"]?.jsonPrimitive?.contentOrNull
            ?: obj["accessToken"]?.jsonPrimitive?.contentOrNull
            ?: return false
        val refreshToken = obj["refresh_token"]?.jsonPrimitive?.contentOrNull
            ?: obj["refreshToken"]?.jsonPrimitive?.contentOrNull
            ?: prefs.getString(KEY_REFRESH_TOKEN, "").orEmpty()
        val expiresAtMs = parseExpiresAtMs(
            obj["expires_at"] ?: obj["expiresAt"],
            expiresInElement = obj["expires_in"] ?: obj["expiresIn"],
            defaultOffsetMs = 3_600_000L
        )
        val userObj = obj["user"] as? JsonObject
        val userId = userObj?.get("id")?.jsonPrimitive?.contentOrNull
            ?: obj["user_id"]?.jsonPrimitive?.contentOrNull
            ?: obj["userId"]?.jsonPrimitive?.contentOrNull
            ?: prefs.getString(KEY_USER_ID, "").orEmpty()
        val email = userObj?.get("email")?.jsonPrimitive?.contentOrNull
            ?: obj["email"]?.jsonPrimitive?.contentOrNull
            ?: fallbackEmail.ifBlank { prefs.getString(KEY_EMAIL, "").orEmpty() }

        saveSession(
            email = email,
            userId = userId,
            accessToken = accessToken,
            refreshToken = refreshToken,
            expiresAtMs = expiresAtMs,
            activateCloudMode = activateCloudMode
        )
        return true
    }

    private fun postJson(
        path: String,
        body: JsonObject,
        bearerToken: String?
    ): Pair<Int, JsonObject> {
        val requestBody = body.toString().toRequestBody(JSON_MEDIA_TYPE)
        val reqBuilder = Request.Builder()
            .url("$SUPABASE_URL$path")
            .header("apikey", SUPABASE_ANON_KEY)
            .header("Content-Type", "application/json")
            .header("Authorization", "Bearer ${bearerToken?.takeIf { it.isNotBlank() } ?: SUPABASE_ANON_KEY}")
            .post(requestBody)

        okHttpClient.newCall(reqBuilder.build()).execute().use { response ->
            val raw = response.body?.string().orEmpty().trim()
            val parsed = if (raw.isNotEmpty()) {
                runCatching { json.parseToJsonElement(raw).jsonObject }.getOrDefault(JsonObject(emptyMap()))
            } else {
                JsonObject(emptyMap())
            }
            return response.code to parsed
        }
    }

    private fun parseProgress(arr: JsonArray?): List<WatchProgress> {
        if (arr == null) return emptyList()
        return arr.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            if (o["deleted_at"] != null && o["deleted_at"] !is JsonNull) return@mapNotNull null
            val sourceId = o["source_id"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
            val mediaId = o["media_id"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
            WatchProgress(
                mediaId = mediaId,
                sourceId = sourceId,
                type = parseMediaType(o["type"]?.jsonPrimitive?.contentOrNull),
                title = o["title"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                posterUrl = o["poster_url"]?.jsonPrimitive?.contentOrNull,
                seasonNumber = o["season_number"]?.jsonPrimitive?.intOrNull,
                episodeNumber = o["episode_number"]?.jsonPrimitive?.intOrNull,
                positionMs = o["position_ms"]?.jsonPrimitive?.longOrNull ?: 0L,
                durationMs = o["duration_ms"]?.jsonPrimitive?.longOrNull ?: 0L,
                updatedAt = o["updated_at"]?.jsonPrimitive?.longOrNull ?: 0L,
                isCompleted = o["is_completed"]?.jsonPrimitive?.booleanOrNull ?: false,
                canonicalId = o["canonical_id"]?.jsonPrimitive?.contentOrNull
            )
        }
    }

    private fun parseWatchlist(arr: JsonArray?): List<WatchlistItem> {
        if (arr == null) return emptyList()
        return arr.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            if (o["deleted_at"] != null && o["deleted_at"] !is JsonNull) return@mapNotNull null
            val sourceId = o["source_id"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
            val mediaId = o["media_id"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
            val extJson = o["external_ids_json"]?.jsonPrimitive?.contentOrNull
            val extIds = extJson?.let { runCatching { json.decodeFromString<ExternalIds>(it) }.getOrNull() }
            WatchlistItem(
                mediaId = mediaId,
                sourceId = sourceId,
                type = parseMediaType(o["type"]?.jsonPrimitive?.contentOrNull),
                title = o["title"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                posterUrl = o["poster_url"]?.jsonPrimitive?.contentOrNull,
                year = o["year"]?.jsonPrimitive?.intOrNull,
                rating = o["rating"]?.jsonPrimitive?.doubleOrNull,
                addedAt = o["added_at"]?.jsonPrimitive?.longOrNull ?: 0L,
                lastCheckedAt = o["last_checked_at"]?.jsonPrimitive?.longOrNull ?: 0L,
                canonicalId = o["canonical_id"]?.jsonPrimitive?.contentOrNull,
                externalIds = extIds
            )
        }
    }

    private fun parseSources(arr: JsonArray?): List<InstalledSource> {
        if (arr == null) return emptyList()
        return arr.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            if (o["deleted_at"] != null && o["deleted_at"] !is JsonNull) return@mapNotNull null
            val id = o["id"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
            val typesRaw = o["supported_types_json"]?.jsonPrimitive?.contentOrNull
            val types = typesRaw?.let {
                runCatching { json.decodeFromString<List<String>>(it).map(::parseMediaType) }.getOrNull()
            }.orEmpty().ifEmpty { listOf(MediaType.MOVIE, MediaType.TV) }
            val langsRaw = o["languages_json"]?.jsonPrimitive?.contentOrNull
            val langs = langsRaw?.let {
                runCatching { json.decodeFromString<List<String>>(it) }.getOrNull()
            }.orEmpty().ifEmpty { listOf("en") }

            InstalledSource(
                id = id,
                name = o["name"]?.jsonPrimitive?.contentOrNull ?: id,
                version = o["version"]?.jsonPrimitive?.contentOrNull ?: "1.0.0",
                baseUrl = o["base_url"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                manifestUrl = o["manifest_url"]?.jsonPrimitive?.contentOrNull,
                driverType = parseDriverType(o["driver_type"]?.jsonPrimitive?.contentOrNull),
                enabled = o["enabled"]?.jsonPrimitive?.booleanOrNull ?: true,
                isBuiltIn = false,
                supportedTypes = types,
                languages = langs,
                addedAt = o["added_at"]?.jsonPrimitive?.longOrNull ?: 0L,
                repoUrl = o["repo_url"]?.jsonPrimitive?.contentOrNull,
                sha256 = o["sha256"]?.jsonPrimitive?.contentOrNull,
                status = o["status"]?.jsonPrimitive?.contentOrNull,
                playbackMode = o["playback_mode"]?.jsonPrimitive?.contentOrNull
            )
        }
    }

    private fun parseRepositories(arr: JsonArray?): List<SourceRepository> {
        if (arr == null) return emptyList()
        return arr.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            if (o["deleted_at"] != null && o["deleted_at"] !is JsonNull) return@mapNotNull null
            val url = o["url"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
            SourceRepository(
                url = url,
                name = o["name"]?.jsonPrimitive?.contentOrNull ?: url,
                description = o["description"]?.jsonPrimitive?.contentOrNull,
                homepage = o["homepage"]?.jsonPrimitive?.contentOrNull,
                version = o["version"]?.jsonPrimitive?.contentOrNull,
                addedAt = o["added_at"]?.jsonPrimitive?.longOrNull ?: 0L,
                lastSyncedAt = o["updated_at"]?.jsonPrimitive?.longOrNull ?: 0L
            )
        }
    }

    private fun parseCanonical(arr: JsonArray?): List<CanonicalMedia> {
        if (arr == null) return emptyList()
        return arr.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            if (o["deleted_at"] != null && o["deleted_at"] !is JsonNull) return@mapNotNull null
            val canonicalId = o["canonical_id"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
            val extJson = o["external_ids_json"]?.jsonPrimitive?.contentOrNull
            val extIds = extJson?.let { runCatching { json.decodeFromString<ExternalIds>(it) }.getOrNull() }
            CanonicalMedia(
                canonicalId = canonicalId,
                type = parseMediaType(o["type"]?.jsonPrimitive?.contentOrNull),
                title = o["title"]?.jsonPrimitive?.contentOrNull ?: canonicalId,
                posterUrl = o["poster_url"]?.jsonPrimitive?.contentOrNull,
                year = o["year"]?.jsonPrimitive?.intOrNull,
                externalIds = extIds,
                updatedAt = o["updated_at"]?.jsonPrimitive?.longOrNull ?: 0L
            )
        }
    }

    private fun parseLinks(arr: JsonArray?): List<MediaSourceLink> {
        if (arr == null) return emptyList()
        return arr.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            if (o["deleted_at"] != null && o["deleted_at"] !is JsonNull) return@mapNotNull null
            val sourceId = o["source_id"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
            val mediaId = o["media_id"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
            val canonicalId = o["canonical_id"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
            MediaSourceLink(
                sourceId = sourceId,
                mediaId = mediaId,
                canonicalId = canonicalId,
                type = MediaType.MOVIE,
                linkedAt = o["updated_at"]?.jsonPrimitive?.longOrNull ?: 0L
            )
        }
    }

    private fun parseMediaType(raw: String?): MediaType =
        runCatching { MediaType.valueOf(raw.orEmpty().uppercase(Locale.US)) }.getOrDefault(MediaType.MOVIE)

    private fun parseDriverType(raw: String?): SourceDriverType =
        runCatching { SourceDriverType.valueOf(raw.orEmpty().uppercase(Locale.US)) }.getOrDefault(SourceDriverType.JS_PLUGIN)

    private fun parseExpiresAtMs(
        expiresElement: JsonElement?,
        expiresInElement: JsonElement? = null,
        defaultOffsetMs: Long
    ): Long {
        val prim = expiresElement as? JsonPrimitive
        if (prim != null && !prim.isString) {
            prim.longOrNull?.let { num ->
                return if (num > 1_000_000_000_000L) num else num * 1000L
            }
        }
        val str = prim?.contentOrNull
        if (!str.isNullOrBlank()) {
            val cleaned = str.replace(Regex("""(\.\d{3})\d+"""), "$1").replace("Z", "+0000")
            val patterns = listOf(
                "yyyy-MM-dd'T'HH:mm:ss.SSSZ",
                "yyyy-MM-dd'T'HH:mm:ssZ"
            )
            for (pattern in patterns) {
                val parsed = runCatching {
                    SimpleDateFormat(pattern, Locale.US).apply {
                        timeZone = TimeZone.getTimeZone("UTC")
                    }.parse(cleaned)?.time
                }.getOrNull()
                if (parsed != null) return parsed
            }
        }
        val expIn = (expiresInElement as? JsonPrimitive)?.longOrNull
        if (expIn != null && expIn > 0L) {
            return System.currentTimeMillis() + expIn * 1000L
        }
        return System.currentTimeMillis() + defaultOffsetMs
    }

    private fun sha256Hex(input: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        return digest.toHex()
    }

    private fun ByteArray.toHex(): String =
        joinToString(separator = "") { "%02x".format(it) }

    companion object {
        const val SUPABASE_URL = "https://unlvqopiblwmjeeosyoj.supabase.co"
        const val SUPABASE_ANON_KEY = "sb_publishable_mZ9btJVWDve6r_AT6xBoDA_UHCF0a_t"
        private const val PREFS_NAME = "atris_cloud_sync"
        private const val KEY_EMAIL = "email"
        private const val KEY_USER_ID = "user_id"
        private const val KEY_ACCESS_TOKEN = "access_token"
        private const val KEY_REFRESH_TOKEN = "refresh_token"
        private const val KEY_EXPIRES_AT = "expires_at"
        private const val KEY_LAST_SYNCED_AT = "last_synced_at"
        private const val KEY_CLOUD_SYNC_ENABLED = "cloud_sync_enabled"
        private const val KEY_LAN_SYNC_ENABLED = "lan_sync_enabled"
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()

        @Volatile
        private var activeInstanceRef: WeakReference<CloudSyncManager>? = null

        fun getActiveInstance(): CloudSyncManager? = activeInstanceRef?.get()
    }
}
