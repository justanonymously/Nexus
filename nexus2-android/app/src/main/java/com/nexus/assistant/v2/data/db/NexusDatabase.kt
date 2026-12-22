package com.nexus.assistant.v2.data.db

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase

@Database(
    entities = [
        ActionLogEntity::class,
        MemoryEntity::class,
        SkillEntity::class,
        RoutineEntity::class,
        ReminderEntity::class,
        ChatMessageEntity::class,
        TaskCheckpointEntity::class,
    ],
    version = 2,
    exportSchema = true,
)
abstract class NexusDatabase : RoomDatabase() {
    abstract fun actionLogDao(): ActionLogDao
    abstract fun memoryDao(): MemoryDao
    abstract fun skillDao(): SkillDao
    abstract fun routineDao(): RoutineDao
    abstract fun reminderDao(): ReminderDao
    abstract fun chatMessageDao(): ChatMessageDao
    abstract fun taskCheckpointDao(): TaskCheckpointDao

    companion object {
        private const val DB_NAME = "nexus2_local.db"

        val MIGRATION_1_2 = object : Migration(1, 2) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS `memories` (
                        `id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
                        `title` TEXT NOT NULL,
                        `content` TEXT NOT NULL,
                        `category` TEXT NOT NULL,
                        `source` TEXT NOT NULL,
                        `pinned` INTEGER NOT NULL,
                        `createdAtEpochMs` INTEGER NOT NULL,
                        `updatedAtEpochMs` INTEGER NOT NULL
                    )
                    """.trimIndent()
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS `skills` (
                        `id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
                        `name` TEXT NOT NULL,
                        `description` TEXT NOT NULL,
                        `stepsJson` TEXT NOT NULL,
                        `preApproved` INTEGER NOT NULL,
                        `preApprovedTarget` TEXT,
                        `preApprovedContent` TEXT,
                        `runCount` INTEGER NOT NULL,
                        `lastRunEpochMs` INTEGER,
                        `createdAtEpochMs` INTEGER NOT NULL
                    )
                    """.trimIndent()
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS `routines` (
                        `id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
                        `name` TEXT NOT NULL,
                        `triggerType` TEXT NOT NULL,
                        `triggerValue` TEXT NOT NULL,
                        `skillId` INTEGER,
                        `toolCallJson` TEXT,
                        `enabled` INTEGER NOT NULL,
                        `lastStatus` TEXT NOT NULL,
                        `lastRunEpochMs` INTEGER,
                        `createdAtEpochMs` INTEGER NOT NULL
                    )
                    """.trimIndent()
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS `reminders` (
                        `id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
                        `title` TEXT NOT NULL,
                        `note` TEXT NOT NULL,
                        `triggerAtEpochMs` INTEGER NOT NULL,
                        `exactAlarmUsed` INTEGER NOT NULL,
                        `completed` INTEGER NOT NULL,
                        `createdAtEpochMs` INTEGER NOT NULL
                    )
                    """.trimIndent()
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS `chat_messages` (
                        `id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
                        `role` TEXT NOT NULL,
                        `text` TEXT NOT NULL,
                        `routeSource` TEXT NOT NULL,
                        `timestampEpochMs` INTEGER NOT NULL
                    )
                    """.trimIndent()
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS `task_checkpoints` (
                        `taskId` TEXT NOT NULL PRIMARY KEY,
                        `goal` TEXT NOT NULL,
                        `state` TEXT NOT NULL,
                        `stepIndex` INTEGER NOT NULL,
                        `maxSteps` INTEGER NOT NULL,
                        `lastScreenHash` TEXT NOT NULL,
                        `lastOutcome` TEXT NOT NULL,
                        `stepsJson` TEXT NOT NULL,
                        `updatedAtEpochMs` INTEGER NOT NULL
                    )
                    """.trimIndent()
                )
            }
        }

        @Volatile
        private var instance: NexusDatabase? = null

        fun getInstance(context: Context): NexusDatabase {
            return instance ?: synchronized(this) {
                instance ?: Room.databaseBuilder(
                    context.applicationContext,
                    NexusDatabase::class.java,
                    DB_NAME
                )
                    .addMigrations(MIGRATION_1_2)
                    .build()
                    .also { instance = it }
            }
        }
    }
}
