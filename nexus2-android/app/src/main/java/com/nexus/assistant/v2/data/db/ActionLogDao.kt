package com.nexus.assistant.v2.data.db

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.Query
import kotlinx.coroutines.flow.Flow

@Dao
interface ActionLogDao {
    @Insert
    suspend fun insert(entry: ActionLogEntity): Long

    @Query("SELECT * FROM action_logs ORDER BY timestampEpochMs DESC, id DESC LIMIT :limit")
    fun observeRecent(limit: Int = 200): Flow<List<ActionLogEntity>>

    @Query("DELETE FROM action_logs")
    suspend fun clearAll()
}
