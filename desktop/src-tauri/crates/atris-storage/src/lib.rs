use atris_core::{
    AppPreferences, InstalledSource, MediaType, PairedDevice, SourceDriverType, SourceRepository,
    SyncPayload, SyncSummary, WatchProgress, WatchProgressPolicy, WatchlistItem,
    WatchlistTrackingPolicy,
};
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::collections::HashSet;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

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
                last_synced_at INTEGER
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
            );",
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
        ];
        for (col_name, col_def) in migrations {
            if !existing_cols.contains(col_name) {
                conn.execute(
                    &format!("ALTER TABLE watchlist ADD COLUMN {col_name} {col_def}"),
                    [],
                )?;
            }
        }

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
        conn.execute("DELETE FROM installed_sources WHERE id = ?1", params![id])?;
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
        Ok(())
    }

    pub fn delete_source_repository(&self, url: &str) -> Result<bool, StorageError> {
        let conn = self.lock()?;
        let affected = conn.execute("DELETE FROM source_repositories WHERE url = ?1", params![url])?;
        Ok(affected > 0)
    }

    pub fn delete_sources_by_repo_url(&self, repo_url: &str) -> Result<usize, StorageError> {
        let conn = self.lock()?;
        let affected = conn.execute(
            "DELETE FROM installed_sources WHERE repo_url = ?1 AND is_built_in = 0",
            params![repo_url],
        )?;
        Ok(affected)
    }

    // -------------------------------------------------------------------------
    // Watch Progress
    // -------------------------------------------------------------------------

    pub fn get_continue_watching(&self, limit: u32) -> Result<Vec<WatchProgress>, StorageError> {
        let conn = self.lock()?;
        let fetch_limit = (limit.max(1) as i64) * 2;
        let mut stmt = conn.prepare(
            "SELECT wp.media_id, wp.source_id, wp.type, wp.title, wp.poster_url,
                    wp.season_number, wp.episode_number, wp.position_ms, wp.duration_ms,
                    wp.updated_at, wp.is_completed
             FROM watch_progress wp
             INNER JOIN (
                 SELECT source_id, media_id, MAX(updated_at) AS max_updated_at
                 FROM watch_progress
                 WHERE is_completed = 0
                   AND position_ms >= ?1
                   AND type != 'LIVE'
                 GROUP BY source_id, media_id
             ) latest
             ON wp.source_id = latest.source_id
                AND wp.media_id = latest.media_id
                AND wp.updated_at = latest.max_updated_at
             WHERE wp.is_completed = 0
               AND wp.position_ms >= ?1
               AND wp.type != 'LIVE'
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
            if seen.insert((item.source_id.clone(), item.media_id.clone())) {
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
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT media_id, source_id, type, title, poster_url, season_number, episode_number,
                    position_ms, duration_ms, updated_at, is_completed
             FROM watch_progress
             WHERE source_id = ?1 AND media_id = ?2
             ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map(params![source_id, media_id], map_watch_progress_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn upsert_watch_progress(&self, progress: &WatchProgress) -> Result<(), StorageError> {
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
                  position_ms, duration_ms, updated_at, is_completed)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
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
                ],
            )?;
        }
        if progress.is_completed {
            if let Some(item) = self.get_watchlist_item(&progress.source_id, &progress.media_id)? {
                let cached = self
                    .get_watchlist_cached_episodes(&progress.source_id, &progress.media_id)?;
                let all_progress = self
                    .get_all_progress_for_media(&progress.source_id, &progress.media_id)?;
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
                  position_ms, duration_ms, updated_at, is_completed)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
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
                ],
            )?;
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
        conn.execute("DELETE FROM watch_progress WHERE key_id = ?1", params![key_id])?;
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
                    has_new_episode, unwatched_ahead_count, last_checked_at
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
        let conn = self.lock()?;
        let key_id = format!("{}:{}", item.source_id, item.media_id);
        conn.execute(
            "INSERT INTO watchlist
             (key_id, media_id, source_id, type, title, poster_url, year, rating, added_at,
              last_watched_season, last_watched_episode, known_episode_count,
              latest_available_season, latest_available_episode, latest_episode_count,
              has_new_episode, unwatched_ahead_count, last_checked_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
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
              last_checked_at = excluded.last_checked_at",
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
            ],
        )?;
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
        conn.execute("DELETE FROM watchlist WHERE key_id = ?1", params![key_id])?;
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
        Ok(())
    }

    // -------------------------------------------------------------------------
    // Paired Devices
    // -------------------------------------------------------------------------

    pub fn get_paired_devices(&self) -> Result<Vec<PairedDevice>, StorageError> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, host, port, token, last_synced_at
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
        conn.execute(
            "INSERT OR REPLACE INTO paired_devices (id, name, host, port, token, last_synced_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                dev.id,
                dev.name,
                dev.host,
                dev.port as i64,
                dev.token,
                dev.last_synced_at,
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
            "SELECT id, name, host, port, token, last_synced_at
             FROM paired_devices WHERE id = ?1 LIMIT 1",
            params![id],
            map_paired_device_row,
        )
        .optional()
        .map_err(Into::into)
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
        Ok(SyncPayload {
            sources,
            watch_progress,
            watchlist,
            repositories,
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

        Ok(summary)
    }

    fn get_all_watch_progress(&self) -> Result<Vec<WatchProgress>, StorageError> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT media_id, source_id, type, title, poster_url, season_number, episode_number,
                    position_ms, duration_ms, updated_at, is_completed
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
                    position_ms, duration_ms, updated_at, is_completed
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
                    has_new_episode, unwatched_ahead_count, last_checked_at
             FROM watchlist WHERE key_id = ?1 LIMIT 1",
            params![key_id],
            map_watchlist_row,
        )
        .optional()
        .map_err(Into::into)
    }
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
    })
}

fn map_watchlist_row(row: &Row<'_>) -> rusqlite::Result<WatchlistItem> {
    let type_str: String = row.get(2)?;
    let has_new_int: i64 = row.get(14)?;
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
    })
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
            }],
            repositories: vec![],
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
        assert_eq!(items[0].known_episode_count, 0);
        assert!(!items[0].has_new_episode);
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
            .get_watchlist_item("builtin_movy_sx", "invincible")
            .unwrap()
            .unwrap();
        assert!(!inv.has_new_episode);
        assert_eq!(inv.latest_available_season, None);
        assert_eq!(inv.latest_available_episode, None);
        assert_eq!(inv.unwatched_ahead_count, 0);
        assert_eq!(inv.last_checked_at, 0);

        let percy = storage
            .get_watchlist_item("builtin_movy_sx", "percy")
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
}
