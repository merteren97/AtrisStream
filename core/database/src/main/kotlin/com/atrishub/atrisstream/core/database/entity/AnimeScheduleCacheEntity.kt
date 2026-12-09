package com.atrishub.atrisstream.core.database.entity

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "anime_schedule_cache")
data class AnimeScheduleCacheEntity(
    @PrimaryKey val cacheKey: String,
    val payloadJson: String,
    val provider: String = "anilist",
    val fetchedAt: Long = 0L,
    val expiresAt: Long = 0L
)
