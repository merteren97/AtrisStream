package com.atrishub.atrisstream.core.database.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import com.atrishub.atrisstream.core.database.entity.CanonicalMediaEntity
import com.atrishub.atrisstream.core.database.entity.MediaSourceLinkEntity

@Dao
interface CanonicalMediaDao {
    @Query("SELECT * FROM canonical_media ORDER BY updatedAt DESC")
    suspend fun getAllCanonicalMedia(): List<CanonicalMediaEntity>

    @Query("SELECT * FROM canonical_media WHERE canonicalId = :canonicalId LIMIT 1")
    suspend fun getCanonicalById(canonicalId: String): CanonicalMediaEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertCanonicalMedia(entity: CanonicalMediaEntity)

    @Query("DELETE FROM canonical_media WHERE canonicalId = :canonicalId")
    suspend fun deleteCanonicalById(canonicalId: String)

    @Query("SELECT * FROM media_source_links ORDER BY linkedAt DESC")
    suspend fun getAllLinks(): List<MediaSourceLinkEntity>

    @Query("SELECT * FROM media_source_links WHERE sourceId = :sourceId AND mediaId = :mediaId LIMIT 1")
    suspend fun getLink(sourceId: String, mediaId: String): MediaSourceLinkEntity?

    @Query("SELECT * FROM media_source_links WHERE canonicalId = :canonicalId")
    suspend fun getLinksForCanonical(canonicalId: String): List<MediaSourceLinkEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertLink(entity: MediaSourceLinkEntity)

    @Query("UPDATE media_source_links SET canonicalId = :targetCanonicalId WHERE canonicalId = :oldCanonicalId")
    suspend fun reassignLinks(oldCanonicalId: String, targetCanonicalId: String)

    @Query("DELETE FROM media_source_links WHERE sourceId = :sourceId AND mediaId = :mediaId")
    suspend fun deleteLink(sourceId: String, mediaId: String)
}
