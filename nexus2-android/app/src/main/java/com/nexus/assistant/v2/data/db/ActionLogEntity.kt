package com.nexus.assistant.v2.data.db

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "action_logs")
data class ActionLogEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val callId: String,
    val toolName: String,
    val riskLevel: String,
    val decision: String, // ALLOWED | CONFIRM_REQUIRED | REFUSED
    val outcome: String,  // VERIFIED | EXECUTED | DISPATCHED | UNCONFIRMED | FAILED | REFUSED | CANCELLED | NOT_IMPLEMENTED
    val approvalChannel: String,
    val argumentsJson: String,
    val targetPackage: String?,
    val untrustedSources: String,
    val reason: String,
    val errorCode: String?,
    val timestampEpochMs: Long,
)
