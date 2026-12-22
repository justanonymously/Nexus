package com.nexus.assistant.v2.vision

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.ImageFormat
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.TotalCaptureResult
import android.media.ImageReader
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import com.nexus.assistant.v2.core.model.ActionOutcome
import com.nexus.assistant.v2.core.model.ToolResult
import com.nexus.assistant.v2.core.security.EmergencyStopBus
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume

/**
 * Real Camera2 still snapshot capture with 6s timeout & basic brightness analysis.
 * Note: Offline OCR & barcode scanning (ML Kit) are intentionally NOT IMPLEMENTED yet
 * to avoid adding unverified Maven artifacts; snapshots are stored strictly in app cache.
 */
class CameraAndVisionManager(private val context: Context) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val cameraManager = context.getSystemService(Context.CAMERA_SERVICE) as? CameraManager

    @SuppressLint("MissingPermission")
    @Suppress("DEPRECATION")
    suspend fun captureSnapshot(useFrontCamera: Boolean = true): Pair<ToolResult, File?> {
        if (EmergencyStopBus.isStopped.value) {
            return ToolResult(ActionOutcome.CANCELLED, "Emergency stop is active.", errorCode = "EMERGENCY_STOP_ACTIVE") to null
        }
        val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED
        if (!granted) {
            return ToolResult(ActionOutcome.REFUSED, "CAMERA permission is not granted.", errorCode = "MISSING_PERMISSION") to null
        }
        val cm = cameraManager ?: return ToolResult(ActionOutcome.FAILED, "CameraManager unavailable.", errorCode = "UNAVAILABLE") to null

        val targetLens = if (useFrontCamera) CameraCharacteristics.LENS_FACING_FRONT else CameraCharacteristics.LENS_FACING_BACK
        val cameraId = runCatching {
            cm.cameraIdList.firstOrNull { id ->
                cm.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING) == targetLens
            } ?: cm.cameraIdList.firstOrNull()
        }.getOrNull() ?: return ToolResult(ActionOutcome.FAILED, "No camera found.", errorCode = "NO_CAMERA") to null

        val dir = File(context.cacheDir, "vision_captures").apply { mkdirs() }
        val file = File(dir, "nexus_snap_${System.currentTimeMillis()}.jpg")

        val captured = withTimeoutOrNull(6_000L) {
            suspendCancellableCoroutine<File?> { cont ->
                val done = AtomicBoolean(false)
                var reader: ImageReader? = null
                var device: CameraDevice? = null

                fun finish(resultFile: File?) {
                    if (done.compareAndSet(false, true)) {
                        runCatching { device?.close() }
                        runCatching { reader?.close() }
                        if (cont.isActive) cont.resume(resultFile)
                    }
                }

                cont.invokeOnCancellation { finish(null) }

                try {
                    val ir = ImageReader.newInstance(640, 480, ImageFormat.JPEG, 2)
                    reader = ir
                    ir.setOnImageAvailableListener({ r ->
                        val img = runCatching { r.acquireLatestImage() }.getOrNull()
                        if (img != null) {
                            runCatching {
                                val buf = img.planes[0].buffer
                                val bytes = ByteArray(buf.remaining())
                                buf.get(bytes)
                                file.writeBytes(bytes)
                            }
                            img.close()
                            finish(if (file.exists() && file.length() > 0L) file else null)
                        } else {
                            finish(null)
                        }
                    }, mainHandler)

                    cm.openCamera(cameraId, object : CameraDevice.StateCallback() {
                        override fun onOpened(camera: CameraDevice) {
                            device = camera
                            runCatching {
                                val req = camera.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE)
                                req.addTarget(ir.surface)
                                camera.createCaptureSession(
                                    listOf(ir.surface),
                                    object : CameraCaptureSession.StateCallback() {
                                        override fun onConfigured(session: CameraCaptureSession) {
                                            runCatching {
                                                session.capture(
                                                    req.build(),
                                                    object : CameraCaptureSession.CaptureCallback() {
                                                        override fun onCaptureCompleted(
                                                            s: CameraCaptureSession,
                                                            request: CaptureRequest,
                                                            total: TotalCaptureResult,
                                                        ) {
                                                            // ImageReader listener finishes cleanly.
                                                        }
                                                    },
                                                    mainHandler,
                                                )
                                            }.onFailure { finish(null) }
                                        }

                                        override fun onConfigureFailed(session: CameraCaptureSession) {
                                            finish(null)
                                        }
                                    },
                                    mainHandler,
                                )
                            }.onFailure { finish(null) }
                        }

                        override fun onDisconnected(camera: CameraDevice) = finish(null)
                        override fun onError(camera: CameraDevice, error: Int) = finish(null)
                    }, mainHandler)
                } catch (_: Exception) {
                    finish(null)
                }
            }
        }

        return if (captured != null) {
            val info = analyzeBrightness(captured)
            ToolResult(
                outcome = ActionOutcome.VERIFIED,
                message = "Captured ${if (useFrontCamera) "front" else "rear"} snapshot (${captured.length() / 1024} KB). $info",
                evidence = captured.absolutePath,
            ) to captured
        } else {
            ToolResult(ActionOutcome.FAILED, "Camera capture timed out or failed.", errorCode = "CAPTURE_FAILED") to null
        }
    }

    private fun analyzeBrightness(file: File): String = runCatching {
        val opts = BitmapFactory.Options().apply { inSampleSize = 8 }
        val bmp = BitmapFactory.decodeFile(file.absolutePath, opts) ?: return@runCatching ""
        var sum = 0.0
        var count = 0
        for (y in 0 until bmp.height step 2) {
            for (x in 0 until bmp.width step 2) {
                val c = bmp.getPixel(x, y)
                sum += 0.299 * Color.red(c) + 0.587 * Color.green(c) + 0.114 * Color.blue(c)
                count++
            }
        }
        val avg = if (count > 0) (sum / count).toInt() else 0
        val w = bmp.width
        val h = bmp.height
        bmp.recycle()
        "Avg luminance=$avg/255 (${w * 8}x${h * 8})."
    }.getOrDefault("")
}
