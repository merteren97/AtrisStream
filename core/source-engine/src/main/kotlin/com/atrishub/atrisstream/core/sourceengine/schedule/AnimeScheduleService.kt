package com.atrishub.atrisstream.core.sourceengine.schedule

import com.atrishub.atrisstream.core.database.repository.AtrisRepository
import com.atrishub.atrisstream.core.model.AnimeScheduleItem
import com.atrishub.atrisstream.core.model.AnimeScheduleResponse
import com.atrishub.atrisstream.core.model.AnimeSeason
import com.atrishub.atrisstream.core.model.ExternalIds
import com.atrishub.atrisstream.core.model.WatchlistItem
import com.atrishub.atrisstream.core.network.AtrisNetworkClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import org.jsoup.Jsoup
import org.jsoup.nodes.Element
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
 * Conservative anime matcher that prevents wrong-season, wrong-part, wrong-format,
 * or wrong-year matches when linking watchlist items to airing schedules.
 */
object ConservativeAnimeMatcher {
    private val NON_ALNUM = Regex("[^\\p{L}\\p{Nd}\\s]+")
    private val MULTI_SPACE = Regex("\\s+")
    private val MINOR_STOP_WORDS = setOf("the", "a", "an", "tv")

    private val SEASON_REGEX = Regex("\\b(?:season|s)\\s*(\\d+)\\b", RegexOption.IGNORE_CASE)
    private val ORDINAL_SEASON_REGEX = Regex("\\b(\\d+)(?:st|nd|rd|th)\\s*season\\b", RegexOption.IGNORE_CASE)
    private val PART_REGEX = Regex("\\b(?:part|cour)\\s*(\\d+)\\b", RegexOption.IGNORE_CASE)
    private val ROMAN_REGEX = Regex("(?:^|\\s)(II|III|IV|V|VI)(?:$|\\s|:|-)")
    private val TRAILING_NUM_REGEX = Regex("\\s+([2-9])$")
    private val FINAL_REGEX = Regex("\\b(?:final\\s+season|kanketsu-?hen)\\b", RegexOption.IGNORE_CASE)
    private val SPECIAL_FORMAT_REGEX = Regex(
        "\\b(?:movie|film|gekijouban|ova|ona|special|specials|recap|summary)\\b",
        RegexOption.IGNORE_CASE
    )
    private val NON_SERIES_FORMATS = setOf("MOVIE", "OVA", "SPECIAL", "MUSIC")

    data class TitleSignature(
        val season: Int?,
        val part: Int?,
        val isFinal: Boolean,
        val isSpecialFormat: Boolean
    )

    fun extractSignature(title: String): TitleSignature {
        val seasonRaw = SEASON_REGEX.find(title)?.groupValues?.getOrNull(1)?.toIntOrNull()
            ?: ORDINAL_SEASON_REGEX.find(title)?.groupValues?.getOrNull(1)?.toIntOrNull()
            ?: when (ROMAN_REGEX.find(title)?.groupValues?.getOrNull(1)) {
                "II" -> 2
                "III" -> 3
                "IV" -> 4
                "V" -> 5
                "VI" -> 6
                else -> null
            }
            ?: TRAILING_NUM_REGEX.find(title.trim())?.groupValues?.getOrNull(1)?.toIntOrNull()

        val normalizedSeason = seasonRaw?.takeIf { it > 1 }
        val partRaw = PART_REGEX.find(title)?.groupValues?.getOrNull(1)?.toIntOrNull()
        val normalizedPart = partRaw?.takeIf { it > 1 }
        val isFinal = FINAL_REGEX.containsMatchIn(title)
        val isSpecial = SPECIAL_FORMAT_REGEX.containsMatchIn(title)
        return TitleSignature(
            season = normalizedSeason,
            part = normalizedPart,
            isFinal = isFinal,
            isSpecialFormat = isSpecial
        )
    }

    fun isCompatibleSignature(
        wlSig: TitleSignature,
        candSig: TitleSignature,
        candFormat: String? = null
    ): Boolean {
        val upperFormat = candFormat?.uppercase(Locale.ROOT)
        if (upperFormat != null && upperFormat in NON_SERIES_FORMATS && !wlSig.isSpecialFormat) {
            return false
        }
        if (wlSig.season != candSig.season) return false
        if (wlSig.part != candSig.part) return false
        if (wlSig.isFinal != candSig.isFinal) return false
        if (wlSig.isSpecialFormat != candSig.isSpecialFormat) return false
        return true
    }

    fun strictNormalize(raw: String): String =
        raw.lowercase(Locale.ROOT)
            .replace("×", "x")
            .replace("&", " and ")
            .replace(NON_ALNUM, " ")
            .replace(MULTI_SPACE, " ")
            .trim()

    fun strictSimilarity(a: String, b: String): Double {
        val normA = strictNormalize(a)
        val normB = strictNormalize(b)
        if (normA.isBlank() || normB.isBlank()) return 0.0
        if (normA == normB) return 1.0

        val tokensA = normA.split(" ").filter { it.isNotEmpty() && it !in MINOR_STOP_WORDS }.toSet()
            .ifEmpty { normA.split(" ").filter { it.isNotEmpty() }.toSet() }
        val tokensB = normB.split(" ").filter { it.isNotEmpty() && it !in MINOR_STOP_WORDS }.toSet()
            .ifEmpty { normB.split(" ").filter { it.isNotEmpty() }.toSet() }
        if (tokensA.isEmpty() || tokensB.isEmpty()) return 0.0

        val intersection = tokensA.intersect(tokensB).size.toDouble()
        val union = tokensA.union(tokensB).size.toDouble()
        val jaccard = if (union > 0.0) intersection / union else 0.0
        val overlap = intersection / minOf(tokensA.size, tokensB.size).toDouble()
        return (jaccard * 0.75 + overlap * 0.25).coerceIn(0.0, 0.99)
    }

    fun matchesExternalIds(wlExt: ExternalIds?, wlMediaId: String?, candExt: ExternalIds?): Boolean? {
        if (wlExt?.anilistId != null && candExt?.anilistId != null) {
            return wlExt.anilistId == candExt.anilistId
        }
        if (wlExt?.malId != null && candExt?.malId != null) {
            return wlExt.malId == candExt.malId
        }
        if (wlExt?.livechartId != null && candExt?.livechartId != null) {
            return wlExt.livechartId == candExt.livechartId
        }
        if (candExt?.anilistId != null && wlMediaId == candExt.anilistId.toString()) {
            return true
        }
        return null
    }

    fun scoreCandidate(
        wlTitle: String,
        wlYear: Int?,
        wlExt: ExternalIds?,
        wlMediaId: String?,
        candTitles: List<String>,
        candYear: Int?,
        candExt: ExternalIds?,
        candFormat: String? = null
    ): Double? {
        when (matchesExternalIds(wlExt, wlMediaId, candExt)) {
            true -> return 1.0
            false -> return null
            null -> Unit
        }
        if (wlYear != null && candYear != null && kotlin.math.abs(wlYear - candYear) > 1) {
            return null
        }

        val wlSig = extractSignature(wlTitle)
        var best = 0.0
        for (candTitle in candTitles) {
            if (candTitle.isBlank()) continue
            val candSig = extractSignature(candTitle)
            if (!isCompatibleSignature(wlSig, candSig, candFormat)) continue
            val sim = strictSimilarity(wlTitle, candTitle)
            if (sim > best) best = sim
        }
        if (best < 0.92) return null
        if (wlYear != null && candYear != null && wlYear == candYear) {
            best = (best + 0.02).coerceAtMost(1.0)
        }
        return best
    }

    fun matches(wl: WatchlistItem, item: AnimeScheduleItem): Boolean {
        if (wl.sourceId == "schedule_pending" && wl.mediaId == item.id) return true
        return scoreCandidate(
            wlTitle = wl.title,
            wlYear = wl.year,
            wlExt = wl.externalIds,
            wlMediaId = wl.mediaId,
            candTitles = listOf(item.title) + item.altTitles,
            candYear = item.year,
            candExt = item.externalIds
        ) != null
    }
}

data class WatchlistAiringResolution(
    val nextAiringAt: Long?,
    val nextAiringEpisode: Int?,
    val externalIds: ExternalIds? = null,
    val matchedBy: String? = null,
    val isConfirmedFinished: Boolean = false
)

/**
 * Fetches seasonal anime and weekly airing schedules using LiveChart.me (Jsoup HTML/RSS)
 * with automatic AniList GraphQL fallback and Room cache persistence.
 */
class AnimeScheduleService(
    private val networkClient: AtrisNetworkClient,
    private val repository: AtrisRepository? = null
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
            val cached = repository?.getScheduleCache(cacheKey)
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
                repository?.saveScheduleCache(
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
            val cached = repository?.getScheduleCache(cacheKey)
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
            val enrichedItems = enrichWeeklyItems(liveChartItems)
            AnimeScheduleResponse(
                items = enrichedItems,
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
                repository?.saveScheduleCache(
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
        return withContext(Dispatchers.Default) { parseLiveChartSeasonalHtml(html, season, year) }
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
            val synopsis = extractLiveChartSynopsis(article)
            val rating = article.selectFirst("div.anime-avg-user-rating")?.text()?.trim()?.toDoubleOrNull()
            val totalEpisodes = article.selectFirst(".anime-episodes")?.text()?.let { text ->
                Regex("(\\d+)\\s*eps?(?:odes?)?", RegexOption.IGNORE_CASE)
                    .find(text)?.groupValues?.getOrNull(1)?.toIntOrNull()
            }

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
                totalEpisodes = totalEpisodes,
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
        return withContext(Dispatchers.Default) { parseLiveChartWeeklyHtml(html) }
    }

    internal fun parseLiveChartWeeklyHtml(html: String): List<AnimeScheduleItem> {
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
                    ?: card.attr("data-anime-id").takeIf { it.isNotBlank() }
                val altTitles = listOfNotNull(
                    card.attr("data-romaji").takeIf { it.isNotBlank() },
                    card.attr("data-english").takeIf { it.isNotBlank() },
                    card.attr("data-native").takeIf { it.isNotBlank() }
                ).filter { !it.equals(title, ignoreCase = true) }.distinct()
                val tsAttr = card.attr("data-timestamp").toLongOrNull()
                    ?: card.selectFirst("[data-timestamp]")?.attr("data-timestamp")?.toLongOrNull()
                val nextAiringAt = tsAttr?.let { if (it < 10_000_000_000L) it * 1000L else it }
                val epNum = Regex("EP\\s*(\\d+)", RegexOption.IGNORE_CASE)
                    .find(card.text())?.groupValues?.getOrNull(1)?.toIntOrNull()
                val img = card.selectFirst("img")
                val poster = img?.attr("data-src")?.takeIf { it.isNotBlank() }
                    ?: img?.attr("src")?.takeIf { it.isNotBlank() && !it.startsWith("data:") }
                val synopsis = extractLiveChartSynopsis(card)
                val genres = card.select("ol.anime-tags li a, ul.anime-tags li a")
                    .mapNotNull { it.text().trim().takeIf { t -> t.isNotEmpty() } }
                val studios = card.select("ul.anime-studios li a")
                    .mapNotNull { it.text().trim().takeIf { t -> t.isNotEmpty() } }
                val rating = card.selectFirst("div.anime-avg-user-rating")?.text()?.trim()?.toDoubleOrNull()
                val anilistId = card.selectFirst("a.anilist-icon[href*='anilist.co/anime/']")
                    ?.attr("href")?.let { Regex("/anime/(\\d+)").find(it)?.groupValues?.getOrNull(1)?.toLongOrNull() }
                val malId = card.selectFirst("a.mal-icon[href*='myanimelist.net/anime/']")
                    ?.attr("href")?.let { Regex("/anime/(\\d+)").find(it)?.groupValues?.getOrNull(1)?.toLongOrNull() }
                val livechartId = lcId?.toLongOrNull()
                val externalIds = if (anilistId != null || malId != null || livechartId != null) {
                    ExternalIds(anilistId = anilistId, malId = malId, livechartId = livechartId)
                } else {
                    null
                }

                items += AnimeScheduleItem(
                    id = "lc_${lcId ?: title.hashCode()}",
                    title = title,
                    altTitles = altTitles,
                    posterUrl = poster,
                    synopsis = synopsis,
                    genres = genres,
                    studios = studios,
                    rating = rating,
                    nextEpisode = epNum,
                    nextAiringAt = nextAiringAt,
                    dayOfWeek = nextAiringAt?.let(::epochMsToIsoDayOfWeek),
                    status = "RELEASING",
                    externalIds = externalIds
                )
            }
        }
        return items.distinctBy { it.id }
    }

    private suspend fun enrichWeeklyItems(items: List<AnimeScheduleItem>): List<AnimeScheduleItem> {
        val needsEnrichment = items.any { item ->
            item.synopsis.isNullOrBlank() ||
                (item.genres.isEmpty() && item.studios.isEmpty()) ||
                item.externalIds?.anilistId == null
        }
        if (!needsEnrichment) return items

        val (season, year) = currentSeasonAndYear()
        val seasonalPool = runCatching {
            getSeasonalAnime(season, year, forceRefresh = false).items
        }.getOrDefault(emptyList())

        val anilistWeeklyPool = runCatching {
            fetchAniListWeekly()
        }.getOrDefault(emptyList())

        val metadataPool = seasonalPool + anilistWeeklyPool
        if (metadataPool.isEmpty()) return items

        return items.map { item ->
            val match = findMetadataMatch(item, metadataPool) ?: return@map item
            mergeScheduleMetadata(primary = item, metadata = match)
        }
    }

    internal fun findMetadataMatch(
        item: AnimeScheduleItem,
        pool: List<AnimeScheduleItem>
    ): AnimeScheduleItem? {
        val itemExt = item.externalIds
        if (itemExt?.livechartId != null) {
            pool.firstOrNull { it.externalIds?.livechartId == itemExt.livechartId }?.let { return it }
        }
        if (itemExt?.anilistId != null) {
            pool.firstOrNull { it.externalIds?.anilistId == itemExt.anilistId }?.let { return it }
        }
        if (itemExt?.malId != null) {
            pool.firstOrNull { it.externalIds?.malId == itemExt.malId }?.let { return it }
        }
        val scored = pool.mapNotNull { cand ->
            val score = ConservativeAnimeMatcher.scoreCandidate(
                wlTitle = item.title,
                wlYear = item.year,
                wlExt = itemExt,
                wlMediaId = null,
                candTitles = listOf(cand.title) + cand.altTitles,
                candYear = cand.year,
                candExt = cand.externalIds
            ) ?: return@mapNotNull null
            cand to score
        }.sortedByDescending { it.second }

        return scored.firstOrNull()?.first
    }

    internal fun mergeScheduleMetadata(
        primary: AnimeScheduleItem,
        metadata: AnimeScheduleItem
    ): AnimeScheduleItem {
        val mergedAltTitles = (primary.altTitles + metadata.altTitles + metadata.title)
            .map { it.trim() }
            .filter { it.isNotBlank() && !it.equals(primary.title, ignoreCase = true) }
            .distinct()
        val pExt = primary.externalIds
        val mExt = metadata.externalIds
        val mergedExternalIds = if (pExt != null || mExt != null) {
            ExternalIds(
                anilistId = pExt?.anilistId ?: mExt?.anilistId,
                malId = pExt?.malId ?: mExt?.malId,
                tmdbId = pExt?.tmdbId ?: mExt?.tmdbId,
                imdbId = pExt?.imdbId ?: mExt?.imdbId,
                livechartId = pExt?.livechartId ?: mExt?.livechartId
            )
        } else {
            null
        }
        return primary.copy(
            altTitles = mergedAltTitles,
            posterUrl = primary.posterUrl ?: metadata.posterUrl,
            synopsis = primary.synopsis?.takeIf { it.isNotBlank() } ?: metadata.synopsis,
            genres = primary.genres.ifEmpty { metadata.genres },
            studios = primary.studios.ifEmpty { metadata.studios },
            rating = primary.rating ?: metadata.rating,
            totalEpisodes = primary.totalEpisodes ?: metadata.totalEpisodes,
            season = primary.season ?: metadata.season,
            year = primary.year ?: metadata.year,
            externalIds = mergedExternalIds
        )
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
                synopsis = cleanSynopsis(obj.str("description")),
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
            {"query":"query(${"$"}start:Int,${"$"}end:Int){Page(page:1,perPage:50){airingSchedules(airingAt_greater:${"$"}start,airingAt_lesser:${"$"}end,sort:TIME){episode airingAt media{id idMal isAdult title{romaji english native}synonyms coverImage{extraLarge large}description(asHtml:false)genres averageScore episodes status season seasonYear studios(isMain:true){nodes{name}}}}}}","variables":{"start":$startSec,"end":$endSec}}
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
                synopsis = cleanSynopsis(media.str("description")),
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

    /**
     * Resolves next airing episode & timestamp for a watchlist anime, checking the provided
     * schedule items first and falling back to a conservative AniList lookup for non-seasonal
     * or long-running anime.
     */
    suspend fun resolveWatchlistNextAiring(
        item: WatchlistItem,
        scheduleItems: List<AnimeScheduleItem> = emptyList()
    ): WatchlistAiringResolution? {
        val scheduleMatches = scheduleItems.mapNotNull { cand ->
            val score = ConservativeAnimeMatcher.scoreCandidate(
                wlTitle = item.title,
                wlYear = item.year,
                wlExt = item.externalIds,
                wlMediaId = item.mediaId,
                candTitles = listOf(cand.title) + cand.altTitles,
                candYear = cand.year,
                candExt = cand.externalIds
            ) ?: return@mapNotNull null
            cand to score
        }.sortedByDescending { it.second }

        if (scheduleMatches.size == 1 || (scheduleMatches.size > 1 && scheduleMatches[0].second > scheduleMatches[1].second + 0.03)) {
            val best = scheduleMatches.first().first
            if (best.nextAiringAt != null) {
                return WatchlistAiringResolution(
                    nextAiringAt = best.nextAiringAt,
                    nextAiringEpisode = best.nextEpisode,
                    externalIds = best.externalIds,
                    matchedBy = "schedule",
                    isConfirmedFinished = best.status in FINISHED_STATUSES
                )
            }
        }

        val anilistId = item.externalIds?.anilistId
        val malId = item.externalIds?.malId
        return runCatching {
            when {
                anilistId != null -> fetchAniListMediaById(anilistId = anilistId, malId = null)
                malId != null -> fetchAniListMediaById(anilistId = null, malId = malId)
                else -> searchAniListForWatchlist(item)
            }
        }.getOrNull()
    }

    internal suspend fun fetchAniListMediaById(
        anilistId: Long?,
        malId: Long?
    ): WatchlistAiringResolution? {
        val query = if (anilistId != null) {
            "query(${"$"}id:Int){Media(id:${"$"}id,type:ANIME){id idMal status nextAiringEpisode{episode airingAt}}}"
        } else {
            "query(${"$"}idMal:Int){Media(idMal:${"$"}idMal,type:ANIME){id idMal status nextAiringEpisode{episode airingAt}}}"
        }
        val payload = buildJsonObject {
            put("query", query)
            put("variables", buildJsonObject {
                if (anilistId != null) put("id", anilistId)
                if (malId != null) put("idMal", malId)
            })
        }.toString()
        val body = networkClient.postText(ANILIST_URL, payload)
        return parseAniListSingleMediaAiringJson(body)
    }

    internal fun parseAniListSingleMediaAiringJson(body: String): WatchlistAiringResolution? {
        val root = json.parseToJsonElement(body).jsonObject
        val media = root["data"]?.jsonObject?.get("Media") as? JsonObject ?: return null
        val id = media.long("id") ?: return null
        val idMal = media.long("idMal")
        val status = media.str("status")
        val nextObj = media["nextAiringEpisode"] as? JsonObject
        return WatchlistAiringResolution(
            nextAiringAt = nextObj?.long("airingAt")?.let { it * 1000L },
            nextAiringEpisode = nextObj?.int("episode"),
            externalIds = ExternalIds(anilistId = id, malId = idMal),
            matchedBy = "external_id",
            isConfirmedFinished = status in FINISHED_STATUSES
        )
    }

    internal suspend fun searchAniListForWatchlist(item: WatchlistItem): WatchlistAiringResolution? {
        val query = """
            query(${"$"}search:String){Page(page:1,perPage:10){media(search:${"$"}search,type:ANIME,sort:SEARCH_MATCH){id idMal isAdult format status seasonYear title{romaji english native}synonyms nextAiringEpisode{episode airingAt}}}}
        """.trimIndent()
        val payload = buildJsonObject {
            put("query", query)
            put("variables", buildJsonObject {
                put("search", item.title)
            })
        }.toString()
        val body = networkClient.postText(ANILIST_URL, payload)
        return parseAniListWatchlistSearchJson(item, body)
    }

    internal fun parseAniListWatchlistSearchJson(
        item: WatchlistItem,
        body: String
    ): WatchlistAiringResolution? {
        val root = json.parseToJsonElement(body).jsonObject
        val mediaArr = root["data"]?.jsonObject
            ?.get("Page")?.jsonObject
            ?.get("media") as? JsonArray ?: return null

        val candidates = mediaArr.mapNotNull { el ->
            val media = el as? JsonObject ?: return@mapNotNull null
            if (media["isAdult"]?.jsonPrimitive?.contentOrNull == "true") return@mapNotNull null
            val anilistId = media.long("id") ?: return@mapNotNull null
            val titleObj = media["title"] as? JsonObject
            val titles = (listOfNotNull(
                titleObj?.str("english"),
                titleObj?.str("romaji"),
                titleObj?.str("native")
            ) + (media["synonyms"] as? JsonArray)?.mapNotNull { it.jsonPrimitive.contentOrNull }.orEmpty())
                .filter { it.isNotBlank() }
                .distinct()
            if (titles.isEmpty()) return@mapNotNull null

            val candExt = ExternalIds(anilistId = anilistId, malId = media.long("idMal"))
            val score = ConservativeAnimeMatcher.scoreCandidate(
                wlTitle = item.title,
                wlYear = item.year,
                wlExt = item.externalIds,
                wlMediaId = item.mediaId,
                candTitles = titles,
                candYear = media.int("seasonYear"),
                candExt = candExt,
                candFormat = media.str("format")
            ) ?: return@mapNotNull null

            val nextObj = media["nextAiringEpisode"] as? JsonObject
            val resolution = WatchlistAiringResolution(
                nextAiringAt = nextObj?.long("airingAt")?.let { it * 1000L },
                nextAiringEpisode = nextObj?.int("episode"),
                externalIds = candExt,
                matchedBy = "conservative_title",
                isConfirmedFinished = media.str("status") in FINISHED_STATUSES
            )
            resolution to score
        }.sortedByDescending { it.second }

        if (candidates.isEmpty()) return null
        if (candidates.size > 1 && candidates[0].second - candidates[1].second < 0.03) {
            // Ambiguous match across multiple distinct anime entries -> do not guess.
            return null
        }
        return candidates.first().first
    }

    private fun extractLiveChartSynopsis(element: Element): String? {
        val synopsisEl = element.selectFirst("div.anime-synopsis") ?: return null
        val paragraphs = synopsisEl.select("p").mapNotNull { p ->
            cleanSynopsis(p.text())
        }
        if (paragraphs.isNotEmpty()) return paragraphs.joinToString("\n\n")
        return cleanSynopsis(synopsisEl.text())
    }

    internal fun cleanSynopsis(raw: String?): String? {
        if (raw.isNullOrBlank()) return null
        val cleaned = raw.replace(Regex("<[^>]+>"), " ")
            .replace(Regex("[ \\t\\x0B\\f\\r]+"), " ")
            .replace(Regex("\\n{3,}"), "\n\n")
            .trim()
        return cleaned.takeIf { it.isNotEmpty() }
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
        private val FINISHED_STATUSES = setOf("FINISHED", "CANCELLED")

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
