package com.nexus.assistant.v2.services

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.nexus.assistant.v2.core.security.EmergencyStopBus

/**
 * Receives STOP taps from the persistent notification or floating overlay and halts NEXUS 2 immediately.
 */
class EmergencyStopReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
        if (intent?.action == ACTION_EMERGENCY_STOP) {
            val source = intent.getStringExtra(EXTRA_SOURCE) ?: "notification"
            EmergencyStopBus.triggerStop(source)
        }
    }

    companion object {
        const val ACTION_EMERGENCY_STOP = "com.nexus.assistant.v2.ACTION_EMERGENCY_STOP"
        const val EXTRA_SOURCE = "stop_source"
    }
}
