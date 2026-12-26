package com.atrishub.atrisstream.core.database.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import com.atrishub.atrisstream.core.database.entity.InstalledSourceEntity
import kotlinx.coroutines.flow.Flow

data class InstalledSourceMetadata(
    val id: String,
    val name: String,
    val version: String,
    val baseUrl: String,
    val manifestUrl: String,
    val driverType: String,
    val enabled: Boolean,
    val isBuiltIn: Boolean,
    val supportedTypesJson: String,
    val languagesJson: String,
    val addedAt: Long,
    val repoUrl: String?,
    val sha256: String?,
    val status: String?,
    val playbackMode: String?
)

@Dao
interface SourceDao {
    @Query("SELECT * FROM installed_sources ORDER BY addedAt ASC")
    fun observeAll(): Flow<List<InstalledSourceEntity>>

    @Query(
        "SELECT id, name, version, baseUrl, manifestUrl, driverType, enabled, isBuiltIn, " +
            "supportedTypesJson, languagesJson, addedAt, repoUrl, sha256, status, playbackMode " +
            "FROM installed_sources ORDER BY addedAt ASC"
    )
    fun observeAllMetadata(): Flow<List<InstalledSourceMetadata>>

    @Query("SELECT * FROM installed_sources ORDER BY addedAt ASC")
    suspend fun getAll(): List<InstalledSourceEntity>

    @Query("SELECT * FROM installed_sources WHERE enabled = 1 ORDER BY addedAt ASC")
    fun observeEnabled(): Flow<List<InstalledSourceEntity>>

    @Query("SELECT * FROM installed_sources WHERE id = :id LIMIT 1")
    suspend fun getById(id: String): InstalledSourceEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: InstalledSourceEntity)

    @Query("UPDATE installed_sources SET enabled = :enabled WHERE id = :id")
    suspend fun setEnabled(id: String, enabled: Boolean)

    @Query("DELETE FROM installed_sources WHERE id = :id")
    suspend fun deleteById(id: String)

    @Query("DELETE FROM installed_sources WHERE repoUrl = :repoUrl AND isBuiltIn = 0")
    suspend fun deleteByRepoUrl(repoUrl: String)

    @Query("DELETE FROM installed_sources WHERE isBuiltIn = 1")
    suspend fun deleteAllBuiltIns()
}
