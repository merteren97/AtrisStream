package com.atrishub.atrisstream.core.database.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import com.atrishub.atrisstream.core.database.entity.WatchlistEntity
import kotlinx.coroutines.flow.Flow

@Dao
interface WatchlistDao {
    @Query("SELECT * FROM watchlist ORDER BY addedAt DESC")
    fun observeAll(): Flow<List<WatchlistEntity>>

    @Query("SELECT * FROM watchlist ORDER BY addedAt DESC")
    suspend fun getAll(): List<WatchlistEntity>

    @Query("SELECT * FROM watchlist WHERE keyId = :keyId LIMIT 1")
    suspend fun getByKey(keyId: String): WatchlistEntity?

    @Query("SELECT * FROM watchlist WHERE canonicalId = :canonicalId LIMIT 1")
    suspend fun getByCanonicalId(canonicalId: String): WatchlistEntity?

    @Query("SELECT * FROM watchlist WHERE canonicalId = :canonicalId")
    suspend fun getAllByCanonicalId(canonicalId: String): List<WatchlistEntity>

    @Query("UPDATE watchlist SET canonicalId = :targetCanonicalId WHERE canonicalId = :oldCanonicalId")
    suspend fun reassignCanonicalId(oldCanonicalId: String, targetCanonicalId: String)

    suspend fun getByKey(sourceId: String, mediaId: String): WatchlistEntity? =
        getByKey(WatchlistEntity.buildKeyId(sourceId, mediaId))

    @Query("SELECT EXISTS(SELECT 1 FROM watchlist WHERE keyId = :keyId)")
    fun observeIsSavedByKey(keyId: String): Flow<Boolean>

    fun observeIsSaved(sourceId: String, mediaId: String): Flow<Boolean> =
        observeIsSavedByKey(WatchlistEntity.buildKeyId(sourceId, mediaId))

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: WatchlistEntity)

    @Query("UPDATE watchlist SET cachedReleasedEpisodesJson = :json WHERE keyId = :keyId")
    suspend fun updateCachedReleasedEpisodes(keyId: String, json: String)

    @Query(
        """
        UPDATE watchlist
        SET nextAiringAt = :nextAiringAt,
            nextAiringEpisode = :nextAiringEpisode,
            externalIdsJson = COALESCE(:externalIdsJson, externalIdsJson)
        WHERE keyId = :keyId
        """
    )
    suspend fun updateNextAiringAndExternalIds(
        keyId: String,
        nextAiringAt: Long?,
        nextAiringEpisode: Int?,
        externalIdsJson: String?
    )

    @Query("DELETE FROM watchlist WHERE keyId = :keyId")
    suspend fun deleteByKey(keyId: String)

    suspend fun delete(sourceId: String, mediaId: String) {
        deleteByKey(WatchlistEntity.buildKeyId(sourceId, mediaId))
    }
}
