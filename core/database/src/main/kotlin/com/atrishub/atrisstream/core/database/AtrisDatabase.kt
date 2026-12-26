package com.atrishub.atrisstream.core.database

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import com.atrishub.atrisstream.core.database.dao.AnimeScheduleCacheDao
import com.atrishub.atrisstream.core.database.dao.CanonicalMediaDao
import com.atrishub.atrisstream.core.database.dao.SourceDao
import com.atrishub.atrisstream.core.database.dao.SourceRepositoryDao
import com.atrishub.atrisstream.core.database.dao.WatchProgressDao
import com.atrishub.atrisstream.core.database.dao.WatchlistDao
import com.atrishub.atrisstream.core.database.entity.AnimeScheduleCacheEntity
import com.atrishub.atrisstream.core.database.entity.CanonicalMediaEntity
import com.atrishub.atrisstream.core.database.entity.InstalledSourceEntity
import com.atrishub.atrisstream.core.database.entity.MediaSourceLinkEntity
import com.atrishub.atrisstream.core.database.entity.SourceRepositoryEntity
import com.atrishub.atrisstream.core.database.entity.WatchProgressEntity
import com.atrishub.atrisstream.core.database.entity.WatchlistEntity

@Database(
    entities = [
        InstalledSourceEntity::class,
        SourceRepositoryEntity::class,
        WatchProgressEntity::class,
        WatchlistEntity::class,
        CanonicalMediaEntity::class,
        MediaSourceLinkEntity::class,
        AnimeScheduleCacheEntity::class
    ],
    version = 6,
    exportSchema = false
)
abstract class AtrisDatabase : RoomDatabase() {
    abstract fun sourceDao(): SourceDao
    abstract fun sourceRepositoryDao(): SourceRepositoryDao
    abstract fun watchProgressDao(): WatchProgressDao
    abstract fun watchlistDao(): WatchlistDao
    abstract fun canonicalMediaDao(): CanonicalMediaDao
    abstract fun animeScheduleCacheDao(): AnimeScheduleCacheDao

    companion object {
        @Volatile
        private var instance: AtrisDatabase? = null

        val MIGRATION_1_2: Migration = object : Migration(1, 2) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    "ALTER TABLE watch_progress ADD COLUMN isCompleted INTEGER NOT NULL DEFAULT 0"
                )
                db.execSQL(
                    """
                    UPDATE watch_progress
                    SET isCompleted = 1
                    WHERE durationMs > 0 AND positionMs > 0 AND (
                        (durationMs < 1800000 AND (
                            CAST(positionMs AS REAL) / durationMs >= 0.88
                            OR ((durationMs - positionMs) <= 150000 AND CAST(positionMs AS REAL) / durationMs >= 0.80)
                        ))
                        OR (durationMs >= 1800000 AND durationMs < 4500000 AND (
                            CAST(positionMs AS REAL) / durationMs >= 0.90
                            OR ((durationMs - positionMs) <= 600000 AND CAST(positionMs AS REAL) / durationMs >= 0.80)
                        ))
                        OR (durationMs >= 4500000 AND (
                            CAST(positionMs AS REAL) / durationMs >= 0.92
                            OR ((durationMs - positionMs) <= 720000 AND CAST(positionMs AS REAL) / durationMs >= 0.85)
                        ))
                    )
                    """.trimIndent()
                )
            }
        }

        val MIGRATION_2_3: Migration = object : Migration(2, 3) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE watchlist ADD COLUMN lastWatchedSeason INTEGER")
                db.execSQL("ALTER TABLE watchlist ADD COLUMN lastWatchedEpisode INTEGER")
                db.execSQL("ALTER TABLE watchlist ADD COLUMN knownEpisodeCount INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE watchlist ADD COLUMN latestAvailableSeason INTEGER")
                db.execSQL("ALTER TABLE watchlist ADD COLUMN latestAvailableEpisode INTEGER")
                db.execSQL("ALTER TABLE watchlist ADD COLUMN latestEpisodeCount INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE watchlist ADD COLUMN hasNewEpisode INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE watchlist ADD COLUMN lastCheckedAt INTEGER NOT NULL DEFAULT 0")
            }
        }

        val MIGRATION_3_4: Migration = object : Migration(3, 4) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE watchlist ADD COLUMN unwatchedAheadCount INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE watchlist ADD COLUMN cachedReleasedEpisodesJson TEXT")
                db.execSQL(
                    """
                    UPDATE watchlist
                    SET hasNewEpisode = 0,
                        latestAvailableSeason = NULL,
                        latestAvailableEpisode = NULL,
                        unwatchedAheadCount = 0,
                        lastCheckedAt = 0
                    WHERE lastWatchedEpisode IS NULL
                    """.trimIndent()
                )
                db.execSQL("UPDATE watchlist SET lastCheckedAt = 0")
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS source_repositories (
                        url TEXT NOT NULL PRIMARY KEY,
                        name TEXT NOT NULL,
                        description TEXT,
                        homepage TEXT,
                        version TEXT,
                        cachedIndexJson TEXT,
                        addedAt INTEGER NOT NULL,
                        lastSyncedAt INTEGER NOT NULL DEFAULT 0,
                        lastError TEXT
                    )
                    """.trimIndent()
                )
                db.execSQL("ALTER TABLE installed_sources ADD COLUMN repoUrl TEXT")
                db.execSQL("ALTER TABLE installed_sources ADD COLUMN sha256 TEXT")
                db.execSQL("ALTER TABLE installed_sources ADD COLUMN status TEXT")
                db.execSQL("ALTER TABLE installed_sources ADD COLUMN playbackMode TEXT")
            }
        }

        val MIGRATION_4_5: Migration = object : Migration(4, 5) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE watch_progress ADD COLUMN canonicalId TEXT")
                db.execSQL("ALTER TABLE watchlist ADD COLUMN canonicalId TEXT")
                db.execSQL("ALTER TABLE watchlist ADD COLUMN externalIdsJson TEXT")
                db.execSQL("ALTER TABLE watchlist ADD COLUMN nextAiringAt INTEGER")
                db.execSQL("ALTER TABLE watchlist ADD COLUMN nextAiringEpisode INTEGER")
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS canonical_media (
                        canonicalId TEXT NOT NULL PRIMARY KEY,
                        type TEXT NOT NULL,
                        title TEXT NOT NULL,
                        altTitlesJson TEXT NOT NULL DEFAULT '[]',
                        posterUrl TEXT,
                        year INTEGER,
                        externalIdsJson TEXT,
                        createdAt INTEGER NOT NULL DEFAULT 0,
                        updatedAt INTEGER NOT NULL DEFAULT 0
                    )
                    """.trimIndent()
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS media_source_links (
                        sourceId TEXT NOT NULL,
                        mediaId TEXT NOT NULL,
                        canonicalId TEXT NOT NULL,
                        type TEXT NOT NULL,
                        title TEXT,
                        linkedAt INTEGER NOT NULL DEFAULT 0,
                        PRIMARY KEY(sourceId, mediaId)
                    )
                    """.trimIndent()
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_media_source_links_canonicalId ON media_source_links(canonicalId)"
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS anime_schedule_cache (
                        cacheKey TEXT NOT NULL PRIMARY KEY,
                        payloadJson TEXT NOT NULL,
                        provider TEXT NOT NULL DEFAULT 'anilist',
                        fetchedAt INTEGER NOT NULL DEFAULT 0,
                        expiresAt INTEGER NOT NULL DEFAULT 0
                    )
                    """.trimIndent()
                )
            }
        }

        val MIGRATION_5_6: Migration = object : Migration(5, 6) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_watch_progress_sourceId_mediaId_updatedAt ON watch_progress(sourceId, mediaId, updatedAt)"
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_watch_progress_canonicalId ON watch_progress(canonicalId)"
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_watchlist_canonicalId ON watchlist(canonicalId)"
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_watchlist_addedAt ON watchlist(addedAt)"
                )
            }
        }

        fun getInstance(context: Context): AtrisDatabase =
            instance ?: synchronized(this) {
                instance ?: Room.databaseBuilder(
                    context.applicationContext,
                    AtrisDatabase::class.java,
                    "atris_stream.db"
                )
                    .addMigrations(MIGRATION_1_2, MIGRATION_2_3, MIGRATION_3_4, MIGRATION_4_5, MIGRATION_5_6)
                    .build()
                    .also { instance = it }
            }
    }
}
