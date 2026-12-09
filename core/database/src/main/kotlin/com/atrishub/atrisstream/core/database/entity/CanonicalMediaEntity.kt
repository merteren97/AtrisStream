package com.atrishub.atrisstream.core.database.entity

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "canonical_media")
data class CanonicalMediaEntity(
    @PrimaryKey val canonicalId: String,
    val type: String,
    val title: String,
    val altTitlesJson: String = "[]",
    val posterUrl: String? = null,
    val year: Int? = null,
    val externalIdsJson: String? = null,
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L
)
