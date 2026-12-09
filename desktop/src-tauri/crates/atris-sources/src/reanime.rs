use crate::flixcloud::{self, decode_sveltekit_merged};
use crate::http::HttpClient;
use crate::provider::{MediaProvider, SourceError};
use async_trait::async_trait;
use atris_core::{
    BrowseFilter, BrowsePreset, Episode, ExternalIds, HomeSection, MediaCard, MediaDetails,
    MediaType, PagedResult, ProviderManifest, Season, StreamResult,
};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub const SOURCE_ID: &str = "builtin_reanime";
pub const SITE_URL: &str = "https://reanime.cz";

pub struct ReAnimeProvider {
    http: HttpClient,
    manifest: ProviderManifest,
}

impl ReAnimeProvider {
    pub fn new(http: HttpClient) -> Self {
        Self {
            http,
            manifest: ProviderManifest {
                id: SOURCE_ID.to_string(),
                name: "ReAnime (Anime)".to_string(),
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
}

#[async_trait]
impl MediaProvider for ReAnimeProvider {
    fn manifest(&self) -> &ProviderManifest {
        &self.manifest
    }

    async fn get_home(&self) -> Result<Vec<HomeSection>, SourceError> {
        let url = format!("{SITE_URL}/api/v1/home");
        let body = self.http.get_text(&url, &Self::headers()).await?;
        let root: Value = serde_json::from_str(&body)?;
        Ok(parse_reanime_home(&root))
    }

    fn get_browse_presets(&self, media_type: MediaType) -> Vec<BrowsePreset> {
        if media_type != MediaType::ANIME {
            return Vec::new();
        }
        vec![
            BrowsePreset {
                id: "latest_aired".into(),
                label: "Latest Aired".into(),
                label_key: Some("browse.preset.latestAired".into()),
                media_types: vec![MediaType::ANIME],
                is_default: true,
            },
            BrowsePreset {
                id: "new_on_site".into(),
                label: "New on Site".into(),
                label_key: Some("browse.preset.newOnSite".into()),
                media_types: vec![MediaType::ANIME],
                is_default: false,
            },
            BrowsePreset {
                id: "trending".into(),
                label: "Trending".into(),
                label_key: Some("browse.preset.trending".into()),
                media_types: vec![MediaType::ANIME],
                is_default: false,
            },
            BrowsePreset {
                id: "all".into(),
                label: "All".into(),
                label_key: Some("browse.preset.all".into()),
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
        let preset = filter
            .as_ref()
            .and_then(|f| f.preset_id.as_deref())
            .unwrap_or("all");

        if matches!(preset, "latest_aired" | "new_on_site" | "trending") && page == 1 {
            let url = format!("{SITE_URL}/api/v1/home");
            let body = self.http.get_text(&url, &Self::headers()).await?;
            let root: Value = serde_json::from_str(&body)?;
            let data = root.get("data").unwrap_or(&root);
            let items: Vec<MediaCard> = data
                .get(preset)
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(parse_anime_card).collect())
                .unwrap_or_default();
            return Ok(PagedResult {
                items,
                page: 1,
                has_next_page: false,
            });
        }

        let offset = page.saturating_sub(1) * 24;
        let url = format!("{SITE_URL}/api/v1/search?limit=24&offset={offset}");
        let body = self.http.get_text(&url, &Self::headers()).await?;
        let root: Value = serde_json::from_str(&body)?;
        let arr = extract_items_array(&root);
        let items: Vec<MediaCard> = arr.iter().filter_map(parse_anime_card).collect();
        let has_next_page = items.len() >= 24;
        Ok(PagedResult {
            items,
            page,
            has_next_page,
        })
    }

    async fn search(&self, query: &str, page: u32) -> Result<PagedResult<MediaCard>, SourceError> {
        let offset = page.saturating_sub(1) * 24;
        let encoded = urlencoding::encode(query.trim());
        let url = format!("{SITE_URL}/api/v1/search?q={encoded}&limit=24&offset={offset}");
        let body = self.http.get_text(&url, &Self::headers()).await?;
        let root: Value = serde_json::from_str(&body)?;
        let arr = extract_items_array(&root);
        let items: Vec<MediaCard> = arr.iter().filter_map(parse_anime_card).collect();
        let has_next_page = items.len() >= 24;
        Ok(PagedResult {
            items,
            page,
            has_next_page,
        })
    }

    async fn get_details(
        &self,
        id: &str,
        _media_type: MediaType,
    ) -> Result<MediaDetails, SourceError> {
        let anime_url = format!("{SITE_URL}/api/v1/anime/{id}");
        let headers = Self::headers();
        let (anime_res, episodes_res) = tokio::join!(
            self.http.get_text(&anime_url, &headers),
            self.get_episodes(id, 1)
        );
        let body = anime_res?;
        let root: Value = serde_json::from_str(&body)?;
        let episodes = episodes_res.unwrap_or_default();
        Ok(parse_reanime_details(&root, id, episodes))
    }

    async fn get_episodes(&self, id: &str, _season: i32) -> Result<Vec<Episode>, SourceError> {
        let url = format!("{SITE_URL}/watch/{id}/__data.json?ep=1");
        let raw = self.http.get_text(&url, &Self::headers()).await?;
        let merged = decode_sveltekit_merged(&raw)?;
        Ok(parse_reanime_episodes(&merged, id))
    }

    async fn get_streams(
        &self,
        media_id: &str,
        _media_type: MediaType,
        _season: Option<i32>,
        episode: Option<i32>,
    ) -> Result<StreamResult, SourceError> {
        let ep_num = episode.unwrap_or(1);
        let anime_url = format!("{SITE_URL}/api/v1/anime/{media_id}");
        let body = self.http.get_text(&anime_url, &Self::headers()).await?;
        let root: Value = serde_json::from_str(&body)?;
        let info = root.get("data").or_else(|| root.get("anime")).unwrap_or(&root);

        let anilist_id = resolve_reanime_anilist_id(info, media_id);
        let mal_id = str_field(info, &["mal_id", "malId"])
            .or_else(|| int_field(info, &["mal_id", "malId"]).map(|n| n.to_string()))
            .unwrap_or_default();

        let flix_api = if mal_id.is_empty() {
            format!("{SITE_URL}/api/flix/{anilist_id}/{ep_num}")
        } else {
            format!("{SITE_URL}/api/flix/{anilist_id}/{ep_num}?mal={mal_id}")
        };
        let flix_raw = self.http.get_text(&flix_api, &Self::headers()).await?;
        let flix_json: Value = serde_json::from_str(&flix_raw)?;

        let server_entries = parse_reanime_servers(&flix_json);
        if !server_entries.is_empty() {
            let mut all_streams = Vec::new();
            let mut all_subs = Vec::new();
            let mut seen_sub_urls = HashSet::new();
            let mut last_err: Option<SourceError> = None;

            for (data_link, server_name, data_type) in server_entries {
                let label = if data_type.is_empty() {
                    format!("ReAnime • {server_name}")
                } else {
                    format!("ReAnime • {server_name} ({data_type})")
                };
                match flixcloud::extract_streams(&self.http, &data_link, &label).await {
                    Ok(res) => {
                        for mut s in res.streams {
                            if !data_type.is_empty() && s.audio_lang.is_none() {
                                s.audio_lang = Some(data_type.to_lowercase());
                            }
                            all_streams.push(s);
                        }
                        for sub in res.subtitles {
                            if seen_sub_urls.insert(sub.url.clone()) {
                                all_subs.push(sub);
                            }
                        }
                    }
                    Err(e) => {
                        last_err = Some(e);
                    }
                }
            }

            if !all_streams.is_empty() {
                return Ok(StreamResult {
                    streams: all_streams,
                    subtitles: all_subs,
                });
            }
            if let Some(err) = last_err {
                return Err(err);
            }
        }

        let embed_url = str_field(&flix_json, &["url", "embedUrl", "embed", "id"])
            .or_else(|| {
                flix_json
                    .get("data")
                    .and_then(|d| str_field(d, &["url", "embedUrl", "embed", "id"]))
            })
            .ok_or_else(|| SourceError::NotFound("Missing FlixCloud embed URL".to_string()))?;

        flixcloud::extract_streams(&self.http, &embed_url, "ReAnime").await
    }
}

pub fn parse_reanime_home(root: &Value) -> Vec<HomeSection> {
    let data = root.get("data").unwrap_or(root);
    let mut sections = Vec::new();
    for (key, title) in [
        ("latest_aired", "Latest Aired"),
        ("new_on_site", "New on Site"),
        ("trending", "Trending"),
    ] {
        if let Some(arr) = data.get(key).and_then(|v| v.as_array()) {
            let items: Vec<MediaCard> = arr.iter().filter_map(parse_anime_card).collect();
            if !items.is_empty() {
                sections.push(HomeSection {
                    title: title.to_string(),
                    items,
                });
            }
        }
    }
    sections
}

pub fn parse_reanime_details(root: &Value, id: &str, episodes: Vec<Episode>) -> MediaDetails {
    let info = root.get("data").or_else(|| root.get("anime")).unwrap_or(root);
    let title = extract_title(info).unwrap_or_else(|| id.to_string());
    let description = str_field(info, &["synopsis", "description", "overview"]);
    let poster_url = extract_image_url(
        info,
        &["cover_image", "coverImage", "poster", "posterUrl", "poster_url", "image"],
    );
    let backdrop_url = extract_image_url(
        info,
        &["banner_image", "bannerImage", "banner", "backdropUrl", "backdrop_url"],
    );
    let year = int_field(info, &["season_year", "seasonYear", "year"]);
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

    let anilist_id = int_field(info, &["anilist_id", "anilistId"])
        .map(|n| n as i64)
        .or_else(|| {
            str_field(info, &["anilist_id", "anilistId"]).and_then(|s| s.parse::<i64>().ok())
        });
    let mal_id = int_field(info, &["mal_id", "malId", "idMal"])
        .map(|n| n as i64)
        .or_else(|| str_field(info, &["mal_id", "malId"]).and_then(|s| s.parse::<i64>().ok()));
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
        runtime_minutes: int_field(info, &["duration", "episode_duration", "episodeDuration"]),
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

pub fn parse_reanime_servers(flix_json: &Value) -> Vec<(String, String, String)> {
    let Some(arr) = flix_json.get("servers").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut seen_links = HashSet::new();
    let mut out = Vec::new();
    for s in arr {
        let Some(link) = str_field(s, &["dataLink", "data_link", "url", "embedUrl"]) else {
            continue;
        };
        if !seen_links.insert(link.clone()) {
            continue;
        }
        let name = str_field(s, &["serverName", "server_name", "name"])
            .unwrap_or_else(|| "Server".to_string());
        let dtype = str_field(s, &["dataType", "data_type", "type"]).unwrap_or_default();
        out.push((link, name, dtype));
    }
    out
}

pub fn parse_reanime_episodes(merged: &Value, media_id: &str) -> Vec<Episode> {
    let eps_val = merged
        .get("episodes")
        .or_else(|| merged.pointer("/anime/episodes"))
        .or_else(|| merged.pointer("/data/episodes"));
    let Some(arr) = eps_val.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .enumerate()
        .map(|(idx, el)| {
            let ep_num = int_field(el, &["number", "episode", "episodeNumber", "ep"])
                .unwrap_or((idx + 1) as i32);
            let title = extract_title(el).unwrap_or_else(|| format!("Episode {ep_num}"));
            let is_released = el
                .get("playable")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            Episode {
                id: str_field(el, &["id", "slug"]).unwrap_or_else(|| format!("{media_id}_e{ep_num}")),
                season_number: 1,
                episode_number: ep_num,
                title,
                overview: str_field(el, &["overview", "description"]),
                thumbnail_url: extract_image_url(el, &["thumbnail", "image", "still"]),
                runtime_minutes: int_field(el, &["duration", "runtime"]),
                is_released,
            }
        })
        .collect()
}

fn extract_items_array(root: &Value) -> Vec<Value> {
    root.get("items")
        .or_else(|| root.get("results"))
        .or_else(|| root.get("data"))
        .or_else(|| root.pointer("/data/items"))
        .or_else(|| root.pointer("/data/results"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default()
}

pub fn parse_anime_card(val: &Value) -> Option<MediaCard> {
    let id = str_field(val, &["anime_id", "slug", "id"])
        .or_else(|| int_field(val, &["anime_id", "id"]).map(|n| n.to_string()))?;
    let title = extract_title(val)?;
    Some(MediaCard {
        id,
        source_id: SOURCE_ID.to_string(),
        title,
        poster_url: extract_image_url(
            val,
            &["cover_image", "coverImage", "poster", "posterUrl", "poster_url", "image"],
        ),
        backdrop_url: extract_image_url(
            val,
            &["banner_image", "bannerImage", "banner", "backdropUrl", "backdrop_url"],
        ),
        r#type: MediaType::ANIME,
        year: int_field(val, &["season_year", "seasonYear", "year"]),
        rating: extract_rating(val),
        subtitle: str_field(val, &["episode_label", "episodeLabel", "latestEpisode"]),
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
            for k in ["english", "user_preferred", "userPreferred", "romaji", "native"] {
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
    let mut seen = HashSet::new();
    seen.insert(primary.trim().to_lowercase());
    let mut push = |s: &str| {
        let trimmed = s.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_lowercase()) {
            out.push(trimmed.to_string());
        }
    };
    if let Some(obj) = val.get("title").and_then(|v| v.as_object()) {
        for k in ["english", "romaji", "native", "user_preferred", "userPreferred"] {
            if let Some(s) = obj.get(k).and_then(|v| v.as_str()) {
                push(s);
            }
        }
    }
    for k in ["titleEnglish", "titleRomaji", "titleNative", "title_english", "title_romaji"] {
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
                for sub_k in ["extra_large", "extraLarge", "large", "medium", "url"] {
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
    for k in [
        "average_score",
        "averageScore",
        "mal_score",
        "malScore",
        "score",
        "rating",
    ] {
        if let Some(n) = val.get(k).and_then(|v| v.as_f64()) {
            return Some(if n > 10.0 { n / 10.0 } else { n });
        }
    }
    None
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

fn resolve_reanime_anilist_id(info: &Value, media_id: &str) -> String {
    int_field(info, &["anilist_id", "anilistId"])
        .map(|n| n.to_string())
        .or_else(|| str_field(info, &["anilist_id", "anilistId"]))
        .or_else(|| str_field(info, &["anime_id", "id"]))
        .unwrap_or_else(|| media_id.to_string())
}

fn int_field(val: &Value, keys: &[&str]) -> Option<i32> {
    for k in keys {
        if let Some(n) = val.get(*k).and_then(|v| v.as_i64()) {
            return Some(n as i32);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_reanime_episodes_with_playable_flag() {
        let merged = serde_json::json!({
            "episodes": [
                {"id": "ep1", "number": 1, "title": "Ep 1", "playable": true},
                {"id": "ep2", "number": 2, "title": "Ep 2", "playable": false}
            ]
        });
        let eps = parse_reanime_episodes(&merged, "solo-leveling");
        assert_eq!(eps.len(), 2);
        assert!(eps[0].is_released);
        assert!(!eps[1].is_released);
    }

    #[test]
    fn parses_live_reanime_snake_case_home_details_and_servers() {
        let home_json = serde_json::json!({
            "latest_aired": [
                {
                    "anime_id": "solo-leveling-2",
                    "title": { "english": "Solo Leveling Season 2", "user_preferred": "Ore dake Level Up na Ken" },
                    "cover_image": { "extra_large": "https://cdn.reanime.cz/xl.jpg" },
                    "banner_image": "https://cdn.reanime.cz/banner.jpg",
                    "season_year": 2025,
                    "average_score": 88
                }
            ]
        });
        let sections = parse_reanime_home(&home_json);
        assert_eq!(sections.len(), 1);
        assert_eq!(sections[0].items[0].id, "solo-leveling-2");
        assert_eq!(sections[0].items[0].title, "Solo Leveling Season 2");
        assert_eq!(
            sections[0].items[0].poster_url.as_deref(),
            Some("https://cdn.reanime.cz/xl.jpg")
        );
        assert_eq!(sections[0].items[0].year, Some(2025));
        assert_eq!(sections[0].items[0].rating, Some(8.8));

        let flix_json = serde_json::json!({
            "success": true,
            "servers": [
                {"serverName": "HD-1", "dataLink": "https://flixcloud.cc/e/111?v=1", "dataType": "sub"},
                {"serverName": "HD-1", "dataLink": "https://flixcloud.cc/e/111?v=1", "dataType": "sub"},
                {"serverName": "HD-2", "dataLink": "https://flixcloud.cc/e/222?v=1", "dataType": "dub"}
            ]
        });
        let servers = parse_reanime_servers(&flix_json);
        assert_eq!(servers.len(), 2);
        assert_eq!(servers[0].0, "https://flixcloud.cc/e/111?v=1");
        assert_eq!(servers[1].2, "dub");
    }

    #[test]
    fn resolves_integer_anilist_id_before_string_anime_id() {
        let info = serde_json::json!({
            "anime_id": "overgeared-vc4j78",
            "anilist_id": 212888
        });
        assert_eq!(
            resolve_reanime_anilist_id(&info, "overgeared-vc4j78"),
            "212888"
        );

        let string_anilist = serde_json::json!({
            "anime_id": "some-slug",
            "anilist_id": "998877"
        });
        assert_eq!(
            resolve_reanime_anilist_id(&string_anilist, "some-slug"),
            "998877"
        );

        let fallback_slug = serde_json::json!({
            "anime_id": "only-slug"
        });
        assert_eq!(
            resolve_reanime_anilist_id(&fallback_slug, "media-id"),
            "only-slug"
        );
    }

    #[test]
    fn reanime_presets_and_details_external_ids() {
        let provider = ReAnimeProvider::new(HttpClient::new());
        let presets = provider.get_browse_presets(MediaType::ANIME);
        let ids: Vec<&str> = presets.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, vec!["latest_aired", "new_on_site", "trending", "all"]);
        assert!(provider.get_browse_presets(MediaType::MOVIE).is_empty());

        let root = serde_json::json!({
            "data": {
                "anime_id": "solo-leveling",
                "anilist_id": 151807,
                "mal_id": 52299,
                "title": {
                    "english": "Solo Leveling",
                    "romaji": "Ore dake Level Up na Ken"
                }
            }
        });
        let details = parse_reanime_details(&root, "solo-leveling", Vec::new());
        let ext = details.external_ids.unwrap();
        assert_eq!(ext.anilist_id, Some(151807));
        assert_eq!(ext.mal_id, Some(52299));
        assert!(details
            .alt_titles
            .contains(&"Ore dake Level Up na Ken".to_string()));
    }
}
