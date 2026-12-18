package com.nexus.assistant

import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.IBinder
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import kotlin.math.abs

class NexusOverlayService : Service() {

    private var windowManager: WindowManager? = null
    private var overlayView: View? = null
    private var expandedPanel: LinearLayout? = null
    private var taskView: TextView? = null
    private var actionView: TextView? = null
    private var progressBar: ProgressBar? = null
    private var isExpanded = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        isServiceRunning = true
        activeInstance = this
        startForegroundNotification()
        showFloatingHud()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_UPDATE_AGENT -> {
                val task = intent.getStringExtra(EXTRA_TASK) ?: "Idle"
                val stepAction = intent.getStringExtra(EXTRA_ACTION) ?: "Standing by"
                val step = intent.getIntExtra(EXTRA_STEP, 0)
                val maxSteps = intent.getIntExtra(EXTRA_MAX_STEPS, 25).coerceAtLeast(1)
                val running = intent.getBooleanExtra(EXTRA_RUNNING, false)
                updateAgentHud(task, stepAction, step, maxSteps, running)
            }
        }
        if (overlayView == null) {
            showFloatingHud()
        }
        return START_STICKY
    }

    override fun onDestroy() {
        isServiceRunning = false
        if (activeInstance === this) activeInstance = null
        removeFloatingHud()
        super.onDestroy()
    }

    private fun startForegroundNotification() {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        if (manager != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "NEXUS Floating Agent HUD",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Keeps the draggable NEXUS floating HUD and emergency STOP button active over apps"
            }
            manager.createNotificationChannel(channel)
        }

        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val pendingOpen = PendingIntent.getActivity(
            this,
            901,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("NEXUS Floating HUD Active")
            .setContentText("Tap orb to expand status or trigger emergency STOP")
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOngoing(true)
            .setContentIntent(pendingOpen)
            .build()

        val fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        } else {
            0
        }
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fgsType)
    }

    private fun updateAgentHud(task: String, action: String, step: Int, maxSteps: Int, running: Boolean) {
        taskView?.post {
            taskView?.text = if (running) task else "NEXUS Ready"
            actionView?.text = if (running) "Step $step/$maxSteps · $action" else "Tap to open assistant"
            progressBar?.max = maxSteps
            progressBar?.progress = if (running) step.coerceIn(0, maxSteps) else 0
            if (running && !isExpanded) {
                isExpanded = true
                expandedPanel?.visibility = View.VISIBLE
            }
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun showFloatingHud() {
        if (!Settings.canDrawOverlays(this) || overlayView != null) return

        val wm = getSystemService(Context.WINDOW_SERVICE) as? WindowManager ?: return
        windowManager = wm

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        // Compact draggable NEXUS orb handle
        val orbSizePx = dpToPx(50)
        val orbHandle = TextView(this).apply {
            text = "NX"
            setTextColor(Color.parseColor("#19E6D4"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            gravity = Gravity.CENTER
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#E60B0F14"))
                setStroke(dpToPx(2), Color.parseColor("#19E6D4"))
            }
            elevation = dpToPx(8).toFloat()
        }
        root.addView(orbHandle, LinearLayout.LayoutParams(orbSizePx, orbSizePx))

        // Expandable Agent HUD Card
        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            setPadding(dpToPx(12), dpToPx(8), dpToPx(12), dpToPx(8))
            background = GradientDrawable().apply {
                cornerRadius = dpToPx(18).toFloat()
                setColor(Color.parseColor("#EC121A22"))
                setStroke(dpToPx(1), Color.parseColor("#3319E6D4"))
            }
            elevation = dpToPx(8).toFloat()
        }

        val tView = TextView(this).apply {
            text = "NEXUS Ready"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            maxLines = 1
        }
        val aView = TextView(this).apply {
            text = "Tap to open assistant"
            setTextColor(Color.parseColor("#8995A3"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 10f)
            maxLines = 1
        }
        val pBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 25
            progress = 0
        }

        val btnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.END
            setPadding(0, dpToPx(6), 0, 0)
        }

        val openBtn = TextView(this).apply {
            text = "OPEN"
            setTextColor(Color.parseColor("#19E6D4"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 10f)
            setPadding(dpToPx(10), dpToPx(4), dpToPx(10), dpToPx(4))
            background = GradientDrawable().apply {
                cornerRadius = dpToPx(10).toFloat()
                setColor(Color.parseColor("#1A19E6D4"))
                setStroke(dpToPx(1), Color.parseColor("#5519E6D4"))
            }
            setOnClickListener {
                val launchIntent = Intent(this@NexusOverlayService, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
                }
                startActivity(launchIntent)
            }
        }

        val stopBtn = TextView(this).apply {
            text = "STOP"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 10f)
            setPadding(dpToPx(12), dpToPx(4), dpToPx(12), dpToPx(4))
            background = GradientDrawable().apply {
                cornerRadius = dpToPx(10).toFloat()
                setColor(Color.parseColor("#DC2626"))
            }
            setOnClickListener {
                val stopIntent = Intent(ACTION_EMERGENCY_STOP).apply {
                    setPackage(packageName)
                }
                sendBroadcast(stopIntent)
                taskView?.text = "Stopping agent..."
                actionView?.text = "Emergency STOP sent"
                progressBar?.progress = 0
            }
        }

        val spacer = View(this)
        btnRow.addView(openBtn)
        btnRow.addView(spacer, LinearLayout.LayoutParams(dpToPx(6), 1))
        btnRow.addView(stopBtn)

        panel.addView(tView)
        panel.addView(aView)
        panel.addView(pBar, LinearLayout.LayoutParams(dpToPx(165), dpToPx(6)).apply {
            topMargin = dpToPx(4)
        })
        panel.addView(btnRow)

        root.addView(panel, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply {
            marginStart = dpToPx(8)
        })

        expandedPanel = panel
        taskView = tView
        actionView = aView
        progressBar = pBar

        val layoutType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            layoutType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = dpToPx(14)
            y = dpToPx(220)
        }

        var initialX = 0
        var initialY = 0
        var touchStartX = 0f
        var touchStartY = 0f
        var moved = false

        orbHandle.setOnTouchListener { _, event ->
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    initialX = params.x
                    initialY = params.y
                    touchStartX = event.rawX
                    touchStartY = event.rawY
                    moved = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = (event.rawX - touchStartX).toInt()
                    val dy = (event.rawY - touchStartY).toInt()
                    if (abs(dx) > 10 || abs(dy) > 10) {
                        moved = true
                    }
                    params.x = initialX + dx
                    params.y = initialY + dy
                    try {
                        wm.updateViewLayout(root, params)
                    } catch (_: Exception) {
                        // Ignore layout update error during teardown
                    }
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (!moved) {
                        isExpanded = !isExpanded
                        panel.visibility = if (isExpanded) View.VISIBLE else View.GONE
                    }
                    true
                }
                else -> false
            }
        }

        try {
            wm.addView(root, params)
            overlayView = root
        } catch (_: Exception) {
            overlayView = null
        }
    }

    private fun removeFloatingHud() {
        val view = overlayView ?: return
        overlayView = null
        expandedPanel = null
        taskView = null
        actionView = null
        progressBar = null
        try {
            windowManager?.removeView(view)
        } catch (_: Exception) {
            // Ignore remove errors
        }
    }

    private fun dpToPx(dp: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            dp.toFloat(),
            resources.displayMetrics
        ).toInt()
    }

    companion object {
        const val CHANNEL_ID = "nexus_overlay"
        const val NOTIFICATION_ID = 9001
        const val ACTION_STOP = "com.nexus.assistant.STOP_OVERLAY"
        const val ACTION_UPDATE_AGENT = "com.nexus.assistant.UPDATE_AGENT_HUD"
        const val ACTION_EMERGENCY_STOP = "com.nexus.assistant.AGENT_EMERGENCY_STOP"
        const val EXTRA_TASK = "extra_task"
        const val EXTRA_ACTION = "extra_action"
        const val EXTRA_STEP = "extra_step"
        const val EXTRA_MAX_STEPS = "extra_max_steps"
        const val EXTRA_RUNNING = "extra_running"

        @Volatile
        var isServiceRunning: Boolean = false
            private set

        @Volatile
        private var activeInstance: NexusOverlayService? = null

        fun pushAgentState(task: String, action: String, step: Int, maxSteps: Int, running: Boolean) {
            activeInstance?.updateAgentHud(task, action, step, maxSteps, running)
        }
    }
}
