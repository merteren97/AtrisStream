package com.atrishub.atrisstream.core.network

import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Cache
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.logging.HttpLoggingInterceptor
import org.jsoup.Jsoup
import org.jsoup.nodes.Document
import java.io.File
import java.io.IOException
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * HTTP response metadata and body returned by [AtrisNetworkClient.getResponse] and
 * [AtrisNetworkClient.postResponse].
 */
data class HttpResponseData(
    val status: Int,
    val headers: Map<String, String>,
    val body: String
)

/**
 * Shared HTTP client and suspend helpers for AtrisStream source providers and Media3 playback.
 */
open class AtrisNetworkClient(
    val cookieJar: SessionCookieJar = SessionCookieJar(),
    enableLogging: Boolean = false,
    cacheDir: File? = null,
    cacheSizeBytes: Long = 12L * 1024 * 1024
) {

    val baseClient: OkHttpClient = OkHttpClient.Builder()
        .cookieJar(cookieJar)
        .apply {
            if (cacheDir != null && cacheSizeBytes > 0L) {
                cache(Cache(cacheDir, cacheSizeBytes))
            }
        }
        .connectTimeout(DEFAULT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .readTimeout(DEFAULT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .writeTimeout(DEFAULT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .addInterceptor(PlaylistXorDecryptInterceptor())
        .addNetworkInterceptor(
            Interceptor { chain ->
                val request = chain.request()
                val needsUa = request.header("User-Agent") == null
                val needsLang = request.header("Accept-Language") == null
                val updated = if (needsUa || needsLang) {
                    request.newBuilder().apply {
                        if (needsUa) header("User-Agent", DEFAULT_USER_AGENT)
                        if (needsLang) header("Accept-Language", DEFAULT_ACCEPT_LANGUAGE)
                    }.build()
                } else {
                    request
                }
                chain.proceed(updated)
            }
        )
        .apply {
            if (enableLogging) {
                addInterceptor(
                    HttpLoggingInterceptor().apply {
                        level = HttpLoggingInterceptor.Level.BASIC
                    }
                )
            }
        }
        .build()

    suspend fun getText(
        url: String,
        headers: Map<String, String> = emptyMap()
    ): String {
        val request = buildRequest(url, headers).get().build()
        return baseClient.newCall(request).await { response ->
            if (!response.isSuccessful) {
                throw IOException("HTTP ${response.code} for GET $url")
            }
            response.body?.string().orEmpty()
        }
    }

    suspend fun postText(
        url: String,
        body: String,
        contentType: String = "application/json",
        headers: Map<String, String> = emptyMap()
    ): String {
        val requestBody = body.toRequestBody(contentType.toMediaType())
        val request = buildRequest(url, headers).post(requestBody).build()
        return baseClient.newCall(request).await { response ->
            if (!response.isSuccessful) {
                throw IOException("HTTP ${response.code} for POST $url")
            }
            response.body?.string().orEmpty()
        }
    }

    suspend fun getResponse(
        url: String,
        headers: Map<String, String> = emptyMap()
    ): HttpResponseData {
        val request = buildRequest(url, headers).get().build()
        return baseClient.newCall(request).await(::mapResponseData)
    }

    suspend fun postResponse(
        url: String,
        body: String,
        contentType: String = "application/json",
        headers: Map<String, String> = emptyMap()
    ): HttpResponseData {
        val requestBody = body.toRequestBody(contentType.toMediaType())
        val request = buildRequest(url, headers).post(requestBody).build()
        return baseClient.newCall(request).await(::mapResponseData)
    }

    suspend fun getDocument(
        url: String,
        headers: Map<String, String> = emptyMap()
    ): Document {
        val html = getText(url, headers)
        return Jsoup.parse(html, url)
    }

    suspend fun headStatus(
        url: String,
        headers: Map<String, String> = emptyMap()
    ): Int {
        val request = buildRequest(url, headers).head().build()
        return baseClient.newCall(request).await { it.code }
    }

    private val headerClientCache = ConcurrentHashMap<Map<String, String>, OkHttpClient>()

    /**
     * Returns an [OkHttpClient] sharing [cookieJar] and base configuration,
     * merging [headers] onto each request without overriding already-set custom headers.
     */
    fun clientWithHeaders(headers: Map<String, String>): OkHttpClient {
        if (headers.isEmpty()) {
            return baseClient
        }
        if (headerClientCache.size > 32) {
            headerClientCache.clear()
        }
        val key = headers.toMap()
        return headerClientCache.computeIfAbsent(key) { stableHeaders ->
            baseClient.newBuilder()
                .addInterceptor { chain ->
                    val original = chain.request()
                    val builder = original.newBuilder()
                    for ((k, v) in stableHeaders) {
                        if (original.header(k) == null) {
                            builder.header(k, v)
                        }
                    }
                    chain.proceed(builder.build())
                }
                .build()
        }
    }

    private suspend fun <T> Call.await(mapper: (Response) -> T): T =
        suspendCancellableCoroutine { continuation ->
            continuation.invokeOnCancellation { cancel() }
            enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (continuation.isActive) {
                        continuation.resumeWithException(e)
                    }
                }

                override fun onResponse(call: Call, response: Response) {
                    try {
                        val result = response.use(mapper)
                        if (continuation.isActive) {
                            continuation.resume(result)
                        }
                    } catch (t: Throwable) {
                        if (continuation.isActive) {
                            continuation.resumeWithException(t)
                        }
                    }
                }
            })
        }

    private fun mapResponseData(response: Response): HttpResponseData {
        val responseHeaders = linkedMapOf<String, MutableList<String>>()
        for (i in 0 until response.headers.size) {
            val name = response.headers.name(i).lowercase(Locale.ROOT)
            responseHeaders.getOrPut(name) { mutableListOf() }.add(response.headers.value(i))
        }
        return HttpResponseData(
            status = response.code,
            headers = responseHeaders.mapValues { (_, values) -> values.joinToString("\n") },
            body = response.body?.string().orEmpty()
        )
    }

    private fun buildRequest(
        url: String,
        headers: Map<String, String>
    ): Request.Builder {
        val builder = Request.Builder().url(url)
        for ((key, value) in headers) {
            builder.header(key, value)
        }
        return builder
    }

    companion object {
        const val DEFAULT_TIMEOUT_SECONDS = 20L
        const val DEFAULT_ACCEPT_LANGUAGE = "en-US,en;q=0.9"
        const val DEFAULT_USER_AGENT =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    }
}
