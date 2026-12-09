use crate::http::{HttpClient, DEFAULT_USER_AGENT};
use crate::provider::SourceError;
use atris_core::{AnimeScheduleItem, AnimeScheduleResponse, AnimeSeason, ExternalIds};
use regex::Regex;
use scraper::{Html, Selector};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

const LIVECHART_BASE: &str = "https://www.livechart.me";
const ANILIST_GRAPHQL_URL: &str = "https://graphql.anilist.co";

pub struct AnimeScheduleService {
    http: HttpClient,
}

impl AnimeScheduleService {
    pub fn new(http: HttpClient) -> Self {
        Self { http }
    }

    fn livechart_headers() -> HashMap<String, String> {
        HashMap::from([
            ("User-Agent".to_string(), DEFAULT_USER_AGENT.to_string()),
            ("Accept-Language".to_string(), "en-US,en;q=0.9".to_string()),
            ("Referer".to_string(), format!("{LIVECHART_BASE}/")),
        ])
    }

    pub async fn fetch_seasonal(
        &self,
        season: AnimeSeason,
        year: i32,
    ) -> Result<AnimeScheduleResponse, SourceError> {
        let now = now_ms();
        let lc_url = format!("{LIVECHART_BASE}/{}-{year}/tv", season.as_lower_str());
        if let Ok(html) = self
            .http
            .get_text(&lc_url, &Self::livechart_headers())
            .await
        {
            let items = parse_livechart_seasonal_html(&html, season, year);
            if !items.is_empty() {
                return Ok(AnimeScheduleResponse {
                    items,
                    season: Some(season),
                    season_year: Some(year),
                    provider_used: "livechart".to_string(),
                    cached_at: now,
                });
            }
        }

        // Reliable fallback: AniList GraphQL
        let items = self.fetch_anilist_seasonal(season, year).await?;
        Ok(AnimeScheduleResponse {
            items,
            season: Some(season),
            season_year: Some(year),
            provider_used: "anilist".to_string(),
            cached_at: now,
        })
    }

    pub async fn fetch_weekly(&self) -> Result<AnimeScheduleResponse, SourceError> {
        let now = now_ms();

        // Try LiveChart RSS feed first only if it yields rich items with timestamps,
        // otherwise prefer AniList airingSchedules which always provides AniList/MAL IDs, posters, and exact UTC timestamps.
        if let Ok(items) = self.fetch_anilist_weekly().await {
            if !items.is_empty() {
                return Ok(AnimeScheduleResponse {
                    items,
                    season: None,
                    season_year: None,
                    provider_used: "anilist".to_string(),
                    cached_at: now,
                });
            }
        }

        // Fallback to LiveChart RSS episodes feed
        let rss_url = format!("{LIVECHART_BASE}/feeds/episodes");
        let xml = self
            .http
            .get_text(&rss_url, &Self::livechart_headers())
            .await?;
        let items = parse_livechart_rss_feed(&xml);
        Ok(AnimeScheduleResponse {
            items,
            season: None,
            season_year: None,
            provider_used: "livechart_rss".to_string(),
            cached_at: now,
        })
    }

    async fn fetch_anilist_seasonal(
        &self,
        season: AnimeSeason,
        year: i32,
    ) -> Result<Vec<AnimeScheduleItem>, SourceError> {
        const QUERY: &str = r#"
            query ($season: MediaSeason, $seasonYear: Int) {
                Page(page: 1, perPage: 50) {
                    media(type: ANIME, season: $season, seasonYear: $seasonYear, sort: POPULARITY_DESC, isAdult: false) {
                        id
                        idMal
                        title { english romaji native userPreferred }
                        synonyms
                        coverImage { extraLarge large }
                        bannerImage
                        format
                        season
                        seasonYear
                        episodes
                        averageScore
                        popularity
                        description(asHtml: false)
                        genres
                        studios(isMain: true) { nodes { name } }
                        nextAiringEpisode { episode airingAt }
                    }
                }
            }
        "#;
        let payload = serde_json::json!({
            "query": QUERY,
            "variables": {
                "season": season.as_str(),
                "seasonYear": year
            }
        });
        let raw = self
            .http
            .post_text(
                ANILIST_GRAPHQL_URL,
                &payload.to_string(),
                "application/json",
                &HashMap::new(),
            )
            .await?;
        let root: Value = serde_json::from_str(&raw)?;
        Ok(parse_anilist_seasonal_response(&root, season, year))
    }

    async fn fetch_anilist_weekly(&self) -> Result<Vec<AnimeScheduleItem>, SourceError> {
        const QUERY: &str = r#"
            query ($start: Int, $end: Int) {
                Page(page: 1, perPage: 50) {
                    airingSchedules(airingAt_greater: $start, airingAt_lesser: $end, sort: TIME) {
                        episode
                        airingAt
                        media {
                            id
                            idMal
                            isAdult
                            title { english romaji native userPreferred }
                            synonyms
                            coverImage { extraLarge large }
                            bannerImage
                            format
                            season
                            seasonYear
                            episodes
                            averageScore
                            popularity
                            description(asHtml: false)
                            genres
                            studios(isMain: true) { nodes { name } }
                        }
                    }
                }
            }
        "#;
        let now_sec = (now_ms() / 1000).max(0);
        let end_sec = now_sec + 7 * 86_400;
        let payload = serde_json::json!({
            "query": QUERY,
            "variables": {
                "start": now_sec,
                "end": end_sec
            }
        });
        let raw = self
            .http
            .post_text(
                ANILIST_GRAPHQL_URL,
                &payload.to_string(),
                "application/json",
                &HashMap::new(),
            )
            .await?;
        let root: Value = serde_json::from_str(&raw)?;
        Ok(parse_anilist_weekly_response(&root))
    }
}

pub fn parse_livechart_seasonal_html(
    html: &str,
    season: AnimeSeason,
    year: i32,
) -> Vec<AnimeScheduleItem> {
    let doc = Html::parse_document(html);
    let Ok(card_sel) = Selector::parse("article.anime, div.anime-card") else {
        return Vec::new();
    };
    let title_sel = Selector::parse("h3.main-title a, .main-title a, h3.main-title").ok();
    let img_sel = Selector::parse("img").ok();
    let studio_sel = Selector::parse(".anime-studios a, .anime-studios li").ok();
    let genre_sel = Selector::parse(".anime-tags a, .anime-tags li").ok();
    let synopsis_sel = Selector::parse(".anime-synopsis p, .anime-synopsis").ok();
    let time_sel = Selector::parse("time[data-timestamp], [data-timestamp]").ok();
    let rating_sel = Selector::parse(".anime-avg-user-rating").ok();
    let episodes_sel = Selector::parse(".anime-episodes").ok();
    let link_sel = Selector::parse("a[href]").ok();

    let anilist_re = Regex::new(r"anilist\.co/anime/(\d+)").ok();
    let mal_re = Regex::new(r"myanimelist\.net/anime/(\d+)").ok();
    let ep_re = Regex::new(r"(\d+)\s*eps?").ok();

    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for card in doc.select(&card_sel) {
        let livechart_id = card
            .value()
            .attr("data-anime-id")
            .and_then(|s| s.trim().parse::<i64>().ok());

        let title = title_sel
            .as_ref()
            .and_then(|s| card.select(s).next())
            .map(|el| el.text().collect::<String>().trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                card.value()
                    .attr("data-romaji")
                    .or_else(|| card.value().attr("data-english"))
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
            });
        let Some(title) = title else {
            continue;
        };

        let english_title = card
            .value()
            .attr("data-english")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let romaji_title = card
            .value()
            .attr("data-romaji")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let native_title = card
            .value()
            .attr("data-native")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let mut alt_titles = Vec::new();
        for cand in [
            english_title.as_deref(),
            romaji_title.as_deref(),
            native_title.as_deref(),
        ]
        .into_iter()
        .flatten()
        {
            if !cand.eq_ignore_ascii_case(&title)
                && !alt_titles.iter().any(|x: &String| x.eq_ignore_ascii_case(cand))
            {
                alt_titles.push(cand.to_string());
            }
        }

        let poster_url = img_sel.as_ref().and_then(|s| {
            card.select(s).find_map(|img| {
                img.value()
                    .attr("data-src")
                    .or_else(|| img.value().attr("src"))
                    .map(str::trim)
                    .filter(|u| !u.is_empty() && !u.starts_with("data:"))
                    .map(|u| {
                        if u.starts_with("//") {
                            format!("https:{u}")
                        } else if u.starts_with('/') {
                            format!("{LIVECHART_BASE}{u}")
                        } else {
                            u.to_string()
                        }
                    })
            })
        });

        let mut studios: Vec<String> = Vec::new();
        if let Some(ref s) = studio_sel {
            let mut seen_studios = HashSet::new();
            for el in card.select(s) {
                let text = el.text().collect::<String>().trim().to_string();
                if !text.is_empty() && seen_studios.insert(text.to_lowercase()) {
                    studios.push(text);
                }
            }
        }

        let mut genres: Vec<String> = Vec::new();
        if let Some(ref s) = genre_sel {
            let mut seen_genres = HashSet::new();
            for el in card.select(s) {
                let text = el.text().collect::<String>().trim().to_string();
                if !text.is_empty() && seen_genres.insert(text.to_lowercase()) {
                    genres.push(text);
                }
            }
        }

        let description = synopsis_sel
            .as_ref()
            .and_then(|s| card.select(s).next())
            .map(|el| el.text().collect::<String>().trim().to_string())
            .filter(|t| !t.is_empty());

        let next_airing_at = time_sel
            .as_ref()
            .and_then(|s| card.select(s).next())
            .and_then(|el| el.value().attr("data-timestamp"))
            .and_then(|s| s.trim().parse::<i64>().ok())
            .map(|ts| if ts < 10_000_000_000 { ts * 1000 } else { ts });

        let rating = rating_sel
            .as_ref()
            .and_then(|s| card.select(s).next())
            .map(|el| el.text().collect::<String>())
            .and_then(|t| t.trim().parse::<f64>().ok());

        let episodes = episodes_sel
            .as_ref()
            .and_then(|s| card.select(s).next())
            .map(|el| el.text().collect::<String>())
            .and_then(|t| {
                ep_re
                    .as_ref()
                    .and_then(|re| re.captures(&t))
                    .and_then(|c| c.get(1))
                    .and_then(|m| m.as_str().parse::<i32>().ok())
            });

        let mut anilist_id = None;
        let mut mal_id = None;
        if let Some(ref lsel) = link_sel {
            for a in card.select(lsel) {
                if let Some(href) = a.value().attr("href") {
                    if anilist_id.is_none() {
                        if let Some(id) = anilist_re
                            .as_ref()
                            .and_then(|re| re.captures(href))
                            .and_then(|c| c.get(1))
                            .and_then(|m| m.as_str().parse::<i64>().ok())
                        {
                            anilist_id = Some(id);
                        }
                    }
                    if mal_id.is_none() {
                        if let Some(id) = mal_re
                            .as_ref()
                            .and_then(|re| re.captures(href))
                            .and_then(|c| c.get(1))
                            .and_then(|m| m.as_str().parse::<i64>().ok())
                        {
                            mal_id = Some(id);
                        }
                    }
                }
            }
        }

        let item_id = anilist_id
            .map(|id| format!("anilist:{id}"))
            .or_else(|| livechart_id.map(|id| format!("livechart:{id}")))
            .unwrap_or_else(|| format!("lc:{}", normalize_title(&title)));

        if !seen.insert(item_id.clone()) {
            continue;
        }

        out.push(AnimeScheduleItem {
            id: item_id,
            title,
            english_title,
            romaji_title,
            native_title,
            alt_titles,
            poster_url,
            banner_url: None,
            format: Some("TV".to_string()),
            season: Some(season),
            season_year: Some(year),
            episodes,
            next_airing_episode: None,
            next_airing_at,
            rating,
            popularity: None,
            studios,
            genres,
            description,
            external_ids: ExternalIds {
                anilist_id,
                mal_id,
                tmdb_id: None,
                imdb_id: None,
                livechart_id,
            },
            provider_source: "livechart".to_string(),
            is_in_watchlist: false,
            linked_source_id: None,
            linked_media_id: None,
        });
    }

    out
}

pub fn parse_livechart_rss_feed(xml: &str) -> Vec<AnimeScheduleItem> {
    let Ok(item_re) = Regex::new(r"(?s)<item>(.*?)</item>") else {
        return Vec::new();
    };
    let Ok(title_re) = Regex::new(r"(?s)<title>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</title>") else {
        return Vec::new();
    };
    let Ok(link_re) = Regex::new(r"(?s)<link>(.*?)</link>") else {
        return Vec::new();
    };
    let Ok(ep_re) = Regex::new(r"(?i)#(\d+)$") else {
        return Vec::new();
    };

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for caps in item_re.captures_iter(xml) {
        let block = caps.get(1).map(|m| m.as_str()).unwrap_or("");
        let raw_title = title_re
            .captures(block)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().trim().to_string())
            .unwrap_or_default();
        if raw_title.is_empty() {
            continue;
        }
        let next_ep = ep_re
            .captures(&raw_title)
            .and_then(|c| c.get(1))
            .and_then(|m| m.as_str().parse::<i32>().ok());
        let title = ep_re.replace(&raw_title, "").trim().to_string();
        let link = link_re
            .captures(block)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().trim().to_string())
            .unwrap_or_default();
        let livechart_id = link
            .rsplit('/')
            .next()
            .and_then(|seg| seg.split('?').next())
            .and_then(|s| s.parse::<i64>().ok());

        let item_id = livechart_id
            .map(|id| format!("livechart:{id}"))
            .unwrap_or_else(|| format!("lc_rss:{}", normalize_title(&title)));
        if !seen.insert(item_id.clone()) {
            continue;
        }
        out.push(AnimeScheduleItem {
            id: item_id,
            title,
            english_title: None,
            romaji_title: None,
            native_title: None,
            alt_titles: Vec::new(),
            poster_url: None,
            banner_url: None,
            format: Some("TV".to_string()),
            season: None,
            season_year: None,
            episodes: None,
            next_airing_episode: next_ep,
            next_airing_at: None,
            rating: None,
            popularity: None,
            studios: Vec::new(),
            genres: Vec::new(),
            description: None,
            external_ids: ExternalIds {
                livechart_id,
                ..Default::default()
            },
            provider_source: "livechart_rss".to_string(),
            is_in_watchlist: false,
            linked_source_id: None,
            linked_media_id: None,
        });
    }
    out
}

pub fn parse_anilist_seasonal_response(
    root: &Value,
    season: AnimeSeason,
    year: i32,
) -> Vec<AnimeScheduleItem> {
    let Some(arr) = root.pointer("/data/Page/media").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|m| parse_anilist_media_node(m, Some(season), Some(year), None, None))
        .collect()
}

pub fn parse_anilist_weekly_response(root: &Value) -> Vec<AnimeScheduleItem> {
    let Some(arr) = root
        .pointer("/data/Page/airingSchedules")
        .and_then(|v| v.as_array())
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for entry in arr {
        let Some(media) = entry.get("media") else {
            continue;
        };
        if media
            .get("isAdult")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
        {
            continue;
        }
        let ep = entry
            .get("episode")
            .and_then(|v| v.as_i64())
            .map(|n| n as i32);
        let airing_at_ms = entry
            .get("airingAt")
            .and_then(|v| v.as_i64())
            .map(|sec| sec * 1000);
        if let Some(item) = parse_anilist_media_node(media, None, None, ep, airing_at_ms) {
            if seen.insert((item.id.clone(), item.next_airing_episode)) {
                out.push(item);
            }
        }
    }
    out
}

fn parse_anilist_media_node(
    m: &Value,
    default_season: Option<AnimeSeason>,
    default_year: Option<i32>,
    override_next_ep: Option<i32>,
    override_next_airing_ms: Option<i64>,
) -> Option<AnimeScheduleItem> {
    let anilist_id = m.get("id").and_then(|v| v.as_i64())?;
    let mal_id = m.get("idMal").and_then(|v| v.as_i64());

    let title_obj = m.get("title").and_then(|v| v.as_object());
    let english_title = title_obj
        .and_then(|o| o.get("english"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let romaji_title = title_obj
        .and_then(|o| o.get("romaji"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let native_title = title_obj
        .and_then(|o| o.get("native"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let user_preferred = title_obj
        .and_then(|o| o.get("userPreferred"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let title = english_title
        .clone()
        .or(user_preferred.clone())
        .or(romaji_title.clone())
        .or(native_title.clone())?;

    let mut alt_titles = Vec::new();
    let mut seen_titles = HashSet::new();
    seen_titles.insert(title.to_lowercase());
    for cand in [
        english_title.as_deref(),
        romaji_title.as_deref(),
        native_title.as_deref(),
        user_preferred.as_deref(),
    ]
    .into_iter()
    .flatten()
    {
        if seen_titles.insert(cand.to_lowercase()) {
            alt_titles.push(cand.to_string());
        }
    }
    if let Some(syns) = m.get("synonyms").and_then(|v| v.as_array()) {
        for syn in syns.iter().filter_map(|v| v.as_str()) {
            let t = syn.trim();
            if !t.is_empty() && seen_titles.insert(t.to_lowercase()) {
                alt_titles.push(t.to_string());
            }
        }
    }

    let poster_url = m
        .pointer("/coverImage/extraLarge")
        .or_else(|| m.pointer("/coverImage/large"))
        .and_then(|v| v.as_str())
        .map(String::from);
    let banner_url = m
        .get("bannerImage")
        .and_then(|v| v.as_str())
        .map(String::from);
    let format = m.get("format").and_then(|v| v.as_str()).map(String::from);
    let season = m
        .get("season")
        .and_then(|v| v.as_str())
        .and_then(|s| match s {
            "WINTER" => Some(AnimeSeason::WINTER),
            "SPRING" => Some(AnimeSeason::SPRING),
            "SUMMER" => Some(AnimeSeason::SUMMER),
            "FALL" => Some(AnimeSeason::FALL),
            _ => None,
        })
        .or(default_season);
    let season_year = m
        .get("seasonYear")
        .and_then(|v| v.as_i64())
        .map(|n| n as i32)
        .or(default_year);
    let episodes = m
        .get("episodes")
        .and_then(|v| v.as_i64())
        .map(|n| n as i32);
    let next_airing_episode = override_next_ep.or_else(|| {
        m.pointer("/nextAiringEpisode/episode")
            .and_then(|v| v.as_i64())
            .map(|n| n as i32)
    });
    let next_airing_at = override_next_airing_ms.or_else(|| {
        m.pointer("/nextAiringEpisode/airingAt")
            .and_then(|v| v.as_i64())
            .map(|sec| sec * 1000)
    });
    let rating = m
        .get("averageScore")
        .and_then(|v| v.as_f64())
        .map(|s| if s > 10.0 { s / 10.0 } else { s });
    let popularity = m.get("popularity").and_then(|v| v.as_i64());
    let studios = m
        .pointer("/studios/nodes")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|n| n.get("name").and_then(|s| s.as_str()).map(String::from))
                .collect()
        })
        .unwrap_or_default();
    let genres = m
        .get("genres")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|g| g.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();
    let description = m
        .get("description")
        .and_then(|v| v.as_str())
        .map(strip_basic_html)
        .filter(|s| !s.is_empty());

    Some(AnimeScheduleItem {
        id: format!("anilist:{anilist_id}"),
        title,
        english_title,
        romaji_title,
        native_title,
        alt_titles,
        poster_url,
        banner_url,
        format,
        season,
        season_year,
        episodes,
        next_airing_episode,
        next_airing_at,
        rating,
        popularity,
        studios,
        genres,
        description,
        external_ids: ExternalIds {
            anilist_id: Some(anilist_id),
            mal_id,
            tmdb_id: None,
            imdb_id: None,
            livechart_id: None,
        },
        provider_source: "anilist".to_string(),
        is_in_watchlist: false,
        linked_source_id: None,
        linked_media_id: None,
    })
}

fn strip_basic_html(s: &str) -> String {
    let re = Regex::new(r"<[^>]+>").ok();
    let cleaned = match re {
        Some(r) => r.replace_all(s, " ").into_owned(),
        None => s.to_string(),
    };
    cleaned
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Normalized token Jaccard + substring/Levenshtein similarity helper in [0.0, 1.0].
pub fn score_title_match(
    query_titles: &[String],
    candidate_title: &str,
    candidate_year: Option<i32>,
    target_year: Option<i32>,
) -> f64 {
    let cand_norm = normalize_title(candidate_title);
    if cand_norm.is_empty() {
        return 0.0;
    }
    let cand_tokens: HashSet<&str> = cand_norm.split_whitespace().collect();

    let mut best = 0.0_f64;
    for q in query_titles {
        let q_norm = normalize_title(q);
        if q_norm.is_empty() {
            continue;
        }
        if q_norm == cand_norm {
            best = 1.0;
            break;
        }

        let q_tokens: HashSet<&str> = q_norm.split_whitespace().collect();
        let inter = q_tokens.intersection(&cand_tokens).count() as f64;
        let union = q_tokens.union(&cand_tokens).count() as f64;
        let jaccard = if union > 0.0 { inter / union } else { 0.0 };

        let lev = levenshtein_similarity(&q_norm, &cand_norm);
        let contains_bonus = if cand_norm.contains(&q_norm) || q_norm.contains(&cand_norm) {
            let shorter = q_norm.len().min(cand_norm.len()) as f64;
            let longer = q_norm.len().max(cand_norm.len()) as f64;
            0.70 + 0.25 * (shorter / longer)
        } else {
            0.0
        };

        let score = (0.55 * jaccard + 0.45 * lev).max(contains_bonus);
        if score > best {
            best = score;
        }
    }

    if let (Some(cy), Some(ty)) = (candidate_year, target_year) {
        let diff = (cy - ty).abs();
        if diff == 0 {
            best = (best + 0.05).min(1.0);
        } else if diff > 1 {
            best = (best - 0.08).max(0.0);
        }
    }

    best.clamp(0.0, 1.0)
}

fn normalize_title(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_space = true;
    for ch in s.to_lowercase().chars() {
        if ch.is_alphanumeric() {
            out.push(ch);
            prev_space = false;
        } else if !prev_space {
            out.push(' ');
            prev_space = true;
        }
    }
    out.trim().to_string()
}

fn levenshtein_similarity(a: &str, b: &str) -> f64 {
    let a_chars: Vec<char> = a.chars().collect();
    let b_chars: Vec<char> = b.chars().collect();
    let m = a_chars.len();
    let n = b_chars.len();
    if m == 0 && n == 0 {
        return 1.0;
    }
    if m == 0 || n == 0 {
        return 0.0;
    }
    let mut prev: Vec<usize> = (0..=n).collect();
    let mut curr = vec![0; n + 1];
    for (i, &ac) in a_chars.iter().enumerate() {
        curr[0] = i + 1;
        for (j, &bc) in b_chars.iter().enumerate() {
            let cost = usize::from(ac != bc);
            curr[j + 1] = (prev[j + 1] + 1).min(curr[j] + 1).min(prev[j] + cost);
        }
        std::mem::swap(&mut prev, &mut curr);
    }
    let dist = prev[n];
    let max_len = m.max(n) as f64;
    (1.0 - (dist as f64) / max_len).max(0.0)
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn title_matching_scores_exact_alt_and_unrelated_properly() {
        let queries = vec![
            "Solo Leveling Season 2".to_string(),
            "Ore dake Level Up na Ken: Arise from the Shadow".to_string(),
        ];
        let exact = score_title_match(&queries, "Solo Leveling: Season 2!", Some(2025), Some(2025));
        assert!(exact >= 0.99, "expected exact match ~1.0, got {exact}");

        let alt = score_title_match(
            &queries,
            "Ore dake Level Up na Ken Arise from the Shadow",
            Some(2025),
            Some(2025),
        );
        assert!(alt >= 0.95, "expected alt title match >= 0.95, got {alt}");

        let unrelated = score_title_match(&queries, "One Piece", Some(1999), Some(2025));
        assert!(unrelated < 0.3, "expected low score for unrelated, got {unrelated}");
    }

    #[test]
    fn parses_livechart_seasonal_html_cards() {
        let html = r#"
        <html><body>
          <article class="anime" data-anime-id="12345" data-english="Frieren: Beyond Journey's End" data-romaji="Sousou no Frieren">
            <h3 class="main-title"><a href="/anime/12345">Frieren: Beyond Journey's End</a></h3>
            <img data-src="https://u.livechart.me/anime/12345/poster.jpg" />
            <ul class="anime-studios"><li><a href="/studios/1">Madhouse</a></li></ul>
            <ol class="anime-tags"><li><a href="/tags/1">Adventure</a></li><li><a href="/tags/2">Fantasy</a></li></ol>
            <div class="anime-synopsis"><p>An elf mage journeys after the hero's party.</p></div>
            <div class="anime-episodes">28 eps</div>
            <div class="anime-avg-user-rating">9.2</div>
            <time data-timestamp="1743800000">Apr 4</time>
            <a href="https://anilist.co/anime/154587">AniList</a>
            <a href="https://myanimelist.net/anime/52991">MAL</a>
          </article>
        </body></html>
        "#;

        let items = parse_livechart_seasonal_html(html, AnimeSeason::SPRING, 2025);
        assert_eq!(items.len(), 1);
        let item = &items[0];
        assert_eq!(item.id, "anilist:154587");
        assert_eq!(item.title, "Frieren: Beyond Journey's End");
        assert_eq!(item.external_ids.anilist_id, Some(154587));
        assert_eq!(item.external_ids.mal_id, Some(52991));
        assert_eq!(item.external_ids.livechart_id, Some(12345));
        assert_eq!(item.studios, vec!["Madhouse"]);
        assert_eq!(item.genres, vec!["Adventure", "Fantasy"]);
        assert_eq!(item.episodes, Some(28));
        assert_eq!(item.next_airing_at, Some(1743800000 * 1000));
        assert_eq!(item.rating, Some(9.2));
    }

    #[test]
    fn parses_anilist_seasonal_and_weekly_responses() {
        let seasonal_json = serde_json::json!({
            "data": {
                "Page": {
                    "media": [{
                        "id": 151807,
                        "idMal": 52299,
                        "title": { "english": "Solo Leveling", "romaji": "Ore dake Level Up na Ken", "native": "俺だけレベルアップな件" },
                        "coverImage": { "extraLarge": "https://s4.anilist.co/solo.jpg" },
                        "format": "TV",
                        "season": "WINTER",
                        "seasonYear": 2024,
                        "episodes": 12,
                        "averageScore": 84,
                        "popularity": 250000,
                        "description": "<b>Arise</b> from the shadows.",
                        "genres": ["Action", "Fantasy"],
                        "studios": { "nodes": [{ "name": "A-1 Pictures" }] },
                        "nextAiringEpisode": { "episode": 6, "airingAt": 1707577200 }
                    }]
                }
            }
        });
        let seasonal = parse_anilist_seasonal_response(&seasonal_json, AnimeSeason::WINTER, 2024);
        assert_eq!(seasonal.len(), 1);
        assert_eq!(seasonal[0].external_ids.anilist_id, Some(151807));
        assert_eq!(seasonal[0].external_ids.mal_id, Some(52299));
        assert_eq!(seasonal[0].studios, vec!["A-1 Pictures"]);
        assert_eq!(seasonal[0].rating, Some(8.4));
        assert_eq!(seasonal[0].next_airing_episode, Some(6));
        assert_eq!(seasonal[0].next_airing_at, Some(1707577200 * 1000));
        assert_eq!(seasonal[0].description.as_deref(), Some("Arise from the shadows."));

        let weekly_json = serde_json::json!({
            "data": {
                "Page": {
                    "airingSchedules": [{
                        "episode": 7,
                        "airingAt": 1708182000,
                        "media": {
                            "id": 151807,
                            "isAdult": false,
                            "title": { "english": "Solo Leveling" },
                            "coverImage": { "large": "https://s4.anilist.co/solo.jpg" }
                        }
                    }]
                }
            }
        });
        let weekly = parse_anilist_weekly_response(&weekly_json);
        assert_eq!(weekly.len(), 1);
        assert_eq!(weekly[0].next_airing_episode, Some(7));
        assert_eq!(weekly[0].next_airing_at, Some(1708182000 * 1000));
    }
}
