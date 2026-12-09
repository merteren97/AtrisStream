package com.atrishub.atrisstream.core.database.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import com.atrishub.atrisstream.core.database.entity.AnimeScheduleCacheEntity

@Dao
interface AnimeScheduleCacheDao {
    @Query("SELECT * FROM anime_schedule_cache WHERE cacheKey = :cacheKey LIMIT 1")
    suspend fun getByKey(cacheKey: String): AnimeScheduleCacheEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: AnimeScheduleCacheEntity)

    @Query("DELETE FROM anime_schedule_cache WHERE cacheKey = :cacheKey")
    suspend fun deleteByKey(cacheKey: String)

    @Query("DELETE FROM anime_schedule_cache WHERE expiresAt < :nowMs")
    suspend fun purgeExpired(nowMs: Long)
}
