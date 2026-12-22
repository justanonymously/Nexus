package com.nexus.assistant.v2.data.db

import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Update
import kotlinx.coroutines.flow.Flow

@Entity(tableName = "memories")
data class MemoryEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val title: String,
    val content: String,
    val category: String = "general", // general | preference | contact | location | note
    val source: String = "USER_DIRECT",
    val pinned: Boolean = false,
    val createdAtEpochMs: Long = System.currentTimeMillis(),
    val updatedAtEpochMs: Long = System.currentTimeMillis(),
)

@Entity(tableName = "skills")
data class SkillEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val name: String,
    val description: String,
    val stepsJson: String, // JSON array of ToolCall
    val preApproved: Boolean = false,
    val preApprovedTarget: String? = null,
    val preApprovedContent: String? = null,
    val runCount: Int = 0,
    val lastRunEpochMs: Long? = null,
    val createdAtEpochMs: Long = System.currentTimeMillis(),
)

@Entity(tableName = "routines")
data class RoutineEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val name: String,
    val triggerType: String, // manual | daily_time | interval_hours | charging
    val triggerValue: String, // e.g. "08:00" or "6"
    val skillId: Long? = null,
    val toolCallJson: String? = null, // optional single ToolCall
    val enabled: Boolean = true,
    val lastStatus: String = "never_run",
    val lastRunEpochMs: Long? = null,
    val createdAtEpochMs: Long = System.currentTimeMillis(),
)

@Entity(tableName = "reminders")
data class ReminderEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val title: String,
    val note: String = "",
    val triggerAtEpochMs: Long,
    val exactAlarmUsed: Boolean = false,
    val completed: Boolean = false,
    val createdAtEpochMs: Long = System.currentTimeMillis(),
)

@Entity(tableName = "chat_messages")
data class ChatMessageEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val role: String, // user | assistant | system
    val text: String,
    val routeSource: String = "LOCAL_INTENT", // LOCAL_INTENT | LOCAL_GEMMA | OPT_IN_CLOUD | TOOL_RESULT
    val timestampEpochMs: Long = System.currentTimeMillis(),
)

@Entity(tableName = "task_checkpoints")
data class TaskCheckpointEntity(
    @PrimaryKey val taskId: String,
    val goal: String,
    val state: String, // RUNNING | PAUSED | WAITING_CONFIRMATION | TAKEOVER | COMPLETED | FAILED | STOPPED
    val stepIndex: Int,
    val maxSteps: Int,
    val lastScreenHash: String,
    val lastOutcome: String,
    val stepsJson: String,
    val updatedAtEpochMs: Long = System.currentTimeMillis(),
)

@Dao
interface MemoryDao {
    @Query("SELECT * FROM memories ORDER BY pinned DESC, updatedAtEpochMs DESC")
    fun observeAll(): Flow<List<MemoryEntity>>

    @Query("SELECT * FROM memories ORDER BY pinned DESC, updatedAtEpochMs DESC")
    suspend fun getAll(): List<MemoryEntity>

    @Query("SELECT * FROM memories WHERE title LIKE '%' || :query || '%' OR content LIKE '%' || :query || '%' ORDER BY pinned DESC, updatedAtEpochMs DESC")
    suspend fun search(query: String): List<MemoryEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(entity: MemoryEntity): Long

    @Update
    suspend fun update(entity: MemoryEntity)

    @Query("DELETE FROM memories WHERE id = :id")
    suspend fun deleteById(id: Long)

    @Query("DELETE FROM memories")
    suspend fun clearAll()
}

@Dao
interface SkillDao {
    @Query("SELECT * FROM skills ORDER BY createdAtEpochMs DESC")
    fun observeAll(): Flow<List<SkillEntity>>

    @Query("SELECT * FROM skills ORDER BY createdAtEpochMs DESC")
    suspend fun getAll(): List<SkillEntity>

    @Query("SELECT * FROM skills WHERE id = :id LIMIT 1")
    suspend fun getById(id: Long): SkillEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(entity: SkillEntity): Long

    @Update
    suspend fun update(entity: SkillEntity)

    @Query("DELETE FROM skills WHERE id = :id")
    suspend fun deleteById(id: Long)
}

@Dao
interface RoutineDao {
    @Query("SELECT * FROM routines ORDER BY createdAtEpochMs DESC")
    fun observeAll(): Flow<List<RoutineEntity>>

    @Query("SELECT * FROM routines WHERE enabled = 1")
    suspend fun getEnabled(): List<RoutineEntity>

    @Query("SELECT * FROM routines WHERE id = :id LIMIT 1")
    suspend fun getById(id: Long): RoutineEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(entity: RoutineEntity): Long

    @Update
    suspend fun update(entity: RoutineEntity)

    @Query("DELETE FROM routines WHERE id = :id")
    suspend fun deleteById(id: Long)
}

@Dao
interface ReminderDao {
    @Query("SELECT * FROM reminders ORDER BY completed ASC, triggerAtEpochMs ASC")
    fun observeAll(): Flow<List<ReminderEntity>>

    @Query("SELECT * FROM reminders WHERE completed = 0 ORDER BY triggerAtEpochMs ASC")
    suspend fun getPending(): List<ReminderEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(entity: ReminderEntity): Long

    @Query("UPDATE reminders SET completed = 1 WHERE id = :id")
    suspend fun markCompleted(id: Long)

    @Query("DELETE FROM reminders WHERE id = :id")
    suspend fun deleteById(id: Long)
}

@Dao
interface ChatMessageDao {
    @Query("SELECT * FROM chat_messages ORDER BY timestampEpochMs ASC LIMIT :limit")
    fun observeRecent(limit: Int = 100): Flow<List<ChatMessageEntity>>

    @Query("SELECT * FROM chat_messages ORDER BY timestampEpochMs DESC LIMIT :limit")
    suspend fun getLatest(limit: Int = 12): List<ChatMessageEntity>

    @Insert
    suspend fun insert(entity: ChatMessageEntity): Long

    @Query("DELETE FROM chat_messages")
    suspend fun clearAll()
}

@Dao
interface TaskCheckpointDao {
    @Query("SELECT * FROM task_checkpoints ORDER BY updatedAtEpochMs DESC LIMIT 20")
    fun observeRecent(): Flow<List<TaskCheckpointEntity>>

    @Query("SELECT * FROM task_checkpoints WHERE taskId = :taskId LIMIT 1")
    suspend fun getById(taskId: String): TaskCheckpointEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: TaskCheckpointEntity)

    @Query("DELETE FROM task_checkpoints")
    suspend fun clearAll()
}
