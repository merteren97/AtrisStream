package com.atrishub.atrisstream.core.database.entity

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "source_repositories")
data class SourceRepositoryEntity(
    @PrimaryKey val url: String,
    val name: String,
    val description: String? = null,
    val homepage: String? = null,
    val version: String? = null,
    val cachedIndexJson: String? = null,
    val addedAt: Long,
    val lastSyncedAt: Long = 0L,
    val lastError: String? = null
)
