use crate::flixcloud::{self, decode_sveltekit_merged, decode_sveltekit_ndjson};
use crate::http::HttpClient;
use crate::provider::{MediaProvider, SourceError};
use async_trait::async_trait;
use atris_core::{
    BrowseFilter, BrowsePreset, Episode, ExternalIds, HomeSection, MediaCard, MediaDetails,
    MediaType, PagedResult, ProviderManifest, Season, StreamResult,
};
use serde_json::Value;
use std::collections::HashMap;

pub const SOURCE_ID: &str = "builtin_animex";
pub const SITE_URL: &str = "https://animex.one";
const ANILIST_GRAPHQL_URL: &str = "https://graphql.anilist.co";

pub struct AnimeXProvider {
    http: HttpClient,
    manifest: ProviderManifest,
}

impl AnimeXProvider {
    pub fn new(http: HttpClient) -> Self {
        Self {
            http,
            manifest: ProviderManifest {
                id: SOURCE_ID.to_string(),
                name: "AnimeX (Anime)".to_string(),
                version: "1.0.0".to_string(),
                base_url: SITE_URL.to_string(),
                supported_types: vec![MediaType::ANIME],
                languages: vec!["en".to_string(), "ja".to_string()],
            },
        }
    }

    fn headers() -> HashMap<String, String> {
        let mut h = HashMap::new();
        h.insert("Referer".to_string(), format!("{SITE_URL}/"));
        h.insert("Origin".to_string(), SITE_URL.to_string());
        h
    }

    async fn query_anilist(
        &self,
        query: &str,
        variables: Value,
        page: u32,
    ) -> Result<PagedResult<MediaCard>, SourceError> {
        let payload = serde_json::json!({
            "query": query,
            "variables": variables,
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
        Ok(parse_anilist_page(&root, page))
    }
}

#[async_trait]
impl MediaProvider for AnimeXProvider {
    fn manifest(&self) -> &ProviderManifest {
        &self.manifest
    }

    async fn get_home(&self) -> Result<Vec<HomeSection>, SourceError> {
        let url = format!("{SITE_URL}/home/__data.json");
        let raw = self.http.get_text(&url, &Self::headers()).await?;
        let merged = decode_sveltekit_merged(&raw)?;
        Ok(parse_animex_home(&merged))
    }

    fn get_browse_presets(&self, media_type: MediaType) -> Vec<BrowsePreset> {
        if media_type != MediaType::ANIME {
            return Vec::new();
        }
        vec![
            BrowsePreset {
                id: "trending".into(),
                label: "Trending".into(),
                label_key: Some("browse.preset.trending".into()),
                media_types: vec![MediaType::ANIME],
                is_default: true,
            },
            BrowsePreset {
                id: "popular".into(),
                label: "Popular".into(),
                label_key: Some("browse.preset.popular".into()),
                media_types: vec![MediaType::ANIME],
                is_default: false,
            },
            BrowsePreset {
                id: "latest".into(),
                label: "Latest".into(),
                label_key: Some("browse.preset.latest".into()),
                media_types: vec![MediaType::ANIME],
                is_default: false,
            },
            BrowsePreset {
                id: "top_rated".into(),
                label: "Top Rated".into(),
                label_key: Some("browse.preset.topRated".into()),
                media_types: vec![MediaType::ANIME],
                is_default: false,
            },
            BrowsePreset {
                id: "airing".into(),
                label: "Airing".into(),
                label_key: Some("browse.preset.airing".into()),
                media_types: vec![MediaType::ANIME],
                is_default: false,
            },
            BrowsePreset {
                id: "upcoming".into(),
                label: "Upcoming".into(),
                label_key: Some("browse.preset.upcoming".into()),
                media_types: vec![MediaType::ANIME],
                is_default: false,
            },
        ]
    }

    async fn browse(
        &self,
        media_type: MediaType,
        page: u32,
    ) -> Result<PagedResult<MediaCard>, SourceError> {
        self.browse_filtered(media_type, page, None).await
    }

    async fn browse_filtered(
        &self,
        _media_type: MediaType,
        page: u32,
        filter: Option<BrowseFilter>,
    ) -> Result<PagedResult<MediaCard>, SourceError> {
        const QUERY: &str = r#"
            query ($page: Int, $perPage: Int, $sort: [MediaSort], $status: MediaStatus, $genre: String, $seasonYear: Int) {
                Page(page: $page, perPage: $perPage) {
                    pageInfo { hasNextPage }
                    media(type: ANIME, sort: $sort, status: $status, genre: $genre, seasonYear: $seasonYear, isAdult: false) {
                        id
                        title { english romaji native userPreferred }
                        coverImage { extraLarge large medium }
                        bannerImage
                        seasonYear
                        averageScore
                    }
                }
            }
        "#;
        let preset = filter
            .as_ref()
            .and_then(|f| f.preset_id.as_deref())
            .unwrap_or("trending");
        let (sort, status_override) = match preset {
            "popular" => ("POPULARITY_DESC", None),
            "latest" => ("START_DATE_DESC", None),
            "top_rated" => ("SCORE_DESC", None),
            "airing" => ("POPULARITY_DESC", Some("RELEASING")),
            "upcoming" => ("POPULARITY_DESC", Some("NOT_YET_RELEASED")),
            _ => ("TRENDING_DESC", None),
        };
        let mut vars = serde_json::Map::new();
        vars.insert("page".into(), serde_json::json!(page));
        vars.insert("perPage".into(), serde_json::json!(24));
        vars.insert("sort".into(), serde_json::json!([sort]));
        if let Some(st) = status_override.or_else(|| {
            filter
                .as_ref()
                .and_then(|f| f.status.as_deref())
                .filter(|s| !s.trim().is_empty())
        }) {
            vars.insert("status".into(), serde_json::json!(st));
        }
        if let Some(genre) = filter
            .as_ref()
            .and_then(|f| f.genre.as_deref())
            .filter(|s| !s.trim().is_empty())
        {
            vars.insert("genre".into(), serde_json::json!(genre));
        }
        if let Some(year) = filter.as_ref().and_then(|f| f.year) {
            vars.insert("seasonYear".into(), serde_json::json!(year));
        }
        self.query_anilist(QUERY, Value::Object(vars), page).await
    }

    async fn search(&self, query: &str, page: u32) -> Result<PagedResult<MediaCard>, SourceError> {
        const QUERY: &str = r#"
            query ($search: String, $page: Int, $perPage: Int) {
                Page(page: $page, perPage: $perPage) {
                    pageInfo { hasNextPage }
                    media(type: ANIME, search: $search, sort: POPULARITY_DESC, isAdult: false) {
                        id
                        title { english romaji native userPreferred }
                        coverImage { extraLarge large medium }
                        bannerImage
                        seasonYear
                        averageScore
                    }
                }
            }
        "#;
        self.query_anilist(
            QUERY,
            serde_json::json!({ "search": query.trim(), "page": page, "perPage": 24 }),
            page,
        )
        .await
    }

    async fn get_details(
        &self,
        id: &str,
        _media_type: MediaType,
    ) -> Result<MediaDetails, SourceError> {
        let url = format!("{SITE_URL}/anime/{id}/__data.json");
        let raw = self.http.get_text(&url, &Self::headers()).await?;
        let merged = decode_sveltekit_merged(&raw)?;
        Ok(parse_animex_details(&merged, id))
    }

    async fn get_episodes(&self, id: &str, _season: i32) -> Result<Vec<Episode>, SourceError> {
        let url = format!("{SITE_URL}/anime/{id}/__data.json");
        let raw = self.http.get_text(&url, &Self::headers()).await?;
        let merged = decode_sveltekit_merged(&raw)?;
        Ok(parse_animex_episodes(&merged, id))
    }

    async fn get_streams(
        &self,
        media_id: &str,
        _media_type: MediaType,
        _season: Option<i32>,
        episode: Option<i32>,
    ) -> Result<StreamResult, SourceError> {
        let ep_num = episode.unwrap_or(1);
        let details_url = format!("{SITE_URL}/anime/{media_id}/__data.json");
        let details_raw = self.http.get_text(&details_url, &Self::headers()).await?;
        let details_merged = decode_sveltekit_merged(&details_raw)?;
        let watch_slug = build_animex_watch_slug(&details_merged, media_id);

        let url = format!(
            "{SITE_URL}/watch/{watch_slug}-episode-{ep_num}/__data.json?x-sveltekit-invalidated=01"
        );
        let raw = self.http.get_text(&url, &Self::headers()).await?;
        let merged = decode_sveltekit_ndjson(&raw)?;
        let embed_url = extract_animex_player_url(&merged)
            .ok_or_else(|| SourceError::NotFound("Missing AnimeX FlixCloud embed URL".to_string()))?;

        flixcloud::extract_streams(&self.http, &embed_url, "AnimeX").await
    }
}

pub fn parse_animex_home(merged: &Value) -> Vec<HomeSection> {
    let mut sections = Vec::new();
    if let Some(sec_data) = merged.get("sectionsData").and_then(|v| v.as_object()) {
        for (key, title) in [
            ("trendingAnime", "Trending Anime"),
            ("seasonalAnime", "Seasonal Anime"),
            ("popularMovies", "Popular Movies"),
            ("allTimePopular", "All Time Popular"),
            ("upcomingAnime", "Upcoming Anime"),
        ] {
            if let Some(arr) = sec_data.get(key).and_then(|v| v.as_array()) {
                let items: Vec<MediaCard> = arr.iter().filter_map(parse_animex_card).collect();
                if !items.is_empty() {
                    sections.push(HomeSection {
                        title: title.to_string(),
                        items,
                    });
                }
            }
        }
    }

    if sections.is_empty() {
        for (key, title) in [
            ("heroData", "Featured"),
            ("trending", "Trending"),
            ("popular", "Popular"),
            ("recent", "Recent Episodes"),
            ("latest", "Latest"),
            ("airing", "Airing"),
        ] {
            if let Some(arr) = merged.get(key).and_then(|v| v.as_array()) {
                let items: Vec<MediaCard> = arr.iter().filter_map(parse_animex_card).collect();
                if !items.is_empty() {
                    sections.push(HomeSection {
                        title: title.to_string(),
                        items,
                    });
                }
            }
        }
    }
    sections
}

pub fn parse_anilist_page(root: &Value, page: u32) -> PagedResult<MediaCard> {
    let page_obj = root.pointer("/data/Page");
    let has_next_page = page_obj
        .and_then(|p| p.pointer("/pageInfo/hasNextPage"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let items = page_obj
        .and_then(|p| p.get("media"))
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(parse_animex_card).collect())
        .unwrap_or_default();
    PagedResult {
        items,
        page,
        has_next_page,
    }
}

pub fn parse_animex_details(merged: &Value, id: &str) -> MediaDetails {
    let info = merged
        .get("animeInfo")
        .or_else(|| merged.get("anime"))
        .or_else(|| merged.get("media"))
        .unwrap_or(merged);

    let title = extract_title(info).unwrap_or_else(|| id.to_string());
    let description = str_field(info, &["description", "synopsis", "overview"]);
    let poster_url = extract_image_url(info, &["poster", "coverImage", "cover_image", "image"]);
    let backdrop_url = extract_image_url(info, &["bannerImage", "banner_image", "banner", "backdrop"]);
    let year = int_field(info, &["year", "seasonYear", "season_year"]);
    let rating = extract_rating(info);
    let genres = info
        .get("genres")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|g| g.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();

    let episodes = parse_animex_episodes(merged, id);
    let seasons = if episodes.is_empty() {
        Vec::new()
    } else {
        vec![Season {
            season_number: 1,
            name: "Episodes".to_string(),
            episode_count: Some(episodes.len() as i32),
            poster_url: None,
            episodes,
        }]
    };

    let anilist_id = int_field(info, &["anilistId", "id"])
        .or_else(|| int_field(merged, &["anilistId", "id"]))
        .map(|n| n as i64)
        .or_else(|| id.parse::<i64>().ok());
    let mal_id = int_field(info, &["malId", "idMal", "mal_id"]).map(|n| n as i64);
    let external_ids = ExternalIds {
        anilist_id,
        mal_id,
        ..Default::default()
    };
    let alt_titles = extract_alt_titles(info, &title);

    MediaDetails {
        id: id.to_string(),
        source_id: SOURCE_ID.to_string(),
        title,
        r#type: MediaType::ANIME,
        description,
        poster_url,
        backdrop_url,
        year,
        rating,
        genres,
        cast: Vec::new(),
        runtime_minutes: int_field(info, &["duration"]),
        seasons,
        browser_playback_url: None,
        external_ids: if external_ids.is_empty() {
            None
        } else {
            Some(external_ids)
        },
        alt_titles,
    }
}

pub fn build_animex_watch_slug(merged: &Value, fallback_id: &str) -> String {
    let info = merged
        .get("animeInfo")
        .or_else(|| merged.get("anime"))
        .or_else(|| merged.get("media"))
        .unwrap_or(merged);

    let anilist_id = int_field(info, &["anilistId", "id"])
        .or_else(|| int_field(merged, &["anilistId", "id"]))
        .map(|n| n.to_string())
        .or_else(|| str_field(info, &["anilistId", "id"]))
        .or_else(|| str_field(merged, &["anilistId"]))
        .unwrap_or_else(|| fallback_id.to_string());

    let raw_title = str_field(info, &["titleEnglish", "titleRomaji"])
        .or_else(|| extract_title(info))
        .unwrap_or_else(|| fallback_id.to_string());

    let mut kebab = String::with_capacity(raw_title.len());
    let mut prev_dash = true;
    for ch in raw_title.to_ascii_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            kebab.push(ch);
            prev_dash = false;
        } else if !prev_dash {
            kebab.push('-');
            prev_dash = true;
        }
    }
    let kebab = kebab.trim_matches('-');
    if kebab.is_empty() {
        anilist_id
    } else {
        format!("{kebab}-{anilist_id}")
    }
}

pub fn extract_animex_player_url(merged: &Value) -> Option<String> {
    merged
        .pointer("/zen/data/0/player_url")
        .or_else(|| merged.pointer("/data/0/player_url"))
        .or_else(|| merged.pointer("/zen/player_url"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| str_field(merged, &["player_url", "embedUrl", "flixcloudUrl", "url", "streamUrl"]))
        .or_else(|| {
            merged
                .get("sources")
                .or_else(|| merged.get("servers"))
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.first())
                .and_then(|item| str_field(item, &["player_url", "url", "embedUrl", "src", "id"]))
        })
}

pub fn parse_animex_episodes(merged: &Value, media_id: &str) -> Vec<Episode> {
    let info = merged
        .get("animeInfo")
        .or_else(|| merged.get("anime"))
        .or_else(|| merged.get("media"))
        .unwrap_or(merged);
    let next_airing_ep = info
        .get("nextAiringEpisode")
        .or_else(|| merged.get("nextAiringEpisode"))
        .and_then(|v| v.get("episode"))
        .and_then(|v| v.as_i64())
        .map(|n| n as i32);

    let eps_val = merged.get("episodes").or_else(|| info.get("episodes"));
    if let Some(arr) = eps_val.and_then(|v| v.as_array()) {
        return arr
            .iter()
            .enumerate()
            .map(|(idx, el)| {
                let ep_num = int_field(el, &["number", "episode", "episodeNumber", "ep"])
                    .unwrap_or((idx + 1) as i32);
                let title = extract_title(el).unwrap_or_else(|| format!("Episode {ep_num}"));
                let is_released = el
                    .get("isReleased")
                    .or_else(|| el.get("playable"))
                    .and_then(|v| v.as_bool())
                    .unwrap_or_else(|| match next_airing_ep {
                        Some(next_ep) => ep_num < next_ep,
                        None => true,
                    });
                Episode {
                    id: str_field(el, &["id", "slug"])
                        .unwrap_or_else(|| format!("{media_id}_e{ep_num}")),
                    season_number: 1,
                    episode_number: ep_num,
                    title,
                    overview: str_field(el, &["overview", "description"]),
                    thumbnail_url: extract_image_url(el, &["thumbnail", "image", "still"]),
                    runtime_minutes: int_field(el, &["duration", "runtime"]),
                    is_released,
                }
            })
            .collect();
    }

    let count = eps_val
        .and_then(|v| v.as_i64())
        .or_else(|| info.get("totalEpisodes").and_then(|v| v.as_i64()))
        .or_else(|| merged.get("totalEpisodes").and_then(|v| v.as_i64()))
        .unwrap_or(0)
        .max(0) as i32;

    (1..=count)
        .map(|ep_num| {
            let is_released = match next_airing_ep {
                Some(next_ep) => ep_num < next_ep,
                None => true,
            };
            Episode {
                id: format!("{media_id}_e{ep_num}"),
                season_number: 1,
                episode_number: ep_num,
                title: format!("Episode {ep_num}"),
                overview: None,
                thumbnail_url: None,
                runtime_minutes: None,
                is_released,
            }
        })
        .collect()
}

fn parse_animex_card(val: &Value) -> Option<MediaCard> {
    let id = int_field(val, &["anilistId"])
        .map(|n| n.to_string())
        .or_else(|| str_field(val, &["anilistId", "id"]))
        .or_else(|| int_field(val, &["id"]).map(|n| n.to_string()))
        .or_else(|| str_field(val, &["slug"]))?;
    let title = extract_title(val)?;
    Some(MediaCard {
        id,
        source_id: SOURCE_ID.to_string(),
        title,
        poster_url: extract_image_url(val, &["poster", "coverImage", "cover_image", "image"]),
        backdrop_url: extract_image_url(val, &["bannerImage", "banner_image", "banner", "backdrop"]),
        r#type: MediaType::ANIME,
        year: int_field(val, &["year", "seasonYear", "season_year"]),
        rating: extract_rating(val),
        subtitle: str_field(val, &["episodeLabel", "latestEpisode"]),
    })
}

fn extract_title(val: &Value) -> Option<String> {
    if let Some(t) = val.get("title") {
        if let Some(s) = t.as_str() {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        } else if let Some(obj) = t.as_object() {
            for k in ["english", "userPreferred", "user_preferred", "romaji", "native"] {
                if let Some(s) = obj.get(k).and_then(|v| v.as_str()) {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        return Some(trimmed.to_string());
                    }
                }
            }
        }
    }
    str_field(val, &["titleEnglish", "titleRomaji", "name"])
}

fn extract_alt_titles(val: &Value, primary: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    seen.insert(primary.trim().to_lowercase());
    let mut push = |s: &str| {
        let trimmed = s.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_lowercase()) {
            out.push(trimmed.to_string());
        }
    };
    if let Some(obj) = val.get("title").and_then(|v| v.as_object()) {
        for k in ["english", "romaji", "native", "userPreferred", "user_preferred"] {
            if let Some(s) = obj.get(k).and_then(|v| v.as_str()) {
                push(s);
            }
        }
    }
    for k in ["titleEnglish", "titleRomaji", "titleNative"] {
        if let Some(s) = val.get(k).and_then(|v| v.as_str()) {
            push(s);
        }
    }
    if let Some(arr) = val.get("synonyms").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(s) = item.as_str() {
                push(s);
            }
        }
    }
    out
}

fn extract_image_url(val: &Value, keys: &[&str]) -> Option<String> {
    for k in keys {
        if let Some(field) = val.get(*k) {
            if let Some(s) = field.as_str() {
                let t = s.trim();
                if !t.is_empty() {
                    return Some(t.to_string());
                }
            } else if let Some(obj) = field.as_object() {
                for sub_k in ["extraLarge", "extra_large", "large", "medium", "url"] {
                    if let Some(s) = obj.get(sub_k).and_then(|v| v.as_str()) {
                        let t = s.trim();
                        if !t.is_empty() {
                            return Some(t.to_string());
                        }
                    }
                }
            }
        }
    }
    None
}

fn extract_rating(val: &Value) -> Option<f64> {
    if let Some(avg) = val.get("averageScore").and_then(|v| v.as_f64()) {
        return Some(if avg > 10.0 { avg / 10.0 } else { avg });
    }
    float_field(val, &["rating", "score"])
}

fn str_field(val: &Value, keys: &[&str]) -> Option<String> {
    for k in keys {
        if let Some(s) = val.get(*k).and_then(|v| v.as_str()) {
            let t = s.trim();
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
    }
    None
}

fn int_field(val: &Value, keys: &[&str]) -> Option<i32> {
    for k in keys {
        if let Some(n) = val.get(*k).and_then(|v| v.as_i64()) {
            return Some(n as i32);
        }
    }
    None
}

fn float_field(val: &Value, keys: &[&str]) -> Option<f64> {
    for k in keys {
        if let Some(n) = val.get(*k).and_then(|v| v.as_f64()) {
            return Some(n);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_animex_episodes_with_next_airing_episode() {
        let merged = serde_json::json!({
            "animeInfo": {
                "nextAiringEpisode": { "episode": 3 }
            },
            "episodes": [
                {"id": "e1", "number": 1, "title": "One"},
                {"id": "e2", "number": 2, "title": "Two"},
                {"id": "e3", "number": 3, "title": "Three"}
            ]
        });
        let eps = parse_animex_episodes(&merged, "frieren");
        assert_eq!(eps.len(), 3);
        assert!(eps[0].is_released);
        assert!(eps[1].is_released);
        assert!(!eps[2].is_released);
    }

    #[test]
    fn parses_live_animex_sections_data_details_and_watch_slug() {
        let home_merged = serde_json::json!({
            "heroData": [],
            "sectionsData": {
                "trendingAnime": [
                    {
                        "anilistId": 185660,
                        "slug": "dandadan-season-2",
                        "title": { "english": "DAN DA DAN Season 2", "romaji": "Dandadan 2" },
                        "coverImage": { "extraLarge": "https://s4.anilist.co/xl.jpg" },
                        "seasonYear": 2025,
                        "averageScore": 86
                    }
                ],
                "popularMovies": [
                    { "id": 21519, "title": "Your Name", "poster": "https://s4.anilist.co/yn.jpg" }
                ]
            }
        });
        let sections = parse_animex_home(&home_merged);
        assert_eq!(sections.len(), 2);
        assert_eq!(sections[0].title, "Trending Anime");
        assert_eq!(sections[0].items[0].id, "185660");
        assert_eq!(sections[0].items[0].title, "DAN DA DAN Season 2");
        assert_eq!(sections[0].items[0].rating, Some(8.6));

        let details_merged = serde_json::json!({
            "anilistId": 185660,
            "animeInfo": {
                "anilistId": 185660,
                "title": { "english": "DAN DA DAN: Season 2!" },
                "totalEpisodes": 12,
                "nextAiringEpisode": { "episode": 5 },
                "averageScore": 86
            }
        });
        let details = parse_animex_details(&details_merged, "185660");
        assert_eq!(details.title, "DAN DA DAN: Season 2!");
        assert_eq!(details.seasons[0].episodes.len(), 12);
        assert!(details.seasons[0].episodes[3].is_released);
        assert!(!details.seasons[0].episodes[4].is_released);
        assert_eq!(
            build_animex_watch_slug(&details_merged, "185660"),
            "dan-da-dan-season-2-185660"
        );
    }

    #[test]
    fn parses_anilist_graphql_page_response() {
        let gql = serde_json::json!({
            "data": {
                "Page": {
                    "pageInfo": { "hasNextPage": true },
                    "media": [
                        {
                            "id": 154587,
                            "title": { "english": "Frieren: Beyond Journey's End", "romaji": "Sousou no Frieren" },
                            "coverImage": { "large": "https://s4.anilist.co/frieren.jpg" },
                            "seasonYear": 2023,
                            "averageScore": 91
                        }
                    ]
                }
            }
        });
        let paged = parse_anilist_page(&gql, 1);
        assert!(paged.has_next_page);
        assert_eq!(paged.items.len(), 1);
        assert_eq!(paged.items[0].id, "154587");
        assert_eq!(paged.items[0].rating, Some(9.1));
    }

    #[test]
    fn animex_presets_and_details_external_ids() {
        let provider = AnimeXProvider::new(HttpClient::new());
        let presets = provider.get_browse_presets(MediaType::ANIME);
        let ids: Vec<&str> = presets.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(
            ids,
            vec!["trending", "popular", "latest", "top_rated", "airing", "upcoming"]
        );
        assert!(provider.get_browse_presets(MediaType::MOVIE).is_empty());

        let details_merged = serde_json::json!({
            "animeInfo": {
                "anilistId": 154587,
                "malId": 52991,
                "title": {
                    "english": "Frieren: Beyond Journey's End",
                    "romaji": "Sousou no Frieren",
                    "native": "葬送のフリーレン"
                }
            }
        });
        let details = parse_animex_details(&details_merged, "154587");
        let ext = details.external_ids.unwrap();
        assert_eq!(ext.anilist_id, Some(154587));
        assert_eq!(ext.mal_id, Some(52991));
        assert!(details.alt_titles.contains(&"Sousou no Frieren".to_string()));
        assert!(details.alt_titles.contains(&"葬送のフリーレン".to_string()));
    }
}
