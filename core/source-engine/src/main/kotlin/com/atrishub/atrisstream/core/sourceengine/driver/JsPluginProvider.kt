package com.atrishub.atrisstream.core.sourceengine.driver

import app.cash.quickjs.QuickJs
import com.atrishub.atrisstream.core.model.BrowseFilter
import com.atrishub.atrisstream.core.model.BrowsePreset
import com.atrishub.atrisstream.core.model.Episode
import com.atrishub.atrisstream.core.model.HomeSection
import com.atrishub.atrisstream.core.model.MediaCard
import com.atrishub.atrisstream.core.model.MediaDetails
import com.atrishub.atrisstream.core.model.MediaProvider
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.PagedResult
import com.atrishub.atrisstream.core.model.ProviderManifest
import com.atrishub.atrisstream.core.model.StreamResult
import com.atrishub.atrisstream.core.network.AtrisNetworkClient
import com.atrishub.atrisstream.core.network.HttpResponseData
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExecutorCoroutineDispatcher
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import java.io.Closeable
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * Host HTTP bridge exposed to sandboxed QuickJS plugins as `atrisHttp`.
 */
interface AtrisHttpBridge {
    fun get(url: String, headersJson: String?): String
    fun post(url: String, body: String, contentType: String?, headersJson: String?): String
    fun getResponse(url: String, headersJson: String?): String
    fun postResponse(url: String, body: String, contentType: String?, headersJson: String?): String
}

/**
 * Sandboxed QuickJS-backed MediaProvider (`sample-js-plugin.js` schema).
 * All QuickJS evaluations execute on a dedicated single-threaded dispatcher.
 */
class JsPluginProvider(
    override val manifest: ProviderManifest,
    private val script: String,
    private val networkClient: AtrisNetworkClient,
    private val onRuntimeActivated: ((String) -> Unit)? = null
) : MediaProvider, Closeable {

    private var executor: ExecutorService? = null
    private var jsDispatcher: ExecutorCoroutineDispatcher? = null
    private var quickJs: QuickJs? = null
    private val lifecycleLock = Any()
    private val closed = AtomicBoolean(false)
    private val activeEvaluations = AtomicInteger(0)
    private val cachedBrowsePresets: List<BrowsePreset> by lazy { extractBrowsePresets(script) }

    internal fun hasActiveEvaluations(): Boolean = activeEvaluations.get() > 0

    internal fun hasLoadedRuntime(): Boolean = synchronized(lifecycleLock) {
        quickJs != null || executor != null
    }

    internal fun isClosed(): Boolean = closed.get()

    /**
     * Releases the native QuickJS VM and its worker thread when idle without permanently
     * closing this provider, so ViewModels holding a reference can seamlessly re-initialize
     * the runtime on demand.
     */
    internal fun releaseRuntime(): Boolean {
        val oldExec: ExecutorService?
        val oldJs: QuickJs?
        synchronized(lifecycleLock) {
            if (activeEvaluations.get() > 0) return false
            if (executor == null && quickJs == null) return false
            oldExec = executor
            oldJs = quickJs
            executor = null
            jsDispatcher = null
            quickJs = null
        }
        shutdownRuntime(oldExec, oldJs)
        return true
    }

    private fun shutdownRuntime(oldExec: ExecutorService?, oldJs: QuickJs?) {
        if (oldExec != null && !oldExec.isShutdown) {
            runCatching {
                oldExec.execute {
                    runCatching { oldJs?.close() }
                }
            }
            oldExec.shutdown()
        } else {
            runCatching { oldJs?.close() }
        }
    }

    internal val bridge: AtrisHttpBridge = object : AtrisHttpBridge {
        override fun get(url: String, headersJson: String?): String = runBlocking {
            networkClient.getText(url, parseHeaders(headersJson))
        }

        override fun post(
            url: String,
            body: String,
            contentType: String?,
            headersJson: String?
        ): String = runBlocking {
            val headers = parseHeaders(headersJson)
            networkClient.postText(
                url = url,
                body = body,
                contentType = resolvePostContentType(contentType, headers),
                headers = headers
            )
        }

        override fun getResponse(url: String, headersJson: String?): String = runBlocking {
            encodeHttpResponse(
                networkClient.getResponse(url, parseHeaders(headersJson))
            )
        }

        override fun postResponse(
            url: String,
            body: String,
            contentType: String?,
            headersJson: String?
        ): String = runBlocking {
            val headers = parseHeaders(headersJson)
            encodeHttpResponse(
                networkClient.postResponse(
                    url = url,
                    body = body,
                    contentType = resolvePostContentType(contentType, headers),
                    headers = headers
                )
            )
        }
    }

    override suspend fun getHome(): List<HomeSection> {
        val raw = evalString("(function(){ var r = getHome(); return typeof r === 'string' ? r : JSON.stringify(r); })()")
        return withContext(Dispatchers.Default) { json.decodeFromString(raw) }
    }

    override fun getBrowsePresets(type: MediaType): List<BrowsePreset> {
        return cachedBrowsePresets.filter { it.mediaTypes.isEmpty() || type in it.mediaTypes }
    }

    override suspend fun browseFiltered(
        type: MediaType,
        page: Int,
        filter: BrowseFilter?
    ): PagedResult<MediaCard> {
        if (filter == null) return browse(type, page)
        val filterJson = json.encodeToString(BrowseFilter.serializer(), filter)
        val raw = evalString(
            "(function(){ var r = browse(${quoteJs(type.name)}, $page, $filterJson); return typeof r === 'string' ? r : JSON.stringify(r); })()"
        )
        return withContext(Dispatchers.Default) { json.decodeFromString(raw) }
    }

    override suspend fun browse(type: MediaType, page: Int): PagedResult<MediaCard> {
        val raw = evalString(
            "(function(){ var r = browse(${quoteJs(type.name)}, $page); return typeof r === 'string' ? r : JSON.stringify(r); })()"
        )
        return withContext(Dispatchers.Default) { json.decodeFromString(raw) }
    }

    override suspend fun search(query: String, page: Int): PagedResult<MediaCard> {
        val raw = evalString(
            "(function(){ var r = search(${quoteJs(query)}, $page); return typeof r === 'string' ? r : JSON.stringify(r); })()"
        )
        return withContext(Dispatchers.Default) { json.decodeFromString(raw) }
    }

    override suspend fun getDetails(id: String, type: MediaType): MediaDetails {
        val raw = evalString(
            "(function(){ var r = getDetails(${quoteJs(id)}, ${quoteJs(type.name)}); return typeof r === 'string' ? r : JSON.stringify(r); })()"
        )
        return withContext(Dispatchers.Default) { json.decodeFromString(raw) }
    }

    override suspend fun getEpisodes(id: String, season: Int): List<Episode> {
        val raw = evalString(
            "(function(){ var r = getEpisodes(${quoteJs(id)}, $season); return typeof r === 'string' ? r : JSON.stringify(r); })()"
        )
        return withContext(Dispatchers.Default) { json.decodeFromString(raw) }
    }

    override suspend fun getStreams(
        mediaId: String,
        type: MediaType,
        season: Int?,
        episode: Int?
    ): StreamResult {
        val seasonArg = season?.toString() ?: "null"
        val episodeArg = episode?.toString() ?: "null"
        val raw = evalString(
            "(function(){ var r = getStreams(${quoteJs(mediaId)}, ${quoteJs(type.name)}, $seasonArg, $episodeArg); return typeof r === 'string' ? r : JSON.stringify(r); })()"
        )
        return withContext(Dispatchers.Default) { json.decodeFromString(raw) }
    }

    private suspend fun evalString(expression: String): String {
        val dispatcher: ExecutorCoroutineDispatcher
        val newlyAllocated: Boolean
        synchronized(lifecycleLock) {
            if (closed.get()) {
                throw IllegalStateException("JsPluginProvider(${manifest.id}) is closed")
            }
            var exec = executor
            var disp = jsDispatcher
            if (exec == null || exec.isShutdown || disp == null) {
                exec = Executors.newSingleThreadExecutor { runnable ->
                    Thread(runnable, "QuickJs-${manifest.id}").apply { isDaemon = true }
                }
                disp = exec.asCoroutineDispatcher()
                executor = exec
                jsDispatcher = disp
                newlyAllocated = true
            } else {
                newlyAllocated = false
            }
            dispatcher = disp
            activeEvaluations.incrementAndGet()
        }
        if (newlyAllocated) {
            runCatching { onRuntimeActivated?.invoke(manifest.id) }
        }
        val entered = AtomicBoolean(false)
        return try {
            withTimeout(JS_EVAL_DEADLINE_MS) {
                withContext(dispatcher) {
                    if (!entered.compareAndSet(false, true)) {
                        throw CancellationException("JsPluginProvider(${manifest.id}) cancelled before dispatch")
                    }
                    try {
                        if (closed.get()) {
                            throw IllegalStateException("JsPluginProvider(${manifest.id}) is closed")
                        }
                        val runtime = ensureRuntime()
                        val result = runtime.evaluate(expression)
                        result?.toString() ?: throw IllegalStateException("QuickJS returned null for $expression")
                    } finally {
                        activeEvaluations.decrementAndGet()
                    }
                }
            }
        } catch (e: RejectedExecutionException) {
            if (entered.compareAndSet(false, true)) {
                activeEvaluations.decrementAndGet()
            }
            throw IllegalStateException("JsPluginProvider(${manifest.id}) executor shut down", e)
        } catch (e: Throwable) {
            if (entered.compareAndSet(false, true)) {
                activeEvaluations.decrementAndGet()
            }
            throw e
        }
    }

    private fun ensureRuntime(): QuickJs {
        quickJs?.let { return it }
        val instance = QuickJs.create()
        instance.set("atrisHttp", AtrisHttpBridge::class.java, bridge)
        instance.evaluate(HTTP_SHIM)
        instance.evaluate(script)
        quickJs = instance
        return instance
    }

    override fun close() {
        val oldExec: ExecutorService?
        val oldJs: QuickJs?
        synchronized(lifecycleLock) {
            if (!closed.compareAndSet(false, true)) return
            oldExec = executor
            oldJs = quickJs
            executor = null
            jsDispatcher = null
            quickJs = null
        }
        shutdownRuntime(oldExec, oldJs)
    }

    private fun resolvePostContentType(
        contentType: String?,
        headers: Map<String, String>
    ): String {
        val headerContentType = headers.entries.firstOrNull {
            it.key.equals("Content-Type", ignoreCase = true)
        }?.value?.takeIf { it.isNotBlank() }
        return headerContentType
            ?: contentType?.takeIf { it.isNotBlank() }
            ?: "application/json"
    }

    private fun parseHeaders(headersJson: String?): Map<String, String> {
        if (headersJson.isNullOrBlank()) return emptyMap()
        return runCatching {
            val obj = json.parseToJsonElement(headersJson) as? JsonObject ?: return emptyMap()
            obj.entries.mapNotNull { (k, v) ->
                v.jsonPrimitive.contentOrNull?.let { k to it }
            }.toMap()
        }.getOrDefault(emptyMap())
    }

    private fun encodeHttpResponse(response: HttpResponseData): String =
        json.encodeToString(
            HttpResponsePayload.serializer(),
            HttpResponsePayload(
                status = response.status,
                headers = response.headers,
                body = response.body
            )
        )

    private fun quoteJs(value: String): String = json.encodeToString(kotlinx.serialization.serializer<String>(), value)

    @Serializable
    private data class HttpResponsePayload(
        val status: Int,
        val headers: Map<String, String>,
        val body: String
    )

    @Serializable
    private data class JsManifestDto(
        val id: String? = null,
        val name: String? = null,
        val version: String = "1.0.0",
        val baseUrl: String = "",
        val supportedTypes: List<String> = listOf("MOVIE", "TV"),
        val languages: List<String> = listOf("en"),
        val browsePresets: List<BrowsePreset> = emptyList()
    )

    companion object {
        private const val JS_EVAL_DEADLINE_MS = 35_000L

        private val json = Json {
            ignoreUnknownKeys = true
            isLenient = true
            coerceInputValues = true
        }

        internal val HTTP_SHIM = """
            function httpGet(url, headersJson) {
                return atrisHttp.get(url, headersJson || "{}");
            }
            function httpPost(url, body, headersJson) {
                return atrisHttp.post(url, body, "application/json", headersJson || "{}");
            }
            function httpGetResponse(url, headersJson) {
                return JSON.parse(atrisHttp.getResponse(url, headersJson || "{}"));
            }
            function httpPostResponse(url, body, headersJson) {
                return JSON.parse(atrisHttp.postResponse(url, body, "application/json", headersJson || "{}"));
            }
            if (typeof globalThis.atob === 'undefined') {
                globalThis.atob = function(input) {
                    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
                    var str = String(input).replace(/[\t\n\f\r ]+/g, '').replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
                    if (str.length % 4 === 1) throw new Error('Invalid base64 string');
                    var out = '';
                    for (var i = 0; i < str.length; i += 4) {
                        var c0 = chars.indexOf(str.charAt(i));
                        var c1 = chars.indexOf(str.charAt(i + 1));
                        var c2 = i + 2 < str.length ? chars.indexOf(str.charAt(i + 2)) : -1;
                        var c3 = i + 3 < str.length ? chars.indexOf(str.charAt(i + 3)) : -1;
                        if (c0 < 0 || c1 < 0) throw new Error('Invalid base64 character');
                        out += String.fromCharCode((c0 << 2) | (c1 >> 4));
                        if (c2 >= 0) out += String.fromCharCode(((c1 & 15) << 4) | (c2 >> 2));
                        if (c3 >= 0) out += String.fromCharCode(((c2 & 3) << 6) | c3);
                    }
                    return out;
                };
            }
            if (typeof globalThis.btoa === 'undefined') {
                globalThis.btoa = function(input) {
                    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
                    var str = String(input);
                    var out = '';
                    for (var i = 0; i < str.length; i += 3) {
                        var b0 = str.charCodeAt(i);
                        var b1 = i + 1 < str.length ? str.charCodeAt(i + 1) : -1;
                        var b2 = i + 2 < str.length ? str.charCodeAt(i + 2) : -1;
                        if (b0 > 255 || b1 > 255 || b2 > 255) throw new Error('btoa: character out of range');
                        out += chars.charAt(b0 >> 2);
                        out += chars.charAt(((b0 & 3) << 4) | (b1 >= 0 ? (b1 >> 4) : 0));
                        out += b1 >= 0 ? chars.charAt(((b1 & 15) << 2) | (b2 >= 0 ? (b2 >> 6) : 0)) : '=';
                        out += b2 >= 0 ? chars.charAt(b2 & 63) : '=';
                    }
                    return out;
                };
            }
        """.trimIndent()

        private val MANIFEST_DECL_REGEX = Regex(
            """(?:var|let|const)\s+manifest\s*=\s*\{""",
            setOf(RegexOption.MULTILINE)
        )

        private fun extractManifestObjectJson(script: String): String? {
            val match = MANIFEST_DECL_REGEX.find(script) ?: return null
            val startIdx = match.range.last
            var depth = 0
            var inSingle = false
            var inDouble = false
            var escaped = false
            for (i in startIdx until script.length) {
                val ch = script[i]
                if (escaped) {
                    escaped = false
                    continue
                }
                if (ch == '\\' && (inSingle || inDouble)) {
                    escaped = true
                    continue
                }
                if (ch == '\'' && !inDouble) {
                    inSingle = !inSingle
                    continue
                }
                if (ch == '"' && !inSingle) {
                    inDouble = !inDouble
                    continue
                }
                if (!inSingle && !inDouble) {
                    if (ch == '{') {
                        depth++
                    } else if (ch == '}') {
                        depth--
                        if (depth == 0) {
                            return script.substring(startIdx, i + 1)
                                .replace(Regex("""(?m)(^|[{,])\s*(\w+)\s*:"""), "$1\"$2\":")
                                .replace("'", "\"")
                        }
                    }
                }
            }
            return null
        }

        internal fun extractBrowsePresets(script: String): List<BrowsePreset> {
            val rawObj = extractManifestObjectJson(script) ?: return emptyList()
            val parsed = runCatching { json.decodeFromString(JsManifestDto.serializer(), rawObj) }.getOrNull()
            return parsed?.browsePresets.orEmpty()
        }

        /**
         * Extracts `manifest` metadata from a JS plugin source without requiring native QuickJS runtime.
         */
        fun extractManifest(script: String, fallbackUrl: String = ""): ProviderManifest {
            val rawObj = extractManifestObjectJson(script)
            if (rawObj != null) {
                val parsed = runCatching { json.decodeFromString(JsManifestDto.serializer(), rawObj) }.getOrNull()
                if (parsed != null && !parsed.id.isNullOrBlank()) {
                    return ProviderManifest(
                        id = parsed.id,
                        name = parsed.name ?: parsed.id,
                        version = parsed.version,
                        baseUrl = parsed.baseUrl.ifBlank { fallbackUrl },
                        supportedTypes = parsed.supportedTypes.mapNotNull {
                            runCatching { MediaType.valueOf(it.uppercase()) }.getOrNull()
                        }.ifEmpty { listOf(MediaType.MOVIE, MediaType.TV) },
                        languages = parsed.languages.ifEmpty { listOf("en") }
                    )
                }
            }

            val fallbackId = fallbackUrl.substringAfterLast('/')
                .substringBefore('?')
                .removeSuffix(".js")
                .ifBlank { "js_plugin_${script.hashCode().toUInt()}" }
            return ProviderManifest(
                id = fallbackId,
                name = fallbackId,
                version = "1.0.0",
                baseUrl = fallbackUrl
            )
        }
    }
}
