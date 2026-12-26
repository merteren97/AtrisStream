package com.atrishub.atrisstream.core.database.dao

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import com.atrishub.atrisstream.core.database.entity.SourceRepositoryEntity
import kotlinx.coroutines.flow.Flow

data class SourceRepositoryMetadata(
    val url: String,
    val name: String,
    val description: String?,
    val homepage: String?,
    val version: String?,
    val addedAt: Long,
    val lastSyncedAt: Long,
    val lastError: String?
)

@Dao
interface SourceRepositoryDao {
    @Query("SELECT * FROM source_repositories ORDER BY addedAt ASC")
    fun observeAll(): Flow<List<SourceRepositoryEntity>>

    @Query(
        "SELECT url, name, description, homepage, version, addedAt, lastSyncedAt, lastError " +
            "FROM source_repositories ORDER BY addedAt ASC"
    )
    fun observeAllMetadata(): Flow<List<SourceRepositoryMetadata>>

    @Query("SELECT * FROM source_repositories ORDER BY addedAt ASC")
    suspend fun getAll(): List<SourceRepositoryEntity>

    @Query("SELECT * FROM source_repositories WHERE url = :url LIMIT 1")
    suspend fun getByUrl(url: String): SourceRepositoryEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: SourceRepositoryEntity)

    @Query("DELETE FROM source_repositories WHERE url = :url")
    suspend fun deleteByUrl(url: String): Int
}
