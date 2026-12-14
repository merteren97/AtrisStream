package com.atrishub.atrisstream.core.sourceengine.driver

import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.ProviderManifest
import com.atrishub.atrisstream.core.network.AtrisNetworkClient
import com.atrishub.atrisstream.core.network.SessionCookieJar
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.Executors

class JsPluginProviderHttpBridgeTest {

    private lateinit var serverSocket: ServerSocket
    private val serverExecutor = Executors.newCachedThreadPool()
    private lateinit var baseUrl: String

    @Volatile
    private var running = true

    @Before
    fun setUp() {
        serverSocket = ServerSocket(0, 16, InetAddress.getLoopbackAddress())
        baseUrl = "http://127.0.0.1:${serverSocket.localPort}"
        serverExecutor.execute {
            while (running && !serverSocket.isClosed) {
                val socket = runCatching { serverSocket.accept() }.getOrNull() ?: break
                serverExecutor.execute { handleSocket(socket) }
            }
        }
    }

    @After
    fun tearDown() {
        running = false
        runCatching { serverSocket.close() }
        serverExecutor.shutdownNow()
    }

    private fun handleSocket(socket: Socket) {
        socket.use { client ->
            val input = BufferedInputStream(client.getInputStream())
            val requestLine = readAsciiLine(input) ?: return
            val path = requestLine.split(" ").getOrNull(1).orEmpty()
            val reqHeaders = linkedMapOf<String, String>()
            while (true) {
                val line = readAsciiLine(input) ?: break
                if (line.isEmpty()) break
                val colon = line.indexOf(':')
                if (colon > 0) {
                    val key = line.substring(0, colon).trim().lowercase()
                    val value = line.substring(colon + 1).trim()
                    reqHeaders[key] = value
                }
            }
            val contentLength = reqHeaders["content-length"]?.toIntOrNull() ?: 0
            val bodyBytes = if (contentLength > 0) {
                val buf = ByteArray(contentLength)
                var readTotal = 0
                while (readTotal < contentLength) {
                    val read = input.read(buf, readTotal, contentLength - readTotal)
                    if (read <= 0) break
                    readTotal += read
                }
                buf.copyOf(readTotal).toString(Charsets.UTF_8)
            } else {
                ""
            }

            val responseText = when (path) {
                "/challenge" -> {
                    val token = reqHeaders["x-client-token"].orEmpty()
                    val cookie = reqHeaders["cookie"].orEmpty()
                    val payload = "token=$token;cookie=$cookie"
                    buildHttpResponse(
                        status = 403,
                        reason = "Forbidden",
                        headers = listOf(
                            "Set-Cookie" to "sid=abc; Path=/",
                            "set-cookie" to "cf=xyz; Path=/",
                            "X-Mixed-Header" to "first",
                            "x-mixed-header" to "second"
                        ),
                        body = payload
                    )
                }

                "/submit" -> {
                    val contentType = reqHeaders["content-type"].orEmpty()
                    val customAction = reqHeaders["x-action"].orEmpty()
                    val payload = "$contentType|$customAction|$bodyBytes"
                    buildHttpResponse(
                        status = 201,
                        reason = "Created",
                        headers = listOf(
                            "X-Result" to "accepted",
                            "Set-Cookie" to "auth=ok; Path=/"
                        ),
                        body = payload
                    )
                }

                else -> buildHttpResponse(404, "Not Found", emptyList(), "missing")
            }

            client.getOutputStream().apply {
                write(responseText.toByteArray(Charsets.UTF_8))
                flush()
            }
        }
    }

    private fun readAsciiLine(input: BufferedInputStream): String? {
        val out = ByteArrayOutputStream()
        while (true) {
            val b = input.read()
            if (b == -1) {
                return if (out.size() == 0) null else out.toString("US-ASCII")
            }
            if (b == '\n'.code) {
                val bytes = out.toByteArray()
                val len = if (bytes.isNotEmpty() && bytes.last() == '\r'.code.toByte()) bytes.size - 1 else bytes.size
                return String(bytes, 0, len, Charsets.US_ASCII)
            }
            out.write(b)
        }
    }

    private fun buildHttpResponse(
        status: Int,
        reason: String,
        headers: List<Pair<String, String>>,
        body: String
    ): String {
        val bodyBytes = body.toByteArray(Charsets.UTF_8)
        return buildString {
            append("HTTP/1.1 $status $reason\r\n")
            append("Content-Type: text/plain; charset=utf-8\r\n")
            append("Content-Length: ${bodyBytes.size}\r\n")
            append("Connection: close\r\n")
            for ((k, v) in headers) {
                append("$k: $v\r\n")
            }
            append("\r\n")
            append(body)
        }
    }

    @Test
    fun `getResponse returns status lowercased joined headers body and preserves cookie jar`() = runBlocking {
        val cookieJar = SessionCookieJar()
        val client = AtrisNetworkClient(cookieJar = cookieJar)

        val first = client.getResponse(
            url = "$baseUrl/challenge",
            headers = mapOf("X-Client-Token" to "hello")
        )

        assertEquals(403, first.status)
        assertEquals("token=hello;cookie=", first.body)
        assertEquals("sid=abc; Path=/\ncf=xyz; Path=/", first.headers["set-cookie"])
        assertEquals("first\nsecond", first.headers["x-mixed-header"])
        assertTrue(first.headers.keys.all { it == it.lowercase() })

        val cookies = cookieJar.getCookiesForHost("127.0.0.1").map { "${it.name}=${it.value}" }.toSet()
        assertEquals(setOf("sid=abc", "cf=xyz"), cookies)

        val second = client.getResponse(url = "$baseUrl/challenge")
        assertEquals(403, second.status)
        assertTrue(second.body.contains("sid=abc"))
        assertTrue(second.body.contains("cf=xyz"))
    }

    @Test
    fun `postResponse sends body contentType headers and returns metadata`() = runBlocking {
        val client = AtrisNetworkClient()

        val response = client.postResponse(
            url = "$baseUrl/submit",
            body = """{"ok":true}""",
            contentType = "application/json",
            headers = mapOf("X-Action" to "verify")
        )

        assertEquals(201, response.status)
        assertEquals("accepted", response.headers["x-result"])
        assertEquals("auth=ok; Path=/", response.headers["set-cookie"])
        assertTrue(response.body.startsWith("application/json"))
        assertTrue(response.body.endsWith("""|verify|{"ok":true}"""))
    }

    @Test
    fun `JsPluginProvider bridge getResponse and postResponse serialize response json`() {
        val provider = JsPluginProvider(
            manifest = ProviderManifest(
                id = "test-js",
                name = "Test JS",
                version = "1.0.0",
                baseUrl = baseUrl
            ),
            script = "",
            networkClient = AtrisNetworkClient()
        )
        try {
            val getJson = provider.bridge.getResponse(
                url = "$baseUrl/challenge",
                headersJson = """{"X-Client-Token":"from-js"}"""
            )
            val getObj = Json.parseToJsonElement(getJson).jsonObject
            assertEquals(403, getObj["status"]!!.jsonPrimitive.int)
            assertEquals("token=from-js;cookie=", getObj["body"]!!.jsonPrimitive.content)
            val getHeaders = getObj["headers"]!!.jsonObject
            assertEquals("sid=abc; Path=/\ncf=xyz; Path=/", getHeaders["set-cookie"]!!.jsonPrimitive.content)
            assertEquals("first\nsecond", getHeaders["x-mixed-header"]!!.jsonPrimitive.content)

            val postJson = provider.bridge.postResponse(
                url = "$baseUrl/submit",
                body = """{"id":42}""",
                contentType = " ",
                headersJson = """{"X-Action":"js-post"}"""
            )
            val postObj = Json.parseToJsonElement(postJson).jsonObject
            assertEquals(201, postObj["status"]!!.jsonPrimitive.int)
            assertEquals("accepted", postObj["headers"]!!.jsonObject["x-result"]!!.jsonPrimitive.content)
            val postBody = postObj["body"]!!.jsonPrimitive.content
            assertTrue(postBody.startsWith("application/json"))
            assertTrue(postBody.endsWith("""|js-post|{"id":42}"""))
        } finally {
            provider.close()
        }
    }

    @Test
    fun `HTTP_SHIM exposes httpGetResponse and httpPostResponse matching bridge contract`() {
        assertTrue(
            JsPluginProvider.HTTP_SHIM.contains(
                """
                function httpGetResponse(url, headersJson) {
                    return JSON.parse(atrisHttp.getResponse(url, headersJson || "{}"));
                }
                """.trimIndent()
            )
        )
        assertTrue(
            JsPluginProvider.HTTP_SHIM.contains(
                """
                function httpPostResponse(url, body, headersJson) {
                    return JSON.parse(atrisHttp.postResponse(url, body, "application/json", headersJson || "{}"));
                }
                """.trimIndent()
            )
        )
    }

    @Test
    fun `bridge post and postResponse respect caller Content-Type header`() {
        val provider = JsPluginProvider(
            manifest = ProviderManifest(
                id = "test-ct",
                name = "Test CT",
                version = "1.0.0",
                baseUrl = baseUrl
            ),
            script = "",
            networkClient = AtrisNetworkClient()
        )
        try {
            val postText = provider.bridge.post(
                url = "$baseUrl/submit",
                body = "a=1&b=2",
                contentType = "application/json",
                headersJson = """{"Content-Type":"application/x-www-form-urlencoded","X-Action":"form"}"""
            )
            assertTrue(postText.startsWith("application/x-www-form-urlencoded"))
            assertTrue(postText.endsWith("|form|a=1&b=2"))

            val postJson = provider.bridge.postResponse(
                url = "$baseUrl/submit",
                body = "x=9",
                contentType = "application/json",
                headersJson = """{"content-type":"text/plain","X-Action":"raw"}"""
            )
            val postObj = Json.parseToJsonElement(postJson).jsonObject
            assertTrue(postObj["body"]!!.jsonPrimitive.content.startsWith("text/plain"))
        } finally {
            provider.close()
        }
    }

    @Test
    fun `getBrowsePresets extracts manifest presets without QuickJS runtime`() {
        val script = """
            const manifest = {
                id: "preset-test",
                name: "Preset Test",
                version: "1.0.0",
                browsePresets: [
                    { id: "trending", label: "Trending", query: "trending", mediaTypes: ["ANIME"], isDefault: true },
                    { id: "movies", label: "Movies", query: "movies", mediaTypes: ["MOVIE"] }
                ]
            };
        """.trimIndent()
        val provider = JsPluginProvider(
            manifest = JsPluginProvider.extractManifest(script),
            script = script,
            networkClient = AtrisNetworkClient()
        )
        try {
            val animePresets = provider.getBrowsePresets(MediaType.ANIME)
            assertEquals(listOf("trending"), animePresets.map { it.id })
            val moviePresets = provider.getBrowsePresets(MediaType.MOVIE)
            assertEquals(listOf("movies"), moviePresets.map { it.id })
        } finally {
            provider.close()
        }
    }
}
