package com.nexus.assistant

import android.app.ActivityManager
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.StatFs
import android.provider.OpenableColumns
import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.Conversation
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.LogSeverity
import com.google.ai.edge.litertlm.Message
import com.google.ai.edge.litertlm.MessageCallback
import com.google.ai.edge.litertlm.SamplerConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.coroutineContext

/**
 * NEXUS Phase 5.2 — On-Device Local Gemma 4 E2B Manager (LiteRT-LM 0.21.0)
 *
 * Security & Architecture Rules:
 * - Model weights are stored strictly outside the APK in `context.noBackupFilesDir/nexus_models/`.
 * - Downloads are user-initiated HTTPS-only with per-hop redirect validation, disk-space checks,
 *   cooperative cancellation, and SHA-256 verification.
 * - Imports go through Android's Scoped OpenDocument picker (`content://` URIs only).
 * - CPU backend (`Backend.CPU`) is the default; GPU backend (`Backend.GPU`) is opt-in with
 *   explicit fallback to CPU on initialization failure.
 * - Never sends prompts to any cloud endpoint.
 * - Cancelled LiteRT-LM conversations are closed immediately and never reused.
 */
class NexusLocalGemmaManager(
    private val context: Context,
    private val eventEmitter: ((String, String) -> Unit)?
) {
    companion object {
        const val MODEL_ID = "gemma-4-e2b-it"
        const val MODEL_FILE_NAME = "gemma-4-E2B-it.litertlm"
        const val EXPECTED_SIZE_BYTES = 2_588_147_712L
        const val EXPECTED_SHA256 = "3bbd6af6e175fec302cf1a0ebbbf13a0dd15a446215e20abec980042d9f27415"
        const val DEFAULT_DOWNLOAD_URL =
            "https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/resolve/c6a1202a829ddd234650c1adaebfa7215c935c8b/gemma-4-E2B-it.litertlm"

        private const val MODELS_DIR_NAME = "nexus_models"
        private const val MIN_FREE_SPACE_BUFFER_BYTES = 512L * 1024L * 1024L // 512 MB safety buffer
        private const val MIN_IMPORTED_FILE_BYTES = 1L * 1024L * 1024L // 1 MB sanity floor
        private const val MAX_CONTEXT_TOKENS = 4096
        private const val MAX_REDIRECTS = 5
        private const val STREAM_BUFFER_SIZE = 64 * 1024
        private const val PROGRESS_EMIT_INTERVAL_MS = 250L
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val stateLock = Any()
    private val engineLock = Any()
    private val shuttingDown = AtomicBoolean(false)

    private val modelsDir: File
        get() = File(context.noBackupFilesDir, MODELS_DIR_NAME).apply { mkdirs() }

    private val metadataFile: File
        get() = File(modelsDir, "$MODEL_ID.meta.json")

    @Volatile
    private var engine: Engine? = null

    @Volatile
    private var activeConversation: Conversation? = null

    @Volatile
    private var activeRequestId: String = ""

    @Volatile
    private var loadedModelId: String? = null

    @Volatile
    private var activeBackendName: String = "none"

    @Volatile
    private var gpuFallbackUsed: Boolean = false

    @Volatile
    private var gpuFallbackReason: String? = null

    @Volatile
    private var runtimeState: String = "not_installed" // not_installed | downloading | importing | ready | loading | loaded | generating | error

    @Volatile
    private var lastError: String? = null

    @Volatile
    private var downloadJob: Job? = null

    @Volatile
    private var loadJob: Job? = null

    @Volatile
    private var inferenceJob: Job? = null

    init {
        refreshInstalledStateLocked()
    }

    private fun getModelFile(modelId: String = MODEL_ID): File {
        val safeId = modelId.trim().lowercase(Locale.US)
        val fileName = if (safeId == MODEL_ID) MODEL_FILE_NAME else "${safeId.replace(Regex("[^a-z0-9._-]"), "_")}.litertlm"
        return File(modelsDir, fileName)
    }

    private fun getPartFile(modelId: String = MODEL_ID): File {
        return File(modelsDir, "${getModelFile(modelId).name}.part")
    }

    private fun isAbiSupported(): Boolean {
        return try {
            Build.SUPPORTED_ABIS.any { it.equals("arm64-v8a", ignoreCase = true) }
        } catch (_: Exception) {
            false
        }
    }

    private fun getRamInfo(): Pair<Long, Long> {
        return try {
            val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
                ?: return 0L to 0L
            val info = ActivityManager.MemoryInfo()
            am.getMemoryInfo(info)
            val totalMb = info.totalMem / (1024L * 1024L)
            val availMb = info.availMem / (1024L * 1024L)
            totalMb to availMb
        } catch (_: Exception) {
            0L to 0L
        }
    }

    private fun getAvailableStorageBytes(): Long {
        return try {
            val stat = StatFs(modelsDir.absolutePath)
            stat.availableBytes
        } catch (_: Exception) {
            0L
        }
    }

    private fun readMetadata(): JSONObject? {
        return try {
            val f = metadataFile
            if (!f.exists()) null else JSONObject(f.readText())
        } catch (_: Exception) {
            null
        }
    }

    private fun writeMetadata(
        modelId: String,
        source: String,
        sizeBytes: Long,
        sha256: String,
        checksumVerified: Boolean,
        checksumStatus: String,
        fileName: String
    ) {
        try {
            val obj = JSONObject().apply {
                put("modelId", modelId)
                put("source", source)
                put("sizeBytes", sizeBytes)
                put("sha256", sha256)
                put("checksumVerified", checksumVerified)
                put("checksumStatus", checksumStatus)
                put("fileName", fileName)
                put("installedAt", System.currentTimeMillis())
            }
            metadataFile.writeText(obj.toString())
        } catch (_: Exception) {
            // Non-fatal metadata write issue
        }
    }

    private fun clearMetadata() {
        try {
            if (metadataFile.exists()) metadataFile.delete()
        } catch (_: Exception) {
            // Ignore cleanup failure
        }
    }

    private fun refreshInstalledStateLocked() {
        val file = getModelFile(MODEL_ID)
        if (engine != null && loadedModelId != null) {
            runtimeState = if (activeRequestId.isNotEmpty()) "generating" else "loaded"
        } else if (file.exists() && file.length() > MIN_IMPORTED_FILE_BYTES) {
            runtimeState = "ready"
        } else {
            runtimeState = "not_installed"
        }
    }

    private fun emitState() {
        eventEmitter?.invoke("local_llm_state", getStatusJson())
    }

    private fun emitDownloadProgress(
        phase: String,
        downloadedBytes: Long,
        totalBytes: Long,
        message: String,
        error: String? = null
    ) {
        val pct = if (totalBytes > 0L) {
            ((downloadedBytes.toDouble() / totalBytes.toDouble()) * 100.0).coerceIn(0.0, 100.0)
        } else {
            0.0
        }
        val payload = JSONObject().apply {
            put("modelId", MODEL_ID)
            put("phase", phase)
            put("downloadedBytes", downloadedBytes)
            put("totalBytes", totalBytes)
            put("percent", pct)
            put("message", message)
            if (!error.isNullOrBlank()) put("error", error)
            put("timestamp", System.currentTimeMillis())
        }.toString()
        eventEmitter?.invoke("local_llm_download_progress", payload)
    }

    private fun emitStreamEvent(
        requestId: String,
        type: String,
        text: String? = null,
        errorCode: String? = null,
        errorMessage: String? = null,
        modelId: String = MODEL_ID
    ) {
        val payload = JSONObject().apply {
            put("requestId", requestId)
            put("type", type)
            put("provider", "local-gemma")
            put("modelId", modelId)
            if (text != null) put("text", text)
            if (errorCode != null) put("errorCode", errorCode)
            if (errorMessage != null) put("errorMessage", errorMessage)
            put("timestamp", System.currentTimeMillis())
        }.toString()
        eventEmitter?.invoke("local_llm_stream", payload)
    }

    private fun validateHttpsDownloadUrl(rawUrl: String): Pair<Boolean, String> {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty()) {
            return true to DEFAULT_DOWNLOAD_URL
        }
        if (trimmed.length > 2048 || trimmed.any { it == '\n' || it == '\r' || it == '\u0000' }) {
            return false to "Invalid download URL."
        }
        val uri = try {
            URI(trimmed)
        } catch (_: Exception) {
            return false to "Malformed download URL."
        }
        if (!uri.scheme.equals("https", ignoreCase = true)) {
            return false to "Only HTTPS URLs are permitted for model downloads."
        }
        if (uri.userInfo != null) {
            return false to "Download URL must not contain embedded credentials."
        }
        if (uri.host.isNullOrBlank()) {
            return false to "Download URL must specify a valid hostname."
        }
        return true to trimmed
    }

    fun getStatusJson(): String {
        val file = getModelFile(MODEL_ID)
        val installed = file.exists() && file.length() > MIN_IMPORTED_FILE_BYTES
        val meta = readMetadata()
        val (totalRamMb, availRamMb) = getRamInfo()
        val freeStorageBytes = getAvailableStorageBytes()
        val abiSupported = isAbiSupported()

        return synchronized(stateLock) {
            val activeState = runtimeState
            JSONObject().apply {
                put("supported", abiSupported)
                put("runtime", "litertlm-android")
                put("runtimeVersion", "0.21.0")
                put("modelId", MODEL_ID)
                put("modelFileName", MODEL_FILE_NAME)
                put("installed", installed)
                put("installedPath", if (installed) file.absolutePath else "")
                put("installedSizeBytes", if (installed) file.length() else 0L)
                put("expectedSizeBytes", EXPECTED_SIZE_BYTES)
                put("expectedSha256", EXPECTED_SHA256)
                put("defaultDownloadUrl", DEFAULT_DOWNLOAD_URL)
                put("sha256", meta?.optString("sha256", "") ?: "")
                put("checksumVerified", meta?.optBoolean("checksumVerified", false) ?: false)
                put("checksumStatus", meta?.optString("checksumStatus", if (installed) "unknown" else "not_installed") ?: "not_installed")
                put("installSource", meta?.optString("source", "") ?: "")
                put("state", activeState)
                put("loaded", engine != null && loadedModelId != null)
                put("loadedModelId", loadedModelId ?: "")
                put("generating", activeRequestId.isNotEmpty())
                put("activeRequestId", activeRequestId)
                put("backend", activeBackendName)
                put("gpuFallbackUsed", gpuFallbackUsed)
                if (!gpuFallbackReason.isNullOrBlank()) put("gpuFallbackReason", gpuFallbackReason)
                put("contextWindowTokens", MAX_CONTEXT_TOKENS)
                put("totalRamMb", totalRamMb)
                put("availableRamMb", availRamMb)
                put("availableStorageBytes", freeStorageBytes)
                put("requiredFreeSpaceBytes", EXPECTED_SIZE_BYTES + MIN_FREE_SPACE_BUFFER_BYTES)
                put("supportedAbis", JSONArray(Build.SUPPORTED_ABIS.toList()))
                if (!lastError.isNullOrBlank()) put("lastError", lastError)
            }.toString()
        }
    }

    fun startDownload(modelId: String, customUrl: String): String {
        val cleanId = modelId.trim().ifEmpty { MODEL_ID }
        if (cleanId != MODEL_ID) {
            return JSONObject()
                .put("ok", false)
                .put("errorCode", "UNSUPPORTED_MODEL")
                .put("message", "Only $MODEL_ID is supported in Phase 5.2.")
                .toString()
        }
        if (!isAbiSupported()) {
            return JSONObject()
                .put("ok", false)
                .put("errorCode", "UNSUPPORTED_ABI")
                .put("message", "Local Gemma requires an arm64-v8a Android device.")
                .toString()
        }
        val (urlValid, resolvedUrlOrError) = validateHttpsDownloadUrl(customUrl)
        if (!urlValid) {
            return JSONObject()
                .put("ok", false)
                .put("errorCode", "INVALID_URL")
                .put("message", resolvedUrlOrError)
                .toString()
        }

        val requiredBytes = EXPECTED_SIZE_BYTES + MIN_FREE_SPACE_BUFFER_BYTES
        val freeBytes = getAvailableStorageBytes()
        if (freeBytes < requiredBytes) {
            val needGb = String.format(Locale.US, "%.2f", requiredBytes / (1024.0 * 1024.0 * 1024.0))
            val haveGb = String.format(Locale.US, "%.2f", freeBytes / (1024.0 * 1024.0 * 1024.0))
            return JSONObject()
                .put("ok", false)
                .put("errorCode", "INSUFFICIENT_STORAGE")
                .put("message", "Need at least $needGb GB free (including safety buffer), found $haveGb GB.")
                .toString()
        }

        var shouldUnload = false
        synchronized(stateLock) {
            if (downloadJob?.isActive == true) {
                return JSONObject()
                    .put("ok", false)
                    .put("errorCode", "DOWNLOAD_IN_PROGRESS")
                    .put("message", "A model download or import is already in progress.")
                    .toString()
            }
            shouldUnload = engine != null
            lastError = null
            runtimeState = "downloading"
        }
        if (shouldUnload) {
            cancelInferenceInternal(activeRequestId)
            synchronized(engineLock) {
                unloadModelInternal()
            }
        }
        emitState()

        val targetUrl = resolvedUrlOrError
        val isOfficialUrl = targetUrl == DEFAULT_DOWNLOAD_URL
        downloadJob = scope.launch {
            val partFile = getPartFile(MODEL_ID)
            val finalFile = getModelFile(MODEL_ID)
            var conn: HttpURLConnection? = null
            try {
                emitDownloadProgress("connecting", 0L, EXPECTED_SIZE_BYTES, "Connecting securely to model host...")
                conn = openHttpsWithValidatedRedirects(targetUrl)
                val code = conn.responseCode
                if (code !in 200..299) {
                    throw IllegalStateException("Server responded with HTTP $code.")
                }

                val contentLength = conn.contentLengthLong.takeIf { it > 0L } ?: EXPECTED_SIZE_BYTES
                if (getAvailableStorageBytes() < contentLength + MIN_FREE_SPACE_BUFFER_BYTES) {
                    throw IllegalStateException("Not enough free storage for ${contentLength / (1024 * 1024)} MB model + safety buffer.")
                }

                if (partFile.exists()) partFile.delete()
                val digest = MessageDigest.getInstance("SHA-256")
                var totalRead = 0L
                var lastEmitMs = 0L

                BufferedInputStream(conn.inputStream, STREAM_BUFFER_SIZE).use { input ->
                    FileOutputStream(partFile).use { output ->
                        val buffer = ByteArray(STREAM_BUFFER_SIZE)
                        while (coroutineContext.isActive && !shuttingDown.get()) {
                            val read = input.read(buffer)
                            if (read == -1) break
                            output.write(buffer, 0, read)
                            digest.update(buffer, 0, read)
                            totalRead += read
                            val now = System.currentTimeMillis()
                            if (now - lastEmitMs >= PROGRESS_EMIT_INTERVAL_MS) {
                                lastEmitMs = now
                                emitDownloadProgress(
                                    "downloading",
                                    totalRead,
                                    contentLength,
                                    "Downloading Gemma 4 E2B..."
                                )
                            }
                        }
                        output.flush()
                    }
                }

                if (!coroutineContext.isActive || shuttingDown.get()) {
                    throw CancellationException("Download cancelled by user.")
                }

                emitDownloadProgress("verifying", totalRead, totalRead, "Verifying SHA-256 checksum...")
                val actualSha = digest.digest().joinToString("") { "%02x".format(it) }

                val checksumVerified: Boolean
                val checksumStatus: String
                if (isOfficialUrl) {
                    if (!actualSha.equals(EXPECTED_SHA256, ignoreCase = true)) {
                        partFile.delete()
                        throw IllegalStateException("SHA-256 checksum verification failed. Expected $EXPECTED_SHA256, got $actualSha.")
                    }
                    checksumVerified = true
                    checksumStatus = "verified_official"
                } else {
                    checksumVerified = actualSha.equals(EXPECTED_SHA256, ignoreCase = true)
                    checksumStatus = if (checksumVerified) "verified_official" else "custom_unverified"
                }

                if (finalFile.exists()) finalFile.delete()
                if (!partFile.renameTo(finalFile)) {
                    throw IllegalStateException("Failed to finalize model file in app storage.")
                }

                writeMetadata(
                    modelId = MODEL_ID,
                    source = if (isOfficialUrl) "https_official" else "https_custom",
                    sizeBytes = finalFile.length(),
                    sha256 = actualSha,
                    checksumVerified = checksumVerified,
                    checksumStatus = checksumStatus,
                    fileName = finalFile.name
                )

                synchronized(stateLock) {
                    lastError = null
                    runtimeState = "ready"
                }
                emitDownloadProgress("completed", finalFile.length(), finalFile.length(), "Model downloaded and verified.")
                emitState()
            } catch (ce: CancellationException) {
                if (partFile.exists()) partFile.delete()
                synchronized(stateLock) {
                    lastError = null
                    refreshInstalledStateLocked()
                }
                emitDownloadProgress("cancelled", 0L, EXPECTED_SIZE_BYTES, "Download cancelled.")
                emitState()
            } catch (e: Exception) {
                if (partFile.exists()) partFile.delete()
                val msg = e.message ?: "Model download failed."
                synchronized(stateLock) {
                    lastError = msg
                    refreshInstalledStateLocked()
                }
                emitDownloadProgress("error", 0L, EXPECTED_SIZE_BYTES, msg, msg)
                emitState()
            } finally {
                try {
                    conn?.disconnect()
                } catch (_: Exception) {
                }
            }
        }

        return JSONObject()
            .put("ok", true)
            .put("message", "Started HTTPS download for $MODEL_ID.")
            .toString()
    }

    private fun openHttpsWithValidatedRedirects(initialUrl: String): HttpURLConnection {
        var currentUrl = initialUrl
        for (hop in 0..MAX_REDIRECTS) {
            val (ok, errOrUrl) = validateHttpsDownloadUrl(currentUrl)
            if (!ok) {
                throw SecurityException("Blocked unsafe redirect target: $errOrUrl")
            }
            val conn = (URL(errOrUrl).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 20_000
                readTimeout = 30_000
                requestMethod = "GET"
                setRequestProperty("User-Agent", "NEXUS-Android-LiteRT-LM/1.0")
            }
            val code = conn.responseCode
            if (code in listOf(301, 302, 303, 307, 308)) {
                val location = conn.getHeaderField("Location")?.trim().orEmpty()
                conn.disconnect()
                if (location.isEmpty()) {
                    throw IllegalStateException("Redirect missing Location header.")
                }
                currentUrl = URI(errOrUrl).resolve(location).toString()
                continue
            }
            return conn
        }
        throw IllegalStateException("Too many redirects while downloading model.")
    }

    fun cancelDownload(): String {
        val job = downloadJob
        return if (job != null && job.isActive) {
            job.cancel()
            JSONObject().put("ok", true).put("message", "Cancellation requested.").toString()
        } else {
            JSONObject().put("ok", false).put("message", "No active download or import.").toString()
        }
    }

    fun handlePickedModelUri(uri: Uri) {
        if (!uri.scheme.equals("content", ignoreCase = true)) {
            val msg = "Only content:// URIs from Android's document picker are permitted."
            synchronized(stateLock) { lastError = msg }
            emitDownloadProgress("error", 0L, EXPECTED_SIZE_BYTES, msg, msg)
            emitState()
            return
        }

        var shouldUnload = false
        synchronized(stateLock) {
            if (downloadJob?.isActive == true) {
                val msg = "A model download or import is already in progress."
                emitDownloadProgress("error", 0L, EXPECTED_SIZE_BYTES, msg, msg)
                return
            }
            shouldUnload = engine != null
            lastError = null
            runtimeState = "importing"
        }
        if (shouldUnload) {
            cancelInferenceInternal(activeRequestId)
            synchronized(engineLock) {
                unloadModelInternal()
            }
        }
        emitState()

        downloadJob = scope.launch {
            val partFile = getPartFile(MODEL_ID)
            val finalFile = getModelFile(MODEL_ID)
            try {
                val cr = context.contentResolver
                var displayName = MODEL_FILE_NAME
                var reportedSize = -1L
                try {
                    cr.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
                        if (cursor.moveToFirst()) {
                            val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                            if (nameIdx >= 0) displayName = cursor.getString(nameIdx) ?: displayName
                            val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                            if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) reportedSize = cursor.getLong(sizeIdx)
                        }
                    }
                } catch (_: Exception) {
                }

                if (!displayName.lowercase(Locale.US).endsWith(".litertlm")) {
                    throw IllegalArgumentException("Selected file \"$displayName\" must use the .litertlm format.")
                }

                val expectedBytes = if (reportedSize > 0L) reportedSize else EXPECTED_SIZE_BYTES
                if (getAvailableStorageBytes() < expectedBytes + MIN_FREE_SPACE_BUFFER_BYTES) {
                    throw IllegalStateException("Insufficient free storage to import \"$displayName\".")
                }

                if (partFile.exists()) partFile.delete()
                val digest = MessageDigest.getInstance("SHA-256")
                var totalRead = 0L
                var lastEmitMs = 0L

                val stream = cr.openInputStream(uri)
                    ?: throw IllegalStateException("Could not open selected model file.")
                stream.use { input ->
                    BufferedInputStream(input, STREAM_BUFFER_SIZE).use { buffered ->
                        FileOutputStream(partFile).use { output ->
                            val buffer = ByteArray(STREAM_BUFFER_SIZE)
                            while (coroutineContext.isActive && !shuttingDown.get()) {
                                val read = buffered.read(buffer)
                                if (read == -1) break
                                output.write(buffer, 0, read)
                                digest.update(buffer, 0, read)
                                totalRead += read
                                val now = System.currentTimeMillis()
                                if (now - lastEmitMs >= PROGRESS_EMIT_INTERVAL_MS) {
                                    lastEmitMs = now
                                    emitDownloadProgress(
                                        "importing",
                                        totalRead,
                                        expectedBytes,
                                        "Importing $displayName..."
                                    )
                                }
                            }
                            output.flush()
                        }
                    }
                }

                if (!coroutineContext.isActive || shuttingDown.get()) {
                    throw CancellationException("Import cancelled by user.")
                }
                if (totalRead < MIN_IMPORTED_FILE_BYTES) {
                    throw IllegalStateException("Imported file is too small to be a valid .litertlm model.")
                }

                emitDownloadProgress("verifying", totalRead, totalRead, "Computing SHA-256 checksum...")
                val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
                val matchesOfficial = actualSha.equals(EXPECTED_SHA256, ignoreCase = true)

                if (finalFile.exists()) finalFile.delete()
                if (!partFile.renameTo(finalFile)) {
                    throw IllegalStateException("Failed to move imported model into app storage.")
                }

                writeMetadata(
                    modelId = MODEL_ID,
                    source = "file_picker_import",
                    sizeBytes = finalFile.length(),
                    sha256 = actualSha,
                    checksumVerified = matchesOfficial,
                    checksumStatus = if (matchesOfficial) "verified_official" else "custom_unverified",
                    fileName = displayName
                )

                synchronized(stateLock) {
                    lastError = null
                    runtimeState = "ready"
                }
                emitDownloadProgress(
                    "completed",
                    finalFile.length(),
                    finalFile.length(),
                    if (matchesOfficial) "Imported and verified official Gemma 4 E2B checksum."
                    else "Imported .litertlm file (SHA-256 differs from official Gemma 4 E2B release)."
                )
                emitState()
            } catch (ce: CancellationException) {
                if (partFile.exists()) partFile.delete()
                synchronized(stateLock) {
                    lastError = null
                    refreshInstalledStateLocked()
                }
                emitDownloadProgress("cancelled", 0L, EXPECTED_SIZE_BYTES, "Import cancelled.")
                emitState()
            } catch (e: Exception) {
                if (partFile.exists()) partFile.delete()
                val msg = e.message ?: "Model import failed."
                synchronized(stateLock) {
                    lastError = msg
                    refreshInstalledStateLocked()
                }
                emitDownloadProgress("error", 0L, EXPECTED_SIZE_BYTES, msg, msg)
                emitState()
            }
        }
    }

    fun deleteModel(modelId: String): String {
        val cleanId = modelId.trim().ifEmpty { MODEL_ID }
        if (cleanId != MODEL_ID) {
            return JSONObject().put("ok", false).put("message", "Unknown modelId: $cleanId").toString()
        }
        loadJob?.cancel()
        downloadJob?.cancel()
        cancelInferenceInternal(activeRequestId)
        synchronized(engineLock) {
            unloadModelInternal()
        }
        val file = getModelFile(MODEL_ID)
        val part = getPartFile(MODEL_ID)
        if (part.exists()) part.delete()
        val deleted = if (file.exists()) file.delete() else true
        clearMetadata()
        synchronized(stateLock) {
            lastError = null
            runtimeState = "not_installed"
            gpuFallbackUsed = false
            gpuFallbackReason = null
        }
        emitState()
        return JSONObject()
            .put("ok", deleted)
            .put("message", if (deleted) "Deleted local model weights from device storage." else "Could not remove model file.")
            .toString()
    }

    fun loadModel(modelId: String, preferGpu: Boolean): String {
        val cleanId = modelId.trim().ifEmpty { MODEL_ID }
        if (cleanId != MODEL_ID) {
            return JSONObject().put("ok", false).put("errorCode", "UNSUPPORTED_MODEL").put("message", "Only $MODEL_ID is supported.").toString()
        }
        if (!isAbiSupported()) {
            return JSONObject().put("ok", false).put("errorCode", "UNSUPPORTED_ABI").put("message", "Local Gemma requires arm64-v8a Android hardware.").toString()
        }
        val file = getModelFile(MODEL_ID)
        if (!file.exists() || file.length() < MIN_IMPORTED_FILE_BYTES) {
            return JSONObject().put("ok", false).put("errorCode", "NOT_INSTALLED").put("message", "Model file is not installed yet.").toString()
        }

        val (_, availRamMb) = getRamInfo()
        if (availRamMb in 1L..1600L) {
            return JSONObject()
                .put("ok", false)
                .put("errorCode", "INSUFFICIENT_RAM")
                .put("message", "Available RAM ($availRamMb MB) is too low to load Gemma 4 E2B safely. Close background apps and retry.")
                .toString()
        }

        synchronized(stateLock) {
            if (runtimeState == "loading") {
                return JSONObject().put("ok", false).put("errorCode", "ALREADY_LOADING").put("message", "Model is already loading.").toString()
            }
            if (engine != null && loadedModelId == MODEL_ID) {
                return JSONObject().put("ok", true).put("message", "Model is already loaded.").put("backend", activeBackendName).toString()
            }
            lastError = null
            runtimeState = "loading"
            gpuFallbackUsed = false
            gpuFallbackReason = null
        }
        emitState()

        loadJob?.cancel()
        loadJob = scope.launch {
            synchronized(engineLock) {
                try {
                    unloadModelInternal()
                    Engine.setNativeMinLogSeverity(LogSeverity.ERROR)
                    val cachePath = File(context.cacheDir, "litertlm_cache").apply { mkdirs() }.absolutePath

                    var initializedEngine: Engine? = null
                    var resolvedBackend = "cpu"
                    var usedFallback = false
                    var fallbackMsg: String? = null

                    if (preferGpu) {
                        try {
                            val gpuConfig = EngineConfig(
                                modelPath = file.absolutePath,
                                backend = Backend.GPU(),
                                maxNumTokens = MAX_CONTEXT_TOKENS,
                                cacheDir = cachePath
                            )
                            val candidate = Engine(gpuConfig)
                            candidate.initialize()
                            initializedEngine = candidate
                            resolvedBackend = "gpu"
                        } catch (gpuErr: Throwable) {
                            usedFallback = true
                            fallbackMsg = "GPU backend unavailable (${gpuErr.message ?: gpuErr::class.java.simpleName}); fell back to CPU."
                        }
                    }

                    if (initializedEngine == null) {
                        val cpuConfig = EngineConfig(
                            modelPath = file.absolutePath,
                            backend = Backend.CPU(threadCount = 4),
                            maxNumTokens = MAX_CONTEXT_TOKENS,
                            cacheDir = cachePath
                        )
                        val candidate = Engine(cpuConfig)
                        candidate.initialize()
                        initializedEngine = candidate
                        resolvedBackend = "cpu"
                    }

                    if (!coroutineContext.isActive || shuttingDown.get()) {
                        try { initializedEngine?.close() } catch (_: Throwable) {}
                        return@launch
                    }

                    engine = initializedEngine
                    loadedModelId = MODEL_ID
                    activeBackendName = resolvedBackend
                    gpuFallbackUsed = usedFallback
                    gpuFallbackReason = fallbackMsg
                    synchronized(stateLock) {
                        lastError = null
                        runtimeState = "loaded"
                    }
                    emitState()
                } catch (e: Throwable) {
                    if (e is CancellationException) {
                        unloadModelInternal()
                        return@launch
                    }
                    unloadModelInternal()
                    val msg = e.message ?: "Failed to initialize LiteRT-LM engine."
                    synchronized(stateLock) {
                        lastError = msg
                        refreshInstalledStateLocked()
                    }
                    emitState()
                }
            }
        }

        return JSONObject()
            .put("ok", true)
            .put("message", if (preferGpu) "Loading Gemma 4 E2B (GPU with CPU fallback)..." else "Loading Gemma 4 E2B on CPU...")
            .toString()
    }

    fun unloadModel(): String {
        loadJob?.cancel()
        cancelInferenceInternal(activeRequestId)
        synchronized(engineLock) {
            unloadModelInternal()
        }
        synchronized(stateLock) {
            lastError = null
            refreshInstalledStateLocked()
        }
        emitState()
        return JSONObject().put("ok", true).put("message", "Local Gemma model unloaded from memory.").toString()
    }

    private fun unloadModelInternal() {
        val conv = activeConversation
        activeConversation = null
        activeRequestId = ""
        if (conv != null) {
            try {
                if (conv.isAlive) {
                    conv.close()
                }
            } catch (_: Exception) {
            }
        }
        val eng = engine
        engine = null
        loadedModelId = null
        activeBackendName = "none"
        if (eng != null) {
            try {
                eng.close()
            } catch (_: Exception) {
            }
        }
    }

    fun startInference(requestJson: String): String {
        val req = try {
            JSONObject(requestJson)
        } catch (_: Exception) {
            return JSONObject()
                .put("ok", false)
                .put("errorCode", "INVALID_REQUEST")
                .put("message", "Malformed local inference request JSON.")
                .toString()
        }

        val requestId = req.optString("requestId", "").trim()
            .ifEmpty { "lgemma-${System.currentTimeMillis()}" }
        val prompt = req.optString("message", "").trim()
        val systemInstruction = req.optString("systemInstruction", "").trim()
        val temperature = req.optDouble("temperature", 0.7).coerceIn(0.0, 2.0)
        val historyArr = req.optJSONArray("history")

        if (prompt.isEmpty()) {
            return JSONObject()
                .put("ok", false)
                .put("errorCode", "INVALID_REQUEST")
                .put("message", "Prompt message is required.")
                .toString()
        }

        val currentEngine = engine
        if (currentEngine == null || loadedModelId == null) {
            return JSONObject()
                .put("ok", false)
                .put("errorCode", "MODEL_NOT_LOADED")
                .put("message", "Gemma 4 E2B is not loaded. Load the model in Settings first.")
                .toString()
        }

        synchronized(stateLock) {
            if (activeRequestId.isNotEmpty()) {
                return JSONObject()
                    .put("ok", false)
                    .put("errorCode", "BUSY")
                    .put("message", "Another local inference request is currently running.")
                    .toString()
            }
            activeRequestId = requestId
            runtimeState = "generating"
        }
        emitState()

        val formattedPrompt = buildCompactPrompt(prompt, historyArr)

        inferenceJob = scope.launch {
            var conversation: Conversation? = null
            val finished = AtomicBoolean(false)
            try {
                val convConfig = ConversationConfig(
                    systemInstruction = systemInstruction.takeIf { it.isNotEmpty() }?.let { Contents.of(it) },
                    samplerConfig = SamplerConfig(
                        topK = 40,
                        topP = 0.95,
                        temperature = temperature
                    )
                )
                conversation = currentEngine.createConversation(convConfig)
                activeConversation = conversation

                emitStreamEvent(requestId, "meta", modelId = loadedModelId ?: MODEL_ID)

                conversation.sendMessageStream(
                    formattedPrompt,
                    object : MessageCallback {
                        override fun onMessage(message: Message) {
                            if (finished.get() || activeRequestId != requestId) return
                            val chunk = message.toString()
                            if (chunk.isNotEmpty()) {
                                emitStreamEvent(requestId, "delta", text = chunk, modelId = loadedModelId ?: MODEL_ID)
                            }
                        }

                        override fun onDone() {
                            if (finished.compareAndSet(false, true)) {
                                closeConversationQuietly(conversation)
                                finishInference(requestId, null)
                                emitStreamEvent(requestId, "done", modelId = loadedModelId ?: MODEL_ID)
                            }
                        }

                        override fun onError(throwable: Throwable) {
                            if (finished.compareAndSet(false, true)) {
                                closeConversationQuietly(conversation)
                                val errMsg = throwable.message ?: "Local inference error."
                                finishInference(requestId, errMsg)
                                emitStreamEvent(
                                    requestId,
                                    "error",
                                    errorCode = "UPSTREAM_ERROR",
                                    errorMessage = errMsg,
                                    modelId = loadedModelId ?: MODEL_ID
                                )
                            }
                        }
                    }
                )
            } catch (e: Throwable) {
                if (finished.compareAndSet(false, true)) {
                    closeConversationQuietly(conversation)
                    val isCancel = e is CancellationException
                    val errMsg = if (isCancel) "Local inference cancelled." else (e.message ?: "Local inference failed.")
                    finishInference(requestId, if (isCancel) null else errMsg)
                    emitStreamEvent(
                        requestId,
                        "error",
                        errorCode = if (isCancel) "CANCELLED" else "UPSTREAM_ERROR",
                        errorMessage = errMsg,
                        modelId = loadedModelId ?: MODEL_ID
                    )
                }
            }
        }

        return JSONObject()
            .put("ok", true)
            .put("requestId", requestId)
            .put("modelId", loadedModelId ?: MODEL_ID)
            .put("backend", activeBackendName)
            .toString()
    }

    private fun buildCompactPrompt(userMessage: String, historyArr: JSONArray?): String {
        if (historyArr == null || historyArr.length() == 0) {
            return userMessage
        }
        val sb = StringBuilder()
        val start = maxOf(0, historyArr.length() - 6)
        sb.append("Recent conversation context:\n")
        for (i in start until historyArr.length()) {
            val turn = historyArr.optJSONObject(i) ?: continue
            val role = if (turn.optString("role") == "assistant") "Assistant" else "User"
            val text = turn.optString("text", "").trim().take(600)
            if (text.isNotEmpty()) {
                sb.append(role).append(": ").append(text).append("\n")
            }
        }
        sb.append("\nUser: ").append(userMessage)
        return sb.toString()
    }

    private fun closeConversationQuietly(conv: Conversation?) {
        if (conv == null) return
        if (activeConversation === conv) {
            activeConversation = null
        }
        try {
            if (conv.isAlive) {
                conv.close()
            }
        } catch (_: Exception) {
        }
    }

    private fun finishInference(requestId: String, errorMsg: String?) {
        synchronized(stateLock) {
            if (activeRequestId == requestId) {
                activeRequestId = ""
            }
            if (errorMsg != null) {
                lastError = errorMsg
            }
            refreshInstalledStateLocked()
        }
        emitState()
    }

    fun cancelInference(requestId: String): String {
        val ok = cancelInferenceInternal(requestId)
        return JSONObject()
            .put("ok", ok)
            .put("cancelled", ok)
            .put("requestId", requestId)
            .toString()
    }

    private fun cancelInferenceInternal(requestId: String): Boolean {
        val targetId = requestId.trim()
        val active = activeRequestId
        if (active.isEmpty()) return false
        if (targetId.isNotEmpty() && targetId != active) return false

        val conv = activeConversation
        activeConversation = null
        activeRequestId = ""
        inferenceJob?.cancel()

        // LiteRT-LM explicitly prohibits reusing a cancelled Conversation:
        // cancelProcess() followed immediately by close().
        if (conv != null) {
            try {
                if (conv.isAlive) {
                    conv.cancelProcess()
                }
            } catch (_: Exception) {
            }
            try {
                if (conv.isAlive) {
                    conv.close()
                }
            } catch (_: Exception) {
            }
        }

        emitStreamEvent(
            active,
            "error",
            errorCode = "CANCELLED",
            errorMessage = "Local inference cancelled by user."
        )
        synchronized(stateLock) {
            refreshInstalledStateLocked()
        }
        emitState()
        return true
    }

    fun shutdown() {
        shuttingDown.set(true)
        loadJob?.cancel()
        downloadJob?.cancel()
        cancelInferenceInternal(activeRequestId)
        synchronized(engineLock) {
            unloadModelInternal()
        }
        scope.cancel()
    }
}
