package com.atrishub.atrisstream.core.sourceengine.reanime

import com.atrishub.atrisstream.core.model.BrowseFilter
import com.atrishub.atrisstream.core.model.BrowsePreset
import com.atrishub.atrisstream.core.model.Episode
import com.atrishub.atrisstream.core.model.ExternalIds
import com.atrishub.atrisstream.core.model.HomeSection
import com.atrishub.atrisstream.core.model.MediaCard
import com.atrishub.atrisstream.core.model.MediaDetails
import com.atrishub.atrisstream.core.model.MediaProvider
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.PagedResult
import com.atrishub.atrisstream.core.model.ProviderManifest
import com.atrishub.atrisstream.core.model.Season
import com.atrishub.atrisstream.core.model.StreamResult
import com.atrishub.atrisstream.core.model.StreamSource
import com.atrishub.atrisstream.core.model.SubtitleTrack
import com.atrishub.atrisstream.core.network.AtrisNetworkClient
import com.atrishub.atrisstream.core.sourceengine.flixcloud.FlixCloudExtractor
import com.atrishub.atrisstream.core.sourceengine.flixcloud.SvelteKitDevalueDecoder
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

/**
 * Built-in MediaProvider for `https://reanime.cz` (Anime).
 */
class ReAnimeProvider(
    private val networkClient: AtrisNetworkClient,
    private val flixCloudExtractor: FlixCloudExtractor = FlixCloudExtractor(networkClient)
) : MediaProvider {

    override val manifest: ProviderManifest = ProviderManifest(
        id = SOURCE_ID,
        name = "ReAnime (Anime)",
        version = "1.0.0",
        baseUrl = SITE_URL,
        supportedTypes = listOf(MediaType.ANIME),
        languages = listOf("en")
    )

    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
    }

    internal data class FlixServerEntry(
        val dataLink: String,
        val serverName: String,
        val dataType: String
    )

    override suspend fun getHome(): List<HomeSection> {
        val body = networkClient.getText("$SITE_URL/api/v1/home", SITE_HEADERS)
        return parseHomeResponse(body)
    }

    override fun getBrowsePresets(type: MediaType): List<BrowsePreset> = listOf(
        BrowsePreset("latest_aired", "Latest Aired", "preset_latest_aired", listOf(MediaType.ANIME), isDefault = true),
        BrowsePreset("new_on_site", "New on Site", "preset_new_on_site", listOf(MediaType.ANIME)),
        BrowsePreset("trending", "Trending", "preset_trending", listOf(MediaType.ANIME)),
        BrowsePreset("all", "All", "preset_all", listOf(MediaType.ANIME))
    )

    override suspend fun browseFiltered(
        type: MediaType,
        page: Int,
        filter: BrowseFilter?
    ): PagedResult<MediaCard> {
        val safePage = page.coerceAtLeast(1)
        val preset = filter?.presetId?.lowercase()?.takeIf { it.isNotBlank() }
        if (preset == null || preset == "all" || safePage > 1) {
            return browse(type, safePage)
        }
        val body = networkClient.getText("$SITE_URL/api/v1/home", SITE_HEADERS)
        val root = json.parseToJsonElement(body).jsonObject
        val data = root["data"] as? JsonObject ?: root
        val arr = data[preset] as? JsonArray
        val items = arr?.mapNotNull { parseAnimeCard(it as? JsonObject) }.orEmpty()
        return if (items.isNotEmpty()) {
            PagedResult(items = items, page = 1, hasNextPage = false)
        } else {
            browse(type, safePage)
        }
    }

    override suspend fun browse(type: MediaType, page: Int): PagedResult<MediaCard> {
        val safePage = page.coerceAtLeast(1)
        val offset = (safePage - 1) * PAGE_SIZE
        val url = "$SITE_URL/api/v1/search?limit=$PAGE_SIZE&offset=$offset"
        val body = networkClient.getText(url, SITE_HEADERS)
        return parseSearchResponse(body, safePage)
    }

    override suspend fun search(query: String, page: Int): PagedResult<MediaCard> {
        val safePage = page.coerceAtLeast(1)
        val trimmed = query.trim()
        if (trimmed.isBlank()) return PagedResult(emptyList(), safePage, false)
        val encoded = URLEncoder.encode(trimmed, StandardCharsets.UTF_8.name())
        val offset = (safePage - 1) * PAGE_SIZE
        val url = "$SITE_URL/api/v1/search?q=$encoded&limit=$PAGE_SIZE&offset=$offset"
        val body = networkClient.getText(url, SITE_HEADERS)
        return parseSearchResponse(body, safePage)
    }

    override suspend fun getDetails(id: String, type: MediaType): MediaDetails = coroutineScope {
        val apiDeferred = async {
            networkClient.getText("$SITE_URL/api/v1/anime/$id", SITE_HEADERS)
        }
        val watchDeferred = async {
            runCatching {
                networkClient.getText("$SITE_URL/watch/$id/__data.json?ep=1", SITE_HEADERS)
            }.getOrNull()
        }
        parseDetailsAndEpisodes(
            id = id,
            animeApiBody = apiDeferred.await(),
            watchDataBody = watchDeferred.await()
        )
    }

    override suspend fun getEpisodes(id: String, season: Int): List<Episode> {
        val watchDataBody = networkClient.getText("$SITE_URL/watch/$id/__data.json?ep=1", SITE_HEADERS)
        return parseEpisodesFromWatchData(watchDataBody)
    }

    override suspend fun getStreams(
        mediaId: String,
        type: MediaType,
        season: Int?,
        episode: Int?
    ): StreamResult = coroutineScope {
        val epNum = episode ?: 1
        val animeBody = networkClient.getText("$SITE_URL/api/v1/anime/$mediaId", SITE_HEADERS)
        val animeRoot = json.parseToJsonElement(animeBody).jsonObject
        val animeObj = animeRoot["anime"] as? JsonObject ?: animeRoot["data"] as? JsonObject ?: animeRoot

        val anilistId = animeObj.int("anilist_id")
            ?: animeObj.str("anilist_id")?.toIntOrNull()
            ?: animeObj.int("anilistId")
            ?: animeObj.str("anilistId")?.toIntOrNull()
            ?: animeObj.int("id")
            ?: animeObj.str("id")?.toIntOrNull()
            ?: throw IllegalStateException("ReAnime missing anilist_id for $mediaId")
        val malId = animeObj.int("mal_id")
            ?: animeObj.str("mal_id")?.toIntOrNull()
            ?: animeObj.int("malId")
            ?: animeObj.str("malId")?.toIntOrNull()
            ?: 0

        val flixUrl = "$SITE_URL/api/flix/$anilistId/$epNum?mal=$malId"
        val flixBody = networkClient.getText(flixUrl, SITE_HEADERS)
        val servers = extractFlixServers(flixBody)
        if (servers.isNotEmpty()) {
            val semaphore = Semaphore(3)
            val results = servers.map { srv ->
                async {
                    semaphore.withPermit {
                        runCatching {
                            val extracted = flixCloudExtractor.extract(
                                embedUrl = srv.dataLink,
                                serverName = "ReAnime • ${srv.serverName} (${srv.dataType})",
                                referer = "$SITE_URL/watch/$mediaId?ep=$epNum"
                            )
                            val taggedStreams = extracted.streams.map { s ->
                                s.copy(
                                    serverName = "ReAnime • ${srv.serverName} (${srv.dataType})",
                                    audioLang = srv.dataType
                                )
                            }
                            taggedStreams to extracted.subtitles
                        }.getOrNull()
                    }
                }
            }.awaitAll().filterNotNull()

            val allStreams = results.flatMap { it.first }
            val allSubs = results.flatMap { it.second }.distinctBy { it.url }
            if (allStreams.isNotEmpty()) {
                return@coroutineScope StreamResult(streams = allStreams, subtitles = allSubs)
            }
        }

        val fallbackUrl = extractFlixCloudUrl(flixBody)
            ?: throw IllegalStateException("ReAnime missing FlixCloud embed URL for $mediaId ep $epNum")

        flixCloudExtractor.extract(
            embedUrl = fallbackUrl,
            serverName = "ReAnime (FlixCloud)",
            referer = "$SITE_URL/watch/$mediaId?ep=$epNum"
        )
    }

    internal fun parseHomeResponse(body: String): List<HomeSection> {
        val root = json.parseToJsonElement(body).jsonObject
        val data = root["data"] as? JsonObject ?: root
        val mappings = listOf(
            "latest_aired" to "Latest Aired",
            "new_on_site" to "New on Site",
            "trending" to "Trending"
        )
        return mappings.mapNotNull { (key, title) ->
            val items = (data[key] as? JsonArray)
                ?.mapNotNull { parseAnimeCard(it as? JsonObject) }
                .orEmpty()
            if (items.isNotEmpty()) HomeSection(title = title, items = items) else null
        }
    }

    internal fun parseSearchResponse(body: String, page: Int): PagedResult<MediaCard> {
        val root = json.parseToJsonElement(body).jsonObject
        val arr = (root["results"] as? JsonArray)
            ?: (root["data"] as? JsonArray)
            ?: (root["anime"] as? JsonArray)
            ?: JsonArray(emptyList())
        val items = arr.mapNotNull { parseAnimeCard(it as? JsonObject) }
        val total = root.int("total") ?: (root["pagination"] as? JsonObject)?.int("total")
        val hasNext = if (total != null) {
            page * PAGE_SIZE < total
        } else {
            items.size >= PAGE_SIZE
        }
        return PagedResult(items = items, page = page, hasNextPage = hasNext)
    }

    internal fun parseDetailsAndEpisodes(
        id: String,
        animeApiBody: String,
        watchDataBody: String?
    ): MediaDetails {
        val root = json.parseToJsonElement(animeApiBody).jsonObject
        val obj = root["anime"] as? JsonObject ?: root["data"] as? JsonObject ?: root

        val title = extractTitle(obj) ?: id
        val genres = (obj["genres"] as? JsonArray)
            ?.mapNotNull { it.jsonPrimitive.contentOrNull }
            .orEmpty()
        val episodes = watchDataBody?.let(::parseEpisodesFromWatchData).orEmpty()
            .ifEmpty {
                (obj["episodes"] as? JsonArray)?.mapIndexedNotNull { idx, el ->
                    parseEpisodeObj(el as? JsonObject, idx + 1)
                }.orEmpty()
            }

        val seasons = if (episodes.isNotEmpty()) {
            listOf(
                Season(
                    seasonNumber = 1,
                    name = "Episodes",
                    episodeCount = episodes.size,
                    episodes = episodes
                )
            )
        } else {
            emptyList()
        }

        val titleObj = obj["title"] as? JsonObject
        val synonyms = (obj["synonyms"] as? JsonArray)
            ?.mapNotNull { it.jsonPrimitive.contentOrNull }
            .orEmpty()
        val altTitles = (listOfNotNull(
            titleObj?.str("english"),
            titleObj?.str("romaji"),
            titleObj?.str("native"),
            titleObj?.str("user_preferred"),
            titleObj?.str("userPreferred"),
            obj.str("title_english"),
            obj.str("title_romaji"),
            obj.str("title_japanese")
        ) + synonyms).filter { it.isNotBlank() && !it.equals(title, ignoreCase = true) }.distinct()

        val anilistId = obj.int("anilist_id")?.toLong()
            ?: obj.str("anilist_id")?.toLongOrNull()
            ?: obj.int("anilistId")?.toLong()
            ?: obj.str("anilistId")?.toLongOrNull()
        val malId = obj.int("mal_id")?.toLong()
            ?: obj.str("mal_id")?.toLongOrNull()
            ?: obj.int("malId")?.toLong()
            ?: obj.str("malId")?.toLongOrNull()
        val externalIds = if (anilistId != null || malId != null) {
            ExternalIds(anilistId = anilistId, malId = malId)
        } else {
            null
        }

        return MediaDetails(
            id = obj.str("anime_id") ?: obj.str("slug") ?: id,
            sourceId = SOURCE_ID,
            title = title,
            type = MediaType.ANIME,
            description = obj.str("description") ?: obj.str("synopsis"),
            posterUrl = extractPoster(obj),
            backdropUrl = extractBackdrop(obj),
            year = extractYear(obj),
            rating = extractRating(obj),
            genres = genres,
            runtimeMinutes = obj.int("duration"),
            seasons = seasons,
            externalIds = externalIds,
            altTitles = altTitles
        )
    }

    internal fun parseEpisodesFromWatchData(watchDataBody: String): List<Episode> {
        val merged = SvelteKitDevalueDecoder.decodeMergedNodes(watchDataBody)
        val arr = (merged["episodes"] as? JsonArray)
            ?: (merged["anime"] as? JsonObject)?.get("episodes") as? JsonArray
            ?: return emptyList()
        return arr.mapIndexedNotNull { idx, el ->
            parseEpisodeObj(el as? JsonObject, idx + 1)
        }
    }

    internal fun extractFlixServers(flixBody: String): List<FlixServerEntry> {
        val root = runCatching { json.parseToJsonElement(flixBody.trim()).jsonObject }.getOrNull()
            ?: return emptyList()
        val arr = root["servers"] as? JsonArray ?: return emptyList()
        val seen = linkedSetOf<String>()
        return arr.mapNotNull { el ->
            val obj = el as? JsonObject ?: return@mapNotNull null
            val dataLink = obj.str("dataLink") ?: obj.str("url") ?: return@mapNotNull null
            if (!seen.add(dataLink)) return@mapNotNull null
            FlixServerEntry(
                dataLink = dataLink,
                serverName = obj.str("serverName") ?: "FlixCloud",
                dataType = obj.str("dataType") ?: "sub"
            )
        }
    }

    internal fun extractFlixCloudUrl(flixBody: String): String? {
        val trimmed = flixBody.trim()
        if (trimmed.startsWith("http")) return trimmed
        val servers = extractFlixServers(trimmed)
        if (servers.isNotEmpty()) return servers.first().dataLink
        val root = runCatching { json.parseToJsonElement(trimmed).jsonObject }.getOrNull() ?: return null
        return root.str("url")
            ?: root.str("player_url")
            ?: root.str("embedUrl")
            ?: root.str("iframe")
            ?: (root["data"] as? JsonObject)?.let { d ->
                d.str("url") ?: d.str("player_url") ?: d.str("embedUrl")
            }
    }

    private fun parseAnimeCard(obj: JsonObject?): MediaCard? {
        obj ?: return null
        val cardId = obj.str("anime_id") ?: obj.str("slug") ?: obj.str("id") ?: return null
        val title = extractTitle(obj) ?: return null
        return MediaCard(
            id = cardId,
            sourceId = SOURCE_ID,
            title = title,
            posterUrl = extractPoster(obj),
            backdropUrl = extractBackdrop(obj),
            type = MediaType.ANIME,
            year = extractYear(obj),
            rating = extractRating(obj)
        )
    }

    private fun parseEpisodeObj(obj: JsonObject?, fallbackNum: Int): Episode? {
        obj ?: return null
        val epNum = obj.int("number") ?: obj.int("episode") ?: obj.int("ep") ?: fallbackNum
        val playable = obj.bool("playable") ?: true
        val title = obj.str("title")?.takeIf { it.isNotBlank() } ?: "Episode $epNum"
        return Episode(
            id = obj.str("id") ?: epNum.toString(),
            seasonNumber = 1,
            episodeNumber = epNum,
            title = title,
            overview = obj.str("description") ?: obj.str("overview"),
            thumbnailUrl = obj.str("thumbnail") ?: obj.str("image"),
            runtimeMinutes = obj.int("duration"),
            isReleased = playable
        )
    }

    private fun extractTitle(obj: JsonObject): String? {
        obj.str("title")?.let { return it }
        val titleObj = obj["title"] as? JsonObject
        return titleObj?.str("english")
            ?: titleObj?.str("user_preferred")
            ?: titleObj?.str("userPreferred")
            ?: titleObj?.str("romaji")
            ?: titleObj?.str("native")
            ?: obj.str("name")
    }

    private fun extractPoster(obj: JsonObject): String? {
        for (key in listOf("cover_image", "coverImage")) {
            obj.str(key)?.let { return it }
            (obj[key] as? JsonObject)?.let { coverObj ->
                (coverObj.str("extra_large")
                    ?: coverObj.str("extraLarge")
                    ?: coverObj.str("large")
                    ?: coverObj.str("medium")
                    ?: coverObj.str("url"))?.let { return it }
            }
        }
        return obj.str("poster") ?: obj.str("posterUrl") ?: obj.str("poster_url")
    }

    private fun extractBackdrop(obj: JsonObject): String? =
        obj.str("banner_image")
            ?: obj.str("bannerImage")
            ?: obj.str("banner")
            ?: obj.str("backdrop_url")

    private fun extractYear(obj: JsonObject): Int? =
        obj.int("season_year") ?: obj.int("seasonYear") ?: obj.int("year")

    private fun extractRating(obj: JsonObject): Double? {
        val raw = obj.double("average_score")
            ?: obj.double("averageScore")
            ?: obj.double("mal_score")
            ?: obj.double("malScore")
            ?: obj.double("score")
            ?: obj.double("rating")
            ?: return null
        return if (raw > 10.0) raw / 10.0 else raw
    }

    private fun JsonObject.str(key: String): String? =
        (this[key] as? JsonPrimitive)
            ?.takeIf { it.isString }
            ?.contentOrNull
            ?.takeIf { it.isNotBlank() }

    private fun JsonObject.int(key: String): Int? =
        (this[key] as? JsonPrimitive)?.intOrNull

    private fun JsonObject.double(key: String): Double? =
        (this[key] as? JsonPrimitive)?.doubleOrNull

    private fun JsonObject.bool(key: String): Boolean? =
        (this[key] as? JsonPrimitive)?.booleanOrNull

    companion object {
        const val SOURCE_ID = "builtin_reanime"
        const val SITE_URL = "https://reanime.cz"
        private const val PAGE_SIZE = 24
        private val SITE_HEADERS = mapOf(
            "Referer" to "$SITE_URL/",
            "Origin" to SITE_URL
        )
    }
}
