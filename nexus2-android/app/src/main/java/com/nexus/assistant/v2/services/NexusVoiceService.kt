package com.nexus.assistant.v2.services

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.nexus.assistant.v2.MainActivity
import com.nexus.assistant.v2.R
import com.nexus.assistant.v2.core.security.EmergencyStopBus

/**
 * Explicit, user-consented foreground microphone service for voice sessions.
 * Always displays an ongoing notification with a direct Stop control.
 * Zero covert or hidden recording.
 */
class NexusVoiceService : Service() {

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            isRunning = false
            onStopRequested?.invoke()
            stopSelf()
            return START_NOT_STICKY
        }
        val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
        if (!granted || EmergencyStopBus.isStopped.value) {
            isRunning = false
            stopSelf()
            return START_NOT_STICKY
        }

        ensureChannel()
        val openPending = PendingIntent.getActivity(
            this,
            5101,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val stopPending = PendingIntent.getService(
            this,
            5102,
            Intent(this, NexusVoiceService::class.java).apply { action = ACTION_STOP },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("NEXUS 2 Voice Session Active")
            .setContentText("Microphone listening enabled by user. Tap Stop to end.")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(openPending)
            .addAction(0, "Stop", stopPending)
            .build()

        val fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        } else {
            0
        }
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fgsType)
        isRunning = true
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        isRunning = false
        super.onDestroy()
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(
                        CHANNEL_ID,
                        getString(R.string.voice_channel_name),
                        NotificationManager.IMPORTANCE_LOW,
                    ).apply { description = getString(R.string.voice_channel_desc) }
                )
            }
        }
    }

    companion object {
        const val CHANNEL_ID = "nexus2_voice_channel"
        const val NOTIFICATION_ID = 5100
        const val ACTION_STOP = "com.nexus.assistant.v2.ACTION_STOP_VOICE"

        @Volatile var isRunning: Boolean = false
            private set

        @Volatile var onStopRequested: (() -> Unit)? = null

        fun start(context: Context): Boolean {
            val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
                PackageManager.PERMISSION_GRANTED
            if (!granted) return false
            val intent = Intent(context, NexusVoiceService::class.java)
            return runCatching {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent)
                else context.startService(intent)
            }.isSuccess
        }

        fun stop(context: Context) {
            isRunning = false
            runCatching { context.stopService(Intent(context, NexusVoiceService::class.java)) }
        }
    }
}
