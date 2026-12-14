package com.atrishub.atrisstream.core.sourceengine.animex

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
import com.atrishub.atrisstream.core.network.AtrisNetworkClient
import com.atrishub.atrisstream.core.sourceengine.flixcloud.FlixCloudExtractor
import com.atrishub.atrisstream.core.sourceengine.flixcloud.SvelteKitDevalueDecoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

/**
 * Built-in MediaProvider for `https://animex.one` (Anime).
 */
class AnimeXProvider(
    private val networkClient: AtrisNetworkClient,
    private val flixCloudExtractor: FlixCloudExtractor = FlixCloudExtractor(networkClient)
) : MediaProvider {

    override val manifest: ProviderManifest = ProviderManifest(
        id = SOURCE_ID,
        name = "AnimeX (Anime)",
        version = "1.0.0",
        baseUrl = SITE_URL,
        supportedTypes = listOf(MediaType.ANIME),
        languages = listOf("en")
    )

    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
    }

    override suspend fun getHome(): List<HomeSection> {
        val body = networkClient.getText("$SITE_URL/home/__data.json", SITE_HEADERS)
        return parseHomeData(body)
    }

    override fun getBrowsePresets(type: MediaType): List<BrowsePreset> = listOf(
        BrowsePreset("trending", "Trending", "preset_trending", listOf(MediaType.ANIME), isDefault = true),
        BrowsePreset("popular", "Popular", "preset_popular", listOf(MediaType.ANIME)),
        BrowsePreset("latest", "Latest", "preset_latest", listOf(MediaType.ANIME)),
        BrowsePreset("top_rated", "Top Rated", "preset_top_rated", listOf(MediaType.ANIME)),
        BrowsePreset("airing", "Airing", "preset_airing", listOf(MediaType.ANIME)),
        BrowsePreset("upcoming", "Upcoming", "preset_upcoming", listOf(MediaType.ANIME))
    )

    override suspend fun browseFiltered(
        type: MediaType,
        page: Int,
        filter: BrowseFilter?
    ): PagedResult<MediaCard> {
        val safePage = page.coerceAtLeast(1)
        val preset = filter?.presetId?.lowercase()?.takeIf { it.isNotBlank() }
            ?: return browse(type, safePage)
        val sort = when (preset) {
            "trending" -> "TRENDING_DESC"
            "popular" -> "POPULARITY_DESC"
            "latest" -> "UPDATED_AT_DESC"
            "top_rated" -> "SCORE_DESC"
            "airing" -> "TRENDING_DESC"
            "upcoming" -> "POPULARITY_DESC"
            else -> "POPULARITY_DESC"
        }
        val status = when (preset) {
            "airing" -> "RELEASING"
            "upcoming" -> "NOT_YET_RELEASED"
            else -> filter.status
        }
        return queryAniListFiltered(
            page = safePage,
            sort = sort,
            status = status,
            genre = filter.genre,
            year = filter.year
        )
    }

    override suspend fun browse(type: MediaType, page: Int): PagedResult<MediaCard> {
        val safePage = page.coerceAtLeast(1)
        val svelteResult = runCatching {
            val body = networkClient.getText("$SITE_URL/browse/__data.json?page=$safePage", SITE_HEADERS)
            parsePagedData(body, safePage)
        }.getOrNull()
        if (svelteResult != null && svelteResult.items.isNotEmpty()) {
            return svelteResult
        }
        return queryAniListCatalog(query = null, page = safePage)
    }

    override suspend fun search(query: String, page: Int): PagedResult<MediaCard> {
        val safePage = page.coerceAtLeast(1)
        val trimmed = query.trim()
        if (trimmed.isBlank()) return PagedResult(emptyList(), safePage, false)
        val encoded = URLEncoder.encode(trimmed, StandardCharsets.UTF_8.name())
        val svelteResult = runCatching {
            val body = networkClient.getText("$SITE_URL/search/__data.json?q=$encoded&page=$safePage", SITE_HEADERS)
            parsePagedData(body, safePage)
        }.getOrNull()
        if (svelteResult != null && svelteResult.items.isNotEmpty()) {
            return svelteResult
        }
        return queryAniListCatalog(query = trimmed, page = safePage)
    }

    override suspend fun getDetails(id: String, type: MediaType): MediaDetails {
        val encodedId = URLEncoder.encode(id, StandardCharsets.UTF_8.name()).replace("+", "%20")
        val body = networkClient.getText("$SITE_URL/anime/$encodedId/__data.json", SITE_HEADERS)
        return parseAnimeDetailsData(id, body)
    }

    override suspend fun getEpisodes(id: String, season: Int): List<Episode> {
        val details = getDetails(id, MediaType.ANIME)
        return details.seasons.firstOrNull()?.episodes.orEmpty()
    }

    override suspend fun getStreams(
        mediaId: String,
        type: MediaType,
        season: Int?,
        episode: Int?
    ): StreamResult {
        val epNum = episode ?: 1
        val encodedMediaId = URLEncoder.encode(mediaId, StandardCharsets.UTF_8.name()).replace("+", "%20")
        val detailsBody = networkClient.getText("$SITE_URL/anime/$encodedMediaId/__data.json", SITE_HEADERS)
        val watchSlug = computeWatchSlug(mediaId, detailsBody)
        val watchUrl = "$SITE_URL/watch/$watchSlug-episode-$epNum/__data.json?x-sveltekit-invalidated=01"
        val body = networkClient.getText(watchUrl, SITE_HEADERS)
        val playerUrl = parseWatchNdjson(body)
            ?: throw IllegalStateException("AnimeX missing FlixCloud player_url for $mediaId ep $epNum")

        return flixCloudExtractor.extract(
            embedUrl = playerUrl,
            serverName = "AnimeX (FlixCloud)",
            referer = "$SITE_URL/watch/$watchSlug-episode-$epNum"
        )
    }

    internal fun computeWatchSlug(mediaId: String, rawDetailsBody: String): String {
        val merged = SvelteKitDevalueDecoder.decodeMergedNodes(rawDetailsBody)
        val animeObj = (merged["animeInfo"] as? JsonObject)
            ?: (merged["anime"] as? JsonObject)
            ?: (merged["media"] as? JsonObject)
            ?: merged
        val titleObj = animeObj["title"] as? JsonObject
        val rawTitle = titleObj?.str("english")
            ?: titleObj?.str("romaji")
            ?: extractTitle(animeObj)
            ?: mediaId
        val anilistId = animeObj.int("anilistId")
            ?: merged.int("anilistId")
            ?: animeObj.int("id")
            ?: mediaId.toIntOrNull()
        val slugBase = rawTitle.lowercase()
            .trim()
            .replace(Regex("[^a-z0-9]+"), "-")
            .trim('-')
        return when {
            slugBase.isNotEmpty() && anilistId != null -> "$slugBase-$anilistId"
            slugBase.isNotEmpty() -> slugBase
            else -> mediaId
        }
    }

    internal fun parseHomeData(rawBody: String): List<HomeSection> {
        val merged = SvelteKitDevalueDecoder.decodeMergedNodes(rawBody)
        val sections = mutableListOf<HomeSection>()

        val sectionsData = merged["sectionsData"] as? JsonObject
        if (sectionsData != null) {
            val sectionMappings = listOf(
                "trendingAnime" to "Trending",
                "seasonalAnime" to "Seasonal",
                "popularMovies" to "Popular Movies",
                "allTimePopular" to "All Time Popular",
                "upcomingAnime" to "Upcoming"
            )
            for ((key, title) in sectionMappings) {
                val arr = sectionsData[key] as? JsonArray ?: continue
                val items = arr.mapNotNull { parseAnimeCard(it as? JsonObject) }
                if (items.isNotEmpty()) {
                    sections.add(HomeSection(title = title, items = items))
                }
            }
        }

        if (sections.isEmpty()) {
            val heroArr = merged["heroData"] as? JsonArray
            val heroItems = heroArr?.mapNotNull { parseAnimeCard(it as? JsonObject) }.orEmpty()
            if (heroItems.isNotEmpty()) {
                sections.add(HomeSection(title = "Featured", items = heroItems))
            }
        }

        if (sections.isEmpty()) {
            val candidates = listOf(
                "trending" to "Trending",
                "popular" to "Popular",
                "latest" to "Latest Episodes",
                "recent" to "Recently Updated",
                "topAiring" to "Top Airing",
                "upcoming" to "Upcoming"
            )
            for ((key, title) in candidates) {
                val arr = merged[key] as? JsonArray ?: continue
                val items = arr.mapNotNull { parseAnimeCard(it as? JsonObject) }
                if (items.isNotEmpty()) {
                    sections.add(HomeSection(title = title, items = items))
                }
            }
        }

        if (sections.isEmpty()) {
            val genericSections = merged["sections"] as? JsonArray
            genericSections?.forEach { el ->
                val obj = el as? JsonObject ?: return@forEach
                val title = obj.str("title") ?: obj.str("name") ?: return@forEach
                val items = (obj["items"] as? JsonArray ?: obj["anime"] as? JsonArray)
                    ?.mapNotNull { parseAnimeCard(it as? JsonObject) }
                    .orEmpty()
                if (items.isNotEmpty()) {
                    sections.add(HomeSection(title = title, items = items))
                }
            }
        }
        return sections
    }

    internal fun parsePagedData(rawBody: String, page: Int): PagedResult<MediaCard> {
        val merged = SvelteKitDevalueDecoder.decodeMergedNodes(rawBody)
        val arr = (merged["results"] as? JsonArray)
            ?: (merged["anime"] as? JsonArray)
            ?: (merged["items"] as? JsonArray)
            ?: (merged["media"] as? JsonArray)
            ?: JsonArray(emptyList())
        val items = arr.mapNotNull { parseAnimeCard(it as? JsonObject) }
        val hasNext = (merged["hasNextPage"] as? JsonPrimitive)?.contentOrNull?.toBooleanStrictOrNull()
            ?: (items.size >= 24)
        return PagedResult(items = items, page = page, hasNextPage = hasNext)
    }

    internal fun parseAnimeDetailsData(id: String, rawBody: String): MediaDetails {
        val merged = SvelteKitDevalueDecoder.decodeMergedNodes(rawBody)
        val animeObj = (merged["animeInfo"] as? JsonObject)
            ?: (merged["anime"] as? JsonObject)
            ?: (merged["media"] as? JsonObject)
            ?: merged

        val resolvedId = animeObj.int("anilistId")?.toString()
            ?: merged.int("anilistId")?.toString()
            ?: animeObj.str("id")
            ?: animeObj.int("id")?.toString()
            ?: animeObj.str("slug")
            ?: id

        val title = extractTitle(animeObj) ?: id
        val nextAiringEp = (animeObj["nextAiringEpisode"] as? JsonObject)?.int("episode")
            ?: (merged["nextAiringEpisode"] as? JsonObject)?.int("episode")

        val rawEpisodes = (animeObj["episodes"] as? JsonArray)
            ?: (merged["episodes"] as? JsonArray)
        val totalEpisodesCount = animeObj.int("episodes") ?: animeObj.int("totalEpisodes")

        val episodes = if (rawEpisodes != null && rawEpisodes.isNotEmpty()) {
            rawEpisodes.mapIndexedNotNull { idx, el ->
                val epObj = el as? JsonObject ?: return@mapIndexedNotNull null
                val epNum = epObj.int("number") ?: epObj.int("episode") ?: (idx + 1)
                val isReleased = if (nextAiringEp != null) epNum < nextAiringEp else true
                Episode(
                    id = epObj.str("id") ?: "$resolvedId-episode-$epNum",
                    seasonNumber = 1,
                    episodeNumber = epNum,
                    title = epObj.str("title")?.takeIf { it.isNotBlank() } ?: "Episode $epNum",
                    overview = epObj.str("description") ?: epObj.str("overview"),
                    thumbnailUrl = epObj.str("thumbnail") ?: epObj.str("image"),
                    runtimeMinutes = epObj.int("duration"),
                    isReleased = isReleased
                )
            }
        } else if (totalEpisodesCount != null && totalEpisodesCount > 0) {
            (1..totalEpisodesCount).map { epNum ->
                val isReleased = if (nextAiringEp != null) epNum < nextAiringEp else true
                Episode(
                    id = "$resolvedId-episode-$epNum",
                    seasonNumber = 1,
                    episodeNumber = epNum,
                    title = "Episode $epNum",
                    isReleased = isReleased
                )
            }
        } else {
            emptyList()
        }

        val genres = (animeObj["genres"] as? JsonArray)
            ?.mapNotNull { it.jsonPrimitive.contentOrNull }
            .orEmpty()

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

        val titleObj = animeObj["title"] as? JsonObject
        val synonyms = (animeObj["synonyms"] as? JsonArray)
            ?.mapNotNull { it.jsonPrimitive.contentOrNull }
            .orEmpty()
        val altTitles = (listOfNotNull(
            titleObj?.str("english"),
            titleObj?.str("romaji"),
            titleObj?.str("native"),
            titleObj?.str("userPreferred")
        ) + synonyms).filter { it.isNotBlank() && !it.equals(title, ignoreCase = true) }.distinct()

        val anilistId = animeObj.int("anilistId")?.toLong()
            ?: merged.int("anilistId")?.toLong()
            ?: resolvedId.toLongOrNull()
        val malId = animeObj.int("idMal")?.toLong() ?: animeObj.int("malId")?.toLong()
        val externalIds = if (anilistId != null || malId != null) {
            ExternalIds(anilistId = anilistId, malId = malId)
        } else {
            null
        }

        return MediaDetails(
            id = resolvedId,
            sourceId = SOURCE_ID,
            title = title,
            type = MediaType.ANIME,
            description = animeObj.str("description") ?: animeObj.str("synopsis"),
            posterUrl = extractPoster(animeObj),
            backdropUrl = animeObj.str("banner") ?: animeObj.str("bannerImage"),
            year = animeObj.int("seasonYear") ?: animeObj.int("year"),
            rating = animeObj.double("averageScore")?.let { if (it > 10.0) it / 10.0 else it }
                ?: animeObj.double("score"),
            genres = genres,
            runtimeMinutes = animeObj.int("duration"),
            seasons = seasons,
            externalIds = externalIds,
            altTitles = altTitles
        )
    }

    internal fun parseWatchNdjson(rawBody: String): String? {
        for (line in rawBody.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }) {
            val obj = runCatching { json.parseToJsonElement(line).jsonObject }.getOrNull() ?: continue
            val zenData = (obj["zen"] as? JsonObject)?.get("data") as? JsonArray
            val zenFirst = zenData?.firstOrNull() as? JsonObject
            zenFirst?.str("player_url")?.let { return it }

            val directData = obj["data"] as? JsonArray
            val directFirst = directData?.firstOrNull() as? JsonObject
            directFirst?.str("player_url")?.let { return it }
        }
        val merged = SvelteKitDevalueDecoder.decodeMergedNodes(rawBody)
        val zenData = (merged["zen"] as? JsonObject)?.get("data") as? JsonArray
        val zenFirst = zenData?.firstOrNull() as? JsonObject
        return zenFirst?.str("player_url") ?: merged.str("player_url")
    }

    private suspend fun queryAniListFiltered(
        page: Int,
        sort: String,
        status: String? = null,
        genre: String? = null,
        year: Int? = null
    ): PagedResult<MediaCard> {
        val args = mutableListOf("type:ANIME", "sort:$sort")
        if (!status.isNullOrBlank()) args += "status:$status"
        if (!genre.isNullOrBlank()) args += "genre:\"${genre.replace("\"", "\\\"")}\""
        if (year != null) args += "seasonYear:$year"
        val queryStr = "query(\$page:Int){Page(page:\$page,perPage:24){pageInfo{hasNextPage}media(${args.joinToString(",")}){id title{romaji english}coverImage{large extraLarge}bannerImage averageScore seasonYear}}}"
        val gql = """{"query":${json.encodeToString(kotlinx.serialization.serializer<String>(), queryStr)},"variables":{"page":$page}}"""
        val body = networkClient.postText(ANILIST_URL, gql)
        val root = json.parseToJsonElement(body).jsonObject
        val pageObj = root["data"]?.jsonObject?.get("Page")?.jsonObject
            ?: return PagedResult(emptyList(), page, false)
        val hasNext = pageObj["pageInfo"]?.jsonObject?.get("hasNextPage")?.jsonPrimitive?.contentOrNull?.toBooleanStrictOrNull() ?: false
        val items = (pageObj["media"] as? JsonArray)
            ?.mapNotNull { parseAnimeCard(it as? JsonObject) }
            .orEmpty()
        return PagedResult(items = items, page = page, hasNextPage = hasNext)
    }

    private suspend fun queryAniListCatalog(query: String?, page: Int): PagedResult<MediaCard> {
        val gql = if (query == null) {
            """{"query":"query(${"$"}page:Int){Page(page:${"$"}page,perPage:24){pageInfo{hasNextPage}media(type:ANIME,sort:POPULARITY_DESC){id title{romaji english}coverImage{large extraLarge}bannerImage averageScore seasonYear}}}","variables":{"page":$page}}"""
        } else {
            val escaped = query.replace("\"", "\\\"")
            """{"query":"query(${"$"}page:Int,${"$"}search:String){Page(page:${"$"}page,perPage:24){pageInfo{hasNextPage}media(type:ANIME,search:${"$"}search){id title{romaji english}coverImage{large extraLarge}bannerImage averageScore seasonYear}}}","variables":{"page":$page,"search":"$escaped"}}"""
        }
        val body = networkClient.postText(ANILIST_URL, gql)
        val root = json.parseToJsonElement(body).jsonObject
        val pageObj = root["data"]?.jsonObject?.get("Page")?.jsonObject
            ?: return PagedResult(emptyList(), page, false)
        val hasNext = pageObj["pageInfo"]?.jsonObject?.get("hasNextPage")?.jsonPrimitive?.contentOrNull?.toBooleanStrictOrNull() ?: false
        val items = (pageObj["media"] as? JsonArray)
            ?.mapNotNull { parseAnimeCard(it as? JsonObject) }
            .orEmpty()
        return PagedResult(items = items, page = page, hasNextPage = hasNext)
    }

    private fun parseAnimeCard(obj: JsonObject?): MediaCard? {
        obj ?: return null
        val cardId = obj.int("anilistId")?.toString()
            ?: obj.str("id")
            ?: obj.int("id")?.toString()
            ?: obj.str("slug")
            ?: return null
        val title = extractTitle(obj) ?: return null
        return MediaCard(
            id = cardId,
            sourceId = SOURCE_ID,
            title = title,
            posterUrl = extractPoster(obj),
            backdropUrl = obj.str("banner") ?: obj.str("bannerImage"),
            type = MediaType.ANIME,
            year = obj.int("seasonYear") ?: obj.int("year"),
            rating = obj.double("averageScore")?.let { if (it > 10.0) it / 10.0 else it }
                ?: obj.double("score")
        )
    }

    private fun extractPoster(obj: JsonObject): String? {
        obj.str("poster")?.let { return it }
        (obj["coverImage"] as? JsonObject)?.let { coverObj ->
            (coverObj.str("extraLarge")
                ?: coverObj.str("large")
                ?: coverObj.str("medium")
                ?: coverObj.str("url"))?.let { return it }
        }
        return obj.str("coverImage") ?: obj.str("cover_image")
    }

    private fun extractTitle(obj: JsonObject): String? {
        obj.str("title")?.let { return it }
        val titleObj = obj["title"] as? JsonObject
        return titleObj?.str("english")
            ?: titleObj?.str("userPreferred")
            ?: titleObj?.str("romaji")
            ?: titleObj?.str("native")
            ?: obj.str("name")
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

    companion object {
        const val SOURCE_ID = "builtin_animex"
        const val SITE_URL = "https://animex.one"
        private const val ANILIST_URL = "https://graphql.anilist.co"
        private val SITE_HEADERS = mapOf(
            "Referer" to "$SITE_URL/",
            "Origin" to SITE_URL
        )
    }
}
