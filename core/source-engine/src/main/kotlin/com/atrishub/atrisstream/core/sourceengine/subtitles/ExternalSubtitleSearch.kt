package com.atrishub.atrisstream.core.sourceengine.subtitles

import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.SubtitleFormat
import com.atrishub.atrisstream.core.model.SubtitleTrack
import com.atrishub.atrisstream.core.network.AtrisNetworkClient
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

/**
 * Searches external subtitle providers (Vidy & OpenSubtitles v3 via Ani.zip / Cinemeta IMDb resolution)
 * matching Desktop's `atris-sources/src/subtitles.rs`.
 */
object ExternalSubtitleSearch {
    private const val MAX_RESULTS = 25

    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
    }

    private data class LangAlias(
        val iso1: String,
        val display: String,
        val aliases: Set<String>
    )

    private val langTable = listOf(
        LangAlias("tr", "Türkçe", setOf("tr", "tur", "turkish", "türkçe", "turkce")),
        LangAlias("en", "English", setOf("en", "eng", "english", "ingilizce")),
        LangAlias("es", "Español", setOf("es", "spa", "spanish", "espanol", "español")),
        LangAlias("de", "Deutsch", setOf("de", "deu", "ger", "german", "deutsch")),
        LangAlias("fr", "Français", setOf("fr", "fra", "fre", "french", "français")),
        LangAlias("ja", "日本語", setOf("ja", "jpn", "japanese")),
        LangAlias("ar", "العربية", setOf("ar", "ara", "arabic"))
    )

    suspend fun search(
        networkClient: AtrisNetworkClient,
        title: String,
        mediaType: MediaType,
        season: Int? = null,
        episode: Int? = null,
        anilistId: Long? = null,
        imdbId: String? = null,
        lang: String = "tr"
    ): List<SubtitleTrack> = coroutineScope {
        if (mediaType == MediaType.LIVE) return@coroutineScope emptyList()

        val targetLang = lang.trim().ifEmpty { "tr" }.lowercase()
        val resolvedImdb = resolveImdbId(
            networkClient = networkClient,
            title = title,
            mediaType = mediaType,
            anilistId = anilistId,
            imdbId = imdbId
        ) ?: return@coroutineScope emptyList()

        val vidyUrl = buildVidyUrl(resolvedImdb, mediaType, season, episode)
        val openSubUrl = buildOpenSubtitlesUrl(resolvedImdb, mediaType, season, episode)

        val vidyDeferred = async { runCatching { networkClient.getText(vidyUrl) }.getOrNull() }
        val openSubDeferred = async { runCatching { networkClient.getText(openSubUrl) }.getOrNull() }

        val combined = buildList {
            openSubDeferred.await()?.let { addAll(parseOpenSubtitles(it, targetLang)) }
            vidyDeferred.await()?.let { addAll(parseVidy(it, targetLang)) }
        }

        val seenUrls = HashSet<String>()
        combined.filter { track ->
            val clean = track.url.trim()
            clean.isNotEmpty() && seenUrls.add(clean)
        }.take(MAX_RESULTS)
    }

    private suspend fun resolveImdbId(
        networkClient: AtrisNetworkClient,
        title: String,
        mediaType: MediaType,
        anilistId: Long?,
        imdbId: String?
    ): String? {
        normalizeImdbId(imdbId)?.let { return it }

        if (anilistId != null) {
            val aniZipRaw = runCatching {
                networkClient.getText("https://api.ani.zip/mappings?anilist_id=$anilistId")
            }.getOrNull()
            if (aniZipRaw != null) {
                parseAniZipImdbId(aniZipRaw)?.let { return it }
            }
        }

        val trimmedTitle = title.trim()
        if (trimmedTitle.isNotEmpty()) {
            val catalog = if (mediaType == MediaType.MOVIE) "movie" else "series"
            val encoded = URLEncoder.encode(trimmedTitle, StandardCharsets.UTF_8.name())
                .replace("+", "%20")
            val cinemetaRaw = runCatching {
                networkClient.getText("https://v3-cinemeta.strem.io/catalog/$catalog/top/search=$encoded.json")
            }.getOrNull()
            if (cinemetaRaw != null) {
                parseCinemetaImdbId(cinemetaRaw, trimmedTitle)?.let { return it }
            }
        }

        return null
    }

    internal fun normalizeImdbId(raw: String?): String? {
        val trimmed = raw?.trim().orEmpty()
        return if (trimmed.startsWith("tt") && trimmed.length > 2 && trimmed.drop(2).all { it.isDigit() }) {
            trimmed
        } else {
            null
        }
    }

    internal fun parseAniZipImdbId(raw: String): String? = runCatching {
        val obj = json.parseToJsonElement(raw) as? JsonObject ?: return null
        val mappings = obj["mappings"] as? JsonObject ?: return null
        normalizeImdbId(mappings["imdb_id"]?.jsonPrimitive?.contentOrNull)
    }.getOrNull()

    internal fun parseCinemetaImdbId(raw: String, title: String): String? = runCatching {
        val obj = json.parseToJsonElement(raw) as? JsonObject ?: return null
        val metas = obj["metas"] as? JsonArray ?: return null
        var firstValid: String? = null
        for (el in metas) {
            val meta = el as? JsonObject ?: continue
            val candidate = normalizeImdbId(meta["imdb_id"]?.jsonPrimitive?.contentOrNull)
                ?: normalizeImdbId(meta["id"]?.jsonPrimitive?.contentOrNull)
                ?: continue
            val name = meta["name"]?.jsonPrimitive?.contentOrNull?.trim()
            if (name != null && name.equals(title.trim(), ignoreCase = true)) {
                return candidate
            }
            if (firstValid == null) {
                firstValid = candidate
            }
        }
        firstValid
    }.getOrNull()

    private fun buildVidyUrl(imdbId: String, mediaType: MediaType, season: Int?, episode: Int?): String =
        if ((mediaType == MediaType.TV || mediaType == MediaType.ANIME) && episode != null) {
            val s = season ?: 1
            "https://subtitles.vidy.st/search?id=$imdbId&season=$s&episode=$episode"
        } else {
            "https://subtitles.vidy.st/search?id=$imdbId"
        }

    private fun buildOpenSubtitlesUrl(imdbId: String, mediaType: MediaType, season: Int?, episode: Int?): String {
        val kind = if (mediaType == MediaType.MOVIE) "movie" else "series"
        val suffix = if ((mediaType == MediaType.TV || mediaType == MediaType.ANIME) && episode != null) {
            ":${season ?: 1}:$episode"
        } else {
            ""
        }
        return "https://opensubtitles-v3.strem.io/subtitles/$kind/$imdbId$suffix.json"
    }

    internal fun parseVidy(raw: String, targetLang: String): List<SubtitleTrack> = runCatching {
        val root = json.parseToJsonElement(raw)
        val items = when (root) {
            is JsonArray -> root
            is JsonObject -> (root["subtitles"] ?: root["results"] ?: root["data"]) as? JsonArray
            else -> null
        } ?: return emptyList()
        items.mapNotNull { el ->
            (el as? JsonObject)?.let { parseEntry(it, targetLang, "Vidy") }
        }
    }.getOrDefault(emptyList())

    internal fun parseOpenSubtitles(raw: String, targetLang: String): List<SubtitleTrack> = runCatching {
        val root = json.parseToJsonElement(raw) as? JsonObject ?: return emptyList()
        val items = root["subtitles"] as? JsonArray ?: return emptyList()
        items.mapNotNull { el ->
            (el as? JsonObject)?.let { parseEntry(it, targetLang, "OpenSubtitles") }
        }
    }.getOrDefault(emptyList())

    private fun parseEntry(item: JsonObject, targetLang: String, providerName: String): SubtitleTrack? {
        val url = listOf("url", "link", "downloadUrl")
            .firstNotNullOfOrNull { k -> item[k]?.jsonPrimitive?.contentOrNull?.trim() }
            ?.takeIf { it.startsWith("https://") || it.startsWith("http://") }
            ?: return null

        val langKeys = listOf("lang", "language", "languageCode", "iso639", "SubLanguageID", "display")
        val langCandidates = langKeys.mapNotNull { k ->
            item[k]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
        }
        val isAll = targetLang == "all" || targetLang == "*"
        if (!isAll && langCandidates.none { matchesLanguage(it, targetLang) }) {
            return null
        }

        val firstCandidate = langCandidates.firstOrNull()
        val trackLang = if (isAll) {
            firstCandidate?.let { canonicalLang(it)?.iso1 ?: it }?.lowercase() ?: "und"
        } else {
            canonicalLang(targetLang)?.iso1 ?: targetLang
        }

        val release = listOf("release", "fileName", "filename", "SubFileName", "title", "name")
            .firstNotNullOfOrNull { k -> item[k]?.jsonPrimitive?.contentOrNull?.trim() }
            ?.takeIf { s ->
                s.isNotEmpty() && if (isAll) {
                    firstCandidate == null || !matchesLanguage(s, firstCandidate)
                } else {
                    !matchesLanguage(s, targetLang)
                }
            }

        val explicitFormat = listOf("format", "ext")
            .firstNotNullOfOrNull { k -> item[k]?.jsonPrimitive?.contentOrNull }
        val format = detectFormat(explicitFormat, url, release)

        val displayLang = canonicalLang(trackLang)?.display ?: trackLang.uppercase()
        val label = if (!release.isNullOrBlank()) {
            "$displayLang • $release ($providerName)"
        } else {
            "$displayLang ($providerName)"
        }

        return SubtitleTrack(
            url = url,
            language = trackLang,
            label = label,
            format = format,
            headers = emptyMap(),
            isExternal = true
        )
    }

    private fun canonicalLang(raw: String): LangAlias? {
        val norm = raw.trim().lowercase().substringBefore('-').substringBefore('_')
        return langTable.firstOrNull { norm in it.aliases }
    }

    private fun matchesLanguage(candidate: String, targetLang: String): Boolean {
        val cNorm = candidate.trim().lowercase().substringBefore('-').substringBefore('_')
        val tNorm = targetLang.trim().lowercase().substringBefore('-').substringBefore('_')
        if (cNorm == tNorm) return true
        val cAlias = canonicalLang(cNorm)
        val tAlias = canonicalLang(tNorm)
        return cAlias != null && tAlias != null && cAlias.iso1 == tAlias.iso1
    }

    private fun detectFormat(explicit: String?, url: String, release: String?): SubtitleFormat {
        val check = listOfNotNull(explicit, url, release).joinToString(" ").lowercase()
        return when {
            ".srt" in check || explicit?.equals("srt", ignoreCase = true) == true -> SubtitleFormat.SRT
            ".ass" in check || ".ssa" in check || explicit?.equals("ass", ignoreCase = true) == true -> SubtitleFormat.ASS
            else -> SubtitleFormat.VTT
        }
    }
}
