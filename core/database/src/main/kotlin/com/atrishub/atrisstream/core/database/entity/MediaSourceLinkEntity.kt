package com.atrishub.atrisstream.core.database.entity

import androidx.room.Entity
import androidx.room.Index

@Entity(
    tableName = "media_source_links",
    primaryKeys = ["sourceId", "mediaId"],
    indices = [Index(value = ["canonicalId"])]
)
data class MediaSourceLinkEntity(
    val sourceId: String,
    val mediaId: String,
    val canonicalId: String,
    val type: String,
    val title: String? = null,
    val linkedAt: Long = 0L
)
