use atris_core::{
    AppPreferences, CanonicalMedia, CloudSyncStatus, ExternalIds, InstalledSource, MediaSourceLink,
    MediaType, PairedDevice, SourceDriverType, SourceRepository, SourceSwitchResult, SyncPayload,
    SyncSummary, WatchProgress, WatchProgressPolicy, WatchlistItem, WatchlistTrackingPolicy,
};
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

const DEVICE_LOCAL_PREF_KEYS: &[&str] = &[
    "playerEngine",
    "hardwareDecoding",
    "preferredQuality",
    "playerLayout",
    "ambientVideo",
    "subtitleAppearance",
    "hasSeenCategoryOrderHint",
    "manualAudioSync",
    "audioSyncOffsetMs",
];

#[derive(Debug, thiserror::Error)]
pub enum StorageError {
    #[error("sqlite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("storage mutex poisoned")]
    LockPoisoned,
}

#[derive(Debug, Clone, Default)]
pub struct CloudSession {
    pub email: Option<String>,
    pub user_id: Option<String>,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub expires_at: Option<i64>,
    pub last_synced_at: Option<i64>,
    pub last_error: Option<String>,
}

impl CloudSession {
    pub fn to_status(&self) -> CloudSyncStatus {
        let signed_in = self
            .access_token
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty());
        CloudSyncStatus {
            signed_in,
            email: self.email.clone(),
            user_id: self.user_id.clone(),
            last_synced_at: self.last_synced_at,
            last_error: self.last_error.clone(),
        }
    }
}

#[derive(Clone)]
pub struct AtrisStorage {
    conn: Arc<Mutex<Connection>>,
}

impl AtrisStorage {
    pub fn open(path: &Path) -> Result<Self, StorageError> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;",
        )?;
        let storage = Self {
            conn: Arc::new(Mutex::new(conn)),
        };
        storage.init_schema()?;
        Ok(storage)
    }

    pub fn open_in_memory() -> Result<Self, StorageError> {
        let conn = Connection::open_in_memory()?;
        let storage = Self {
            conn: Arc::new(Mutex::new(conn)),
        };
        storage.init_schema()?;
        Ok(storage)
    }

    fn lock(&self) -> Result<MutexGuard<'_, Connection>, StorageError> {
        self.conn.lock().map_err(|_| StorageError::LockPoisoned)
    }

    fn init_schema(&self) -> Result<(), StorageError> {
        let conn = self.lock()?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS installed_sources (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                version TEXT NOT NULL,
                base_url TEXT NOT NULL,
                manifest_url TEXT,
                driver_type TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                is_built_in INTEGER NOT NULL DEFAULT 0,
                supported_types TEXT NOT NULL,
                languages TEXT NOT NULL,
                raw_config TEXT,
                added_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS watch_progress (
                key_id TEXT PRIMARY KEY,
                media_id TEXT NOT NULL,
                source_id TEXT NOT NULL,
                type TEXT NOT NULL,
                title TEXT NOT NULL,
                poster_url TEXT,
                season_number INTEGER,
                episode_number INTEGER,
                position_ms INTEGER NOT NULL DEFAULT 0,
                duration_ms INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL DEFAULT 0,
                is_completed INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_watch_progress_media
                ON watch_progress (source_id, media_id, updated_at DESC);

            CREATE TABLE IF NOT EXISTS watchlist (
                key_id TEXT PRIMARY KEY,
                media_id TEXT NOT NULL,
                source_id TEXT NOT NULL,
                type TEXT NOT NULL,
                title TEXT NOT NULL,
                poster_url TEXT,
                year INTEGER,
                rating REAL,
                added_at INTEGER NOT NULL,
                last_watched_season INTEGER,
                last_watched_episode INTEGER,
                known_episode_count INTEGER NOT NULL DEFAULT 0,
                latest_available_season INTEGER,
                latest_available_episode INTEGER,
                latest_episode_count INTEGER NOT NULL DEFAULT 0,
                has_new_episode INTEGER NOT NULL DEFAULT 0,
                unwatched_ahead_count INTEGER NOT NULL DEFAULT 0,
                last_checked_at INTEGER NOT NULL DEFAULT 0,
                cached_released_episodes_json TEXT
            );

            CREATE TABLE IF NOT EXISTS schema_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS preferences (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                json TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS paired_devices (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                host TEXT NOT NULL,
                port INTEGER NOT NULL,
                token TEXT NOT NULL,
                last_synced_at INTEGER,
                platform TEXT
            );

            CREATE TABLE IF NOT EXISTS sync_server_tokens (
                token TEXT PRIMARY KEY,
                peer_name TEXT,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS source_repositories (
                url TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT,
                homepage TEXT,
                version TEXT,
                cached_index_json TEXT,
                added_at INTEGER NOT NULL,
                last_synced_at INTEGER NOT NULL DEFAULT 0,
                last_error TEXT
            );

            CREATE TABLE IF NOT EXISTS canonical_media (
                canonical_id TEXT PRIMARY KEY,
                media_type TEXT NOT NULL,
                primary_title TEXT NOT NULL,
                alt_titles_json TEXT NOT NULL DEFAULT '[]',
                anilist_id INTEGER,
                mal_id INTEGER,
                tmdb_id INTEGER,
                imdb_id TEXT,
                livechart_id INTEGER,
                poster_url TEXT,
                year INTEGER,
                preferred_source_id TEXT,
                preferred_media_id TEXT,
                updated_at INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_canonical_media_anilist
                ON canonical_media (anilist_id);
            CREATE INDEX IF NOT EXISTS idx_canonical_media_mal
                ON canonical_media (mal_id);
            CREATE INDEX IF NOT EXISTS idx_canonical_media_tmdb
                ON canonical_media (tmdb_id, media_type);
            CREATE INDEX IF NOT EXISTS idx_canonical_media_imdb
                ON canonical_media (imdb_id);

            CREATE TABLE IF NOT EXISTS media_source_links (
                source_id TEXT NOT NULL,
                media_id TEXT NOT NULL,
                canonical_id TEXT NOT NULL,
                media_type TEXT NOT NULL,
                source_title TEXT NOT NULL,
                match_kind TEXT NOT NULL DEFAULT 'manual',
                episode_offset INTEGER NOT NULL DEFAULT 0,
                linked_at INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (source_id, media_id)
            );
            CREATE INDEX IF NOT EXISTS idx_media_source_links_canonical
                ON media_source_links (canonical_id);

            CREATE TABLE IF NOT EXISTS anime_schedule_cache (
                cache_key TEXT PRIMARY KEY,
                payload_json TEXT NOT NULL,
                fetched_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS cloud_sync_state (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                email TEXT,
                user_id TEXT,
                access_token TEXT,
                refresh_token TEXT,
                expires_at INTEGER,
                last_synced_at INTEGER,
                last_error TEXT
            );

            CREATE TABLE IF NOT EXISTS sync_tombstones (
                entity_type TEXT NOT NULL,
                entity_key TEXT NOT NULL,
                deleted_at INTEGER NOT NULL,
                PRIMARY KEY (entity_type, entity_key)
            );",
        )?;

        // Safely migrate existing paired_devices tables missing platform.
        let mut existing_pd_cols = HashSet::new();
        {
            let mut stmt = conn.prepare("PRAGMA table_info(paired_devices)")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
            for col in rows {
                existing_pd_cols.insert(col?);
            }
        }
        if !existing_pd_cols.contains("platform") {
            conn.execute("ALTER TABLE paired_devices ADD COLUMN platform TEXT", [])?;
        }

        // Safely migrate existing watch_progress tables missing canonical_id.
        let mut existing_wp_cols = HashSet::new();
        {
            let mut stmt = conn.prepare("PRAGMA table_info(watch_progress)")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
            for col in rows {
                existing_wp_cols.insert(col?);
            }
        }
        if !existing_wp_cols.contains("canonical_id") {
            conn.execute("ALTER TABLE watch_progress ADD COLUMN canonical_id TEXT", [])?;
        }
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_watch_progress_canonical
             ON watch_progress (canonical_id, updated_at DESC)",
            [],
        )?;

        // Safely migrate existing installed_sources tables missing the new repository/metadata columns.
        let mut existing_source_cols = HashSet::new();
        {
            let mut stmt = conn.prepare("PRAGMA table_info(installed_sources)")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
            for col in rows {
                existing_source_cols.insert(col?);
            }
        }
        for (col_name, col_def) in [
            ("repo_url", "TEXT"),
            ("sha256", "TEXT"),
            ("status", "TEXT"),
            ("playback_mode", "TEXT"),
        ] {
            if !existing_source_cols.contains(col_name) {
                conn.execute(
                    &format!("ALTER TABLE installed_sources ADD COLUMN {col_name} {col_def}"),
                    [],
                )?;
            }
        }

        // Safely migrate existing watchlist tables missing the new tracking columns.
        let mut existing_cols = HashSet::new();
        {
            let mut stmt = conn.prepare("PRAGMA table_info(watchlist)")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
            for col in rows {
                existing_cols.insert(col?);
            }
        }
        let migrations = [
            ("last_watched_season", "INTEGER"),
            ("last_watched_episode", "INTEGER"),
            ("known_episode_count", "INTEGER NOT NULL DEFAULT 0"),
            ("latest_available_season", "INTEGER"),
            ("latest_available_episode", "INTEGER"),
            ("latest_episode_count", "INTEGER NOT NULL DEFAULT 0"),
            ("has_new_episode", "INTEGER NOT NULL DEFAULT 0"),
            ("unwatched_ahead_count", "INTEGER NOT NULL DEFAULT 0"),
            ("last_checked_at", "INTEGER NOT NULL DEFAULT 0"),
            ("cached_released_episodes_json", "TEXT"),
            ("canonical_id", "TEXT"),
            ("external_ids_json", "TEXT"),
            ("next_airing_at", "INTEGER"),
            ("next_airing_episode", "INTEGER"),
        ];
        for (col_name, col_def) in migrations {
            if !existing_cols.contains(col_name) {
                conn.execute(
                    &format!("ALTER TABLE watchlist ADD COLUMN {col_name} {col_def}"),
                    [],
                )?;
            }
        }
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_watchlist_canonical
             ON watchlist (canonical_id)",
            [],
        )?;

        // One-time migration: v2_watchlist_next_episode_policy
        let v2_applied: Option<String> = conn
            .query_row(
                "SELECT value FROM schema_meta WHERE key = 'v2_watchlist_next_episode_policy' LIMIT 1",
                [],
                |row| row.get(0),
            )
            .optional()?;
        if v2_applied.is_none() {
            conn.execute_batch(
                "UPDATE watchlist
                 SET has_new_episode = 0,
                     latest_available_season = NULL,
                     latest_available_episode = NULL,
                     unwatched_ahead_count = 0,
                     last_checked_at = 0
                 WHERE last_watched_episode IS NULL;
                 UPDATE watchlist SET last_checked_at = 0;",
            )?;
            let raw_prefs: Option<String> = conn
                .query_row(
                    "SELECT json FROM preferences WHERE id = 1 LIMIT 1",
                    [],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(json_str) = raw_prefs {
                if let Ok(mut prefs) = serde_json::from_str::<AppPreferences>(&json_str) {
                    if !prefs.track_series_new_episodes {
                        prefs.track_series_new_episodes = true;
                        if let Ok(updated_json) = serde_json::to_string(&prefs) {
                            conn.execute(
                                "INSERT OR REPLACE INTO preferences (id, json) VALUES (1, ?1)",
                                params![updated_json],
                            )?;
                        }
                    }
                }
            }
            conn.execute(
                "INSERT INTO schema_meta (key, value) VALUES ('v2_watchlist_next_episode_policy', '1')",
                [],
            )?;
        }

        // One-time migration: v3_remove_builtin_sources_remap_ids
        let v3_applied: Option<String> = conn
            .query_row(
                "SELECT value FROM schema_meta WHERE key = 'v3_remove_builtin_sources_remap_ids' LIMIT 1",
                [],
                |row| row.get(0),
            )
            .optional()?;
        if v3_applied.is_none() {
            const LEGACY_SOURCE_ID_MAP: [(&str, &str); 3] = [
                ("builtin_movy_sx", "movy"),
                ("builtin_reanime", "reanime"),
                ("builtin_animex", "animex"),
            ];

            for (old_id, new_id) in LEGACY_SOURCE_ID_MAP {
                conn.execute(
                    "UPDATE OR IGNORE watchlist
                     SET key_id = ?2 || ':' || media_id,
                         source_id = ?2
                     WHERE source_id = ?1",
                    params![old_id, new_id],
                )?;
                conn.execute("DELETE FROM watchlist WHERE source_id = ?1", params![old_id])?;

                conn.execute(
                    "UPDATE OR IGNORE watch_progress
                     SET key_id = CASE
                             WHEN key_id LIKE (?1 || ':%') THEN ?2 || substr(key_id, length(?1) + 1)
                             ELSE key_id
                         END,
                         source_id = ?2
                     WHERE source_id = ?1",
                    params![old_id, new_id],
                )?;
                conn.execute(
                    "DELETE FROM watch_progress WHERE source_id = ?1",
                    params![old_id],
                )?;

                conn.execute(
                    "UPDATE OR IGNORE media_source_links
                     SET source_id = ?2
                     WHERE source_id = ?1",
                    params![old_id, new_id],
                )?;
                conn.execute(
                    "DELETE FROM media_source_links WHERE source_id = ?1",
                    params![old_id],
                )?;

                conn.execute(
                    "UPDATE canonical_media
                     SET preferred_source_id = ?2
                     WHERE preferred_source_id = ?1",
                    params![old_id, new_id],
                )?;
            }

            let raw_prefs: Option<String> = conn
                .query_row(
                    "SELECT json FROM preferences WHERE id = 1 LIMIT 1",
                    [],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(json_str) = raw_prefs {
                if let Ok(mut prefs) = serde_json::from_str::<AppPreferences>(&json_str) {
                    let mut changed = false;
                    for slot in [
                        &mut prefs.primary_movie_source_id,
                        &mut prefs.primary_tv_source_id,
                        &mut prefs.primary_anime_source_id,
                    ] {
                        if let Some(id) = slot.as_deref() {
                            let remapped = match id {
                                "builtin_movy_sx" => Some("movy"),
                                "builtin_reanime" => Some("reanime"),
                                "builtin_animex" => Some("animex"),
                                _ => None,
                            };
                            if let Some(new_id) = remapped {
                                *slot = Some(new_id.to_string());
                                changed = true;
                            }
                        }
                    }
                    if changed {
                        if let Ok(updated_json) = serde_json::to_string(&prefs) {
                            conn.execute(
                                "INSERT OR REPLACE INTO preferences (id, json) VALUES (1, ?1)",
                                params![updated_json],
                            )?;
                        }
                    }
                }
            }

            conn.execute("DELETE FROM installed_sources WHERE is_built_in = 1", [])?;
            conn.execute(
                "INSERT INTO schema_meta (key, value) VALUES ('v3_remove_builtin_sources_remap_ids', '1')",
                [],
            )?;
        }

        // Idempotent cleanup: deduplicate any existing watchlist rows sharing the same canonical_id.
        deduplicate_watchlist_by_canonical_id_conn(&conn)?;

        Ok(())
    }

    // -------------------------------------------------------------------------
    // Sources
    // -------------------------------------------------------------------------

    pub fn get_all_sources(&self) -> Result<Vec<InstalledSource>, StorageError> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, version, base_url, manifest_url, driver_type, enabled, is_built_in,
                    supported_types, languages, raw_config, added_at,
                    repo_url, sha256, status, playback_mode
             FROM installed_sources
             ORDER BY is_built_in DESC, added_at ASC",
        )?;
        let rows = stmt.query_map([], map_source_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn get_enabled_sources(&self) -> Result<Vec<InstalledSource>, StorageError> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, version, base_url, manifest_url, driver_type, enabled, is_built_in,
                    supported_types, languages, raw_config, added_at,
                    repo_url, sha256, status, playback_mode
             FROM installed_sources
             WHERE enabled = 1
             ORDER BY is_built_in DESC, added_at ASC",
        )?;
        let rows = stmt.query_map([], map_source_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn get_source_by_id(&self, id: &str) -> Result<Option<InstalledSource>, StorageError> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT id, name, version, base_url, manifest_url, driver_type, enabled, is_built_in,
                    supported_types, languages, raw_config, added_at,
                    repo_url, sha256, status, playback_mode
             FROM installed_sources WHERE id = ?1 LIMIT 1",
            params![id],
            map_source_row,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn upsert_source(&self, src: &InstalledSource) -> Result<(), StorageError> {
        let conn = self.lock()?;
        let driver_str = driver_type_to_str(src.driver_type);
        let types_json = serde_json::to_string(&src.supported_types)?;
        let langs_json = serde_json::to_string(&src.languages)?;
        conn.execute(
            "INSERT OR REPLACE INTO installed_sources
             (id, name, version, base_url, manifest_url, driver_type, enabled, is_built_in,
              supported_types, languages, raw_config, added_at,
              repo_url, sha256, status, playback_mode)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![
                src.id,
                src.name,
                src.version,
                src.base_url,
                src.manifest_url,
                driver_str,
                if src.enabled { 1 } else { 0 },
                if src.is_built_in { 1 } else { 0 },
                types_json,
                langs_json,
                src.raw_config,
                src.added_at,
                src.repo_url,
                src.sha256,
                src.status,
                src.playback_mode,
            ],
        )?;
        clear_tombstone_conn(&conn, "installed_sources", &src.id)?;
        Ok(())
    }

    pub fn set_source_enabled(&self, id: &str, enabled: bool) -> Result<(), StorageError> {
        let conn = self.lock()?;
        conn.execute(
            "UPDATE installed_sources SET enabled = ?1 WHERE id = ?2",
            params![if enabled { 1 } else { 0 }, id],
        )?;
        Ok(())
    }

    pub fn delete_source(&self, id: &str) -> Result<(), StorageError> {
        let conn = self.lock()?;
        let affected = conn.execute("DELETE FROM installed_sources WHERE id = ?1", params![id])?;
        if affected > 0 {
            record_tombstone_conn(&conn, "installed_sources", id, now_ms())?;
        }
        Ok(())
    }

    // -------------------------------------------------------------------------
    // Source Repositories
    // -------------------------------------------------------------------------

    pub fn get_source_repositories(
        &self,
    ) -> Result<Vec<(SourceRepository, Option<String>)>, StorageError> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT url, name, description, homepage, version, added_at, last_synced_at,
                    last_error, cached_index_json
             FROM source_repositories
             ORDER BY added_at ASC",
        )?;
        let rows = stmt.query_map([], map_source_repository_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn get_source_repository_by_url(
        &self,
        url: &str,
    ) -> Result<Option<(SourceRepository, Option<String>)>, StorageError> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT url, name, description, homepage, version, added_at, last_synced_at,
                    last_error, cached_index_json
             FROM source_repositories
             WHERE url = ?1
             LIMIT 1",
            params![url],
            map_source_repository_row,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn upsert_source_repository(
        &self,
        repo: &SourceRepository,
        cached_index_json: Option<&str>,
    ) -> Result<(), StorageError> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT OR REPLACE INTO source_repositories
             (url, name, description, homepage, version, cached_index_json, added_at, last_synced_at, last_error)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                repo.url,
                repo.name,
                repo.description,
                repo.homepage,
                repo.version,
                cached_index_json,
                repo.added_at,
                repo.last_synced_at,
                repo.last_error,
            ],
        )?;
        clear_tombstone_conn(&conn, "source_repositories", &repo.url)?;
        Ok(())
    }

    pub fn delete_source_repository(&self, url: &str) -> Result<bool, StorageError> {
        let conn = self.lock()?;
        let affected = conn.execute("DELETE FROM source_repositories WHERE url = ?1", params![url])?;
        if affected > 0 {
            record_tombstone_conn(&conn, "source_repositories", url, now_ms())?;
        }
        Ok(affected > 0)
    }

    pub fn delete_sources_by_repo_url(&self, repo_url: &str) -> Result<usize, StorageError> {
        let conn = self.lock()?;
        let ids: Vec<String> = {
            let mut stmt = conn.prepare(
                "SELECT id FROM installed_sources WHERE repo_url = ?1 AND is_built_in = 0",
            )?;
            let rows = stmt.query_map(params![repo_url], |r| r.get::<_, String>(0))?;
            rows.filter_map(Result::ok).collect()
        };
        let affected = conn.execute(
            "DELETE FROM installed_sources WHERE repo_url = ?1 AND is_built_in = 0",
            params![repo_url],
        )?;
        let now = now_ms();
        for id in ids {
            record_tombstone_conn(&conn, "installed_sources", &id, now)?;
        }
        Ok(affected)
    }

    pub fn is_default_repo_seeded(&self) -> Result<bool, StorageError> {
        let conn = self.lock()?;
        let val: Option<String> = conn
            .query_row(
                "SELECT value FROM schema_meta WHERE key = 'default_repo_seeded' LIMIT 1",
                [],
                |row| row.get(0),
            )
            .optional()?;
        Ok(matches!(val.as_deref(), Some("1") | Some("true")))
    }

    pub fn set_default_repo_seeded(&self, seeded: bool) -> Result<(), StorageError> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('default_repo_seeded', ?1)",
            params![if seeded { "1" } else { "0" }],
        )?;
        Ok(())
    }

    // -------------------------------------------------------------------------
    // Watch Progress
    // -------------------------------------------------------------------------

    pub fn get_continue_watching(&self, limit: u32) -> Result<Vec<WatchProgress>, StorageError> {
        let conn = self.lock()?;
        let fetch_limit = (limit.max(1) as i64) * 6;
        let mut stmt = conn.prepare(
            "SELECT wp.media_id, wp.source_id, wp.type, wp.title, wp.poster_url,
                    wp.season_number, wp.episode_number, wp.position_ms, wp.duration_ms,
                    wp.updated_at, wp.is_completed, wp.canonical_id
             FROM watch_progress wp
             WHERE wp.is_completed = 0
               AND wp.position_ms >= ?1
               AND wp.type != 'LIVE'
               AND NOT EXISTS (
                   SELECT 1 FROM watch_progress wp2
                   WHERE wp2.is_completed = 1
                     AND wp2.canonical_id IS NOT NULL
                     AND wp2.canonical_id = wp.canonical_id
                     AND COALESCE(wp2.season_number, -1) = COALESCE(wp.season_number, -1)
                     AND COALESCE(wp2.episode_number, -1) = COALESCE(wp.episode_number, -1)
               )
             ORDER BY wp.updated_at DESC
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(
            params![WatchProgressPolicy::MIN_RESUME_POSITION_MS, fetch_limit],
            map_watch_progress_row,
        )?;
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for row in rows {
            let item = row?;
            let dedup_key = match item.canonical_id.as_deref().filter(|s| !s.is_empty()) {
                Some(cid) => format!("c:{cid}"),
                None => format!("s:{}:{}", item.source_id, item.media_id),
            };
            if seen.insert(dedup_key) {
                out.push(item);
                if out.len() >= limit as usize {
                    break;
                }
            }
        }
        Ok(out)
    }

    pub fn get_latest_progress_for_media(
        &self,
        source_id: &str,
        media_id: &str,
    ) -> Result<Option<WatchProgress>, StorageError> {
        let all = self.get_all_progress_for_media(source_id, media_id)?;
        Ok(WatchProgressPolicy::resolve_resume_or_highest_completed(&all))
    }

    pub fn get_all_progress_for_media(
        &self,
        source_id: &str,
        media_id: &str,
    ) -> Result<Vec<WatchProgress>, StorageError> {
        let canonical_id = self.resolve_canonical_id(source_id, media_id)?;
        let conn = self.lock()?;
        let mut raw_rows = Vec::new();
        if let Some(ref cid) = canonical_id {
            let mut stmt = conn.prepare(
                "SELECT media_id, source_id, type, title, poster_url, season_number, episode_number,
                        position_ms, duration_ms, updated_at, is_completed, canonical_id
                 FROM watch_progress
                 WHERE canonical_id = ?1 OR (source_id = ?2 AND media_id = ?3)
                 ORDER BY updated_at DESC",
            )?;
            let rows = stmt.query_map(params![cid, source_id, media_id], map_watch_progress_row)?;
            for row in rows {
                raw_rows.push(row?);
            }
        } else {
            let mut stmt = conn.prepare(
                "SELECT media_id, source_id, type, title, poster_url, season_number, episode_number,
                        position_ms, duration_ms, updated_at, is_completed, canonical_id
                 FROM watch_progress
                 WHERE source_id = ?1 AND media_id = ?2
                 ORDER BY updated_at DESC",
            )?;
            let rows = stmt.query_map(params![source_id, media_id], map_watch_progress_row)?;
            for row in rows {
                raw_rows.push(row?);
            }
            return Ok(raw_rows);
        }

        // Deduplicate by (season_number, episode_number): is_completed = OR, newest updated_at wins.
        let mut merged_by_ep: HashMap<(Option<i32>, Option<i32>), WatchProgress> = HashMap::new();
        for row in raw_rows {
            let ep_key = (row.season_number, row.episode_number);
            merged_by_ep
                .entry(ep_key)
                .and_modify(|existing| {
                    let combined_completed = existing.is_completed || row.is_completed;
                    let row_is_newer = row.updated_at > existing.updated_at
                        || (row.updated_at == existing.updated_at
                            && row.source_id == source_id
                            && existing.source_id != source_id);
                    if row_is_newer {
                        *existing = row.clone();
                    }
                    existing.is_completed = combined_completed;
                    if existing.canonical_id.is_none() {
                        existing.canonical_id = canonical_id.clone();
                    }
                })
                .or_insert_with(|| {
                    let mut r = row;
                    if r.canonical_id.is_none() {
                        r.canonical_id = canonical_id.clone();
                    }
                    r
                });
        }
        let mut out: Vec<WatchProgress> = merged_by_ep.into_values().collect();
        out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        Ok(out)
    }

    pub fn upsert_watch_progress(&self, progress: &WatchProgress) -> Result<(), StorageError> {
        let resolved_canonical_id = match progress.canonical_id.as_deref().filter(|s| !s.is_empty()) {
            Some(cid) => Some(cid.to_string()),
            None => self.resolve_canonical_id(&progress.source_id, &progress.media_id)?,
        };
        {
            let conn = self.lock()?;
            let key_id = WatchProgressPolicy::build_watch_key(
                &progress.source_id,
                &progress.media_id,
                progress.season_number,
                progress.episode_number,
            );
            conn.execute(
                "INSERT OR REPLACE INTO watch_progress
                 (key_id, media_id, source_id, type, title, poster_url, season_number, episode_number,
                  position_ms, duration_ms, updated_at, is_completed, canonical_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![
                    key_id,
                    progress.media_id,
                    progress.source_id,
                    media_type_to_str(progress.r#type),
                    progress.title,
                    progress.poster_url,
                    progress.season_number,
                    progress.episode_number,
                    progress.position_ms,
                    progress.duration_ms,
                    progress.updated_at,
                    if progress.is_completed { 1 } else { 0 },
                    resolved_canonical_id,
                ],
            )?;
            clear_tombstone_conn(&conn, "watch_progress", &key_id)?;
        }
        if progress.is_completed {
            let watchlist_item = match self.get_watchlist_item(&progress.source_id, &progress.media_id)? {
                Some(it) => Some(it),
                None => match resolved_canonical_id.as_deref() {
                    Some(cid) => self.get_watchlist_item_by_canonical_id(cid)?,
                    None => None,
                },
            };
            if let Some(item) = watchlist_item {
                let cached =
                    self.get_watchlist_cached_episodes(&item.source_id, &item.media_id)?;
                let all_progress = self
                    .get_all_progress_for_media(&item.source_id, &item.media_id)?;
                let updated = WatchlistTrackingPolicy::on_episode_marked_completed_with_episodes(
                    &item,
                    progress.season_number,
                    progress.episode_number,
                    None,
                    cached.as_deref(),
                    &all_progress,
                    progress.updated_at.max(now_ms()),
                );
                self.upsert_watchlist_item(&updated)?;
            }
        }
        Ok(())
    }

    pub fn mark_watch_progress_completed(
        &self,
        source_id: &str,
        media_id: &str,
        season: Option<i32>,
        episode: Option<i32>,
    ) -> Result<(), StorageError> {
        let now = now_ms();
        {
            let conn = self.lock()?;
            let key_id = WatchProgressPolicy::build_watch_key(source_id, media_id, season, episode);
            conn.execute(
                "UPDATE watch_progress SET is_completed = 1, updated_at = ?1 WHERE key_id = ?2",
                params![now, key_id],
            )?;
        }
        if let Some(item) = self.get_watchlist_item(source_id, media_id)? {
            let cached = self.get_watchlist_cached_episodes(source_id, media_id)?;
            let all_progress = self.get_all_progress_for_media(source_id, media_id)?;
            let updated = WatchlistTrackingPolicy::on_episode_marked_completed_with_episodes(
                &item,
                season,
                episode,
                None,
                cached.as_deref(),
                &all_progress,
                now,
            );
            self.upsert_watchlist_item(&updated)?;
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn set_episode_completed(
        &self,
        source_id: &str,
        media_id: &str,
        media_type: MediaType,
        title: &str,
        poster_url: Option<&str>,
        season: Option<i32>,
        episode: Option<i32>,
        completed: bool,
        released_count: Option<i32>,
    ) -> Result<(), StorageError> {
        let now = now_ms();
        let key_id = WatchProgressPolicy::build_watch_key(source_id, media_id, season, episode);
        let existing = self.get_watch_progress_by_key(&key_id)?;
        let resolved_canonical_id = existing
            .as_ref()
            .and_then(|e| e.canonical_id.clone())
            .or_else(|| self.resolve_canonical_id(source_id, media_id).ok().flatten());
        let (position_ms, duration_ms, resolved_title, resolved_poster) = match existing {
            Some(prev) => (
                prev.position_ms,
                prev.duration_ms,
                if title.trim().is_empty() {
                    prev.title
                } else {
                    title.to_string()
                },
                poster_url.map(String::from).or(prev.poster_url),
            ),
            None => (
                0,
                0,
                title.to_string(),
                poster_url.map(String::from),
            ),
        };

        {
            let conn = self.lock()?;
            conn.execute(
                "INSERT OR REPLACE INTO watch_progress
                 (key_id, media_id, source_id, type, title, poster_url, season_number, episode_number,
                  position_ms, duration_ms, updated_at, is_completed, canonical_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![
                    key_id,
                    media_id,
                    source_id,
                    media_type_to_str(media_type),
                    resolved_title,
                    resolved_poster,
                    season,
                    episode,
                    position_ms,
                    duration_ms,
                    now,
                    if completed { 1 } else { 0 },
                    resolved_canonical_id,
                ],
            )?;
            clear_tombstone_conn(&conn, "watch_progress", &key_id)?;
        }

        if let Some(item) = self.get_watchlist_item(source_id, media_id)? {
            let cached = self.get_watchlist_cached_episodes(source_id, media_id)?;
            let all_progress = self.get_all_progress_for_media(source_id, media_id)?;
            let updated = if completed {
                WatchlistTrackingPolicy::on_episode_marked_completed_with_episodes(
                    &item,
                    season,
                    episode,
                    released_count,
                    cached.as_deref(),
                    &all_progress,
                    now,
                )
            } else {
                WatchlistTrackingPolicy::on_episode_unmarked_with_episodes(
                    &item,
                    &all_progress,
                    cached.as_deref(),
                    now,
                )
            };
            self.upsert_watchlist_item(&updated)?;
        }
        Ok(())
    }

    pub fn delete_watch_progress(
        &self,
        source_id: &str,
        media_id: &str,
        season: Option<i32>,
        episode: Option<i32>,
    ) -> Result<(), StorageError> {
        let conn = self.lock()?;
        let key_id = WatchProgressPolicy::build_watch_key(source_id, media_id, season, episode);
        let affected = conn.execute("DELETE FROM watch_progress WHERE key_id = ?1", params![key_id])?;
        if affected > 0 {
            record_tombstone_conn(&conn, "watch_progress", &key_id, now_ms())?;
        }
        Ok(())
    }

    pub fn remove_from_continue_watching(
        &self,
        source_id: &str,
        media_id: &str,
    ) -> Result<(), StorageError> {
        let conn = self.lock()?;
        let canonical_id = resolve_canonical_id_conn(&conn, source_id, media_id)?
            .filter(|s| !s.is_empty())
            .or_else(|| {
                conn.query_row(
                    "SELECT canonical_id FROM watch_progress
                     WHERE source_id = ?1 AND media_id = ?2
                       AND canonical_id IS NOT NULL AND canonical_id != ''
                     ORDER BY updated_at DESC
                     LIMIT 1",
                    params![source_id, media_id],
                    |row| row.get::<_, String>(0),
                )
                .optional()
                .ok()
                .flatten()
            });
        let keys_to_delete: Vec<String> = {
            let mut stmt = conn.prepare(
                "SELECT key_id FROM watch_progress
                 WHERE is_completed = 0
                   AND (
                     (source_id = ?1 AND media_id = ?2)
                     OR (?3 IS NOT NULL AND canonical_id = ?3)
                   )",
            )?;
            let rows = stmt.query_map(params![source_id, media_id, canonical_id], |r| {
                r.get::<_, String>(0)
            })?;
            rows.filter_map(Result::ok).collect()
        };
        conn.execute(
            "DELETE FROM watch_progress
             WHERE is_completed = 0
               AND (
                 (source_id = ?1 AND media_id = ?2)
                 OR (?3 IS NOT NULL AND canonical_id = ?3)
               )",
            params![source_id, media_id, canonical_id],
        )?;
        let now = now_ms();
        for key in keys_to_delete {
            record_tombstone_conn(&conn, "watch_progress", &key, now)?;
        }
        Ok(())
    }

    // -------------------------------------------------------------------------
    // Watchlist
    // -------------------------------------------------------------------------

    pub fn get_watchlist(&self) -> Result<Vec<WatchlistItem>, StorageError> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT media_id, source_id, type, title, poster_url, year, rating, added_at,
                    last_watched_season, last_watched_episode, known_episode_count,
                    latest_available_season, latest_available_episode, latest_episode_count,
                    has_new_episode, unwatched_ahead_count, last_checked_at,
                    canonical_id, external_ids_json, next_airing_at, next_airing_episode
             FROM watchlist
             ORDER BY has_new_episode DESC, added_at DESC",
        )?;
        let rows = stmt.query_map([], map_watchlist_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn is_saved_to_watchlist(
        &self,
        source_id: &str,
        media_id: &str,
    ) -> Result<bool, StorageError> {
        let conn = self.lock()?;
        let key_id = format!("{source_id}:{media_id}");
        let count: i64 = conn.query_row(
            "SELECT COUNT(1) FROM watchlist WHERE key_id = ?1",
            params![key_id],
            |row| row.get(0),
        )?;
        Ok(count > 0)
    }

    pub fn upsert_watchlist_item(&self, item: &WatchlistItem) -> Result<(), StorageError> {
        let resolved_canonical_id = match item.canonical_id.as_deref().filter(|s| !s.is_empty()) {
            Some(cid) => Some(cid.to_string()),
            None => self.resolve_canonical_id(&item.source_id, &item.media_id)?,
        };
        let conn = self.lock()?;
        let key_id = format!("{}:{}", item.source_id, item.media_id);
        let mut merged = item.clone();
        merged.canonical_id = resolved_canonical_id.clone();

        if let Some(ref cid) = resolved_canonical_id {
            let mut stmt = conn.prepare(
                "SELECT media_id, source_id, type, title, poster_url, year, rating, added_at,
                        last_watched_season, last_watched_episode, known_episode_count,
                        latest_available_season, latest_available_episode, latest_episode_count,
                        has_new_episode, unwatched_ahead_count, last_checked_at,
                        canonical_id, external_ids_json, next_airing_at, next_airing_episode
                 FROM watchlist
                 WHERE canonical_id = ?1 AND key_id != ?2
                 ORDER BY CASE WHEN source_id = 'schedule_pending' THEN 1 ELSE 0 END ASC,
                          last_checked_at DESC,
                          added_at DESC",
            )?;
            let others: Vec<WatchlistItem> = stmt
                .query_map(params![cid, key_id], map_watchlist_row)?
                .filter_map(Result::ok)
                .collect();
            drop(stmt);

            if !others.is_empty() {
                // Never downgrade a real linked watchlist item to schedule_pending
                if merged.source_id == "schedule_pending" {
                    if let Some(real_existing) =
                        others.iter().find(|o| o.source_id != "schedule_pending")
                    {
                        let mut updated_real = real_existing.clone();
                        if updated_real.external_ids.is_none() && merged.external_ids.is_some() {
                            updated_real.external_ids = merged.external_ids.clone();
                        }
                        if updated_real.next_airing_at.is_none() && merged.next_airing_at.is_some() {
                            updated_real.next_airing_at = merged.next_airing_at;
                            updated_real.next_airing_episode = merged.next_airing_episode;
                        }
                        let real_key =
                            format!("{}:{}", updated_real.source_id, updated_real.media_id);
                        conn.execute(
                            "DELETE FROM watchlist WHERE canonical_id = ?1 AND key_id != ?2",
                            params![cid, real_key],
                        )?;
                        upsert_watchlist_row_conn(&conn, &updated_real)?;
                        return Ok(());
                    }
                }

                for old in &others {
                    merge_watchlist_metadata_into(&mut merged, old);
                }
                conn.execute(
                    "DELETE FROM watchlist WHERE canonical_id = ?1 AND key_id != ?2",
                    params![cid, key_id],
                )?;
            }
        }

        upsert_watchlist_row_conn(&conn, &merged)?;
        clear_tombstone_conn(&conn, "watchlist", &key_id)?;
        Ok(())
    }

    pub fn save_watchlist_cached_episodes(
        &self,
        source_id: &str,
        media_id: &str,
        pairs: &[(i32, i32)],
    ) -> Result<(), StorageError> {
        let conn = self.lock()?;
        let key_id = format!("{source_id}:{media_id}");
        let json = serde_json::to_string(pairs)?;
        conn.execute(
            "UPDATE watchlist SET cached_released_episodes_json = ?1 WHERE key_id = ?2",
            params![json, key_id],
        )?;
        Ok(())
    }

    pub fn get_watchlist_cached_episodes(
        &self,
        source_id: &str,
        media_id: &str,
    ) -> Result<Option<Vec<(i32, i32)>>, StorageError> {
        let conn = self.lock()?;
        let key_id = format!("{source_id}:{media_id}");
        let raw: Option<Option<String>> = conn
            .query_row(
                "SELECT cached_released_episodes_json FROM watchlist WHERE key_id = ?1 LIMIT 1",
                params![key_id],
                |row| row.get(0),
            )
            .optional()?;
        match raw.flatten() {
            Some(s) if !s.trim().is_empty() => Ok(serde_json::from_str(&s)?),
            _ => Ok(None),
        }
    }

    pub fn remove_from_watchlist(
        &self,
        source_id: &str,
        media_id: &str,
    ) -> Result<(), StorageError> {
        let conn = self.lock()?;
        let key_id = format!("{source_id}:{media_id}");
        let affected = conn.execute("DELETE FROM watchlist WHERE key_id = ?1", params![key_id])?;
        if affected > 0 {
            record_tombstone_conn(&conn, "watchlist", &key_id, now_ms())?;
        }
        Ok(())
    }

    // -------------------------------------------------------------------------
    // Preferences
    // -------------------------------------------------------------------------

    pub fn get_preferences(&self) -> Result<AppPreferences, StorageError> {
        let conn = self.lock()?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT json FROM preferences WHERE id = 1 LIMIT 1",
                [],
                |row| row.get(0),
            )
            .optional()?;
        match raw {
            Some(s) => Ok(serde_json::from_str(&s)?),
            None => Ok(AppPreferences::default()),
        }
    }

    pub fn save_preferences(&self, prefs: &AppPreferences) -> Result<(), StorageError> {
        let conn = self.lock()?;
        let raw = serde_json::to_string(prefs)?;
        conn.execute(
            "INSERT OR REPLACE INTO preferences (id, json) VALUES (1, ?1)",
            params![raw],
        )?;
        let ts = now_ms().to_string();
        conn.execute(
            "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('preferences_updated_at', ?1)",
            params![ts],
        )?;
        Ok(())
    }

    // -------------------------------------------------------------------------
    // Paired Devices & Sync Server Tokens
    // -------------------------------------------------------------------------

    pub fn add_sync_server_token(
        &self,
        token: &str,
        peer_name: Option<&str>,
    ) -> Result<(), StorageError> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT OR REPLACE INTO sync_server_tokens (token, peer_name, created_at)
             VALUES (?1, ?2, ?3)",
            params![token, peer_name, now_ms()],
        )?;
        Ok(())
    }

    pub fn get_sync_server_tokens(&self) -> Result<Vec<String>, StorageError> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT token FROM sync_server_tokens ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn get_paired_devices(&self) -> Result<Vec<PairedDevice>, StorageError> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, host, port, token, last_synced_at, platform
             FROM paired_devices
             ORDER BY name ASC",
        )?;
        let rows = stmt.query_map([], map_paired_device_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn upsert_paired_device(&self, dev: &PairedDevice) -> Result<(), StorageError> {
        let conn = self.lock()?;
        // Deduplicate by (host, port) so re-pairing the same phone/TV never leaves stale duplicate rows.
        conn.execute(
            "DELETE FROM paired_devices WHERE host = ?1 AND port = ?2 AND id != ?3",
            params![dev.host, dev.port as i64, dev.id],
        )?;
        conn.execute(
            "INSERT OR REPLACE INTO paired_devices (id, name, host, port, token, last_synced_at, platform)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                dev.id,
                dev.name,
                dev.host,
                dev.port as i64,
                dev.token,
                dev.last_synced_at,
                dev.platform,
            ],
        )?;
        Ok(())
    }

    pub fn remove_paired_device(&self, id: &str) -> Result<(), StorageError> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM paired_devices WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn get_paired_device(&self, id: &str) -> Result<Option<PairedDevice>, StorageError> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT id, name, host, port, token, last_synced_at, platform
             FROM paired_devices WHERE id = ?1 LIMIT 1",
            params![id],
            map_paired_device_row,
        )
        .optional()
        .map_err(Into::into)
    }

    // -------------------------------------------------------------------------
    // Canonical Identity, Cross-Source Linking & Source Switching
    // -------------------------------------------------------------------------

    pub fn resolve_canonical_id(
        &self,
        source_id: &str,
        media_id: &str,
    ) -> Result<Option<String>, StorageError> {
        let conn = self.lock()?;
        resolve_canonical_id_conn(&conn, source_id, media_id)
    }

    pub fn get_canonical_media_by_id(
        &self,
        canonical_id: &str,
    ) -> Result<Option<CanonicalMedia>, StorageError> {
        let conn = self.lock()?;
        get_canonical_media_by_id_conn(&conn, canonical_id)
    }

    pub fn get_canonical_media_by_external_ids(
        &self,
        external_ids: &ExternalIds,
        media_type: MediaType,
    ) -> Result<Option<CanonicalMedia>, StorageError> {
        let conn = self.lock()?;
        find_canonical_by_external_ids_conn(&conn, external_ids, media_type)
    }

    pub fn get_all_canonical_media(&self) -> Result<Vec<CanonicalMedia>, StorageError> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT canonical_id, media_type, primary_title, alt_titles_json,
                    anilist_id, mal_id, tmdb_id, imdb_id, livechart_id,
                    poster_url, year, preferred_source_id, preferred_media_id, updated_at
             FROM canonical_media
             ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], map_canonical_media_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn get_all_media_source_links(&self) -> Result<Vec<MediaSourceLink>, StorageError> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT source_id, media_id, canonical_id, media_type, source_title,
                    match_kind, episode_offset, linked_at
             FROM media_source_links
             ORDER BY linked_at DESC",
        )?;
        let rows = stmt.query_map([], map_media_source_link_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn get_media_source_links(
        &self,
        source_id: &str,
        media_id: &str,
    ) -> Result<Vec<MediaSourceLink>, StorageError> {
        let conn = self.lock()?;
        let Some(cid) = resolve_canonical_id_conn(&conn, source_id, media_id)? else {
            return Ok(Vec::new());
        };
        get_source_links_by_canonical_id_conn(&conn, &cid)
    }

    pub fn get_source_links_by_canonical_id(
        &self,
        canonical_id: &str,
    ) -> Result<Vec<MediaSourceLink>, StorageError> {
        let conn = self.lock()?;
        get_source_links_by_canonical_id_conn(&conn, canonical_id)
    }

    pub fn get_watchlist_item_by_canonical_id(
        &self,
        canonical_id: &str,
    ) -> Result<Option<WatchlistItem>, StorageError> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT media_id, source_id, type, title, poster_url, year, rating, added_at,
                    last_watched_season, last_watched_episode, known_episode_count,
                    latest_available_season, latest_available_episode, latest_episode_count,
                    has_new_episode, unwatched_ahead_count, last_checked_at,
                    canonical_id, external_ids_json, next_airing_at, next_airing_episode
             FROM watchlist
             WHERE canonical_id = ?1
             ORDER BY added_at DESC
             LIMIT 1",
            params![canonical_id],
            map_watchlist_row,
        )
        .optional()
        .map_err(Into::into)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn ensure_canonical_link(
        &self,
        source_id: &str,
        media_id: &str,
        media_type: MediaType,
        title: &str,
        poster_url: Option<&str>,
        year: Option<i32>,
        external_ids: Option<&ExternalIds>,
        alt_titles: &[String],
        match_kind: &str,
    ) -> Result<CanonicalMedia, StorageError> {
        let conn = self.lock()?;
        ensure_canonical_link_conn(
            &conn,
            source_id,
            media_id,
            media_type,
            title,
            poster_url,
            year,
            external_ids,
            alt_titles,
            match_kind,
            now_ms(),
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn switch_media_source(
        &self,
        old_source_id: &str,
        old_media_id: &str,
        new_source_id: &str,
        new_media_id: &str,
        media_type: MediaType,
        title: &str,
        poster_url: Option<&str>,
        year: Option<i32>,
        external_ids: Option<&ExternalIds>,
        alt_titles: &[String],
    ) -> Result<SourceSwitchResult, StorageError> {
        let now = now_ms();
        let conn = self.lock()?;

        let old_cid = resolve_canonical_id_conn(&conn, old_source_id, old_media_id)?;
        let new_cid = resolve_canonical_id_conn(&conn, new_source_id, new_media_id)?;
        let ext_match = external_ids
            .filter(|e| !e.is_empty())
            .and_then(|e| find_canonical_by_external_ids_conn(&conn, e, media_type).ok().flatten());
        let deterministic_id = deterministic_canonical_id(media_type, external_ids);

        // Pick winning canonical_id: deterministic > external match > old > new > custom uuid
        let target_cid = deterministic_id
            .or_else(|| ext_match.as_ref().map(|c| c.canonical_id.clone()))
            .or_else(|| old_cid.clone())
            .or_else(|| new_cid.clone())
            .unwrap_or_else(|| format!("custom:{}", Uuid::new_v4()));

        // Collect all existing canonical IDs to merge into target_cid
        let mut to_merge: Vec<String> = Vec::new();
        for cand in [
            old_cid.as_deref(),
            new_cid.as_deref(),
            ext_match.as_ref().map(|c| c.canonical_id.as_str()),
        ]
        .into_iter()
        .flatten()
        {
            if cand != target_cid && !to_merge.iter().any(|x| x == cand) {
                to_merge.push(cand.to_string());
            }
        }

        // Ensure target canonical_media row exists first (merging metadata from existing target if any)
        let mut base = get_canonical_media_by_id_conn(&conn, &target_cid)?.unwrap_or(CanonicalMedia {
            canonical_id: target_cid.clone(),
            media_type,
            primary_title: title.to_string(),
            alt_titles: Vec::new(),
            anilist_id: None,
            mal_id: None,
            tmdb_id: None,
            imdb_id: None,
            livechart_id: None,
            poster_url: poster_url.map(String::from),
            year,
            preferred_source_id: Some(new_source_id.to_string()),
            preferred_media_id: Some(new_media_id.to_string()),
            updated_at: now,
        });

        if !title.trim().is_empty() && base.primary_title.trim().is_empty() {
            base.primary_title = title.to_string();
        }
        if base.poster_url.is_none() {
            base.poster_url = poster_url.map(String::from);
        }
        if base.year.is_none() {
            base.year = year;
        }
        if let Some(ext) = external_ids {
            merge_external_ids_into_canonical(&mut base, ext);
        }
        merge_alt_titles(&mut base.alt_titles, alt_titles);
        base.preferred_source_id = Some(new_source_id.to_string());
        base.preferred_media_id = Some(new_media_id.to_string());
        base.updated_at = now;
        upsert_canonical_media_conn(&conn, &base)?;

        // Merge any secondary canonical IDs into target_cid
        for loser_id in to_merge {
            merge_canonical_ids_conn(&conn, &target_cid, &loser_id, now)?;
        }

        // Link both old and new (source_id, media_id) to target_cid
        let old_link = MediaSourceLink {
            source_id: old_source_id.to_string(),
            media_id: old_media_id.to_string(),
            canonical_id: target_cid.clone(),
            media_type,
            source_title: title.to_string(),
            match_kind: "source_switch".to_string(),
            episode_offset: 0,
            linked_at: now,
        };
        let new_link = MediaSourceLink {
            source_id: new_source_id.to_string(),
            media_id: new_media_id.to_string(),
            canonical_id: target_cid.clone(),
            media_type,
            source_title: title.to_string(),
            match_kind: "source_switch".to_string(),
            episode_offset: 0,
            linked_at: now,
        };
        upsert_media_source_link_conn(&conn, &old_link)?;
        upsert_media_source_link_conn(&conn, &new_link)?;

        // Backfill watch_progress rows for both old and new sources
        conn.execute(
            "UPDATE watch_progress SET canonical_id = ?1
             WHERE (source_id = ?2 AND media_id = ?3)
                OR (source_id = ?4 AND media_id = ?5)",
            params![target_cid, old_source_id, old_media_id, new_source_id, new_media_id],
        )?;

        let migrated_progress_count: i64 = conn.query_row(
            "SELECT COUNT(1) FROM watch_progress WHERE canonical_id = ?1",
            params![target_cid],
            |row| row.get(0),
        )?;

        // Update watchlist row without duplicating
        let old_key = format!("{old_source_id}:{old_media_id}");
        let new_key = format!("{new_source_id}:{new_media_id}");
        let mut wl_stmt = conn.prepare(
            "SELECT media_id, source_id, type, title, poster_url, year, rating, added_at,
                    last_watched_season, last_watched_episode, known_episode_count,
                    latest_available_season, latest_available_episode, latest_episode_count,
                    has_new_episode, unwatched_ahead_count, last_checked_at,
                    canonical_id, external_ids_json, next_airing_at, next_airing_episode
             FROM watchlist
             WHERE key_id = ?1 OR key_id = ?2 OR canonical_id = ?3
             ORDER BY added_at ASC",
        )?;
        let wl_rows: Vec<WatchlistItem> = wl_stmt
            .query_map(params![old_key, new_key, target_cid], map_watchlist_row)?
            .filter_map(Result::ok)
            .collect();
        drop(wl_stmt);

        let watchlist_updated = if let Some(first) = wl_rows.first() {
            let mut merged = first.clone();
            for other in wl_rows.iter().skip(1) {
                merged.added_at = merged.added_at.min(other.added_at);
                if other.last_watched_season.is_some()
                    && (other.last_watched_season, other.last_watched_episode)
                        > (merged.last_watched_season, merged.last_watched_episode)
                {
                    merged.last_watched_season = other.last_watched_season;
                    merged.last_watched_episode = other.last_watched_episode;
                }
                if merged.poster_url.is_none() {
                    merged.poster_url = other.poster_url.clone();
                }
                if merged.year.is_none() {
                    merged.year = other.year;
                }
                if merged.rating.is_none() {
                    merged.rating = other.rating;
                }
                if merged.external_ids.is_none() {
                    merged.external_ids = other.external_ids.clone();
                }
                if merged.next_airing_at.is_none() {
                    merged.next_airing_at = other.next_airing_at;
                    merged.next_airing_episode = other.next_airing_episode;
                }
            }
            merged.source_id = new_source_id.to_string();
            merged.media_id = new_media_id.to_string();
            merged.canonical_id = Some(target_cid.clone());
            if !title.trim().is_empty() {
                merged.title = title.to_string();
            }
            if let Some(p) = poster_url {
                merged.poster_url = Some(p.to_string());
            }
            if let Some(y) = year {
                merged.year = Some(y);
            }
            if let Some(ext) = external_ids.filter(|e| !e.is_empty()) {
                merged.external_ids = Some(ext.clone());
            }
            // Reset source-specific cached episode counts so next refresh evaluates cleanly
            merged.last_checked_at = 0;

            // Delete old rows for this show before inserting unified row
            conn.execute(
                "DELETE FROM watchlist WHERE key_id = ?1 OR key_id = ?2 OR canonical_id = ?3",
                params![old_key, new_key, target_cid],
            )?;

            let ext_json = merged
                .external_ids
                .as_ref()
                .filter(|e| !e.is_empty())
                .map(serde_json::to_string)
                .transpose()?;
            conn.execute(
                "INSERT INTO watchlist
                 (key_id, media_id, source_id, type, title, poster_url, year, rating, added_at,
                  last_watched_season, last_watched_episode, known_episode_count,
                  latest_available_season, latest_available_episode, latest_episode_count,
                  has_new_episode, unwatched_ahead_count, last_checked_at,
                  canonical_id, external_ids_json, next_airing_at, next_airing_episode)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)",
                params![
                    new_key,
                    merged.media_id,
                    merged.source_id,
                    media_type_to_str(merged.r#type),
                    merged.title,
                    merged.poster_url,
                    merged.year,
                    merged.rating,
                    merged.added_at,
                    merged.last_watched_season,
                    merged.last_watched_episode,
                    merged.known_episode_count,
                    merged.latest_available_season,
                    merged.latest_available_episode,
                    merged.latest_episode_count,
                    if merged.has_new_episode { 1 } else { 0 },
                    merged.unwatched_ahead_count,
                    merged.last_checked_at,
                    merged.canonical_id,
                    ext_json,
                    merged.next_airing_at,
                    merged.next_airing_episode,
                ],
            )?;
            true
        } else {
            false
        };

        Ok(SourceSwitchResult {
            canonical_id: target_cid,
            new_source_id: new_source_id.to_string(),
            new_media_id: new_media_id.to_string(),
            migrated_progress_count: migrated_progress_count.max(0) as usize,
            watchlist_updated,
        })
    }

    // -------------------------------------------------------------------------
    // Anime Schedule Cache
    // -------------------------------------------------------------------------

    pub fn get_schedule_cache(
        &self,
        key: &str,
        max_age_ms: i64,
    ) -> Result<Option<(String, i64)>, StorageError> {
        let conn = self.lock()?;
        let row: Option<(String, i64)> = conn
            .query_row(
                "SELECT payload_json, fetched_at FROM anime_schedule_cache WHERE cache_key = ?1 LIMIT 1",
                params![key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((payload_json, fetched_at)) = row else {
            return Ok(None);
        };
        if max_age_ms > 0 && now_ms().saturating_sub(fetched_at) > max_age_ms {
            return Ok(None);
        }
        Ok(Some((payload_json, fetched_at)))
    }

    pub fn set_schedule_cache(
        &self,
        key: &str,
        payload_json: &str,
        fetched_at: i64,
    ) -> Result<(), StorageError> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT OR REPLACE INTO anime_schedule_cache (cache_key, payload_json, fetched_at)
             VALUES (?1, ?2, ?3)",
            params![key, payload_json, fetched_at],
        )?;
        Ok(())
    }

    // -------------------------------------------------------------------------
    // LAN Sync Export / Merge
    // -------------------------------------------------------------------------

    pub fn export_sync_payload(&self) -> Result<SyncPayload, StorageError> {
        let sources = self
            .get_all_sources()?
            .into_iter()
            .filter(|s| !s.is_built_in)
            .collect();
        let watch_progress = self.get_all_watch_progress()?;
        let watchlist = self.get_watchlist()?;
        let repositories = self
            .get_source_repositories()?
            .into_iter()
            .map(|(repo, _)| repo)
            .collect();
        let canonical_media = self.get_all_canonical_media()?;
        let media_source_links = self.get_all_media_source_links()?;
        Ok(SyncPayload {
            sources,
            watch_progress,
            watchlist,
            repositories,
            canonical_media,
            media_source_links,
        })
    }

    pub fn merge_sync_payload(&self, remote: &SyncPayload) -> Result<SyncSummary, StorageError> {
        let mut summary = SyncSummary::default();

        // 1. Merge non-built-in sources (newer added_at OR semver upgrade)
        for src in &remote.sources {
            if src.is_built_in {
                continue;
            }
            let existing = self.get_source_by_id(&src.id)?;
            let should_upsert = match existing {
                None => true,
                Some(ref local) if !local.is_built_in => {
                    src.added_at > local.added_at
                        || compare_semver_str(&src.version, &local.version)
                            == std::cmp::Ordering::Greater
                }
                _ => false,
            };
            if should_upsert {
                self.upsert_source(src)?;
                summary.pulled_sources += 1;
            }
        }

        // 1b. Merge subscribed repositories (LWW by last_synced_at.max(added_at))
        for repo in &remote.repositories {
            let existing = self.get_source_repository_by_url(&repo.url)?;
            let incoming_ts = repo.last_synced_at.max(repo.added_at);
            match existing {
                None => {
                    self.upsert_source_repository(repo, None)?;
                }
                Some((ref local, ref cached_index)) => {
                    let local_ts = local.last_synced_at.max(local.added_at);
                    if incoming_ts > local_ts {
                        self.upsert_source_repository(repo, cached_index.as_deref())?;
                    }
                }
            }
        }

        // 1c. Merge canonical_media (LWW by updated_at)
        {
            let conn = self.lock()?;
            for cm in &remote.canonical_media {
                let existing = get_canonical_media_by_id_conn(&conn, &cm.canonical_id)?;
                let should_upsert = match existing {
                    None => true,
                    Some(ref local) => cm.updated_at > local.updated_at,
                };
                if should_upsert {
                    upsert_canonical_media_conn(&conn, cm)?;
                }
            }

            // 1d. Merge media_source_links (LWW by linked_at)
            for link in &remote.media_source_links {
                let existing_ts: Option<i64> = conn
                    .query_row(
                        "SELECT linked_at FROM media_source_links WHERE source_id = ?1 AND media_id = ?2 LIMIT 1",
                        params![link.source_id, link.media_id],
                        |r| r.get(0),
                    )
                    .optional()?;
                let should_upsert = match existing_ts {
                    None => true,
                    Some(local_ts) => link.linked_at > local_ts,
                };
                if should_upsert {
                    upsert_media_source_link_conn(&conn, link)?;
                }
            }
        }

        // 2. Merge watch_progress (LWW by updated_at, tie-breaker is_completed)
        for wp in &remote.watch_progress {
            let key_id = WatchProgressPolicy::build_watch_key(
                &wp.source_id,
                &wp.media_id,
                wp.season_number,
                wp.episode_number,
            );
            let existing = self.get_watch_progress_by_key(&key_id)?;
            let should_upsert = match existing {
                None => true,
                Some(ref local) => {
                    wp.updated_at > local.updated_at
                        || (wp.updated_at == local.updated_at
                            && wp.is_completed
                            && !local.is_completed)
                }
            };
            if should_upsert {
                self.upsert_watch_progress(wp)?;
                summary.merged_progress += 1;
            }
        }

        // 3. Merge watchlist (union / newer added_at or last_checked_at)
        for item in &remote.watchlist {
            let mut incoming = item.clone();
            // Guard against older Android TV clients overwriting with stale unstarted has_new_episode=true
            let is_premiere_s1_e1 = incoming.latest_available_season == Some(1)
                && incoming.latest_available_episode == Some(1);
            if incoming.has_new_episode
                && incoming.last_watched_episode.is_none()
                && incoming.known_episode_count > 0
                && !is_premiere_s1_e1
            {
                incoming.has_new_episode = false;
                incoming.latest_available_season = None;
                incoming.latest_available_episode = None;
                incoming.unwatched_ahead_count = 0;
            }
            let existing = self.get_watchlist_item(&incoming.source_id, &incoming.media_id)?;
            let should_upsert = match existing {
                None => true,
                Some(ref local) => {
                    incoming.added_at > local.added_at
                        || (incoming.added_at == local.added_at
                            && incoming.last_checked_at > local.last_checked_at)
                }
            };
            if should_upsert {
                self.upsert_watchlist_item(&incoming)?;
                summary.merged_watchlist += 1;
            }
        }

        // Idempotent cleanup pass in case sync brought in canonical duplicates
        {
            let conn = self.lock()?;
            deduplicate_watchlist_by_canonical_id_conn(&conn)?;
        }

        Ok(summary)
    }

    fn get_all_watch_progress(&self) -> Result<Vec<WatchProgress>, StorageError> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT media_id, source_id, type, title, poster_url, season_number, episode_number,
                    position_ms, duration_ms, updated_at, is_completed, canonical_id
             FROM watch_progress
             ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], map_watch_progress_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    fn get_watch_progress_by_key(
        &self,
        key_id: &str,
    ) -> Result<Option<WatchProgress>, StorageError> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT media_id, source_id, type, title, poster_url, season_number, episode_number,
                    position_ms, duration_ms, updated_at, is_completed, canonical_id
             FROM watch_progress WHERE key_id = ?1 LIMIT 1",
            params![key_id],
            map_watch_progress_row,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn get_watchlist_item(
        &self,
        source_id: &str,
        media_id: &str,
    ) -> Result<Option<WatchlistItem>, StorageError> {
        let conn = self.lock()?;
        let key_id = format!("{source_id}:{media_id}");
        conn.query_row(
            "SELECT media_id, source_id, type, title, poster_url, year, rating, added_at,
                    last_watched_season, last_watched_episode, known_episode_count,
                    latest_available_season, latest_available_episode, latest_episode_count,
                    has_new_episode, unwatched_ahead_count, last_checked_at,
                    canonical_id, external_ids_json, next_airing_at, next_airing_episode
             FROM watchlist WHERE key_id = ?1 LIMIT 1",
            params![key_id],
            map_watchlist_row,
        )
        .optional()
        .map_err(Into::into)
    }

    // -------------------------------------------------------------------------
    // Cloud Sync (Supabase) Session, Tombstones & LWW Payload Export/Apply
    // -------------------------------------------------------------------------

    pub fn get_cloud_session(&self) -> Result<Option<CloudSession>, StorageError> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT email, user_id, access_token, refresh_token, expires_at, last_synced_at, last_error
             FROM cloud_sync_state WHERE id = 1 LIMIT 1",
            [],
            |row| {
                Ok(CloudSession {
                    email: row.get(0)?,
                    user_id: row.get(1)?,
                    access_token: row.get(2)?,
                    refresh_token: row.get(3)?,
                    expires_at: row.get(4)?,
                    last_synced_at: row.get(5)?,
                    last_error: row.get(6)?,
                })
            },
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn save_cloud_session(
        &self,
        email: &str,
        user_id: &str,
        access_token: &str,
        refresh_token: &str,
        expires_at: i64,
    ) -> Result<(), StorageError> {
        let conn = self.lock()?;
        let existing_last_synced: Option<i64> = conn
            .query_row(
                "SELECT last_synced_at FROM cloud_sync_state WHERE id = 1 AND user_id = ?1 LIMIT 1",
                params![user_id],
                |row| row.get(0),
            )
            .optional()?
            .flatten();
        conn.execute(
            "INSERT OR REPLACE INTO cloud_sync_state
             (id, email, user_id, access_token, refresh_token, expires_at, last_synced_at, last_error)
             VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, NULL)",
            params![
                email,
                user_id,
                access_token,
                refresh_token,
                expires_at,
                existing_last_synced
            ],
        )?;
        Ok(())
    }

    pub fn clear_cloud_session(&self) -> Result<(), StorageError> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM cloud_sync_state WHERE id = 1", [])?;
        Ok(())
    }

    pub fn update_cloud_sync_meta(
        &self,
        last_synced_at: Option<i64>,
        last_error: Option<&str>,
    ) -> Result<(), StorageError> {
        let conn = self.lock()?;
        match last_synced_at {
            Some(ts) => {
                conn.execute(
                    "UPDATE cloud_sync_state SET last_synced_at = ?1, last_error = ?2 WHERE id = 1",
                    params![ts, last_error],
                )?;
            }
            None => {
                conn.execute(
                    "UPDATE cloud_sync_state SET last_error = ?1 WHERE id = 1",
                    params![last_error],
                )?;
            }
        }
        Ok(())
    }

    pub fn get_tombstones_since(
        &self,
        since_ms: i64,
    ) -> Result<Vec<(String, String, i64)>, StorageError> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT entity_type, entity_key, deleted_at
             FROM sync_tombstones
             WHERE deleted_at > ?1
             ORDER BY deleted_at ASC",
        )?;
        let rows = stmt.query_map(params![since_ms], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn export_cloud_push_payload(
        &self,
        since_ms: i64,
    ) -> Result<(serde_json::Value, usize), StorageError> {
        let mut watch_progress_arr: Vec<serde_json::Value> = Vec::new();
        let mut watchlist_arr: Vec<serde_json::Value> = Vec::new();
        let mut sources_arr: Vec<serde_json::Value> = Vec::new();
        let mut repos_arr: Vec<serde_json::Value> = Vec::new();
        let mut canonical_arr: Vec<serde_json::Value> = Vec::new();
        let mut links_arr: Vec<serde_json::Value> = Vec::new();

        for wp in self.get_all_watch_progress()? {
            if wp.updated_at > since_ms {
                let key_id = WatchProgressPolicy::build_watch_key(
                    &wp.source_id,
                    &wp.media_id,
                    wp.season_number,
                    wp.episode_number,
                );
                watch_progress_arr.push(serde_json::json!({
                    "key_id": key_id,
                    "media_id": wp.media_id,
                    "source_id": wp.source_id,
                    "type": media_type_to_str(wp.r#type),
                    "title": wp.title,
                    "poster_url": wp.poster_url,
                    "season_number": wp.season_number,
                    "episode_number": wp.episode_number,
                    "position_ms": wp.position_ms,
                    "duration_ms": wp.duration_ms,
                    "is_completed": wp.is_completed,
                    "canonical_id": wp.canonical_id,
                    "updated_at": wp.updated_at,
                    "deleted_at": serde_json::Value::Null,
                }));
            }
        }

        for item in self.get_watchlist()? {
            let updated_at = item.last_checked_at.max(item.added_at);
            if updated_at > since_ms {
                let key_id = format!("{}:{}", item.source_id, item.media_id);
                let ext_json = item
                    .external_ids
                    .as_ref()
                    .filter(|e| !e.is_empty())
                    .and_then(|e| serde_json::to_string(e).ok());
                watchlist_arr.push(serde_json::json!({
                    "key_id": key_id,
                    "media_id": item.media_id,
                    "source_id": item.source_id,
                    "type": media_type_to_str(item.r#type),
                    "title": item.title,
                    "poster_url": item.poster_url,
                    "year": item.year,
                    "rating": item.rating,
                    "canonical_id": item.canonical_id,
                    "external_ids_json": ext_json,
                    "added_at": item.added_at,
                    "last_checked_at": item.last_checked_at,
                    "updated_at": updated_at,
                    "deleted_at": serde_json::Value::Null,
                }));
            }
        }

        for src in self.get_all_sources()? {
            if src.is_built_in {
                continue;
            }
            if src.added_at > since_ms {
                let types_json = serde_json::to_string(&src.supported_types)?;
                let langs_json = serde_json::to_string(&src.languages)?;
                sources_arr.push(serde_json::json!({
                    "id": src.id,
                    "name": src.name,
                    "version": src.version,
                    "base_url": src.base_url,
                    "manifest_url": src.manifest_url,
                    "driver_type": driver_type_to_str(src.driver_type),
                    "enabled": src.enabled,
                    "supported_types_json": types_json,
                    "languages_json": langs_json,
                    "repo_url": src.repo_url,
                    "sha256": src.sha256,
                    "status": src.status,
                    "playback_mode": src.playback_mode,
                    "added_at": src.added_at,
                    "updated_at": src.added_at,
                    "deleted_at": serde_json::Value::Null,
                }));
            }
        }

        for (repo, _) in self.get_source_repositories()? {
            let updated_at = repo.last_synced_at.max(repo.added_at);
            if updated_at > since_ms {
                repos_arr.push(serde_json::json!({
                    "url": repo.url,
                    "name": repo.name,
                    "description": repo.description,
                    "homepage": repo.homepage,
                    "version": repo.version,
                    "added_at": repo.added_at,
                    "updated_at": updated_at,
                    "deleted_at": serde_json::Value::Null,
                }));
            }
        }

        for cm in self.get_all_canonical_media()? {
            if cm.updated_at > since_ms {
                let ext = ExternalIds {
                    anilist_id: cm.anilist_id,
                    mal_id: cm.mal_id,
                    tmdb_id: cm.tmdb_id,
                    imdb_id: cm.imdb_id.clone(),
                    livechart_id: cm.livechart_id,
                };
                let ext_json = if ext.is_empty() {
                    None
                } else {
                    serde_json::to_string(&ext).ok()
                };
                canonical_arr.push(serde_json::json!({
                    "canonical_id": cm.canonical_id,
                    "type": media_type_to_str(cm.media_type),
                    "title": cm.primary_title,
                    "poster_url": cm.poster_url,
                    "year": cm.year,
                    "external_ids_json": ext_json,
                    "updated_at": cm.updated_at,
                    "deleted_at": serde_json::Value::Null,
                }));
            }
        }

        for link in self.get_all_media_source_links()? {
            if link.linked_at > since_ms {
                links_arr.push(serde_json::json!({
                    "source_id": link.source_id,
                    "media_id": link.media_id,
                    "canonical_id": link.canonical_id,
                    "updated_at": link.linked_at,
                    "deleted_at": serde_json::Value::Null,
                }));
            }
        }

        // Append tombstones since_ms so deletions propagate across devices
        for (entity_type, entity_key, deleted_at) in self.get_tombstones_since(since_ms)? {
            match entity_type.as_str() {
                "watch_progress" => {
                    watch_progress_arr.push(serde_json::json!({
                        "key_id": entity_key,
                        "media_id": "",
                        "source_id": "",
                        "type": "MOVIE",
                        "title": "",
                        "updated_at": deleted_at,
                        "deleted_at": deleted_at,
                    }));
                }
                "watchlist" => {
                    watchlist_arr.push(serde_json::json!({
                        "key_id": entity_key,
                        "media_id": "",
                        "source_id": "",
                        "type": "MOVIE",
                        "title": "",
                        "added_at": deleted_at,
                        "updated_at": deleted_at,
                        "deleted_at": deleted_at,
                    }));
                }
                "installed_sources" => {
                    sources_arr.push(serde_json::json!({
                        "id": entity_key,
                        "name": entity_key,
                        "version": "0.0.0",
                        "base_url": "",
                        "driver_type": "JS_PLUGIN",
                        "enabled": false,
                        "added_at": deleted_at,
                        "updated_at": deleted_at,
                        "deleted_at": deleted_at,
                    }));
                }
                "source_repositories" => {
                    repos_arr.push(serde_json::json!({
                        "url": entity_key,
                        "name": entity_key,
                        "added_at": deleted_at,
                        "updated_at": deleted_at,
                        "deleted_at": deleted_at,
                    }));
                }
                _ => {}
            }
        }

        let prefs_updated_at: i64 = {
            let conn = self.lock()?;
            conn.query_row(
                "SELECT value FROM schema_meta WHERE key = 'preferences_updated_at' LIMIT 1",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()?
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0)
        };

        let mut user_prefs_value = serde_json::Value::Null;
        let mut pushed_count = watch_progress_arr.len()
            + watchlist_arr.len()
            + sources_arr.len()
            + repos_arr.len()
            + canonical_arr.len()
            + links_arr.len();

        if prefs_updated_at > since_ms {
            let prefs = self.get_preferences()?;
            if let Ok(mut obj) = serde_json::to_value(&prefs) {
                if let Some(map) = obj.as_object_mut() {
                    // Exclude device-local player/visual/hint settings
                    for key in DEVICE_LOCAL_PREF_KEYS {
                        map.remove(*key);
                    }
                }
                user_prefs_value = serde_json::json!({
                    "prefsJson": obj,
                    "updatedAt": prefs_updated_at,
                });
                pushed_count += 1;
            }
        }

        let mut payload = serde_json::json!({
            "watchProgress": watch_progress_arr,
            "watchlist": watchlist_arr,
            "installedSources": sources_arr,
            "sourceRepositories": repos_arr,
            "canonicalMedia": canonical_arr,
            "mediaSourceLinks": links_arr,
        });
        if !user_prefs_value.is_null() {
            if let Some(map) = payload.as_object_mut() {
                map.insert("userPreferences".to_string(), user_prefs_value);
            }
        }

        Ok((payload, pushed_count))
    }

    pub fn apply_cloud_pull_payload(
        &self,
        payload: &serde_json::Value,
    ) -> Result<usize, StorageError> {
        let mut applied = 0usize;

        // 1. Installed Sources
        if let Some(items) = payload
            .get("installedSources")
            .and_then(serde_json::Value::as_array)
        {
            for item in items {
                let Some(id) = item.get("id").and_then(serde_json::Value::as_str) else {
                    continue;
                };
                let updated_at = item
                    .get("updated_at")
                    .and_then(serde_json::Value::as_i64)
                    .unwrap_or(0);
                if let Some(deleted_at) = item
                    .get("deleted_at")
                    .and_then(serde_json::Value::as_i64)
                {
                    let should_delete = self
                        .get_source_by_id(id)?
                        .map(|local| deleted_at >= local.added_at)
                        .unwrap_or(true);
                    if should_delete {
                        let conn = self.lock()?;
                        conn.execute("DELETE FROM installed_sources WHERE id = ?1", params![id])?;
                        record_tombstone_conn(&conn, "installed_sources", id, deleted_at)?;
                        applied += 1;
                    }
                    continue;
                }
                let existing_src = self.get_source_by_id(id)?;
                let local_ts = existing_src.as_ref().map(|s| s.added_at);
                let existing_raw_config = existing_src.and_then(|s| s.raw_config);
                if local_ts.is_none_or(|t| updated_at > t) {
                    let supported_types: Vec<MediaType> = item
                        .get("supported_types_json")
                        .and_then(serde_json::Value::as_str)
                        .and_then(|s| serde_json::from_str(s).ok())
                        .unwrap_or_default();
                    let languages: Vec<String> = item
                        .get("languages_json")
                        .and_then(serde_json::Value::as_str)
                        .and_then(|s| serde_json::from_str(s).ok())
                        .unwrap_or_default();
                    let src = InstalledSource {
                        id: id.to_string(),
                        name: item
                            .get("name")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or(id)
                            .to_string(),
                        version: item
                            .get("version")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or("1.0.0")
                            .to_string(),
                        base_url: item
                            .get("base_url")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        manifest_url: item
                            .get("manifest_url")
                            .and_then(serde_json::Value::as_str)
                            .map(String::from),
                        driver_type: str_to_driver_type(
                            item.get("driver_type")
                                .and_then(serde_json::Value::as_str)
                                .unwrap_or("JS_PLUGIN"),
                        ),
                        enabled: item
                            .get("enabled")
                            .and_then(serde_json::Value::as_bool)
                            .unwrap_or(true),
                        is_built_in: false,
                        supported_types,
                        languages,
                        // Preserve local plugin script/config! Cloud sync never ships raw_config.
                        raw_config: existing_raw_config,
                        added_at: item
                            .get("added_at")
                            .and_then(serde_json::Value::as_i64)
                            .unwrap_or(updated_at),
                        repo_url: item
                            .get("repo_url")
                            .and_then(serde_json::Value::as_str)
                            .map(String::from),
                        sha256: item
                            .get("sha256")
                            .and_then(serde_json::Value::as_str)
                            .map(String::from),
                        status: item
                            .get("status")
                            .and_then(serde_json::Value::as_str)
                            .map(String::from),
                        playback_mode: item
                            .get("playback_mode")
                            .and_then(serde_json::Value::as_str)
                            .map(String::from),
                    };
                    self.upsert_source(&src)?;
                    applied += 1;
                }
            }
        }

        // 2. Source Repositories
        if let Some(items) = payload
            .get("sourceRepositories")
            .and_then(serde_json::Value::as_array)
        {
            for item in items {
                let Some(url) = item.get("url").and_then(serde_json::Value::as_str) else {
                    continue;
                };
                let updated_at = item
                    .get("updated_at")
                    .and_then(serde_json::Value::as_i64)
                    .unwrap_or(0);
                if let Some(deleted_at) = item
                    .get("deleted_at")
                    .and_then(serde_json::Value::as_i64)
                {
                    let should_delete = self
                        .get_source_repository_by_url(url)?
                        .map(|(local, _)| deleted_at >= local.last_synced_at.max(local.added_at))
                        .unwrap_or(true);
                    if should_delete {
                        let conn = self.lock()?;
                        conn.execute(
                            "DELETE FROM source_repositories WHERE url = ?1",
                            params![url],
                        )?;
                        record_tombstone_conn(&conn, "source_repositories", url, deleted_at)?;
                        applied += 1;
                    }
                    continue;
                }
                let existing = self.get_source_repository_by_url(url)?;
                let local_ts = existing
                    .as_ref()
                    .map(|(r, _)| r.last_synced_at.max(r.added_at));
                if local_ts.is_none_or(|t| updated_at > t) {
                    let cached_index = existing.and_then(|(_, c)| c);
                    let repo = SourceRepository {
                        url: url.to_string(),
                        name: item
                            .get("name")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or(url)
                            .to_string(),
                        description: item
                            .get("description")
                            .and_then(serde_json::Value::as_str)
                            .map(String::from),
                        homepage: item
                            .get("homepage")
                            .and_then(serde_json::Value::as_str)
                            .map(String::from),
                        version: item
                            .get("version")
                            .and_then(serde_json::Value::as_str)
                            .map(String::from),
                        added_at: item
                            .get("added_at")
                            .and_then(serde_json::Value::as_i64)
                            .unwrap_or(updated_at),
                        last_synced_at: updated_at,
                        last_error: None,
                    };
                    self.upsert_source_repository(&repo, cached_index.as_deref())?;
                    applied += 1;
                }
            }
        }

        // 3. Canonical Media & Media Source Links
        {
            let conn = self.lock()?;
            if let Some(items) = payload
                .get("canonicalMedia")
                .and_then(serde_json::Value::as_array)
            {
                for item in items {
                    let Some(cid) = item
                        .get("canonical_id")
                        .and_then(serde_json::Value::as_str)
                    else {
                        continue;
                    };
                    let updated_at = item
                        .get("updated_at")
                        .and_then(serde_json::Value::as_i64)
                        .unwrap_or(0);
                    if item
                        .get("deleted_at")
                        .and_then(serde_json::Value::as_i64)
                        .is_some()
                    {
                        conn.execute(
                            "DELETE FROM canonical_media WHERE canonical_id = ?1",
                            params![cid],
                        )?;
                        applied += 1;
                        continue;
                    }
                    let existing = get_canonical_media_by_id_conn(&conn, cid)?;
                    if existing.as_ref().is_none_or(|l| updated_at > l.updated_at) {
                        let ext: ExternalIds = item
                            .get("external_ids_json")
                            .and_then(serde_json::Value::as_str)
                            .and_then(|s| serde_json::from_str(s).ok())
                            .unwrap_or_default();
                        let cm = CanonicalMedia {
                            canonical_id: cid.to_string(),
                            media_type: str_to_media_type(
                                item.get("type")
                                    .and_then(serde_json::Value::as_str)
                                    .unwrap_or("MOVIE"),
                            ),
                            primary_title: item
                                .get("title")
                                .and_then(serde_json::Value::as_str)
                                .unwrap_or("")
                                .to_string(),
                            alt_titles: existing
                                .as_ref()
                                .map(|l| l.alt_titles.clone())
                                .unwrap_or_default(),
                            anilist_id: ext.anilist_id,
                            mal_id: ext.mal_id,
                            tmdb_id: ext.tmdb_id,
                            imdb_id: ext.imdb_id,
                            livechart_id: ext.livechart_id,
                            poster_url: item
                                .get("poster_url")
                                .and_then(serde_json::Value::as_str)
                                .map(String::from),
                            year: item
                                .get("year")
                                .and_then(serde_json::Value::as_i64)
                                .map(|v| v as i32),
                            preferred_source_id: existing
                                .as_ref()
                                .and_then(|l| l.preferred_source_id.clone()),
                            preferred_media_id: existing
                                .as_ref()
                                .and_then(|l| l.preferred_media_id.clone()),
                            updated_at,
                        };
                        upsert_canonical_media_conn(&conn, &cm)?;
                        applied += 1;
                    }
                }
            }

            if let Some(items) = payload
                .get("mediaSourceLinks")
                .and_then(serde_json::Value::as_array)
            {
                for item in items {
                    let (Some(source_id), Some(media_id), Some(cid)) = (
                        item.get("source_id").and_then(serde_json::Value::as_str),
                        item.get("media_id").and_then(serde_json::Value::as_str),
                        item.get("canonical_id").and_then(serde_json::Value::as_str),
                    ) else {
                        continue;
                    };
                    let updated_at = item
                        .get("updated_at")
                        .and_then(serde_json::Value::as_i64)
                        .unwrap_or(0);
                    if item
                        .get("deleted_at")
                        .and_then(serde_json::Value::as_i64)
                        .is_some()
                    {
                        conn.execute(
                            "DELETE FROM media_source_links WHERE source_id = ?1 AND media_id = ?2",
                            params![source_id, media_id],
                        )?;
                        applied += 1;
                        continue;
                    }
                    let existing_ts: Option<i64> = conn
                        .query_row(
                            "SELECT linked_at FROM media_source_links WHERE source_id = ?1 AND media_id = ?2 LIMIT 1",
                            params![source_id, media_id],
                            |r| r.get(0),
                        )
                        .optional()?;
                    if existing_ts.is_none_or(|t| updated_at > t) {
                        let link = MediaSourceLink {
                            source_id: source_id.to_string(),
                            media_id: media_id.to_string(),
                            canonical_id: cid.to_string(),
                            media_type: MediaType::MOVIE,
                            source_title: String::new(),
                            match_kind: "cloud_sync".to_string(),
                            episode_offset: 0,
                            linked_at: updated_at,
                        };
                        upsert_media_source_link_conn(&conn, &link)?;
                        applied += 1;
                    }
                }
            }
        }

        // 4. Watch Progress (LWW + tombstones, tie-break prefers is_completed = true)
        if let Some(items) = payload
            .get("watchProgress")
            .and_then(serde_json::Value::as_array)
        {
            for item in items {
                let Some(key_id) = item.get("key_id").and_then(serde_json::Value::as_str) else {
                    continue;
                };
                let updated_at = item
                    .get("updated_at")
                    .and_then(serde_json::Value::as_i64)
                    .unwrap_or(0);
                if let Some(deleted_at) = item
                    .get("deleted_at")
                    .and_then(serde_json::Value::as_i64)
                {
                    let should_delete = self
                        .get_watch_progress_by_key(key_id)?
                        .map(|local| deleted_at >= local.updated_at)
                        .unwrap_or(true);
                    if should_delete {
                        let conn = self.lock()?;
                        conn.execute(
                            "DELETE FROM watch_progress WHERE key_id = ?1",
                            params![key_id],
                        )?;
                        record_tombstone_conn(&conn, "watch_progress", key_id, deleted_at)?;
                        applied += 1;
                    }
                    continue;
                }
                let is_completed = item
                    .get("is_completed")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false);
                let existing = self.get_watch_progress_by_key(key_id)?;
                let should_upsert = match existing {
                    None => true,
                    Some(ref local) => {
                        updated_at > local.updated_at
                            || (updated_at == local.updated_at
                                && is_completed
                                && !local.is_completed)
                    }
                };
                if should_upsert {
                    let wp = WatchProgress {
                        media_id: item
                            .get("media_id")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        source_id: item
                            .get("source_id")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        r#type: str_to_media_type(
                            item.get("type")
                                .and_then(serde_json::Value::as_str)
                                .unwrap_or("MOVIE"),
                        ),
                        title: item
                            .get("title")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        poster_url: item
                            .get("poster_url")
                            .and_then(serde_json::Value::as_str)
                            .map(String::from),
                        season_number: item
                            .get("season_number")
                            .and_then(serde_json::Value::as_i64)
                            .map(|v| v as i32),
                        episode_number: item
                            .get("episode_number")
                            .and_then(serde_json::Value::as_i64)
                            .map(|v| v as i32),
                        position_ms: item
                            .get("position_ms")
                            .and_then(serde_json::Value::as_i64)
                            .unwrap_or(0),
                        duration_ms: item
                            .get("duration_ms")
                            .and_then(serde_json::Value::as_i64)
                            .unwrap_or(0),
                        updated_at,
                        is_completed,
                        canonical_id: item
                            .get("canonical_id")
                            .and_then(serde_json::Value::as_str)
                            .map(String::from),
                    };
                    self.upsert_watch_progress(&wp)?;
                    applied += 1;
                }
            }
        }

        // 5. Watchlist (LWW + tombstones)
        if let Some(items) = payload
            .get("watchlist")
            .and_then(serde_json::Value::as_array)
        {
            for item in items {
                let Some(key_id) = item.get("key_id").and_then(serde_json::Value::as_str) else {
                    continue;
                };
                let updated_at = item
                    .get("updated_at")
                    .and_then(serde_json::Value::as_i64)
                    .unwrap_or(0);
                let (source_id, media_id) = match (
                    item.get("source_id").and_then(serde_json::Value::as_str),
                    item.get("media_id").and_then(serde_json::Value::as_str),
                ) {
                    (Some(s), Some(m)) if !s.is_empty() && !m.is_empty() => (s, m),
                    _ => match key_id.split_once(':') {
                        Some((s, m)) => (s, m),
                        None => continue,
                    },
                };
                if let Some(deleted_at) = item
                    .get("deleted_at")
                    .and_then(serde_json::Value::as_i64)
                {
                    let should_delete = self
                        .get_watchlist_item(source_id, media_id)?
                        .map(|local| deleted_at >= local.last_checked_at.max(local.added_at))
                        .unwrap_or(true);
                    if should_delete {
                        let conn = self.lock()?;
                        conn.execute("DELETE FROM watchlist WHERE key_id = ?1", params![key_id])?;
                        record_tombstone_conn(&conn, "watchlist", key_id, deleted_at)?;
                        applied += 1;
                    }
                    continue;
                }
                let existing = self.get_watchlist_item(source_id, media_id)?;
                let local_ts = existing
                    .as_ref()
                    .map(|l| l.last_checked_at.max(l.added_at));
                if local_ts.is_none_or(|t| updated_at > t) {
                    let external_ids = item
                        .get("external_ids_json")
                        .and_then(serde_json::Value::as_str)
                        .and_then(|s| serde_json::from_str::<ExternalIds>(s).ok());
                    let wl = WatchlistItem {
                        media_id: media_id.to_string(),
                        source_id: source_id.to_string(),
                        r#type: str_to_media_type(
                            item.get("type")
                                .and_then(serde_json::Value::as_str)
                                .unwrap_or("MOVIE"),
                        ),
                        title: item
                            .get("title")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        poster_url: item
                            .get("poster_url")
                            .and_then(serde_json::Value::as_str)
                            .map(String::from),
                        year: item
                            .get("year")
                            .and_then(serde_json::Value::as_i64)
                            .map(|v| v as i32),
                        rating: item.get("rating").and_then(serde_json::Value::as_f64),
                        added_at: item
                            .get("added_at")
                            .and_then(serde_json::Value::as_i64)
                            .unwrap_or(updated_at),
                        last_watched_season: existing.as_ref().and_then(|e| e.last_watched_season),
                        last_watched_episode: existing
                            .as_ref()
                            .and_then(|e| e.last_watched_episode),
                        known_episode_count: existing
                            .as_ref()
                            .map(|e| e.known_episode_count)
                            .unwrap_or(0),
                        latest_available_season: existing
                            .as_ref()
                            .and_then(|e| e.latest_available_season),
                        latest_available_episode: existing
                            .as_ref()
                            .and_then(|e| e.latest_available_episode),
                        latest_episode_count: existing
                            .as_ref()
                            .map(|e| e.latest_episode_count)
                            .unwrap_or(0),
                        has_new_episode: existing
                            .as_ref()
                            .map(|e| e.has_new_episode)
                            .unwrap_or(false),
                        unwatched_ahead_count: existing
                            .as_ref()
                            .map(|e| e.unwatched_ahead_count)
                            .unwrap_or(0),
                        last_checked_at: item
                            .get("last_checked_at")
                            .and_then(serde_json::Value::as_i64)
                            .unwrap_or(updated_at),
                        canonical_id: item
                            .get("canonical_id")
                            .and_then(serde_json::Value::as_str)
                            .map(String::from),
                        external_ids,
                        next_airing_at: existing.as_ref().and_then(|e| e.next_airing_at),
                        next_airing_episode: existing.as_ref().and_then(|e| e.next_airing_episode),
                    };
                    self.upsert_watchlist_item(&wl)?;
                    applied += 1;
                }
            }
        }

        // 6. Syncable User Preferences (preserve device-local player/visual/hint settings)
        if let Some(pref_obj) = payload
            .get("userPreferences")
            .and_then(serde_json::Value::as_object)
        {
            let remote_ts = pref_obj
                .get("updatedAt")
                .and_then(serde_json::Value::as_i64)
                .unwrap_or(0);
            let local_ts: i64 = {
                let conn = self.lock()?;
                conn.query_row(
                    "SELECT value FROM schema_meta WHERE key = 'preferences_updated_at' LIMIT 1",
                    [],
                    |row| row.get::<_, String>(0),
                )
                .optional()?
                .and_then(|s| s.parse::<i64>().ok())
                .unwrap_or(0)
            };
            if remote_ts > local_ts {
                if let Some(prefs_json) = pref_obj.get("prefsJson") {
                    let local_prefs = self.get_preferences()?;
                    if let Ok(mut merged_val) = serde_json::to_value(&local_prefs) {
                        if let (Some(target), Some(incoming)) =
                            (merged_val.as_object_mut(), prefs_json.as_object())
                        {
                            for (k, v) in incoming {
                                if !DEVICE_LOCAL_PREF_KEYS.contains(&k.as_str()) {
                                    target.insert(k.clone(), v.clone());
                                }
                            }
                        }
                        if let Ok(merged_prefs) =
                            serde_json::from_value::<AppPreferences>(merged_val)
                        {
                            let conn = self.lock()?;
                            let raw = serde_json::to_string(&merged_prefs)?;
                            conn.execute(
                                "INSERT OR REPLACE INTO preferences (id, json) VALUES (1, ?1)",
                                params![raw],
                            )?;
                            conn.execute(
                                "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('preferences_updated_at', ?1)",
                                params![remote_ts.to_string()],
                            )?;
                            applied += 1;
                        }
                    }
                }
            }
        }

        // Idempotent cleanup pass in case pull introduced canonical duplicates
        {
            let conn = self.lock()?;
            deduplicate_watchlist_by_canonical_id_conn(&conn)?;
        }

        Ok(applied)
    }
}

fn record_tombstone_conn(
    conn: &Connection,
    entity_type: &str,
    entity_key: &str,
    deleted_at: i64,
) -> Result<(), StorageError> {
    conn.execute(
        "INSERT OR REPLACE INTO sync_tombstones (entity_type, entity_key, deleted_at)
         VALUES (?1, ?2, ?3)",
        params![entity_type, entity_key, deleted_at],
    )?;
    Ok(())
}

fn clear_tombstone_conn(
    conn: &Connection,
    entity_type: &str,
    entity_key: &str,
) -> Result<(), StorageError> {
    conn.execute(
        "DELETE FROM sync_tombstones WHERE entity_type = ?1 AND entity_key = ?2",
        params![entity_type, entity_key],
    )?;
    Ok(())
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn media_type_to_str(t: MediaType) -> &'static str {
    match t {
        MediaType::MOVIE => "MOVIE",
        MediaType::TV => "TV",
        MediaType::ANIME => "ANIME",
        MediaType::LIVE => "LIVE",
    }
}

fn str_to_media_type(s: &str) -> MediaType {
    match s.to_uppercase().as_str() {
        "TV" => MediaType::TV,
        "ANIME" => MediaType::ANIME,
        "LIVE" => MediaType::LIVE,
        _ => MediaType::MOVIE,
    }
}

fn driver_type_to_str(d: SourceDriverType) -> &'static str {
    match d {
        SourceDriverType::BUILTIN => "BUILTIN",
        SourceDriverType::JSON_MANIFEST => "JSON_MANIFEST",
        SourceDriverType::JS_PLUGIN => "JS_PLUGIN",
    }
}

fn str_to_driver_type(s: &str) -> SourceDriverType {
    match s.to_uppercase().as_str() {
        "JSON_MANIFEST" => SourceDriverType::JSON_MANIFEST,
        "JS_PLUGIN" => SourceDriverType::JS_PLUGIN,
        _ => SourceDriverType::BUILTIN,
    }
}

fn compare_semver_str(a: &str, b: &str) -> std::cmp::Ordering {
    let parse = |s: &str| -> (u64, u64, u64) {
        let core = s
            .trim()
            .trim_start_matches(['v', 'V'])
            .split(['-', '+'])
            .next()
            .unwrap_or("");
        let mut parts = core.split('.').map(|p| p.parse::<u64>().unwrap_or(0));
        (
            parts.next().unwrap_or(0),
            parts.next().unwrap_or(0),
            parts.next().unwrap_or(0),
        )
    };
    parse(a).cmp(&parse(b))
}

fn map_source_repository_row(
    row: &Row<'_>,
) -> rusqlite::Result<(SourceRepository, Option<String>)> {
    let repo = SourceRepository {
        url: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        homepage: row.get(3)?,
        version: row.get(4)?,
        added_at: row.get(5)?,
        last_synced_at: row.get(6)?,
        last_error: row.get(7)?,
    };
    let cached_index_json: Option<String> = row.get(8)?;
    Ok((repo, cached_index_json))
}

fn map_source_row(row: &Row<'_>) -> rusqlite::Result<InstalledSource> {
    let driver_str: String = row.get(5)?;
    let enabled_int: i64 = row.get(6)?;
    let built_in_int: i64 = row.get(7)?;
    let types_json: String = row.get(8)?;
    let langs_json: String = row.get(9)?;
    let supported_types: Vec<MediaType> = serde_json::from_str(&types_json).unwrap_or_default();
    let languages: Vec<String> = serde_json::from_str(&langs_json).unwrap_or_default();

    Ok(InstalledSource {
        id: row.get(0)?,
        name: row.get(1)?,
        version: row.get(2)?,
        base_url: row.get(3)?,
        manifest_url: row.get(4)?,
        driver_type: str_to_driver_type(&driver_str),
        enabled: enabled_int != 0,
        is_built_in: built_in_int != 0,
        supported_types,
        languages,
        raw_config: row.get(10)?,
        added_at: row.get(11)?,
        repo_url: row.get(12)?,
        sha256: row.get(13)?,
        status: row.get(14)?,
        playback_mode: row.get(15)?,
    })
}

fn map_watch_progress_row(row: &Row<'_>) -> rusqlite::Result<WatchProgress> {
    let type_str: String = row.get(2)?;
    let completed_int: i64 = row.get(10)?;
    Ok(WatchProgress {
        media_id: row.get(0)?,
        source_id: row.get(1)?,
        r#type: str_to_media_type(&type_str),
        title: row.get(3)?,
        poster_url: row.get(4)?,
        season_number: row.get(5)?,
        episode_number: row.get(6)?,
        position_ms: row.get(7)?,
        duration_ms: row.get(8)?,
        updated_at: row.get(9)?,
        is_completed: completed_int != 0,
        canonical_id: row.get(11)?,
    })
}

fn map_watchlist_row(row: &Row<'_>) -> rusqlite::Result<WatchlistItem> {
    let type_str: String = row.get(2)?;
    let has_new_int: i64 = row.get(14)?;
    let external_ids_json: Option<String> = row.get(18)?;
    let external_ids = external_ids_json
        .as_deref()
        .and_then(|s| serde_json::from_str::<ExternalIds>(s).ok());
    Ok(WatchlistItem {
        media_id: row.get(0)?,
        source_id: row.get(1)?,
        r#type: str_to_media_type(&type_str),
        title: row.get(3)?,
        poster_url: row.get(4)?,
        year: row.get(5)?,
        rating: row.get(6)?,
        added_at: row.get(7)?,
        last_watched_season: row.get(8)?,
        last_watched_episode: row.get(9)?,
        known_episode_count: row.get(10)?,
        latest_available_season: row.get(11)?,
        latest_available_episode: row.get(12)?,
        latest_episode_count: row.get(13)?,
        has_new_episode: has_new_int != 0,
        unwatched_ahead_count: row.get(15)?,
        last_checked_at: row.get(16)?,
        canonical_id: row.get(17)?,
        external_ids,
        next_airing_at: row.get(19)?,
        next_airing_episode: row.get(20)?,
    })
}

fn map_canonical_media_row(row: &Row<'_>) -> rusqlite::Result<CanonicalMedia> {
    let type_str: String = row.get(1)?;
    let alt_titles_json: String = row.get(3)?;
    let alt_titles: Vec<String> = serde_json::from_str(&alt_titles_json).unwrap_or_default();
    Ok(CanonicalMedia {
        canonical_id: row.get(0)?,
        media_type: str_to_media_type(&type_str),
        primary_title: row.get(2)?,
        alt_titles,
        anilist_id: row.get(4)?,
        mal_id: row.get(5)?,
        tmdb_id: row.get(6)?,
        imdb_id: row.get(7)?,
        livechart_id: row.get(8)?,
        poster_url: row.get(9)?,
        year: row.get(10)?,
        preferred_source_id: row.get(11)?,
        preferred_media_id: row.get(12)?,
        updated_at: row.get(13)?,
    })
}

fn map_media_source_link_row(row: &Row<'_>) -> rusqlite::Result<MediaSourceLink> {
    let type_str: String = row.get(3)?;
    Ok(MediaSourceLink {
        source_id: row.get(0)?,
        media_id: row.get(1)?,
        canonical_id: row.get(2)?,
        media_type: str_to_media_type(&type_str),
        source_title: row.get(4)?,
        match_kind: row.get(5)?,
        episode_offset: row.get(6)?,
        linked_at: row.get(7)?,
    })
}

pub fn deterministic_canonical_id(
    media_type: MediaType,
    external_ids: Option<&ExternalIds>,
) -> Option<String> {
    let ext = external_ids?;
    if let Some(anilist) = ext.anilist_id {
        return Some(format!("anilist:{anilist}"));
    }
    if let Some(tmdb) = ext.tmdb_id {
        let seg = match media_type {
            MediaType::TV => "tv",
            MediaType::MOVIE => "movie",
            MediaType::ANIME => "anime",
            MediaType::LIVE => "live",
        };
        return Some(format!("tmdb:{seg}:{tmdb}"));
    }
    if let Some(mal) = ext.mal_id {
        return Some(format!("mal:{mal}"));
    }
    if let Some(imdb) = ext
        .imdb_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(format!("imdb:{imdb}"));
    }
    if let Some(lc) = ext.livechart_id {
        return Some(format!("livechart:{lc}"));
    }
    None
}

fn resolve_canonical_id_conn(
    conn: &Connection,
    source_id: &str,
    media_id: &str,
) -> Result<Option<String>, StorageError> {
    conn.query_row(
        "SELECT canonical_id FROM media_source_links WHERE source_id = ?1 AND media_id = ?2 LIMIT 1",
        params![source_id, media_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(Into::into)
}

fn get_canonical_media_by_id_conn(
    conn: &Connection,
    canonical_id: &str,
) -> Result<Option<CanonicalMedia>, StorageError> {
    conn.query_row(
        "SELECT canonical_id, media_type, primary_title, alt_titles_json,
                anilist_id, mal_id, tmdb_id, imdb_id, livechart_id,
                poster_url, year, preferred_source_id, preferred_media_id, updated_at
         FROM canonical_media WHERE canonical_id = ?1 LIMIT 1",
        params![canonical_id],
        map_canonical_media_row,
    )
    .optional()
    .map_err(Into::into)
}

fn find_canonical_by_external_ids_conn(
    conn: &Connection,
    ext: &ExternalIds,
    media_type: MediaType,
) -> Result<Option<CanonicalMedia>, StorageError> {
    if let Some(anilist_id) = ext.anilist_id {
        if let Some(found) = conn
            .query_row(
                "SELECT canonical_id, media_type, primary_title, alt_titles_json,
                        anilist_id, mal_id, tmdb_id, imdb_id, livechart_id,
                        poster_url, year, preferred_source_id, preferred_media_id, updated_at
                 FROM canonical_media WHERE anilist_id = ?1 LIMIT 1",
                params![anilist_id],
                map_canonical_media_row,
            )
            .optional()?
        {
            return Ok(Some(found));
        }
    }
    if let Some(tmdb_id) = ext.tmdb_id {
        if let Some(found) = conn
            .query_row(
                "SELECT canonical_id, media_type, primary_title, alt_titles_json,
                        anilist_id, mal_id, tmdb_id, imdb_id, livechart_id,
                        poster_url, year, preferred_source_id, preferred_media_id, updated_at
                 FROM canonical_media WHERE tmdb_id = ?1 AND media_type = ?2 LIMIT 1",
                params![tmdb_id, media_type_to_str(media_type)],
                map_canonical_media_row,
            )
            .optional()?
        {
            return Ok(Some(found));
        }
    }
    if let Some(mal_id) = ext.mal_id {
        if let Some(found) = conn
            .query_row(
                "SELECT canonical_id, media_type, primary_title, alt_titles_json,
                        anilist_id, mal_id, tmdb_id, imdb_id, livechart_id,
                        poster_url, year, preferred_source_id, preferred_media_id, updated_at
                 FROM canonical_media WHERE mal_id = ?1 LIMIT 1",
                params![mal_id],
                map_canonical_media_row,
            )
            .optional()?
        {
            return Ok(Some(found));
        }
    }
    if let Some(imdb_id) = ext
        .imdb_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some(found) = conn
            .query_row(
                "SELECT canonical_id, media_type, primary_title, alt_titles_json,
                        anilist_id, mal_id, tmdb_id, imdb_id, livechart_id,
                        poster_url, year, preferred_source_id, preferred_media_id, updated_at
                 FROM canonical_media WHERE imdb_id = ?1 LIMIT 1",
                params![imdb_id],
                map_canonical_media_row,
            )
            .optional()?
        {
            return Ok(Some(found));
        }
    }
    if let Some(livechart_id) = ext.livechart_id {
        if let Some(found) = conn
            .query_row(
                "SELECT canonical_id, media_type, primary_title, alt_titles_json,
                        anilist_id, mal_id, tmdb_id, imdb_id, livechart_id,
                        poster_url, year, preferred_source_id, preferred_media_id, updated_at
                 FROM canonical_media WHERE livechart_id = ?1 LIMIT 1",
                params![livechart_id],
                map_canonical_media_row,
            )
            .optional()?
        {
            return Ok(Some(found));
        }
    }
    Ok(None)
}

fn get_source_links_by_canonical_id_conn(
    conn: &Connection,
    canonical_id: &str,
) -> Result<Vec<MediaSourceLink>, StorageError> {
    let mut stmt = conn.prepare(
        "SELECT source_id, media_id, canonical_id, media_type, source_title,
                match_kind, episode_offset, linked_at
         FROM media_source_links
         WHERE canonical_id = ?1
         ORDER BY linked_at DESC",
    )?;
    let rows = stmt.query_map(params![canonical_id], map_media_source_link_row)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

fn upsert_canonical_media_conn(
    conn: &Connection,
    cm: &CanonicalMedia,
) -> Result<(), StorageError> {
    let alt_json = serde_json::to_string(&cm.alt_titles)?;
    conn.execute(
        "INSERT OR REPLACE INTO canonical_media
         (canonical_id, media_type, primary_title, alt_titles_json,
          anilist_id, mal_id, tmdb_id, imdb_id, livechart_id,
          poster_url, year, preferred_source_id, preferred_media_id, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
        params![
            cm.canonical_id,
            media_type_to_str(cm.media_type),
            cm.primary_title,
            alt_json,
            cm.anilist_id,
            cm.mal_id,
            cm.tmdb_id,
            cm.imdb_id,
            cm.livechart_id,
            cm.poster_url,
            cm.year,
            cm.preferred_source_id,
            cm.preferred_media_id,
            cm.updated_at,
        ],
    )?;
    Ok(())
}

fn upsert_media_source_link_conn(
    conn: &Connection,
    link: &MediaSourceLink,
) -> Result<(), StorageError> {
    conn.execute(
        "INSERT OR REPLACE INTO media_source_links
         (source_id, media_id, canonical_id, media_type, source_title, match_kind, episode_offset, linked_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            link.source_id,
            link.media_id,
            link.canonical_id,
            media_type_to_str(link.media_type),
            link.source_title,
            link.match_kind,
            link.episode_offset,
            link.linked_at,
        ],
    )?;
    Ok(())
}

fn merge_external_ids_into_canonical(cm: &mut CanonicalMedia, ext: &ExternalIds) {
    if cm.anilist_id.is_none() {
        cm.anilist_id = ext.anilist_id;
    }
    if cm.mal_id.is_none() {
        cm.mal_id = ext.mal_id;
    }
    if cm.tmdb_id.is_none() {
        cm.tmdb_id = ext.tmdb_id;
    }
    if cm.imdb_id.is_none() {
        cm.imdb_id = ext
            .imdb_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);
    }
    if cm.livechart_id.is_none() {
        cm.livechart_id = ext.livechart_id;
    }
}

fn merge_alt_titles(target: &mut Vec<String>, incoming: &[String]) {
    let mut seen: HashSet<String> = target.iter().map(|s| s.to_lowercase()).collect();
    for title in incoming {
        let trimmed = title.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_lowercase()) {
            target.push(trimmed.to_string());
        }
    }
}

fn merge_canonical_ids_conn(
    conn: &Connection,
    winner_id: &str,
    loser_id: &str,
    now: i64,
) -> Result<(), StorageError> {
    if winner_id == loser_id {
        return Ok(());
    }
    if let (Some(mut winner), Some(loser)) = (
        get_canonical_media_by_id_conn(conn, winner_id)?,
        get_canonical_media_by_id_conn(conn, loser_id)?,
    ) {
        if winner.anilist_id.is_none() {
            winner.anilist_id = loser.anilist_id;
        }
        if winner.mal_id.is_none() {
            winner.mal_id = loser.mal_id;
        }
        if winner.tmdb_id.is_none() {
            winner.tmdb_id = loser.tmdb_id;
        }
        if winner.imdb_id.is_none() {
            winner.imdb_id = loser.imdb_id;
        }
        if winner.livechart_id.is_none() {
            winner.livechart_id = loser.livechart_id;
        }
        if winner.poster_url.is_none() {
            winner.poster_url = loser.poster_url;
        }
        if winner.year.is_none() {
            winner.year = loser.year;
        }
        if winner.preferred_source_id.is_none() {
            winner.preferred_source_id = loser.preferred_source_id;
            winner.preferred_media_id = loser.preferred_media_id;
        }
        merge_alt_titles(&mut winner.alt_titles, &loser.alt_titles);
        if !loser.primary_title.trim().is_empty()
            && !loser.primary_title.eq_ignore_ascii_case(&winner.primary_title)
        {
            merge_alt_titles(&mut winner.alt_titles, &[loser.primary_title]);
        }
        winner.updated_at = now;
        upsert_canonical_media_conn(conn, &winner)?;
    }

    conn.execute(
        "UPDATE media_source_links SET canonical_id = ?1 WHERE canonical_id = ?2",
        params![winner_id, loser_id],
    )?;
    conn.execute(
        "UPDATE watch_progress SET canonical_id = ?1 WHERE canonical_id = ?2",
        params![winner_id, loser_id],
    )?;
    conn.execute(
        "UPDATE watchlist SET canonical_id = ?1 WHERE canonical_id = ?2",
        params![winner_id, loser_id],
    )?;
    conn.execute(
        "DELETE FROM canonical_media WHERE canonical_id = ?1",
        params![loser_id],
    )?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn ensure_canonical_link_conn(
    conn: &Connection,
    source_id: &str,
    media_id: &str,
    media_type: MediaType,
    title: &str,
    poster_url: Option<&str>,
    year: Option<i32>,
    external_ids: Option<&ExternalIds>,
    alt_titles: &[String],
    match_kind: &str,
    now: i64,
) -> Result<CanonicalMedia, StorageError> {
    let existing_link_cid = resolve_canonical_id_conn(conn, source_id, media_id)?;
    let ext_match = external_ids
        .filter(|e| !e.is_empty())
        .and_then(|e| find_canonical_by_external_ids_conn(conn, e, media_type).ok().flatten());
    let deterministic_id = deterministic_canonical_id(media_type, external_ids);

    let target_cid = deterministic_id
        .or_else(|| ext_match.as_ref().map(|c| c.canonical_id.clone()))
        .or_else(|| existing_link_cid.clone())
        .unwrap_or_else(|| format!("custom:{}", Uuid::new_v4()));

    let mut base = get_canonical_media_by_id_conn(conn, &target_cid)?.unwrap_or(CanonicalMedia {
        canonical_id: target_cid.clone(),
        media_type,
        primary_title: title.to_string(),
        alt_titles: Vec::new(),
        anilist_id: None,
        mal_id: None,
        tmdb_id: None,
        imdb_id: None,
        livechart_id: None,
        poster_url: poster_url.map(String::from),
        year,
        preferred_source_id: Some(source_id.to_string()),
        preferred_media_id: Some(media_id.to_string()),
        updated_at: now,
    });

    if base.primary_title.trim().is_empty() && !title.trim().is_empty() {
        base.primary_title = title.to_string();
    }
    if base.poster_url.is_none() {
        base.poster_url = poster_url.map(String::from);
    }
    if base.year.is_none() {
        base.year = year;
    }
    if let Some(ext) = external_ids {
        merge_external_ids_into_canonical(&mut base, ext);
    }
    merge_alt_titles(&mut base.alt_titles, alt_titles);
    if base.preferred_source_id.is_none()
        || (base.preferred_source_id.as_deref() == Some("schedule_pending")
            && source_id != "schedule_pending")
    {
        base.preferred_source_id = Some(source_id.to_string());
        base.preferred_media_id = Some(media_id.to_string());
    }
    base.updated_at = now;
    upsert_canonical_media_conn(conn, &base)?;

    for loser in [
        existing_link_cid.as_deref(),
        ext_match.as_ref().map(|c| c.canonical_id.as_str()),
    ]
    .into_iter()
    .flatten()
    {
        if loser != target_cid {
            merge_canonical_ids_conn(conn, &target_cid, loser, now)?;
        }
    }

    let link = MediaSourceLink {
        source_id: source_id.to_string(),
        media_id: media_id.to_string(),
        canonical_id: target_cid.clone(),
        media_type,
        source_title: title.to_string(),
        match_kind: match_kind.to_string(),
        episode_offset: 0,
        linked_at: now,
    };
    upsert_media_source_link_conn(conn, &link)?;

    conn.execute(
        "UPDATE watch_progress SET canonical_id = ?1
         WHERE source_id = ?2 AND media_id = ?3 AND (canonical_id IS NULL OR canonical_id != ?1)",
        params![target_cid, source_id, media_id],
    )?;
    conn.execute(
        "UPDATE watchlist SET canonical_id = ?1
         WHERE source_id = ?2 AND media_id = ?3 AND (canonical_id IS NULL OR canonical_id != ?1)",
        params![target_cid, source_id, media_id],
    )?;

    Ok(get_canonical_media_by_id_conn(conn, &target_cid)?.unwrap_or(base))
}

fn merge_watchlist_metadata_into(target: &mut WatchlistItem, other: &WatchlistItem) {
    if other.added_at > 0 && (target.added_at <= 0 || other.added_at < target.added_at) {
        target.added_at = other.added_at;
    }
    let other_ep = other
        .last_watched_episode
        .map(|e| (other.last_watched_season.unwrap_or(1), e));
    let target_ep = target
        .last_watched_episode
        .map(|e| (target.last_watched_season.unwrap_or(1), e));
    if other_ep.is_some() && other_ep > target_ep {
        target.last_watched_season = other.last_watched_season;
        target.last_watched_episode = other.last_watched_episode;
    }
    if target.known_episode_count == 0 && other.known_episode_count > 0 {
        target.known_episode_count = other.known_episode_count;
    }
    if target.latest_available_episode.is_none() && other.latest_available_episode.is_some() {
        target.latest_available_season = other.latest_available_season;
        target.latest_available_episode = other.latest_available_episode;
        target.latest_episode_count = other.latest_episode_count;
        target.has_new_episode = other.has_new_episode;
        target.unwatched_ahead_count = other.unwatched_ahead_count;
    }
    if target.poster_url.is_none() {
        target.poster_url = other.poster_url.clone();
    }
    if target.year.is_none() {
        target.year = other.year;
    }
    if target.rating.is_none() {
        target.rating = other.rating;
    }
    if target.external_ids.is_none() {
        target.external_ids = other.external_ids.clone();
    }
    if target.next_airing_at.is_none() && other.next_airing_at.is_some() {
        target.next_airing_at = other.next_airing_at;
        target.next_airing_episode = other.next_airing_episode;
    }
}

fn upsert_watchlist_row_conn(conn: &Connection, item: &WatchlistItem) -> Result<(), StorageError> {
    let external_ids_json = match item.external_ids.as_ref() {
        Some(ext) if !ext.is_empty() => Some(serde_json::to_string(ext)?),
        _ => None,
    };
    let key_id = format!("{}:{}", item.source_id, item.media_id);
    conn.execute(
        "INSERT INTO watchlist
         (key_id, media_id, source_id, type, title, poster_url, year, rating, added_at,
          last_watched_season, last_watched_episode, known_episode_count,
          latest_available_season, latest_available_episode, latest_episode_count,
          has_new_episode, unwatched_ahead_count, last_checked_at,
          canonical_id, external_ids_json, next_airing_at, next_airing_episode)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)
         ON CONFLICT(key_id) DO UPDATE SET
          media_id = excluded.media_id,
          source_id = excluded.source_id,
          type = excluded.type,
          title = excluded.title,
          poster_url = excluded.poster_url,
          year = excluded.year,
          rating = excluded.rating,
          added_at = excluded.added_at,
          last_watched_season = excluded.last_watched_season,
          last_watched_episode = excluded.last_watched_episode,
          known_episode_count = excluded.known_episode_count,
          latest_available_season = excluded.latest_available_season,
          latest_available_episode = excluded.latest_available_episode,
          latest_episode_count = excluded.latest_episode_count,
          has_new_episode = excluded.has_new_episode,
          unwatched_ahead_count = excluded.unwatched_ahead_count,
          last_checked_at = excluded.last_checked_at,
          canonical_id = COALESCE(excluded.canonical_id, watchlist.canonical_id),
          external_ids_json = COALESCE(excluded.external_ids_json, watchlist.external_ids_json),
          next_airing_at = COALESCE(excluded.next_airing_at, watchlist.next_airing_at),
          next_airing_episode = COALESCE(excluded.next_airing_episode, watchlist.next_airing_episode)",
        params![
            key_id,
            item.media_id,
            item.source_id,
            media_type_to_str(item.r#type),
            item.title,
            item.poster_url,
            item.year,
            item.rating,
            item.added_at,
            item.last_watched_season,
            item.last_watched_episode,
            item.known_episode_count,
            item.latest_available_season,
            item.latest_available_episode,
            item.latest_episode_count,
            if item.has_new_episode { 1 } else { 0 },
            item.unwatched_ahead_count,
            item.last_checked_at,
            item.canonical_id,
            external_ids_json,
            item.next_airing_at,
            item.next_airing_episode,
        ],
    )?;
    Ok(())
}

fn deduplicate_watchlist_by_canonical_id_conn(conn: &Connection) -> Result<usize, StorageError> {
    let dup_cids: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT canonical_id
             FROM watchlist
             WHERE canonical_id IS NOT NULL AND TRIM(canonical_id) != ''
             GROUP BY canonical_id
             HAVING COUNT(1) > 1",
        )?;
        let collected = stmt
            .query_map([], |row| row.get::<_, String>(0))?
            .filter_map(Result::ok)
            .collect();
        collected
    };

    let mut removed = 0usize;
    for cid in dup_cids {
        let rows: Vec<WatchlistItem> = {
            let mut stmt = conn.prepare(
                "SELECT media_id, source_id, type, title, poster_url, year, rating, added_at,
                        last_watched_season, last_watched_episode, known_episode_count,
                        latest_available_season, latest_available_episode, latest_episode_count,
                        has_new_episode, unwatched_ahead_count, last_checked_at,
                        canonical_id, external_ids_json, next_airing_at, next_airing_episode
                 FROM watchlist
                 WHERE canonical_id = ?1
                 ORDER BY CASE WHEN source_id = 'schedule_pending' THEN 1 ELSE 0 END ASC,
                          last_checked_at DESC,
                          added_at DESC",
            )?;
            let collected = stmt
                .query_map(params![cid], map_watchlist_row)?
                .filter_map(Result::ok)
                .collect();
            collected
        };

        if rows.len() <= 1 {
            continue;
        }

        let mut winner = rows[0].clone();
        for loser in rows.iter().skip(1) {
            merge_watchlist_metadata_into(&mut winner, loser);
        }
        let winner_key = format!("{}:{}", winner.source_id, winner.media_id);
        let deleted = conn.execute(
            "DELETE FROM watchlist WHERE canonical_id = ?1 AND key_id != ?2",
            params![cid, winner_key],
        )?;
        removed += deleted;
        upsert_watchlist_row_conn(conn, &winner)?;
    }

    Ok(removed)
}

fn map_paired_device_row(row: &Row<'_>) -> rusqlite::Result<PairedDevice> {
    let port_i64: i64 = row.get(3)?;
    Ok(PairedDevice {
        id: row.get(0)?,
        name: row.get(1)?,
        host: row.get(2)?,
        port: port_i64 as u16,
        token: row.get(4)?,
        last_synced_at: row.get(5)?,
        platform: row.get(6)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_ep(
        media_id: &str,
        season: i32,
        ep: i32,
        pos: i64,
        dur: i64,
        updated_at: i64,
        completed: bool,
    ) -> WatchProgress {
        WatchProgress {
            media_id: media_id.to_string(),
            source_id: "builtin_movy_sx".to_string(),
            r#type: MediaType::TV,
            title: "Breaking Bad".to_string(),
            poster_url: None,
            season_number: Some(season),
            episode_number: Some(ep),
            position_ms: pos,
            duration_ms: dur,
            updated_at,
            is_completed: completed,
            canonical_id: None,
        }
    }

    #[test]
    fn continue_watching_deduplicates_series_to_latest_episode() {
        let storage = AtrisStorage::open_in_memory().unwrap();
        // E1 watched at t=1000, E2 watched at t=2000 (both unfinished, >= 10s)
        storage
            .upsert_watch_progress(&sample_ep("1396", 1, 1, 300_000, 2_700_000, 1000, false))
            .unwrap();
        storage
            .upsert_watch_progress(&sample_ep("1396", 1, 2, 450_000, 2_700_000, 2000, false))
            .unwrap();

        let cw = storage.get_continue_watching(20).unwrap();
        assert_eq!(cw.len(), 1);
        assert_eq!(cw[0].episode_number, Some(2));
    }

    #[test]
    fn continue_watching_tie_breaker_deduplicates_equal_timestamps() {
        let storage = AtrisStorage::open_in_memory().unwrap();
        storage
            .upsert_watch_progress(&sample_ep("1396", 1, 1, 300_000, 2_700_000, 5000, false))
            .unwrap();
        storage
            .upsert_watch_progress(&sample_ep("1396", 1, 2, 450_000, 2_700_000, 5000, false))
            .unwrap();

        let cw = storage.get_continue_watching(20).unwrap();
        assert_eq!(cw.len(), 1);
    }

    #[test]
    fn continue_watching_excludes_completed_short_and_live() {
        let storage = AtrisStorage::open_in_memory().unwrap();
        // Completed -> excluded
        storage
            .upsert_watch_progress(&sample_ep("1", 1, 1, 2_500_000, 2_700_000, 1000, true))
            .unwrap();
        // Under 10s -> excluded
        storage
            .upsert_watch_progress(&sample_ep("2", 1, 1, 5_000, 2_700_000, 2000, false))
            .unwrap();
        // LIVE -> excluded
        storage
            .upsert_watch_progress(&WatchProgress {
                media_id: "live1".into(),
                source_id: "src".into(),
                r#type: MediaType::LIVE,
                title: "News".into(),
                poster_url: None,
                season_number: None,
                episode_number: None,
                position_ms: 60_000,
                duration_ms: 0,
                updated_at: 3000,
                is_completed: false,
                canonical_id: None,
            })
            .unwrap();
        // Valid -> included
        storage
            .upsert_watch_progress(&sample_ep("3", 1, 1, 25_000, 2_700_000, 4000, false))
            .unwrap();

        let cw = storage.get_continue_watching(20).unwrap();
        assert_eq!(cw.len(), 1);
        assert_eq!(cw[0].media_id, "3");
    }

    #[test]
    fn rewatch_older_episode_moves_it_to_top() {
        let storage = AtrisStorage::open_in_memory().unwrap();
        storage
            .upsert_watch_progress(&sample_ep("1396", 1, 5, 400_000, 2_700_000, 2000, false))
            .unwrap();
        // Rewatch E1 later at t=9000
        storage
            .upsert_watch_progress(&sample_ep("1396", 1, 1, 120_000, 2_700_000, 9000, false))
            .unwrap();

        let cw = storage.get_continue_watching(20).unwrap();
        assert_eq!(cw.len(), 1);
        assert_eq!(cw[0].episode_number, Some(1));
    }

    #[test]
    fn lww_sync_merge_respects_timestamps_and_completion_tie_breaker() {
        let storage = AtrisStorage::open_in_memory().unwrap();
        // Local builtin source
        storage
            .upsert_source(&InstalledSource {
                id: "builtin_movy_sx".into(),
                name: "Movy".into(),
                version: "1.0.0".into(),
                base_url: "https://www.movy.sx/tr".into(),
                manifest_url: None,
                driver_type: SourceDriverType::BUILTIN,
                enabled: true,
                is_built_in: true,
                supported_types: vec![MediaType::MOVIE],
                languages: vec!["tr".into()],
                raw_config: None,
                added_at: 100,
                repo_url: None,
                sha256: None,
                status: None,
                playback_mode: None,
            })
            .unwrap();

        // Local newer progress (t=5000) and equal-timestamp unfinished (t=3000)
        storage
            .upsert_watch_progress(&sample_ep("100", 1, 1, 900_000, 2_700_000, 5000, false))
            .unwrap();
        storage
            .upsert_watch_progress(&sample_ep("200", 1, 1, 900_000, 2_700_000, 3000, false))
            .unwrap();

        let remote = SyncPayload {
            sources: vec![
                // Builtin should be ignored
                InstalledSource {
                    id: "builtin_movy_sx".into(),
                    name: "Tampered".into(),
                    version: "9.9.9".into(),
                    base_url: "https://evil.example".into(),
                    manifest_url: None,
                    driver_type: SourceDriverType::BUILTIN,
                    enabled: false,
                    is_built_in: true,
                    supported_types: vec![],
                    languages: vec![],
                    raw_config: None,
                    added_at: 99999,
                    repo_url: None,
                    sha256: None,
                    status: None,
                    playback_mode: None,
                },
                // Custom source should be pulled
                InstalledSource {
                    id: "custom_json".into(),
                    name: "Custom".into(),
                    version: "1.0.0".into(),
                    base_url: "https://example.com".into(),
                    manifest_url: Some("https://example.com/src.json".into()),
                    driver_type: SourceDriverType::JSON_MANIFEST,
                    enabled: true,
                    is_built_in: false,
                    supported_types: vec![MediaType::MOVIE],
                    languages: vec!["en".into()],
                    raw_config: Some("{}".into()),
                    added_at: 2000,
                    repo_url: None,
                    sha256: None,
                    status: None,
                    playback_mode: None,
                },
            ],
            watch_progress: vec![
                // Older than local (t=1000 < 5000) -> ignored
                sample_ep("100", 1, 1, 100_000, 2_700_000, 1000, false),
                // Equal timestamp, completed=true -> wins tie-breaker
                sample_ep("200", 1, 1, 2_600_000, 2_700_000, 3000, true),
                // Brand new -> merged
                sample_ep("300", 1, 1, 50_000, 2_700_000, 4000, false),
            ],
            watchlist: vec![WatchlistItem {
                media_id: "550".into(),
                source_id: "builtin_movy_sx".into(),
                r#type: MediaType::MOVIE,
                title: "Fight Club".into(),
                poster_url: None,
                year: Some(1999),
                rating: Some(8.4),
                added_at: 1000,
                last_watched_season: None,
                last_watched_episode: None,
                known_episode_count: 0,
                latest_available_season: None,
                latest_available_episode: None,
                latest_episode_count: 0,
                has_new_episode: false,
                unwatched_ahead_count: 0,
                last_checked_at: 0,
                canonical_id: None,
                external_ids: None,
                next_airing_at: None,
                next_airing_episode: None,
            }],
            repositories: vec![],
            canonical_media: vec![],
            media_source_links: vec![],
        };

        let summary = storage.merge_sync_payload(&remote).unwrap();
        assert_eq!(summary.pulled_sources, 1);
        assert_eq!(summary.merged_progress, 2);
        assert_eq!(summary.merged_watchlist, 1);

        let builtin = storage.get_source_by_id("builtin_movy_sx").unwrap().unwrap();
        assert_eq!(builtin.name, "Movy");
        assert_eq!(
            storage
                .get_latest_progress_for_media("builtin_movy_sx", "100")
                .unwrap()
                .unwrap()
                .position_ms,
            900_000
        );
        assert!(storage
            .get_latest_progress_for_media("builtin_movy_sx", "200")
            .unwrap()
            .unwrap()
            .is_completed);
        assert!(storage
            .is_saved_to_watchlist("builtin_movy_sx", "550")
            .unwrap());
    }

    #[test]
    fn migrates_legacy_watchlist_table_safely() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE watchlist (
                key_id TEXT PRIMARY KEY,
                media_id TEXT NOT NULL,
                source_id TEXT NOT NULL,
                type TEXT NOT NULL,
                title TEXT NOT NULL,
                poster_url TEXT,
                year INTEGER,
                rating REAL,
                added_at INTEGER NOT NULL
            );
            INSERT INTO watchlist (key_id, media_id, source_id, type, title, added_at)
            VALUES ('builtin_reanime:solo', 'solo', 'builtin_reanime', 'ANIME', 'Solo', 1234);",
        )
        .unwrap();

        let storage = AtrisStorage {
            conn: Arc::new(Mutex::new(conn)),
        };
        storage.init_schema().unwrap();

        let items = storage.get_watchlist().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].source_id, "reanime");
        assert_eq!(items[0].known_episode_count, 0);
        assert!(!items[0].has_new_episode);
    }

    #[test]
    fn v3_migration_remaps_builtin_ids_handles_conflicts_and_deletes_builtins() {
        let storage = AtrisStorage::open_in_memory().unwrap();
        {
            let conn = storage.lock().unwrap();
            conn.execute(
                "DELETE FROM schema_meta WHERE key = 'v3_remove_builtin_sources_remap_ids'",
                [],
            )
            .unwrap();

            // Installed sources: one legacy built-in, one user plugin
            conn.execute(
                "INSERT INTO installed_sources (id, name, version, base_url, driver_type, enabled, is_built_in, supported_types, languages, added_at)
                 VALUES ('builtin_movy_sx', 'Movy', '1.0', 'https://movy.sx', 'BUILTIN', 1, 1, '[\"MOVIE\"]', '[\"tr\"]', 100)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO installed_sources (id, name, version, base_url, driver_type, enabled, is_built_in, supported_types, languages, added_at)
                 VALUES ('custom_src', 'Custom', '1.0', 'https://example.com', 'JSON_MANIFEST', 1, 0, '[\"MOVIE\"]', '[\"en\"]', 100)",
                [],
            )
            .unwrap();

            // Watchlist: non-conflicting + conflicting pair
            conn.execute(
                "INSERT INTO watchlist (key_id, media_id, source_id, type, title, added_at)
                 VALUES ('builtin_movy_sx:550', '550', 'builtin_movy_sx', 'MOVIE', 'Fight Club', 100)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO watchlist (key_id, media_id, source_id, type, title, added_at)
                 VALUES ('reanime:solo', 'solo', 'reanime', 'ANIME', 'Solo New', 200)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO watchlist (key_id, media_id, source_id, type, title, added_at)
                 VALUES ('builtin_reanime:solo', 'solo', 'builtin_reanime', 'ANIME', 'Solo Old', 100)",
                [],
            )
            .unwrap();

            // Watch progress: non-conflicting + conflicting pair
            conn.execute(
                "INSERT INTO watch_progress (key_id, media_id, source_id, type, title, season_number, episode_number, position_ms, duration_ms, updated_at, is_completed)
                 VALUES ('builtin_movy_sx:550:s1:e1', '550', 'builtin_movy_sx', 'TV', 'Show', 1, 1, 5000, 10000, 100, 0)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO watch_progress (key_id, media_id, source_id, type, title, season_number, episode_number, position_ms, duration_ms, updated_at, is_completed)
                 VALUES ('animex:10:s1:e2', '10', 'animex', 'ANIME', 'New', 1, 2, 9000, 10000, 200, 0)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO watch_progress (key_id, media_id, source_id, type, title, season_number, episode_number, position_ms, duration_ms, updated_at, is_completed)
                 VALUES ('builtin_animex:10:s1:e2', '10', 'builtin_animex', 'ANIME', 'Old', 1, 2, 1000, 10000, 100, 0)",
                [],
            )
            .unwrap();

            // Canonical media & links
            conn.execute(
                "INSERT INTO canonical_media (canonical_id, media_type, primary_title, preferred_source_id, preferred_media_id, updated_at)
                 VALUES ('cm1', 'ANIME', 'Solo', 'builtin_reanime', 'solo', 100)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO media_source_links (source_id, media_id, canonical_id, media_type, source_title, match_kind, episode_offset, linked_at)
                 VALUES ('builtin_animex', '10', 'cm1', 'ANIME', 'Solo', 'manual', 0, 100)",
                [],
            )
            .unwrap();

            // Preferences
            conn.execute(
                "INSERT OR REPLACE INTO preferences (id, json) VALUES (1, ?1)",
                params![r#"{"playerEngine":"libmpv","hardwareDecoding":true,"preferredQuality":"Auto","preferredSubtitleLang":"tr","language":"tr","subtitleAppearance":{"fontSizeSp":20.0,"textColorArgb":4294967295,"backgroundColorArgb":2147483648,"edgeType":1},"primaryMovieSourceId":"builtin_movy_sx","primaryTvSourceId":"builtin_movy_sx","primaryAnimeSourceId":"builtin_reanime"}"#],
            )
            .unwrap();
        }

        storage.init_schema().unwrap();
        // Idempotent second run
        storage.init_schema().unwrap();

        assert!(storage.get_source_by_id("builtin_movy_sx").unwrap().is_none());
        assert!(storage.get_source_by_id("custom_src").unwrap().is_some());

        let wl = storage.get_watchlist().unwrap();
        assert_eq!(wl.len(), 2);
        assert!(wl.iter().any(|w| w.source_id == "movy" && w.media_id == "550"));
        assert!(wl.iter().any(|w| w.source_id == "reanime" && w.media_id == "solo" && w.title == "Solo New"));

        let wp_movy = storage
            .get_latest_progress_for_media("movy", "550")
            .unwrap()
            .unwrap();
        assert_eq!(wp_movy.position_ms, 5000);
        let wp_animex = storage
            .get_latest_progress_for_media("animex", "10")
            .unwrap()
            .unwrap();
        assert_eq!(wp_animex.position_ms, 9000);

        let prefs = storage.get_preferences().unwrap();
        assert_eq!(prefs.primary_movie_source_id.as_deref(), Some("movy"));
        assert_eq!(prefs.primary_tv_source_id.as_deref(), Some("movy"));
        assert_eq!(prefs.primary_anime_source_id.as_deref(), Some("reanime"));

        assert!(!storage.is_default_repo_seeded().unwrap());
        storage.set_default_repo_seeded(true).unwrap();
        assert!(storage.is_default_repo_seeded().unwrap());
    }

    #[test]
    fn set_episode_completed_upserts_and_updates_watchlist_tracking() {
        let storage = AtrisStorage::open_in_memory().unwrap();
        storage
            .upsert_watchlist_item(&WatchlistItem {
                media_id: "solo".into(),
                source_id: "builtin_reanime".into(),
                r#type: MediaType::ANIME,
                title: "Solo Leveling".into(),
                poster_url: None,
                year: Some(2024),
                rating: None,
                added_at: 1000,
                last_watched_season: Some(1),
                last_watched_episode: Some(2),
                known_episode_count: 2,
                latest_available_season: Some(1),
                latest_available_episode: Some(3),
                latest_episode_count: 3,
                has_new_episode: true,
                unwatched_ahead_count: 1,
                last_checked_at: 2000,
                canonical_id: None,
                external_ids: None,
                next_airing_at: None,
                next_airing_episode: None,
            })
            .unwrap();

        storage
            .set_episode_completed(
                "builtin_reanime",
                "solo",
                MediaType::ANIME,
                "Solo Leveling",
                None,
                Some(1),
                Some(3),
                true,
                Some(3),
            )
            .unwrap();

        let all_progress = storage
            .get_all_progress_for_media("builtin_reanime", "solo")
            .unwrap();
        assert_eq!(all_progress.len(), 1);
        assert!(all_progress[0].is_completed);

        let wl = storage
            .get_watchlist_item("builtin_reanime", "solo")
            .unwrap()
            .unwrap();
        assert!(!wl.has_new_episode);
        assert_eq!(wl.last_watched_episode, Some(3));
        assert_eq!(wl.known_episode_count, 3);

        // Unmarking ep 3 when no earlier completed rows exist clears last_watched
        storage
            .set_episode_completed(
                "builtin_reanime",
                "solo",
                MediaType::ANIME,
                "Solo Leveling",
                None,
                Some(1),
                Some(3),
                false,
                Some(3),
            )
            .unwrap();
        let wl_after_unmark = storage
            .get_watchlist_item("builtin_reanime", "solo")
            .unwrap()
            .unwrap();
        assert_eq!(wl_after_unmark.last_watched_season, None);
        assert_eq!(wl_after_unmark.last_watched_episode, None);

        // If ep 1 & ep 2 are completed and ep 2 is unmarked, last_watched falls back to ep 1
        storage
            .set_episode_completed(
                "builtin_reanime",
                "solo",
                MediaType::ANIME,
                "Solo Leveling",
                None,
                Some(1),
                Some(1),
                true,
                Some(3),
            )
            .unwrap();
        storage
            .set_episode_completed(
                "builtin_reanime",
                "solo",
                MediaType::ANIME,
                "Solo Leveling",
                None,
                Some(1),
                Some(2),
                true,
                Some(3),
            )
            .unwrap();
        storage
            .set_episode_completed(
                "builtin_reanime",
                "solo",
                MediaType::ANIME,
                "Solo Leveling",
                None,
                Some(1),
                Some(2),
                false,
                Some(3),
            )
            .unwrap();
        let wl_fallback = storage
            .get_watchlist_item("builtin_reanime", "solo")
            .unwrap()
            .unwrap();
        assert_eq!(wl_fallback.last_watched_season, Some(1));
        assert_eq!(wl_fallback.last_watched_episode, Some(1));
    }

    #[test]
    fn v2_migration_clears_stale_unstarted_flags_and_enables_tv_tracking_once() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE watchlist (
                key_id TEXT PRIMARY KEY,
                media_id TEXT NOT NULL,
                source_id TEXT NOT NULL,
                type TEXT NOT NULL,
                title TEXT NOT NULL,
                poster_url TEXT,
                year INTEGER,
                rating REAL,
                added_at INTEGER NOT NULL,
                last_watched_season INTEGER,
                last_watched_episode INTEGER,
                known_episode_count INTEGER NOT NULL DEFAULT 0,
                latest_available_season INTEGER,
                latest_available_episode INTEGER,
                latest_episode_count INTEGER NOT NULL DEFAULT 0,
                has_new_episode INTEGER NOT NULL DEFAULT 0,
                last_checked_at INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE preferences (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                json TEXT NOT NULL
            );
            INSERT INTO watchlist (
                key_id, media_id, source_id, type, title, added_at,
                last_watched_season, last_watched_episode, known_episode_count,
                latest_available_season, latest_available_episode, latest_episode_count,
                has_new_episode, last_checked_at
            ) VALUES (
                'builtin_movy_sx:invincible', 'invincible', 'builtin_movy_sx', 'TV', 'Invincible', 1000,
                NULL, NULL, 32, 3, 8, 32, 1, 9000
            );
            INSERT INTO watchlist (
                key_id, media_id, source_id, type, title, added_at,
                last_watched_season, last_watched_episode, known_episode_count,
                latest_available_season, latest_available_episode, latest_episode_count,
                has_new_episode, last_checked_at
            ) VALUES (
                'builtin_movy_sx:percy', 'percy', 'builtin_movy_sx', 'TV', 'Percy Jackson', 2000,
                3, 4, 6, 3, 6, 6, 1, 9000
            );
            INSERT INTO preferences (id, json) VALUES (1, '{\"playerEngine\":\"libmpv\",\"hardwareDecoding\":true,\"preferredQuality\":\"Auto\",\"preferredSubtitleLang\":\"tr\",\"language\":\"tr\",\"subtitleAppearance\":{\"fontSizeSp\":20.0,\"textColorArgb\":4294967295,\"backgroundColorArgb\":2147483648,\"edgeType\":1},\"trackSeriesNewEpisodes\":false}');",
        )
        .unwrap();

        let storage = AtrisStorage {
            conn: Arc::new(Mutex::new(conn)),
        };
        storage.init_schema().unwrap();

        let inv = storage
            .get_watchlist_item("movy", "invincible")
            .unwrap()
            .unwrap();
        assert!(!inv.has_new_episode);
        assert_eq!(inv.latest_available_season, None);
        assert_eq!(inv.latest_available_episode, None);
        assert_eq!(inv.unwatched_ahead_count, 0);
        assert_eq!(inv.last_checked_at, 0);

        let percy = storage
            .get_watchlist_item("movy", "percy")
            .unwrap()
            .unwrap();
        assert_eq!(percy.last_watched_episode, Some(4));
        assert_eq!(percy.last_checked_at, 0);

        let prefs = storage.get_preferences().unwrap();
        assert!(prefs.track_series_new_episodes);

        // User disables track_series_new_episodes; re-running init_schema must NOT overwrite it
        let mut updated_prefs = prefs;
        updated_prefs.track_series_new_episodes = false;
        storage.save_preferences(&updated_prefs).unwrap();
        storage.init_schema().unwrap();
        assert!(!storage.get_preferences().unwrap().track_series_new_episodes);
    }

    #[test]
    fn cached_released_episodes_advance_and_unmark_watchlist_immediately() {
        let storage = AtrisStorage::open_in_memory().unwrap();
        storage
            .upsert_watchlist_item(&WatchlistItem {
                media_id: "percy".into(),
                source_id: "builtin_movy_sx".into(),
                r#type: MediaType::TV,
                title: "Percy Jackson".into(),
                poster_url: None,
                year: Some(2023),
                rating: None,
                added_at: 1000,
                last_watched_season: Some(3),
                last_watched_episode: Some(4),
                known_episode_count: 6,
                latest_available_season: Some(3),
                latest_available_episode: Some(5),
                latest_episode_count: 6,
                has_new_episode: true,
                unwatched_ahead_count: 2,
                last_checked_at: 5000,
                canonical_id: None,
                external_ids: None,
                next_airing_at: None,
                next_airing_episode: None,
            })
            .unwrap();
        storage
            .save_watchlist_cached_episodes(
                "builtin_movy_sx",
                "percy",
                &[(3, 1), (3, 2), (3, 3), (3, 4), (3, 5), (3, 6)],
            )
            .unwrap();
        for ep in 1..=4 {
            storage
                .set_episode_completed(
                    "builtin_movy_sx",
                    "percy",
                    MediaType::TV,
                    "Percy Jackson",
                    None,
                    Some(3),
                    Some(ep),
                    true,
                    None,
                )
                .unwrap();
        }

        // Complete S3 E5 -> immediately advances to (3, 6) with unwatched_ahead_count = 1
        storage
            .set_episode_completed(
                "builtin_movy_sx",
                "percy",
                MediaType::TV,
                "Percy Jackson",
                None,
                Some(3),
                Some(5),
                true,
                None,
            )
            .unwrap();
        let after_e5 = storage
            .get_watchlist_item("builtin_movy_sx", "percy")
            .unwrap()
            .unwrap();
        assert!(after_e5.has_new_episode);
        assert_eq!(after_e5.latest_available_season, Some(3));
        assert_eq!(after_e5.latest_available_episode, Some(6));
        assert_eq!(after_e5.unwatched_ahead_count, 1);

        // Complete S3 E6 -> clears has_new_episode = false, unwatched_ahead_count = 0
        storage
            .set_episode_completed(
                "builtin_movy_sx",
                "percy",
                MediaType::TV,
                "Percy Jackson",
                None,
                Some(3),
                Some(6),
                true,
                None,
            )
            .unwrap();
        let after_e6 = storage
            .get_watchlist_item("builtin_movy_sx", "percy")
            .unwrap()
            .unwrap();
        assert!(!after_e6.has_new_episode);
        assert_eq!(after_e6.unwatched_ahead_count, 0);

        // Unmark S3 E6 -> restores next episode = (3, 6), ahead = 1
        storage
            .set_episode_completed(
                "builtin_movy_sx",
                "percy",
                MediaType::TV,
                "Percy Jackson",
                None,
                Some(3),
                Some(6),
                false,
                None,
            )
            .unwrap();
        let after_unmark = storage
            .get_watchlist_item("builtin_movy_sx", "percy")
            .unwrap()
            .unwrap();
        assert!(after_unmark.has_new_episode);
        assert_eq!(after_unmark.last_watched_episode, Some(5));
        assert_eq!(after_unmark.latest_available_episode, Some(6));
        assert_eq!(after_unmark.unwatched_ahead_count, 1);
    }

    #[test]
    fn get_latest_progress_for_media_avoids_rewatch_regression() {
        let storage = AtrisStorage::open_in_memory().unwrap();
        storage
            .upsert_watch_progress(&sample_ep("1396", 3, 4, 2_500_000, 2_700_000, 1000, true))
            .unwrap();
        storage
            .upsert_watch_progress(&sample_ep("1396", 1, 1, 2_500_000, 2_700_000, 9000, true))
            .unwrap();

        let latest = storage
            .get_latest_progress_for_media("builtin_movy_sx", "1396")
            .unwrap()
            .unwrap();
        assert_eq!(latest.season_number, Some(3));
        assert_eq!(latest.episode_number, Some(4));
    }

    #[test]
    fn source_repositories_crud_and_delete_sources_by_repo_url() {
        let storage = AtrisStorage::open_in_memory().unwrap();
        let repo = SourceRepository {
            url: "https://example.com/repo.json".into(),
            name: "Community Repo".into(),
            description: Some("Test repo".into()),
            homepage: Some("https://example.com".into()),
            version: Some("1.3.0".into()),
            added_at: 1000,
            last_synced_at: 2000,
            last_error: None,
        };
        let index_json = r#"{"schemaVersion":2,"name":"Community Repo","sources":[]}"#;
        storage
            .upsert_source_repository(&repo, Some(index_json))
            .unwrap();

        let fetched = storage
            .get_source_repository_by_url(&repo.url)
            .unwrap()
            .unwrap();
        assert_eq!(fetched.0, repo);
        assert_eq!(fetched.1.as_deref(), Some(index_json));
        assert_eq!(storage.get_source_repositories().unwrap().len(), 1);

        // Builtin source with matching repo_url should NEVER be deleted
        storage
            .upsert_source(&InstalledSource {
                id: "builtin_guard".into(),
                name: "Builtin".into(),
                version: "1.0.0".into(),
                base_url: "https://builtin.example".into(),
                manifest_url: None,
                driver_type: SourceDriverType::BUILTIN,
                enabled: true,
                is_built_in: true,
                supported_types: vec![MediaType::MOVIE],
                languages: vec!["en".into()],
                raw_config: None,
                added_at: 500,
                repo_url: Some(repo.url.clone()),
                sha256: None,
                status: None,
                playback_mode: None,
            })
            .unwrap();

        storage
            .upsert_source(&InstalledSource {
                id: "ext_plugin".into(),
                name: "External".into(),
                version: "0.1.0".into(),
                base_url: "https://ext.example".into(),
                manifest_url: Some("https://example.com/ext.js".into()),
                driver_type: SourceDriverType::JS_PLUGIN,
                enabled: true,
                is_built_in: false,
                supported_types: vec![MediaType::MOVIE],
                languages: vec!["en".into()],
                raw_config: Some("function getHome(){}".into()),
                added_at: 1000,
                repo_url: Some(repo.url.clone()),
                sha256: Some("abc123".into()),
                status: Some("beta".into()),
                playback_mode: Some("hybrid".into()),
            })
            .unwrap();

        let read_ext = storage.get_source_by_id("ext_plugin").unwrap().unwrap();
        assert_eq!(read_ext.repo_url.as_deref(), Some(repo.url.as_str()));
        assert_eq!(read_ext.sha256.as_deref(), Some("abc123"));
        assert_eq!(read_ext.status.as_deref(), Some("beta"));
        assert_eq!(read_ext.playback_mode.as_deref(), Some("hybrid"));

        let deleted_sources = storage.delete_sources_by_repo_url(&repo.url).unwrap();
        assert_eq!(deleted_sources, 1);
        assert!(storage.get_source_by_id("ext_plugin").unwrap().is_none());
        assert!(storage.get_source_by_id("builtin_guard").unwrap().is_some());

        assert!(storage.delete_source_repository(&repo.url).unwrap());
        assert!(storage.get_source_repositories().unwrap().is_empty());
    }

    #[test]
    fn sync_payload_merges_repositories_and_semver_source_upgrades() {
        let storage = AtrisStorage::open_in_memory().unwrap();
        storage
            .upsert_source(&InstalledSource {
                id: "ext_1".into(),
                name: "Ext 1".into(),
                version: "1.0.0".into(),
                base_url: "https://ext.example".into(),
                manifest_url: Some("https://example.com/ext1.js".into()),
                driver_type: SourceDriverType::JS_PLUGIN,
                enabled: true,
                is_built_in: false,
                supported_types: vec![MediaType::MOVIE],
                languages: vec!["en".into()],
                raw_config: Some("v1".into()),
                added_at: 5000,
                repo_url: Some("https://example.com/repo.json".into()),
                sha256: None,
                status: Some("stable".into()),
                playback_mode: Some("native".into()),
            })
            .unwrap();

        // Remote has older added_at (1000 < 5000) but newer semver (1.2.0 > 1.0.0)
        let remote = SyncPayload {
            sources: vec![InstalledSource {
                id: "ext_1".into(),
                name: "Ext 1".into(),
                version: "1.2.0".into(),
                base_url: "https://ext.example".into(),
                manifest_url: Some("https://example.com/ext1.js".into()),
                driver_type: SourceDriverType::JS_PLUGIN,
                enabled: true,
                is_built_in: false,
                supported_types: vec![MediaType::MOVIE],
                languages: vec!["en".into()],
                raw_config: Some("v1.2".into()),
                added_at: 1000,
                repo_url: Some("https://example.com/repo.json".into()),
                sha256: Some("deadbeef".into()),
                status: Some("stable".into()),
                playback_mode: Some("hybrid".into()),
            }],
            watch_progress: vec![],
            watchlist: vec![],
            repositories: vec![SourceRepository {
                url: "https://example.com/repo.json".into(),
                name: "Remote Repo".into(),
                description: None,
                homepage: None,
                version: Some("1.0.0".into()),
                added_at: 1000,
                last_synced_at: 2000,
                last_error: None,
            }],
            canonical_media: vec![],
            media_source_links: vec![],
        };

        let summary = storage.merge_sync_payload(&remote).unwrap();
        assert_eq!(summary.pulled_sources, 1);

        let updated = storage.get_source_by_id("ext_1").unwrap().unwrap();
        assert_eq!(updated.version, "1.2.0");
        assert_eq!(updated.raw_config.as_deref(), Some("v1.2"));

        let exported = storage.export_sync_payload().unwrap();
        assert_eq!(exported.repositories.len(), 1);
        assert_eq!(exported.repositories[0].url, "https://example.com/repo.json");
    }

    #[test]
    fn canonical_progress_unification_and_source_switch() {
        let storage = AtrisStorage::open_in_memory().unwrap();

        // User watches E1 (completed) and E2 (in-progress) on ReAnime
        storage
            .upsert_watch_progress(&WatchProgress {
                media_id: "solo-leveling".into(),
                source_id: "builtin_reanime".into(),
                r#type: MediaType::ANIME,
                title: "Solo Leveling".into(),
                poster_url: None,
                season_number: Some(1),
                episode_number: Some(1),
                position_ms: 1_400_000,
                duration_ms: 1_440_000,
                updated_at: 1000,
                is_completed: true,
                canonical_id: None,
            })
            .unwrap();
        storage
            .upsert_watch_progress(&WatchProgress {
                media_id: "solo-leveling".into(),
                source_id: "builtin_reanime".into(),
                r#type: MediaType::ANIME,
                title: "Solo Leveling".into(),
                poster_url: None,
                season_number: Some(1),
                episode_number: Some(2),
                position_ms: 500_000,
                duration_ms: 1_440_000,
                updated_at: 2000,
                is_completed: false,
                canonical_id: None,
            })
            .unwrap();

        // User also has Solo Leveling in watchlist on ReAnime
        storage
            .upsert_watchlist_item(&WatchlistItem {
                media_id: "solo-leveling".into(),
                source_id: "builtin_reanime".into(),
                r#type: MediaType::ANIME,
                title: "Solo Leveling".into(),
                poster_url: None,
                year: Some(2024),
                rating: Some(8.7),
                added_at: 500,
                last_watched_season: Some(1),
                last_watched_episode: Some(1),
                known_episode_count: 12,
                latest_available_season: Some(1),
                latest_available_episode: Some(2),
                latest_episode_count: 12,
                has_new_episode: true,
                unwatched_ahead_count: 11,
                last_checked_at: 1500,
                canonical_id: None,
                external_ids: None,
                next_airing_at: None,
                next_airing_episode: None,
            })
            .unwrap();

        // Switch source from ReAnime to AnimeX (AniList ID 151807)
        let ext = ExternalIds {
            anilist_id: Some(151807),
            ..Default::default()
        };
        let switch_res = storage
            .switch_media_source(
                "builtin_reanime",
                "solo-leveling",
                "builtin_animex",
                "151807",
                MediaType::ANIME,
                "Solo Leveling",
                Some("https://example.com/solo.jpg"),
                Some(2024),
                Some(&ext),
                &["Ore dake Level Up na Ken".into()],
            )
            .unwrap();

        assert_eq!(switch_res.canonical_id, "anilist:151807");
        assert_eq!(switch_res.new_source_id, "builtin_animex");
        assert_eq!(switch_res.new_media_id, "151807");
        assert_eq!(switch_res.migrated_progress_count, 2);
        assert!(switch_res.watchlist_updated);

        // Watchlist should NOT duplicate — only 1 row pointing to builtin_animex:151807
        let wl = storage.get_watchlist().unwrap();
        assert_eq!(wl.len(), 1);
        assert_eq!(wl[0].source_id, "builtin_animex");
        assert_eq!(wl[0].media_id, "151807");
        assert_eq!(wl[0].canonical_id.as_deref(), Some("anilist:151807"));

        // Progress queried from AnimeX should see both E1 and E2 from ReAnime!
        let animex_progress = storage
            .get_all_progress_for_media("builtin_animex", "151807")
            .unwrap();
        assert_eq!(animex_progress.len(), 2);

        // Now user watches E2 further on AnimeX (t=4000, not completed yet)
        storage
            .upsert_watch_progress(&WatchProgress {
                media_id: "151807".into(),
                source_id: "builtin_animex".into(),
                r#type: MediaType::ANIME,
                title: "Solo Leveling".into(),
                poster_url: None,
                season_number: Some(1),
                episode_number: Some(2),
                position_ms: 900_000,
                duration_ms: 1_440_000,
                updated_at: 4000,
                is_completed: false,
                canonical_id: None,
            })
            .unwrap();

        // Deduplicated progress for E2 should have position_ms = 900_000
        let unified = storage
            .get_all_progress_for_media("builtin_animex", "151807")
            .unwrap();
        assert_eq!(unified.len(), 2);
        let ep2 = unified.iter().find(|p| p.episode_number == Some(2)).unwrap();
        assert_eq!(ep2.position_ms, 900_000);
        assert!(!ep2.is_completed);

        // Continue watching should deduplicate across sources (only 1 entry for Solo Leveling)
        let cw = storage.get_continue_watching(20).unwrap();
        assert_eq!(cw.len(), 1);
        assert_eq!(cw[0].source_id, "builtin_animex");
        assert_eq!(cw[0].position_ms, 900_000);

        // Completing E1 on ReAnime (t=1000) + marking E1 incomplete on AnimeX (t=5000) still keeps is_completed = true (OR)
        storage
            .upsert_watch_progress(&WatchProgress {
                media_id: "151807".into(),
                source_id: "builtin_animex".into(),
                r#type: MediaType::ANIME,
                title: "Solo Leveling".into(),
                poster_url: None,
                season_number: Some(1),
                episode_number: Some(1),
                position_ms: 60_000,
                duration_ms: 1_440_000,
                updated_at: 5000,
                is_completed: false,
                canonical_id: None,
            })
            .unwrap();
        let unified2 = storage
            .get_all_progress_for_media("builtin_animex", "151807")
            .unwrap();
        let ep1 = unified2.iter().find(|p| p.episode_number == Some(1)).unwrap();
        assert!(ep1.is_completed);

        // Links query returns both sources
        let links = storage
            .get_media_source_links("builtin_animex", "151807")
            .unwrap();
        assert_eq!(links.len(), 2);
    }

    #[test]
    fn sync_payload_exports_and_merges_canonical_media_and_links() {
        let storage_a = AtrisStorage::open_in_memory().unwrap();
        let ext = ExternalIds {
            anilist_id: Some(154587),
            mal_id: Some(52991),
            ..Default::default()
        };
        storage_a
            .ensure_canonical_link(
                "builtin_animex",
                "154587",
                MediaType::ANIME,
                "Frieren",
                Some("https://example.com/frieren.jpg"),
                Some(2023),
                Some(&ext),
                &["Sousou no Frieren".into()],
                "exact_anilist",
            )
            .unwrap();

        let exported = storage_a.export_sync_payload().unwrap();
        assert_eq!(exported.canonical_media.len(), 1);
        assert_eq!(exported.media_source_links.len(), 1);

        let storage_b = AtrisStorage::open_in_memory().unwrap();
        storage_b.merge_sync_payload(&exported).unwrap();

        let resolved = storage_b
            .resolve_canonical_id("builtin_animex", "154587")
            .unwrap();
        assert_eq!(resolved.as_deref(), Some("anilist:154587"));
        let cm = storage_b
            .get_canonical_media_by_id("anilist:154587")
            .unwrap()
            .unwrap();
        assert_eq!(cm.mal_id, Some(52991));
    }

    #[test]
    fn schedule_cache_stores_and_expires() {
        let storage = AtrisStorage::open_in_memory().unwrap();
        let now = now_ms();
        storage
            .set_schedule_cache("seasonal:SPRING:2025", r#"{"items":[]}"#, now)
            .unwrap();

        let hit = storage
            .get_schedule_cache("seasonal:SPRING:2025", 60_000)
            .unwrap();
        assert!(hit.is_some());

        // Stale entry (fetched_at = 1) should expire when max_age_ms = 1000
        storage
            .set_schedule_cache("seasonal:OLD:2020", r#"{"items":[]}"#, 1)
            .unwrap();
        let expired = storage
            .get_schedule_cache("seasonal:OLD:2020", 1000)
            .unwrap();
        assert!(expired.is_none());
    }

    #[test]
    fn paired_devices_deduplicates_by_host_port_and_persists_platform() {
        let storage = AtrisStorage::open_in_memory().unwrap();
        let dev1 = PairedDevice {
            id: "old-id".into(),
            name: "Pixel Phone".into(),
            host: "192.168.1.42".into(),
            port: 8787,
            token: "old-token".into(),
            last_synced_at: None,
            platform: Some("android".into()),
        };
        storage.upsert_paired_device(&dev1).unwrap();

        let dev2 = PairedDevice {
            id: "new-id".into(),
            name: "Pixel 9 Pro".into(),
            host: "192.168.1.42".into(),
            port: 8787,
            token: "new-token".into(),
            last_synced_at: Some(12345),
            platform: Some("android".into()),
        };
        storage.upsert_paired_device(&dev2).unwrap();

        let devices = storage.get_paired_devices().unwrap();
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0].id, "new-id");
        assert_eq!(devices[0].token, "new-token");
        assert_eq!(devices[0].platform.as_deref(), Some("android"));
    }

    #[test]
    fn sync_server_tokens_persist_in_storage() {
        let db_path = std::env::temp_dir().join(format!(
            "atris_storage_tokens_test_{}.db",
            Uuid::new_v4()
        ));
        {
            let storage = AtrisStorage::open(&db_path).unwrap();
            storage
                .add_sync_server_token("tok-1", Some("Living Room TV"))
                .unwrap();
            storage
                .add_sync_server_token("tok-2", Some("Pixel Phone"))
                .unwrap();
        }
        {
            let reopened = AtrisStorage::open(&db_path).unwrap();
            let tokens = reopened.get_sync_server_tokens().unwrap();
            assert_eq!(tokens.len(), 2);
            assert!(tokens.contains(&"tok-1".to_string()));
            assert!(tokens.contains(&"tok-2".to_string()));
        }
        let _ = std::fs::remove_file(db_path);
    }

    #[test]
    fn watchlist_deduplicates_by_canonical_id_on_upsert_and_cleanup() {
        let storage = AtrisStorage::open_in_memory().unwrap();
        let pending = WatchlistItem {
            media_id: "anilist:154587".into(),
            source_id: "schedule_pending".into(),
            r#type: MediaType::ANIME,
            title: "Frieren".into(),
            poster_url: Some("https://example.com/frieren.jpg".into()),
            year: Some(2023),
            rating: Some(9.1),
            added_at: 1000,
            last_watched_season: Some(1),
            last_watched_episode: Some(4),
            known_episode_count: 12,
            latest_available_season: None,
            latest_available_episode: None,
            latest_episode_count: 0,
            has_new_episode: false,
            unwatched_ahead_count: 0,
            last_checked_at: 0,
            canonical_id: Some("anilist:154587".into()),
            external_ids: Some(ExternalIds {
                anilist_id: Some(154587),
                ..Default::default()
            }),
            next_airing_at: Some(9_999_999),
            next_airing_episode: Some(13),
        };
        storage.upsert_watchlist_item(&pending).unwrap();

        // Linking a real anime source with the same canonical_id replaces schedule_pending without creating a 2nd row
        let linked = WatchlistItem {
            media_id: "frieren-slug".into(),
            source_id: "builtin_reanime".into(),
            r#type: MediaType::ANIME,
            title: "Sousou no Frieren".into(),
            poster_url: None,
            year: None,
            rating: None,
            added_at: 2000,
            last_watched_season: None,
            last_watched_episode: None,
            known_episode_count: 0,
            latest_available_season: None,
            latest_available_episode: None,
            latest_episode_count: 0,
            has_new_episode: false,
            unwatched_ahead_count: 0,
            last_checked_at: 3000,
            canonical_id: Some("anilist:154587".into()),
            external_ids: None,
            next_airing_at: None,
            next_airing_episode: None,
        };
        storage.upsert_watchlist_item(&linked).unwrap();

        let wl = storage.get_watchlist().unwrap();
        assert_eq!(wl.len(), 1);
        assert_eq!(wl[0].source_id, "builtin_reanime");
        assert_eq!(wl[0].media_id, "frieren-slug");
        assert_eq!(wl[0].added_at, 1000);
        assert_eq!(wl[0].last_watched_season, Some(1));
        assert_eq!(wl[0].last_watched_episode, Some(4));
        assert_eq!(wl[0].next_airing_at, Some(9_999_999));

        // Attempting to upsert schedule_pending again does NOT downgrade or duplicate the linked row
        storage.upsert_watchlist_item(&pending).unwrap();
        let wl2 = storage.get_watchlist().unwrap();
        assert_eq!(wl2.len(), 1);
        assert_eq!(wl2[0].source_id, "builtin_reanime");
    }

    #[test]
    fn remove_from_continue_watching_clears_unfinished_and_linked_preserving_completed() {
        let storage = AtrisStorage::open_in_memory().unwrap();
        let ext = ExternalIds {
            tmdb_id: Some(95396),
            ..Default::default()
        };
        let cid = storage
            .ensure_canonical_link(
                "source_a",
                "show-a",
                MediaType::TV,
                "Severance",
                None,
                Some(2022),
                Some(&ext),
                &[],
                "exact_tmdb",
            )
            .unwrap()
            .canonical_id;
        storage
            .ensure_canonical_link(
                "source_b",
                "show-b",
                MediaType::TV,
                "Severance",
                None,
                Some(2022),
                Some(&ext),
                &[],
                "exact_tmdb",
            )
            .unwrap()
            .canonical_id;

        // Completed episode S1E1 on source_a (must be preserved)
        storage
            .upsert_watch_progress(&WatchProgress {
                media_id: "show-a".into(),
                source_id: "source_a".into(),
                r#type: MediaType::TV,
                title: "Severance".into(),
                poster_url: None,
                season_number: Some(1),
                episode_number: Some(1),
                position_ms: 2_400_000,
                duration_ms: 2_400_000,
                updated_at: 1000,
                is_completed: true,
                canonical_id: Some(cid.clone()),
            })
            .unwrap();
        // Unfinished earlier episode S1E2 on source_a (must be deleted)
        storage
            .upsert_watch_progress(&WatchProgress {
                media_id: "show-a".into(),
                source_id: "source_a".into(),
                r#type: MediaType::TV,
                title: "Severance".into(),
                poster_url: None,
                season_number: Some(1),
                episode_number: Some(2),
                position_ms: 300_000,
                duration_ms: 2_400_000,
                updated_at: 2000,
                is_completed: false,
                canonical_id: Some(cid.clone()),
            })
            .unwrap();
        // Unfinished latest episode S1E3 on source_a (must be deleted)
        storage
            .upsert_watch_progress(&WatchProgress {
                media_id: "show-a".into(),
                source_id: "source_a".into(),
                r#type: MediaType::TV,
                title: "Severance".into(),
                poster_url: None,
                season_number: Some(1),
                episode_number: Some(3),
                position_ms: 600_000,
                duration_ms: 2_400_000,
                updated_at: 3000,
                is_completed: false,
                canonical_id: Some(cid.clone()),
            })
            .unwrap();
        // Unfinished linked-source episode S1E2 on source_b (must be deleted)
        storage
            .upsert_watch_progress(&WatchProgress {
                media_id: "show-b".into(),
                source_id: "source_b".into(),
                r#type: MediaType::TV,
                title: "Severance".into(),
                poster_url: None,
                season_number: Some(1),
                episode_number: Some(2),
                position_ms: 400_000,
                duration_ms: 2_400_000,
                updated_at: 2500,
                is_completed: false,
                canonical_id: Some(cid.clone()),
            })
            .unwrap();
        // Unrelated show unfinished episode (must be preserved)
        storage
            .upsert_watch_progress(&WatchProgress {
                media_id: "other-show".into(),
                source_id: "source_a".into(),
                r#type: MediaType::TV,
                title: "Andor".into(),
                poster_url: None,
                season_number: Some(1),
                episode_number: Some(1),
                position_ms: 500_000,
                duration_ms: 2_400_000,
                updated_at: 1500,
                is_completed: false,
                canonical_id: None,
            })
            .unwrap();

        storage
            .remove_from_continue_watching("source_a", "show-a")
            .unwrap();

        let cw = storage.get_continue_watching(20).unwrap();
        assert_eq!(cw.len(), 1);
        assert_eq!(cw[0].media_id, "other-show");

        let remaining = storage
            .get_all_progress_for_media("source_a", "show-a")
            .unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].episode_number, Some(1));
        assert!(remaining[0].is_completed);
    }

    #[test]
    fn cloud_sync_preserves_device_local_preferences() {
        let storage = AtrisStorage::open_in_memory().unwrap();
        let local_prefs = AppPreferences {
            player_engine: atris_core::PlayerEngine::Libmpv,
            hardware_decoding: false,
            preferred_quality: "720p".into(),
            player_layout: atris_core::PlayerLayout::Dock,
            ambient_video: true,
            subtitle_appearance: atris_core::SubtitleAppearance {
                font_size_sp: 26.0,
                text_color_argb: 0xffffee00,
                background_color_argb: 0xaa112233,
                edge_type: 3,
                vertical_offset_pct: 14.0,
            },
            has_seen_category_order_hint: true,
            accent_theme: "ocean".into(),
            preferred_subtitle_lang: "tr".into(),
            preferred_audio_lang: "tr".into(),
            auto_play_next: true,
            language: "tr".into(),
            ..AppPreferences::default()
        };
        storage.save_preferences(&local_prefs).unwrap();

        let (push_payload, pushed_count) = storage.export_cloud_push_payload(0).unwrap();
        assert!(pushed_count >= 1);
        let pushed_prefs = push_payload["userPreferences"]["prefsJson"]
            .as_object()
            .expect("userPreferences.prefsJson should be present");
        for key in DEVICE_LOCAL_PREF_KEYS {
            assert!(
                !pushed_prefs.contains_key(*key),
                "device-local key `{key}` must not be pushed to cloud"
            );
        }
        assert_eq!(pushed_prefs.get("accentTheme").and_then(|v| v.as_str()), Some("ocean"));
        assert_eq!(pushed_prefs.get("language").and_then(|v| v.as_str()), Some("tr"));

        let future_ts = now_ms() + 60_000;
        let pull_payload = serde_json::json!({
            "userPreferences": {
                "updatedAt": future_ts,
                "prefsJson": {
                    "playerEngine": "webview",
                    "hardwareDecoding": true,
                    "preferredQuality": "4K",
                    "playerLayout": "rail",
                    "ambientVideo": false,
                    "subtitleAppearance": {
                        "fontSizeSp": 12,
                        "textColorArgb": 0xff000000u32,
                        "backgroundColorArgb": 0x00000000u32,
                        "edgeType": 0,
                        "verticalOffsetPct": 2
                    },
                    "hasSeenCategoryOrderHint": false,
                    "accentTheme": "crimson",
                    "preferredSubtitleLang": "en",
                    "preferredAudioLang": "ja",
                    "autoPlayNext": false,
                    "language": "en"
                }
            }
        });

        let applied = storage.apply_cloud_pull_payload(&pull_payload).unwrap();
        assert_eq!(applied, 1);

        let after = storage.get_preferences().unwrap();
        // Device-local fields must be untouched
        assert_eq!(after.player_engine, atris_core::PlayerEngine::Libmpv);
        assert!(!after.hardware_decoding);
        assert_eq!(after.preferred_quality, "720p");
        assert_eq!(after.player_layout, atris_core::PlayerLayout::Dock);
        assert!(after.ambient_video);
        assert_eq!(after.subtitle_appearance.font_size_sp, 26.0);
        assert_eq!(after.subtitle_appearance.text_color_argb, 0xffffee00);
        assert_eq!(after.subtitle_appearance.background_color_argb, 0xaa112233);
        assert_eq!(after.subtitle_appearance.edge_type, 3);
        assert_eq!(after.subtitle_appearance.vertical_offset_pct, 14.0);
        assert!(after.has_seen_category_order_hint);

        // Account-synced fields must be updated
        assert_eq!(after.accent_theme, "crimson");
        assert_eq!(after.preferred_subtitle_lang, "en");
        assert_eq!(after.preferred_audio_lang, "ja");
        assert!(!after.auto_play_next);
        assert_eq!(after.language, "en");
    }
}
