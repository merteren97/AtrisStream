package com.atrishub.atrisstream.core.sourceengine.schedule

import com.atrishub.atrisstream.core.database.repository.AtrisRepository
import com.atrishub.atrisstream.core.model.AnimeScheduleItem
import com.atrishub.atrisstream.core.model.AnimeScheduleResponse
import com.atrishub.atrisstream.core.model.AnimeSeason
import com.atrishub.atrisstream.core.model.ExternalIds
import com.atrishub.atrisstream.core.network.AtrisNetworkClient
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import org.jsoup.Jsoup
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone

/**
 * Pure title normalization and similarity matcher used for cross-source matching
 * and anime schedule linking.
 */
object TitleMatcher {
    private val NON_ALNUM = Regex("[^\\p{L}\\p{Nd}\\s]+")
    private val MULTI_SPACE = Regex("\\s+")
    private val STOP_WORDS = setOf("the", "a", "an", "tv", "ova", "ona", "special", "season")

    fun normalize(raw: String): String {
        val lowered = raw.lowercase(Locale.ROOT)
            .replace("×", "x")
            .replace("&", " and ")
            .replace(NON_ALNUM, " ")
            .replace(MULTI_SPACE, " ")
            .trim()
        return lowered
    }

    fun tokenize(raw: String): Set<String> {
        val norm = normalize(raw)
        if (norm.isBlank()) return emptySet()
        return norm.split(" ")
            .map { it.trim() }
            .filter { it.isNotEmpty() && it !in STOP_WORDS }
            .toSet()
            .ifEmpty { norm.split(" ").filter { it.isNotEmpty() }.toSet() }
    }

    /**
     * Returns similarity in `[0.0, 1.0]` comparing two titles.
     */
    fun similarity(a: String, b: String): Double {
        val normA = normalize(a)
        val normB = normalize(b)
        if (normA.isBlank() || normB.isBlank()) return 0.0
        if (normA == normB) return 1.0
        if (normA.contains(normB) || normB.contains(normA)) {
            val ratio = minOf(normA.length, normB.length).toDouble() / maxOf(normA.length, normB.length).toDouble()
            return (0.78 + 0.18 * ratio).coerceAtMost(0.96)
        }
        val tokensA = tokenize(normA)
        val tokensB = tokenize(normB)
        if (tokensA.isEmpty() || tokensB.isEmpty()) return 0.0
        val intersection = tokensA.intersect(tokensB).size.toDouble()
        val union = tokensA.union(tokensB).size.toDouble()
        val jaccard = if (union > 0.0) intersection / union else 0.0
        val overlap = intersection / minOf(tokensA.size, tokensB.size).toDouble()
        return (jaccard * 0.65 + overlap * 0.35).coerceIn(0.0, 0.95)
    }

    /**
     * Computes the best match score between a candidate title/year and a set of reference titles/year.
     */
    fun bestMatchScore(
        referenceTitles: List<String>,
        referenceYear: Int?,
        candidateTitle: String,
        candidateYear: Int?
    ): Pair<Double, Boolean> {
        var best = 0.0
        for (ref in referenceTitles) {
            if (ref.isBlank()) continue
            val s = similarity(ref, candidateTitle)
            if (s > best) best = s
        }
        if (referenceYear != null && candidateYear != null) {
            val diff = kotlin.math.abs(referenceYear - candidateYear)
            if (diff == 0 && best >= 0.70) {
                best = (best + 0.05).coerceAtMost(1.0)
            } else if (diff >= 2) {
                best = (best - 0.12).coerceAtLeast(0.0)
            }
        }
        val isExact = best >= 0.90
        return best to isExact
    }
}

/**
 * Fetches seasonal anime and weekly airing schedules using LiveChart.me (Jsoup HTML/RSS)
 * with automatic AniList GraphQL fallback and Room cache persistence.
 */
class AnimeScheduleService(
    private val networkClient: AtrisNetworkClient,
    private val repository: AtrisRepository
) {
    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
    }

    suspend fun getSeasonalAnime(
        season: AnimeSeason,
        year: Int,
        forceRefresh: Boolean = false
    ): AnimeScheduleResponse {
        val cacheKey = "seasonal_${season.name.lowercase()}_$year"
        val nowMs = System.currentTimeMillis()
        if (!forceRefresh) {
            val cached = repository.getScheduleCache(cacheKey)
            if (cached != null && cached.expiresAt > nowMs) {
                val decoded = runCatching {
                    json.decodeFromString<AnimeScheduleResponse>(cached.payloadJson)
                }.getOrNull()
                if (decoded != null && decoded.items.isNotEmpty()) {
                    return decoded.copy(fromCache = true)
                }
            }
        }

        val liveChartItems = runCatching {
            fetchLiveChartSeasonal(season, year)
        }.getOrDefault(emptyList())

        val response = if (liveChartItems.isNotEmpty()) {
            AnimeScheduleResponse(
                items = liveChartItems,
                provider = "livechart",
                season = season,
                year = year,
                fetchedAt = nowMs,
                fromCache = false
            )
        } else {
            val anilistItems = fetchAniListSeasonal(season, year)
            AnimeScheduleResponse(
                items = anilistItems,
                provider = "anilist",
                season = season,
                year = year,
                fetchedAt = nowMs,
                fromCache = false
            )
        }

        if (response.items.isNotEmpty()) {
            runCatching {
                repository.saveScheduleCache(
                    cacheKey = cacheKey,
                    payloadJson = json.encodeToString(response),
                    provider = response.provider,
                    fetchedAt = nowMs,
                    expiresAt = nowMs + SEASONAL_CACHE_TTL_MS
                )
            }
        }
        return response
    }

    suspend fun getWeeklySchedule(forceRefresh: Boolean = false): AnimeScheduleResponse {
        val cacheKey = "weekly_schedule"
        val nowMs = System.currentTimeMillis()
        if (!forceRefresh) {
            val cached = repository.getScheduleCache(cacheKey)
            if (cached != null && cached.expiresAt > nowMs) {
                val decoded = runCatching {
                    json.decodeFromString<AnimeScheduleResponse>(cached.payloadJson)
                }.getOrNull()
                if (decoded != null && decoded.items.isNotEmpty()) {
                    return decoded.copy(fromCache = true)
                }
            }
        }

        val liveChartItems = runCatching {
            fetchLiveChartWeekly()
        }.getOrDefault(emptyList())

        val response = if (liveChartItems.isNotEmpty()) {
            AnimeScheduleResponse(
                items = liveChartItems,
                provider = "livechart",
                fetchedAt = nowMs,
                fromCache = false
            )
        } else {
            val anilistItems = fetchAniListWeekly()
            AnimeScheduleResponse(
                items = anilistItems,
                provider = "anilist",
                fetchedAt = nowMs,
                fromCache = false
            )
        }

        if (response.items.isNotEmpty()) {
            runCatching {
                repository.saveScheduleCache(
                    cacheKey = cacheKey,
                    payloadJson = json.encodeToString(response),
                    provider = response.provider,
                    fetchedAt = nowMs,
                    expiresAt = nowMs + WEEKLY_CACHE_TTL_MS
                )
            }
        }
        return response
    }

    internal suspend fun fetchLiveChartSeasonal(season: AnimeSeason, year: Int): List<AnimeScheduleItem> {
        val slug = "${season.name.lowercase(Locale.ROOT)}-$year"
        val html = networkClient.getText("$LIVECHART_URL/$slug/tv", LIVECHART_HEADERS)
        return parseLiveChartSeasonalHtml(html, season, year)
    }

    internal fun parseLiveChartSeasonalHtml(
        html: String,
        season: AnimeSeason,
        year: Int
    ): List<AnimeScheduleItem> {
        val doc = Jsoup.parse(html, LIVECHART_URL)
        val cards = doc.select("article.anime")
        if (cards.isEmpty()) return emptyList()

        return cards.mapIndexedNotNull { idx, article ->
            val animeId = article.attr("data-anime-id").takeIf { it.isNotBlank() }
                ?: "lc_${season.name.lowercase()}_${year}_$idx"
            val title = article.selectFirst("h3.main-title a, h3.main-title")?.text()?.trim()
                ?.takeIf { it.isNotBlank() } ?: return@mapIndexedNotNull null
            val altTitles = listOfNotNull(
                article.attr("data-romaji").takeIf { it.isNotBlank() },
                article.attr("data-english").takeIf { it.isNotBlank() },
                article.attr("data-native").takeIf { it.isNotBlank() }
            ).filter { !it.equals(title, ignoreCase = true) }.distinct()

            val img = article.selectFirst("div.poster-container img")
            val poster = img?.attr("data-src")?.takeIf { it.isNotBlank() }
                ?: img?.attr("src")?.takeIf { it.isNotBlank() && !it.startsWith("data:") }
            val genres = article.select("ol.anime-tags li a, ul.anime-tags li a")
                .mapNotNull { it.text().trim().takeIf { t -> t.isNotEmpty() } }
            val studios = article.select("ul.anime-studios li a")
                .mapNotNull { it.text().trim().takeIf { t -> t.isNotEmpty() } }
            val synopsis = article.selectFirst("div.anime-synopsis p")?.text()?.trim()
            val rating = article.selectFirst("div.anime-avg-user-rating")?.text()?.trim()?.toDoubleOrNull()

            val countdownEl = article.selectFirst("time[data-timestamp], .release-schedule-info time")
            val airingEpochSec = countdownEl?.attr("data-timestamp")?.toLongOrNull()
                ?: article.selectFirst("[data-countdown-bar-timestamp]")?.attr("data-countdown-bar-timestamp")?.toLongOrNull()
            val nextAiringAt = airingEpochSec?.let { if (it < 10_000_000_000L) it * 1000L else it }
            val epLabelText = article.selectFirst(".episode-countdown, .release-schedule-info")?.text().orEmpty()
            val nextEp = Regex("EP\\s*(\\d+)", RegexOption.IGNORE_CASE)
                .find(epLabelText)?.groupValues?.getOrNull(1)?.toIntOrNull()

            val anilistId = article.selectFirst("a.anilist-icon[href*='anilist.co/anime/']")
                ?.attr("href")?.let { Regex("/anime/(\\d+)").find(it)?.groupValues?.getOrNull(1)?.toLongOrNull() }
            val malId = article.selectFirst("a.mal-icon[href*='myanimelist.net/anime/']")
                ?.attr("href")?.let { Regex("/anime/(\\d+)").find(it)?.groupValues?.getOrNull(1)?.toLongOrNull() }

            AnimeScheduleItem(
                id = "lc_$animeId",
                title = title,
                altTitles = altTitles,
                posterUrl = poster,
                synopsis = synopsis,
                genres = genres,
                studios = studios,
                rating = rating,
                nextEpisode = nextEp,
                nextAiringAt = nextAiringAt,
                dayOfWeek = nextAiringAt?.let(::epochMsToIsoDayOfWeek),
                season = season,
                year = year,
                status = "RELEASING",
                externalIds = ExternalIds(
                    anilistId = anilistId,
                    malId = malId,
                    livechartId = animeId.toLongOrNull()
                )
            )
        }
    }

    internal suspend fun fetchLiveChartWeekly(): List<AnimeScheduleItem> {
        val html = networkClient.getText("$LIVECHART_URL/schedule", LIVECHART_HEADERS)
        val doc = Jsoup.parse(html, LIVECHART_URL)
        val items = mutableListOf<AnimeScheduleItem>()
        val dayColumns = doc.select(".lc-timetable-day, section[data-day]")
        for (col in dayColumns) {
            val cards = col.select(".lc-timetable-anime-block, article.anime")
            for (card in cards) {
                val title = card.selectFirst(".lc-tt-anime-title, h3.main-title a, a[href*='/anime/']")
                    ?.text()?.trim()?.takeIf { it.isNotBlank() } ?: continue
                val href = card.selectFirst("a[href*='/anime/']")?.attr("href").orEmpty()
                val lcId = Regex("/anime/(\\d+)").find(href)?.groupValues?.getOrNull(1)
                val tsAttr = card.attr("data-timestamp").toLongOrNull()
                    ?: card.selectFirst("[data-timestamp]")?.attr("data-timestamp")?.toLongOrNull()
                val nextAiringAt = tsAttr?.let { if (it < 10_000_000_000L) it * 1000L else it }
                val epNum = Regex("EP\\s*(\\d+)", RegexOption.IGNORE_CASE)
                    .find(card.text())?.groupValues?.getOrNull(1)?.toIntOrNull()
                val img = card.selectFirst("img")
                val poster = img?.attr("data-src")?.takeIf { it.isNotBlank() }
                    ?: img?.attr("src")?.takeIf { it.isNotBlank() && !it.startsWith("data:") }

                items += AnimeScheduleItem(
                    id = "lc_${lcId ?: title.hashCode()}",
                    title = title,
                    posterUrl = poster,
                    nextEpisode = epNum,
                    nextAiringAt = nextAiringAt,
                    dayOfWeek = nextAiringAt?.let(::epochMsToIsoDayOfWeek),
                    status = "RELEASING",
                    externalIds = lcId?.toLongOrNull()?.let { ExternalIds(livechartId = it) }
                )
            }
        }
        return items.distinctBy { it.id }
    }

    internal suspend fun fetchAniListSeasonal(season: AnimeSeason, year: Int): List<AnimeScheduleItem> {
        val gql = """
            {"query":"query(${"$"}season:MediaSeason,${"$"}year:Int){Page(page:1,perPage:50){media(type:ANIME,season:${"$"}season,seasonYear:${"$"}year,sort:POPULARITY_DESC){id idMal title{romaji english native}synonyms coverImage{extraLarge large}description(asHtml:false)genres averageScore episodes status season seasonYear studios(isMain:true){nodes{name}}nextAiringEpisode{episode airingAt}}}}","variables":{"season":"${season.name}","year":$year}}
        """.trimIndent()
        val body = networkClient.postText(ANILIST_URL, gql)
        return parseAniListSeasonalJson(body, season, year)
    }

    internal fun parseAniListSeasonalJson(
        body: String,
        season: AnimeSeason,
        year: Int
    ): List<AnimeScheduleItem> {
        val root = json.parseToJsonElement(body).jsonObject
        val mediaArr = root["data"]?.jsonObject
            ?.get("Page")?.jsonObject
            ?.get("media") as? JsonArray ?: return emptyList()

        return mediaArr.mapNotNull { el ->
            val obj = el as? JsonObject ?: return@mapNotNull null
            val anilistId = obj.long("id") ?: return@mapNotNull null
            val titleObj = obj["title"] as? JsonObject
            val title = titleObj?.str("english") ?: titleObj?.str("romaji") ?: titleObj?.str("native")
                ?: return@mapNotNull null
            val synonyms = (obj["synonyms"] as? JsonArray)
                ?.mapNotNull { it.jsonPrimitive.contentOrNull }
                .orEmpty()
            val altTitles = (listOfNotNull(
                titleObj?.str("english"),
                titleObj?.str("romaji"),
                titleObj?.str("native")
            ) + synonyms).filter { it.isNotBlank() && !it.equals(title, ignoreCase = true) }.distinct()

            val cover = obj["coverImage"] as? JsonObject
            val poster = cover?.str("extraLarge") ?: cover?.str("large")
            val genres = (obj["genres"] as? JsonArray)?.mapNotNull { it.jsonPrimitive.contentOrNull }.orEmpty()
            val studios = (obj["studios"]?.jsonObject?.get("nodes") as? JsonArray)
                ?.mapNotNull { (it as? JsonObject)?.str("name") }
                .orEmpty()
            val nextObj = obj["nextAiringEpisode"] as? JsonObject
            val nextEp = nextObj?.int("episode")
            val nextAiringAt = nextObj?.long("airingAt")?.let { it * 1000L }
            val rating = obj.double("averageScore")?.let { it / 10.0 }

            AnimeScheduleItem(
                id = "al_$anilistId",
                title = title,
                altTitles = altTitles,
                posterUrl = poster,
                synopsis = obj.str("description")?.replace(Regex("<[^>]+>"), "")?.trim(),
                genres = genres,
                studios = studios,
                rating = rating,
                totalEpisodes = obj.int("episodes"),
                nextEpisode = nextEp,
                nextAiringAt = nextAiringAt,
                dayOfWeek = nextAiringAt?.let(::epochMsToIsoDayOfWeek),
                season = season,
                year = year,
                status = obj.str("status"),
                externalIds = ExternalIds(
                    anilistId = anilistId,
                    malId = obj.long("idMal")
                )
            )
        }
    }

    internal suspend fun fetchAniListWeekly(): List<AnimeScheduleItem> {
        val nowSec = System.currentTimeMillis() / 1000L
        val startSec = nowSec - 12 * 3600L
        val endSec = nowSec + 7 * 86_400L
        val gql = """
            {"query":"query(${"$"}start:Int,${"$"}end:Int){Page(page:1,perPage:50){airingSchedules(airingAt_greater:${"$"}start,airingAt_lesser:${"$"}end,sort:TIME){episode airingAt media{id idMal isAdult title{romaji english native}synonyms coverImage{extraLarge large}genres averageScore episodes status season seasonYear studios(isMain:true){nodes{name}}}}}}","variables":{"start":$startSec,"end":$endSec}}
        """.trimIndent()
        val body = networkClient.postText(ANILIST_URL, gql)
        return parseAniListWeeklyJson(body)
    }

    internal fun parseAniListWeeklyJson(body: String): List<AnimeScheduleItem> {
        val root = json.parseToJsonElement(body).jsonObject
        val arr = root["data"]?.jsonObject
            ?.get("Page")?.jsonObject
            ?.get("airingSchedules") as? JsonArray ?: return emptyList()

        val seen = linkedSetOf<Long>()
        return arr.mapNotNull { el ->
            val sched = el as? JsonObject ?: return@mapNotNull null
            val media = sched["media"] as? JsonObject ?: return@mapNotNull null
            if (media["isAdult"]?.jsonPrimitive?.contentOrNull == "true") return@mapNotNull null
            val anilistId = media.long("id") ?: return@mapNotNull null
            if (!seen.add(anilistId)) return@mapNotNull null

            val titleObj = media["title"] as? JsonObject
            val title = titleObj?.str("english") ?: titleObj?.str("romaji") ?: titleObj?.str("native")
                ?: return@mapNotNull null
            val synonyms = (media["synonyms"] as? JsonArray)
                ?.mapNotNull { it.jsonPrimitive.contentOrNull }
                .orEmpty()
            val altTitles = (listOfNotNull(
                titleObj?.str("english"),
                titleObj?.str("romaji"),
                titleObj?.str("native")
            ) + synonyms).filter { it.isNotBlank() && !it.equals(title, ignoreCase = true) }.distinct()

            val cover = media["coverImage"] as? JsonObject
            val poster = cover?.str("extraLarge") ?: cover?.str("large")
            val airingAtMs = sched.long("airingAt")?.let { it * 1000L }
            val genres = (media["genres"] as? JsonArray)?.mapNotNull { it.jsonPrimitive.contentOrNull }.orEmpty()
            val studios = (media["studios"]?.jsonObject?.get("nodes") as? JsonArray)
                ?.mapNotNull { (it as? JsonObject)?.str("name") }
                .orEmpty()

            AnimeScheduleItem(
                id = "al_$anilistId",
                title = title,
                altTitles = altTitles,
                posterUrl = poster,
                genres = genres,
                studios = studios,
                rating = media.double("averageScore")?.let { it / 10.0 },
                totalEpisodes = media.int("episodes"),
                nextEpisode = sched.int("episode"),
                nextAiringAt = airingAtMs,
                dayOfWeek = airingAtMs?.let(::epochMsToIsoDayOfWeek),
                season = media.str("season")?.let { runCatching { AnimeSeason.valueOf(it) }.getOrNull() },
                year = media.int("seasonYear"),
                status = media.str("status"),
                externalIds = ExternalIds(
                    anilistId = anilistId,
                    malId = media.long("idMal")
                )
            )
        }
    }

    private fun JsonObject.str(key: String): String? =
        (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.takeIf { it.isNotBlank() }

    private fun JsonObject.int(key: String): Int? = (this[key] as? JsonPrimitive)?.intOrNull
    private fun JsonObject.long(key: String): Long? = (this[key] as? JsonPrimitive)?.longOrNull
    private fun JsonObject.double(key: String): Double? = (this[key] as? JsonPrimitive)?.doubleOrNull

    companion object {
        private const val LIVECHART_URL = "https://www.livechart.me"
        private const val ANILIST_URL = "https://graphql.anilist.co"
        private const val SEASONAL_CACHE_TTL_MS = 2 * 60 * 60 * 1000L
        private const val WEEKLY_CACHE_TTL_MS = 30 * 60 * 1000L

        private val LIVECHART_HEADERS = mapOf(
            "Referer" to "$LIVECHART_URL/",
            "Accept-Language" to "en-US,en;q=0.9"
        )

        fun currentSeasonAndYear(nowMs: Long = System.currentTimeMillis()): Pair<AnimeSeason, Int> {
            val cal = Calendar.getInstance()
            cal.timeInMillis = nowMs
            val month = cal.get(Calendar.MONTH) + 1 // 1..12
            val year = cal.get(Calendar.YEAR)
            val season = when (month) {
                in 1..3 -> AnimeSeason.WINTER
                in 4..6 -> AnimeSeason.SPRING
                in 7..9 -> AnimeSeason.SUMMER
                else -> AnimeSeason.FALL
            }
            return season to year
        }

        fun epochMsToIsoDayOfWeek(epochMs: Long): Int {
            val cal = Calendar.getInstance(TimeZone.getDefault())
            cal.timeInMillis = epochMs
            return when (cal.get(Calendar.DAY_OF_WEEK)) {
                Calendar.MONDAY -> 1
                Calendar.TUESDAY -> 2
                Calendar.WEDNESDAY -> 3
                Calendar.THURSDAY -> 4
                Calendar.FRIDAY -> 5
                Calendar.SATURDAY -> 6
                else -> 7
            }
        }
    }
}
