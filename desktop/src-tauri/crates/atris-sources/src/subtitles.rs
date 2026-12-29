use crate::http::HttpClient;
use crate::provider::SourceError;
use atris_core::{MediaType, SubtitleFormat, SubtitleTrack};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

const MAX_EXTERNAL_SUBTITLES: usize = 25;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalSubtitleQuery {
    pub title: String,
    pub media_type: MediaType,
    pub season: Option<i32>,
    pub episode: Option<i32>,
    pub anilist_id: Option<i64>,
    pub imdb_id: Option<String>,
    pub lang: Option<String>,
}

pub async fn search_external_subtitles(
    http: &HttpClient,
    query: &ExternalSubtitleQuery,
) -> Result<Vec<SubtitleTrack>, SourceError> {
    if query.media_type == MediaType::LIVE {
        return Ok(Vec::new());
    }

    let target_lang = query
        .lang
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("tr")
        .to_ascii_lowercase();

    let imdb_id = resolve_imdb_id(http, query).await;
    let Some(imdb_id) = imdb_id else {
        return Ok(Vec::new());
    };

    let vidy_url = build_vidy_url(&imdb_id, query.media_type, query.season, query.episode);
    let opensub_url =
        build_opensubtitles_url(&imdb_id, query.media_type, query.season, query.episode);

    let headers = HashMap::new();
    let (vidy_res, opensub_res) = tokio::join!(
        http.get_text(&vidy_url, &headers),
        http.get_text(&opensub_url, &headers)
    );

    let mut tracks = Vec::new();
    if let Ok(raw) = opensub_res {
        tracks.extend(parse_opensubtitles_v3_subtitles(&raw, &target_lang));
    }
    if let Ok(raw) = vidy_res {
        tracks.extend(parse_vidy_subtitles(&raw, &target_lang));
    }

    let mut seen_urls = HashSet::new();
    tracks.retain(|track| {
        let key = track.url.trim().to_string();
        !key.is_empty() && seen_urls.insert(key)
    });
    tracks.truncate(MAX_EXTERNAL_SUBTITLES);

    Ok(tracks)
}

async fn resolve_imdb_id(http: &HttpClient, query: &ExternalSubtitleQuery) -> Option<String> {
    if let Some(imdb) = query.imdb_id.as_deref().and_then(normalize_imdb_id) {
        return Some(imdb);
    }

    let headers = HashMap::new();
    if let Some(aid) = query.anilist_id {
        let url = format!("https://api.ani.zip/mappings?anilist_id={aid}");
        if let Ok(raw) = http.get_text(&url, &headers).await {
            if let Some(imdb) = parse_anizip_imdb_id(&raw) {
                return Some(imdb);
            }
        }
    }

    let trimmed_title = query.title.trim();
    if !trimmed_title.is_empty() {
        let catalog = cinemeta_catalog_type(query.media_type);
        let encoded = urlencoding::encode(trimmed_title);
        let url = format!("https://v3-cinemeta.strem.io/catalog/{catalog}/top/search={encoded}.json");
        if let Ok(raw) = http.get_text(&url, &headers).await {
            if let Some(imdb) = parse_cinemeta_imdb_id(&raw, trimmed_title) {
                return Some(imdb);
            }
        }
    }

    None
}

fn cinemeta_catalog_type(media_type: MediaType) -> &'static str {
    match media_type {
        MediaType::MOVIE => "movie",
        MediaType::TV | MediaType::ANIME | MediaType::LIVE => "series",
    }
}

fn build_vidy_url(
    imdb_id: &str,
    media_type: MediaType,
    season: Option<i32>,
    episode: Option<i32>,
) -> String {
    match (media_type, episode) {
        (MediaType::TV | MediaType::ANIME, Some(ep)) => {
            let s = season.unwrap_or(1);
            format!("https://subtitles.vidy.st/search?id={imdb_id}&season={s}&episode={ep}")
        }
        _ => format!("https://subtitles.vidy.st/search?id={imdb_id}"),
    }
}

fn build_opensubtitles_url(
    imdb_id: &str,
    media_type: MediaType,
    season: Option<i32>,
    episode: Option<i32>,
) -> String {
    let kind = cinemeta_catalog_type(media_type);
    let suffix = match (media_type, episode) {
        (MediaType::TV | MediaType::ANIME, Some(ep)) => {
            let s = season.unwrap_or(1);
            format!(":{s}:{ep}")
        }
        _ => String::new(),
    };
    format!("https://opensubtitles-v3.strem.io/subtitles/{kind}/{imdb_id}{suffix}.json")
}

pub(crate) fn normalize_imdb_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.starts_with("tt")
        && trimmed.len() > 2
        && trimmed[2..].chars().all(|c| c.is_ascii_digit())
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

pub(crate) fn parse_anizip_imdb_id(raw: &str) -> Option<String> {
    let val: Value = serde_json::from_str(raw).ok()?;
    val.get("mappings")
        .and_then(|m| m.get("imdb_id"))
        .and_then(|v| v.as_str())
        .and_then(normalize_imdb_id)
}

pub(crate) fn parse_cinemeta_imdb_id(raw: &str, title: &str) -> Option<String> {
    let val: Value = serde_json::from_str(raw).ok()?;
    let metas = val.get("metas")?.as_array()?;
    let target_title = title.trim();

    let mut first_valid: Option<String> = None;
    for meta in metas {
        let candidate_id = meta
            .get("imdb_id")
            .and_then(|v| v.as_str())
            .and_then(normalize_imdb_id)
            .or_else(|| {
                meta.get("id")
                    .and_then(|v| v.as_str())
                    .and_then(normalize_imdb_id)
            });

        let Some(imdb) = candidate_id else {
            continue;
        };

        if let Some(name) = meta.get("name").and_then(|v| v.as_str()) {
            if name.trim().eq_ignore_ascii_case(target_title) {
                return Some(imdb);
            }
        }

        if first_valid.is_none() {
            first_valid = Some(imdb);
        }
    }

    first_valid
}

pub(crate) fn parse_vidy_subtitles(raw: &str, target_lang: &str) -> Vec<SubtitleTrack> {
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let items = if let Some(arr) = val.as_array() {
        arr.as_slice()
    } else if let Some(arr) = val
        .get("subtitles")
        .or_else(|| val.get("results"))
        .or_else(|| val.get("data"))
        .and_then(|v| v.as_array())
    {
        arr.as_slice()
    } else {
        return Vec::new();
    };

    items
        .iter()
        .filter_map(|item| parse_subtitle_entry(item, target_lang, "Vidy"))
        .collect()
}

pub(crate) fn parse_opensubtitles_v3_subtitles(raw: &str, target_lang: &str) -> Vec<SubtitleTrack> {
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let Some(items) = val.get("subtitles").and_then(|v| v.as_array()) else {
        return Vec::new();
    };

    items
        .iter()
        .filter_map(|item| parse_subtitle_entry(item, target_lang, "OpenSubtitles"))
        .collect()
}

fn parse_subtitle_entry(
    item: &Value,
    target_lang: &str,
    provider_name: &str,
) -> Option<SubtitleTrack> {
    let url = ["url", "link", "downloadUrl"]
        .iter()
        .find_map(|key| item.get(*key).and_then(|v| v.as_str()))
        .map(str::trim)
        .filter(|u| u.starts_with("https://") || u.starts_with("http://"))?;

    let lang_candidates = [
        "lang",
        "language",
        "languageCode",
        "iso639",
        "SubLanguageID",
        "display",
    ];
    let is_all = matches!(target_lang.trim(), "all" | "*");
    let first_lang_candidate = lang_candidates
        .iter()
        .filter_map(|key| item.get(*key).and_then(|v| v.as_str()))
        .map(str::trim)
        .find(|s| !s.is_empty());

    if !is_all {
        let matched_lang = lang_candidates
            .iter()
            .filter_map(|key| item.get(*key).and_then(|v| v.as_str()))
            .any(|candidate| matches_language(candidate, target_lang));

        if !matched_lang {
            return None;
        }
    }

    let release = ["release", "fileName", "filename", "SubFileName", "title", "name"]
        .iter()
        .find_map(|key| item.get(*key).and_then(|v| v.as_str()))
        .map(str::trim)
        .filter(|s| {
            if s.is_empty() {
                return false;
            }
            if is_all {
                first_lang_candidate
                    .map(|lang| !matches_language(s, lang))
                    .unwrap_or(true)
            } else {
                !matches_language(s, target_lang)
            }
        });

    let explicit_format = ["format", "ext"]
        .iter()
        .find_map(|key| item.get(*key).and_then(|v| v.as_str()));

    let track_lang = if is_all {
        first_lang_candidate
            .and_then(|c| canonical_lang_entry(c).map(|e| e.iso1).or(Some(c)))
            .unwrap_or("und")
            .to_lowercase()
    } else {
        canonical_lang_entry(target_lang)
            .map(|e| e.iso1.to_string())
            .unwrap_or_else(|| target_lang.trim().to_lowercase())
    };

    let format = detect_subtitle_format(explicit_format, url, release);
    let label = build_subtitle_label(&track_lang, release, provider_name);

    Some(SubtitleTrack {
        url: url.to_string(),
        fallback_urls: Vec::new(),
        language: track_lang,
        label,
        format,
        headers: HashMap::new(),
        is_external: true,
    })
}

struct LangAliasEntry {
    iso1: &'static str,
    display: &'static str,
    aliases: &'static [&'static str],
}

const LANG_ALIAS_TABLE: &[LangAliasEntry] = &[
    LangAliasEntry {
        iso1: "tr",
        display: "Türkçe",
        aliases: &["tr", "tur", "turkish", "türkçe", "turkce"],
    },
    LangAliasEntry {
        iso1: "en",
        display: "English",
        aliases: &["en", "eng", "english"],
    },
    LangAliasEntry {
        iso1: "de",
        display: "Deutsch",
        aliases: &["de", "ger", "deu", "german", "deutsch"],
    },
    LangAliasEntry {
        iso1: "fr",
        display: "Français",
        aliases: &["fr", "fre", "fra", "french", "français", "francais"],
    },
    LangAliasEntry {
        iso1: "es",
        display: "Español",
        aliases: &["es", "spa", "spanish", "español", "espanol"],
    },
    LangAliasEntry {
        iso1: "ja",
        display: "Japanese",
        aliases: &["ja", "jpn", "japanese"],
    },
    LangAliasEntry {
        iso1: "ar",
        display: "Arabic",
        aliases: &["ar", "ara", "arabic"],
    },
    LangAliasEntry {
        iso1: "pt",
        display: "Portuguese",
        aliases: &["pt", "por", "portuguese"],
    },
    LangAliasEntry {
        iso1: "it",
        display: "Italian",
        aliases: &["it", "ita", "italian"],
    },
    LangAliasEntry {
        iso1: "ru",
        display: "Russian",
        aliases: &["ru", "rus", "russian"],
    },
    LangAliasEntry {
        iso1: "ko",
        display: "Korean",
        aliases: &["ko", "kor", "korean"],
    },
    LangAliasEntry {
        iso1: "zh",
        display: "Chinese",
        aliases: &["zh", "chi", "zho", "chinese"],
    },
    LangAliasEntry {
        iso1: "nl",
        display: "Dutch",
        aliases: &["nl", "dut", "nld", "dutch"],
    },
    LangAliasEntry {
        iso1: "pl",
        display: "Polish",
        aliases: &["pl", "pol", "polish"],
    },
];

fn canonical_lang_entry(raw: &str) -> Option<&'static LangAliasEntry> {
    let norm = raw.trim().to_lowercase();
    if norm.is_empty() {
        return None;
    }
    let base = norm.split(['-', '_']).next().unwrap_or(&norm);
    LANG_ALIAS_TABLE
        .iter()
        .find(|entry| entry.aliases.iter().any(|&a| a == norm || a == base))
}

pub(crate) fn matches_language(candidate: &str, target_lang: &str) -> bool {
    let norm = candidate.trim().to_lowercase();
    if norm.is_empty() {
        return false;
    }
    let target = target_lang.trim().to_lowercase();
    if target == "all" || target == "*" {
        return true;
    }
    if let Some(target_entry) = canonical_lang_entry(&target) {
        if let Some(cand_entry) = canonical_lang_entry(&norm) {
            return cand_entry.iso1 == target_entry.iso1;
        }
        return false;
    }
    norm == target
        || norm.starts_with(&format!("{target}-"))
        || norm.starts_with(&format!("{target}_"))
}

pub(crate) fn detect_subtitle_format(
    explicit_format: Option<&str>,
    url: &str,
    release_name: Option<&str>,
) -> SubtitleFormat {
    if let Some(fmt) = explicit_format {
        match fmt.trim().trim_start_matches('.').to_ascii_lowercase().as_str() {
            "vtt" | "webvtt" => return SubtitleFormat::VTT,
            "ass" | "ssa" => return SubtitleFormat::ASS,
            "srt" | "subrip" => return SubtitleFormat::SRT,
            _ => {}
        }
    }

    let path = url.split(['?', '#']).next().unwrap_or(url).to_ascii_lowercase();
    if path.ends_with(".vtt") {
        return SubtitleFormat::VTT;
    }
    if path.ends_with(".ass") || path.ends_with(".ssa") {
        return SubtitleFormat::ASS;
    }
    if path.ends_with(".srt") {
        return SubtitleFormat::SRT;
    }

    if let Some(rel) = release_name {
        let lower = rel.to_ascii_lowercase();
        if lower.ends_with(".vtt") {
            return SubtitleFormat::VTT;
        }
        if lower.ends_with(".ass") || lower.ends_with(".ssa") {
            return SubtitleFormat::ASS;
        }
    }

    SubtitleFormat::SRT
}

fn build_subtitle_label(
    target_lang: &str,
    release: Option<&str>,
    provider_name: &str,
) -> String {
    let lang_prefix = canonical_lang_entry(target_lang)
        .map(|entry| entry.display.to_string())
        .unwrap_or_else(|| target_lang.trim().to_ascii_uppercase());
    match release {
        Some(rel) => format!("{lang_prefix} · {rel} ({provider_name})"),
        None => format!("{lang_prefix} ({provider_name})"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_imdb_id_from_anizip_mappings() {
        let json = r#"{
            "titles": { "en": "Attack on Titan" },
            "mappings": {
                "anilist_id": 16498,
                "mal_id": 16498,
                "imdb_id": "tt2560140"
            }
        }"#;
        assert_eq!(parse_anizip_imdb_id(json).as_deref(), Some("tt2560140"));

        let missing = r#"{"mappings":{"anilist_id":1,"imdb_id":null}}"#;
        assert_eq!(parse_anizip_imdb_id(missing), None);

        let invalid = r#"{"mappings":{"imdb_id":"not-imdb"}}"#;
        assert_eq!(parse_anizip_imdb_id(invalid), None);
    }

    #[test]
    fn parses_cinemeta_preferring_exact_case_insensitive_title() {
        let json = r#"{
            "metas": [
                { "id": "tt1111111", "name": "Inception: The Cobol Job" },
                { "id": "tmdb:999", "imdb_id": "tt1375666", "name": "inception" }
            ]
        }"#;
        assert_eq!(
            parse_cinemeta_imdb_id(json, "Inception").as_deref(),
            Some("tt1375666")
        );

        let fallback_json = r#"{
            "metas": [
                { "id": "kitsu:10", "name": "No Imdb" },
                { "id": "tt0944947", "name": "Game of Thrones (2011)" }
            ]
        }"#;
        assert_eq!(
            parse_cinemeta_imdb_id(fallback_json, "Game of Thrones").as_deref(),
            Some("tt0944947")
        );
    }

    #[test]
    fn parses_vidy_subtitles_and_filters_turkish() {
        let json = r#"[
            {
                "url": "https://subtitles.vidy.st/sub/1.srt",
                "lang": "en",
                "display": "English",
                "release": "Movie.2024.1080p.WEB"
            },
            {
                "url": "https://subtitles.vidy.st/sub/2.vtt",
                "lang": "tr",
                "display": "Turkish",
                "release": "Movie.2024.1080p.TR",
                "format": "vtt"
            },
            {
                "url": "https://subtitles.vidy.st/sub/3.ass",
                "language": "Turkish",
                "release": "Fansub.v2"
            }
        ]"#;

        let tracks = parse_vidy_subtitles(json, "tr");
        assert_eq!(tracks.len(), 2);
        assert_eq!(tracks[0].url, "https://subtitles.vidy.st/sub/2.vtt");
        assert_eq!(tracks[0].format, SubtitleFormat::VTT);
        assert_eq!(tracks[0].language, "tr");
        assert!(tracks[0].is_external);
        assert_eq!(tracks[0].label, "Türkçe · Movie.2024.1080p.TR (Vidy)");

        assert_eq!(tracks[1].url, "https://subtitles.vidy.st/sub/3.ass");
        assert_eq!(tracks[1].format, SubtitleFormat::ASS);
        assert_eq!(tracks[1].label, "Türkçe · Fansub.v2 (Vidy)");
    }

    #[test]
    fn parses_opensubtitles_v3_and_filters_tur_case_insensitively() {
        let json = r#"{
            "subtitles": [
                {
                    "id": "101",
                    "url": "https://opensubtitles-v3.strem.io/subtitles/101.srt",
                    "lang": "eng",
                    "title": "English.Release"
                },
                {
                    "id": "102",
                    "url": "https://opensubtitles-v3.strem.io/subtitles/102.srt",
                    "lang": "TUR",
                    "SubFileName": "Dune.Part.Two.2024.BluRay"
                },
                {
                    "id": "103",
                    "url": "https://opensubtitles-v3.strem.io/subtitles/103.srt",
                    "lang": "tr"
                }
            ]
        }"#;

        let tracks = parse_opensubtitles_v3_subtitles(json, "tr");
        assert_eq!(tracks.len(), 2);
        assert_eq!(tracks[0].format, SubtitleFormat::SRT);
        assert!(tracks[0].is_external);
        assert_eq!(
            tracks[0].label,
            "Türkçe · Dune.Part.Two.2024.BluRay (OpenSubtitles)"
        );
        assert_eq!(tracks[1].label, "Türkçe (OpenSubtitles)");
    }

    #[test]
    fn builds_expected_provider_urls() {
        assert_eq!(
            build_vidy_url("tt1234567", MediaType::MOVIE, Some(1), Some(2)),
            "https://subtitles.vidy.st/search?id=tt1234567"
        );
        assert_eq!(
            build_vidy_url("tt1234567", MediaType::TV, None, Some(5)),
            "https://subtitles.vidy.st/search?id=tt1234567&season=1&episode=5"
        );
        assert_eq!(
            build_opensubtitles_url("tt1234567", MediaType::MOVIE, None, None),
            "https://opensubtitles-v3.strem.io/subtitles/movie/tt1234567.json"
        );
        assert_eq!(
            build_opensubtitles_url("tt1234567", MediaType::ANIME, Some(2), Some(12)),
            "https://opensubtitles-v3.strem.io/subtitles/series/tt1234567:2:12.json"
        );
    }

    #[test]
    fn matches_language_supports_iso_aliases_and_wildcards() {
        assert!(matches_language("türkçe", "tr"));
        assert!(matches_language("TUR", "turkish"));
        assert!(matches_language("en-US", "eng"));
        assert!(matches_language("ger", "de"));
        assert!(matches_language("deu", "deutsch"));
        assert!(matches_language("fre", "français"));
        assert!(matches_language("fra", "french"));
        assert!(matches_language("spa", "español"));
        assert!(matches_language("jpn", "ja"));
        assert!(matches_language("ara", "arabic"));
        assert!(matches_language("por", "pt-BR"));
        assert!(matches_language("ita", "it"));
        assert!(matches_language("rus", "russian"));
        assert!(matches_language("kor", "ko"));
        assert!(matches_language("chi", "zh"));
        assert!(matches_language("zho", "chinese"));
        assert!(matches_language("dut", "nl"));
        assert!(matches_language("nld", "dutch"));
        assert!(matches_language("pol", "polish"));
        assert!(!matches_language("en", "tr"));
        assert!(!matches_language("", "all"));
        assert!(matches_language("ja", "all"));
        assert!(matches_language("es", "*"));
    }

    #[test]
    fn build_subtitle_label_uses_display_names_for_aliases() {
        assert_eq!(
            build_subtitle_label("ger", Some("Movie.2024"), "OpenSubtitles"),
            "Deutsch · Movie.2024 (OpenSubtitles)"
        );
        assert_eq!(
            build_subtitle_label("fre", None, "Vidy"),
            "Français (Vidy)"
        );
        assert_eq!(
            build_subtitle_label("spa", None, "Vidy"),
            "Español (Vidy)"
        );
        assert_eq!(
            build_subtitle_label("zho", None, "OpenSubtitles"),
            "Chinese (OpenSubtitles)"
        );
    }

    #[test]
    fn parses_all_languages_when_target_is_all_or_star() {
        let json = r#"[
            {
                "url": "https://subtitles.vidy.st/sub/1.srt",
                "lang": "ger",
                "release": "Movie.2024.DE"
            },
            {
                "url": "https://subtitles.vidy.st/sub/2.srt",
                "lang": "jpn",
                "release": "Movie.2024.JA"
            }
        ]"#;

        let all_tracks = parse_vidy_subtitles(json, "all");
        assert_eq!(all_tracks.len(), 2);
        assert_eq!(all_tracks[0].language, "de");
        assert_eq!(all_tracks[0].label, "Deutsch · Movie.2024.DE (Vidy)");
        assert_eq!(all_tracks[1].language, "ja");
        assert_eq!(all_tracks[1].label, "Japanese · Movie.2024.JA (Vidy)");

        let star_tracks = parse_vidy_subtitles(json, "*");
        assert_eq!(star_tracks.len(), 2);
    }
}
