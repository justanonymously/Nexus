package com.nexus.assistant.v2.ai.local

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
import com.nexus.assistant.v2.core.security.EmergencyStopBus
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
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
import kotlin.coroutines.resume

data class LocalGemmaState(
    val runtimeState: String = "not_installed", // not_installed | downloading | importing | ready | loading | loaded | generating | error
    val installed: Boolean = false,
    val loaded: Boolean = false,
    val checksumVerified: Boolean = false,
    val checksumStatus: String = "not_installed",
    val backend: String = "none",
    val gpuFallbackUsed: Boolean = false,
    val downloadPercent: Float = 0f,
    val statusMessage: String = "Not installed",
    val installedSizeMb: Long = 0L,
    val freeStorageMb: Long = 0L,
    val availableRamMb: Long = 0L,
    val abiSupported: Boolean = true,
    val lastError: String? = null,
)

/**
 * On-device Gemma 4 E2B manager backed by LiteRT-LM 0.21.0.
 * - Weights live outside the APK in noBackupFilesDir/nexus_models/.
 * - Strict SHA-256 verification on official commit-pinned URL.
 * - Cancelled conversations are closed immediately and never reused.
 * - Wired directly to EmergencyStopBus.
 */
class LocalGemmaManager(private val context: Context) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val stateLock = Any()
    private val engineLock = Any()
    private val shuttingDown = AtomicBoolean(false)

    private val modelsDir: File
        get() = File(context.noBackupFilesDir, MODELS_DIR_NAME).apply { mkdirs() }

    private val modelFile: File
        get() = File(modelsDir, LocalGemmaConfig.MODEL_FILE_NAME)

    private val partFile: File
        get() = File(modelsDir, "${LocalGemmaConfig.MODEL_FILE_NAME}.part")

    private val metadataFile: File
        get() = File(modelsDir, "${LocalGemmaConfig.MODEL_ID}.meta.json")

    @Volatile private var engine: Engine? = null
    @Volatile private var activeConversation: Conversation? = null
    @Volatile private var downloadJob: Job? = null
    @Volatile private var loadJob: Job? = null
    @Volatile private var activeBackend: String = "none"
    @Volatile private var gpuFallbackUsed: Boolean = false

    private val _state = MutableStateFlow(LocalGemmaState())
    val state: StateFlow<LocalGemmaState> = _state.asStateFlow()

    init {
        publishState("Initialized")
        EmergencyStopBus.registerListener {
            cancelActiveInference()
        }
    }

    fun isLoaded(): Boolean = engine != null

    private fun isAbiSupported(): Boolean =
        runCatching { Build.SUPPORTED_ABIS.any { it.equals("arm64-v8a", ignoreCase = true) } }.getOrDefault(false)

    private fun readAvailableRamMb(): Long = runCatching {
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return@runCatching 0L
        val info = ActivityManager.MemoryInfo()
        am.getMemoryInfo(info)
        info.availMem / (1024L * 1024L)
    }.getOrDefault(0L)

    private fun readFreeStorageBytes(): Long = runCatching {
        StatFs(modelsDir.absolutePath).availableBytes
    }.getOrDefault(0L)

    private fun readMeta(): JSONObject? = runCatching {
        if (!metadataFile.exists()) null else JSONObject(metadataFile.readText())
    }.getOrNull()

    private fun writeMeta(source: String, sizeBytes: Long, sha256: String, verified: Boolean, status: String) {
        runCatching {
            val obj = JSONObject().apply {
                put("modelId", LocalGemmaConfig.MODEL_ID)
                put("source", source)
                put("sizeBytes", sizeBytes)
                put("sha256", sha256)
                put("checksumVerified", verified)
                put("checksumStatus", status)
                put("installedAt", System.currentTimeMillis())
            }
            metadataFile.writeText(obj.toString())
        }
    }

    private fun publishState(
        message: String,
        overrideState: String? = null,
        downloadPercent: Float = _state.value.downloadPercent,
        lastError: String? = null,
    ) {
        val installed = modelFile.exists() && modelFile.length() > MIN_IMPORTED_BYTES
        val meta = readMeta()
        val rt = overrideState ?: when {
            engine != null -> "loaded"
            installed -> "ready"
            else -> "not_installed"
        }
        _state.value = LocalGemmaState(
            runtimeState = rt,
            installed = installed,
            loaded = engine != null,
            checksumVerified = meta?.optBoolean("checksumVerified", false) ?: false,
            checksumStatus = meta?.optString("checksumStatus", if (installed) "unknown" else "not_installed") ?: "not_installed",
            backend = activeBackend,
            gpuFallbackUsed = gpuFallbackUsed,
            downloadPercent = downloadPercent,
            statusMessage = message,
            installedSizeMb = if (installed) modelFile.length() / (1024L * 1024L) else 0L,
            freeStorageMb = readFreeStorageBytes() / (1024L * 1024L),
            availableRamMb = readAvailableRamMb(),
            abiSupported = isAbiSupported(),
            lastError = lastError,
        )
    }

    fun startOfficialDownload(customUrl: String = "") {
        if (!isAbiSupported()) {
            publishState("Local Gemma requires arm64-v8a hardware.", overrideState = "error", lastError = "UNSUPPORTED_ABI")
            return
        }
        val (valid, urlOrErr) = LocalGemmaConfig.validateHttpsDownloadUrl(customUrl)
        if (!valid) {
            publishState(urlOrErr, overrideState = "error", lastError = "INVALID_URL")
            return
        }
        val required = LocalGemmaConfig.EXPECTED_SIZE_BYTES + MIN_BUFFER_BYTES
        if (readFreeStorageBytes() < required) {
            publishState("Insufficient free storage (need ~3.1 GB free).", overrideState = "error", lastError = "INSUFFICIENT_STORAGE")
            return
        }
        if (downloadJob?.isActive == true) return

        val isOfficial = urlOrErr == LocalGemmaConfig.DEFAULT_DOWNLOAD_URL
        unload()
        publishState("Connecting to Hugging Face...", overrideState = "downloading", downloadPercent = 0f)

        downloadJob = scope.launch {
            var conn: HttpURLConnection? = null
            try {
                conn = openHttpsWithRedirects(urlOrErr)
                val code = conn.responseCode
                if (code !in 200..299) throw IllegalStateException("HTTP $code")
                val total = conn.contentLengthLong.takeIf { it > 0L } ?: LocalGemmaConfig.EXPECTED_SIZE_BYTES
                if (partFile.exists()) partFile.delete()
                val digest = MessageDigest.getInstance("SHA-256")
                var readTotal = 0L
                var lastEmit = 0L
                BufferedInputStream(conn.inputStream, BUFFER_SIZE).use { input ->
                    FileOutputStream(partFile).use { output ->
                        val buf = ByteArray(BUFFER_SIZE)
                        while (coroutineContext.isActive && !shuttingDown.get()) {
                            val n = input.read(buf)
                            if (n == -1) break
                            output.write(buf, 0, n)
                            digest.update(buf, 0, n)
                            readTotal += n
                            val now = System.currentTimeMillis()
                            if (now - lastEmit >= 250L) {
                                lastEmit = now
                                val pct = ((readTotal.toFloat() / total.toFloat()) * 100f).coerceIn(0f, 100f)
                                publishState(
                                    String.format(Locale.US, "Downloading %.1f%% (%d MB)", pct, readTotal / (1024L * 1024L)),
                                    overrideState = "downloading",
                                    downloadPercent = pct,
                                )
                            }
                        }
                        output.flush()
                    }
                }
                if (!coroutineContext.isActive) throw CancellationException("Cancelled")

                publishState("Verifying SHA-256 checksum...", overrideState = "downloading", downloadPercent = 100f)
                val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
                val matches = actualSha.equals(LocalGemmaConfig.EXPECTED_SHA256, ignoreCase = true)
                if (isOfficial && !matches) {
                    partFile.delete()
                    throw IllegalStateException("SHA-256 mismatch! File rejected for safety.")
                }
                if (modelFile.exists()) modelFile.delete()
                if (!partFile.renameTo(modelFile)) throw IllegalStateException("Could not finalize model file.")
                writeMeta(
                    source = if (isOfficial) "https_official" else "https_custom",
                    sizeBytes = modelFile.length(),
                    sha256 = actualSha,
                    verified = matches,
                    status = if (matches) "verified_official" else "custom_unverified",
                )
                publishState(if (matches) "Downloaded & SHA-256 verified." else "Downloaded custom model (unverified checksum).", overrideState = "ready", downloadPercent = 100f)
            } catch (ce: CancellationException) {
                partFile.delete()
                publishState("Download cancelled.", downloadPercent = 0f)
            } catch (e: Exception) {
                partFile.delete()
                publishState(e.message ?: "Download failed.", overrideState = "error", downloadPercent = 0f, lastError = e.message)
            } finally {
                runCatching { conn?.disconnect() }
            }
        }
    }

    fun importFromDocumentUri(uri: Uri) {
        if (!uri.scheme.equals("content", ignoreCase = true)) {
            publishState("Only content:// document picker URIs are allowed.", overrideState = "error")
            return
        }
        if (downloadJob?.isActive == true) return
        unload()
        publishState("Importing .litertlm file...", overrideState = "importing", downloadPercent = 0f)

        downloadJob = scope.launch {
            try {
                val cr = context.contentResolver
                var displayName = LocalGemmaConfig.MODEL_FILE_NAME
                var size = -1L
                cr.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                    if (c.moveToFirst()) {
                        val nIdx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        val sIdx = c.getColumnIndex(OpenableColumns.SIZE)
                        if (nIdx >= 0) displayName = c.getString(nIdx) ?: displayName
                        if (sIdx >= 0 && !c.isNull(sIdx)) size = c.getLong(sIdx)
                    }
                }
                if (!displayName.lowercase(Locale.US).endsWith(".litertlm")) {
                    throw IllegalArgumentException("File must end with .litertlm")
                }
                val stream = cr.openInputStream(uri) ?: throw IllegalStateException("Unable to open file.")
                val digest = MessageDigest.getInstance("SHA-256")
                var readTotal = 0L
                val expected = size.takeIf { it > 0L } ?: LocalGemmaConfig.EXPECTED_SIZE_BYTES
                if (partFile.exists()) partFile.delete()
                stream.use { input ->
                    BufferedInputStream(input, BUFFER_SIZE).use { bis ->
                        FileOutputStream(partFile).use { fos ->
                            val buf = ByteArray(BUFFER_SIZE)
                            while (coroutineContext.isActive && !shuttingDown.get()) {
                                val n = bis.read(buf)
                                if (n == -1) break
                                fos.write(buf, 0, n)
                                digest.update(buf, 0, n)
                                readTotal += n
                            }
                            fos.flush()
                        }
                    }
                }
                if (readTotal < MIN_IMPORTED_BYTES) throw IllegalStateException("Selected file is too small.")
                val sha = digest.digest().joinToString("") { "%02x".format(it) }
                val matches = sha.equals(LocalGemmaConfig.EXPECTED_SHA256, ignoreCase = true)
                if (modelFile.exists()) modelFile.delete()
                if (!partFile.renameTo(modelFile)) throw IllegalStateException("Could not move imported model.")
                writeMeta("file_picker_import", modelFile.length(), sha, matches, if (matches) "verified_official" else "custom_unverified")
                publishState(
                    if (matches) "Imported & verified official Gemma 4 E2B." else "Imported custom .litertlm ($displayName).",
                    overrideState = "ready",
                    downloadPercent = (readTotal * 100f / expected).coerceIn(0f, 100f),
                )
            } catch (e: Exception) {
                partFile.delete()
                publishState(e.message ?: "Import failed.", overrideState = "error", lastError = e.message)
            }
        }
    }

    fun cancelDownloadOrImport() {
        downloadJob?.cancel()
    }

    fun load(preferGpu: Boolean) {
        if (!modelFile.exists() || modelFile.length() < MIN_IMPORTED_BYTES) {
            publishState("Model file not installed yet.", overrideState = "not_installed")
            return
        }
        val availRam = readAvailableRamMb()
        if (availRam in 1L..1600L) {
            publishState("Low RAM (${availRam} MB). Close apps before loading.", overrideState = "error", lastError = "LOW_RAM")
            return
        }
        if (loadJob?.isActive == true) return
        publishState("Loading Gemma 4 E2B...", overrideState = "loading")

        loadJob = scope.launch {
            synchronized(engineLock) {
                try {
                    unloadLocked()
                    Engine.setNativeMinLogSeverity(LogSeverity.ERROR)
                    val cacheDir = File(context.cacheDir, "litertlm_cache").apply { mkdirs() }.absolutePath
                    var candidate: Engine? = null
                    var resolved = "cpu"
                    gpuFallbackUsed = false

                    if (preferGpu) {
                        try {
                            val gpu = Engine(
                                EngineConfig(
                                    modelPath = modelFile.absolutePath,
                                    backend = Backend.GPU(),
                                    maxNumTokens = MAX_TOKENS,
                                    cacheDir = cacheDir,
                                )
                            )
                            gpu.initialize()
                            candidate = gpu
                            resolved = "gpu"
                        } catch (_: Throwable) {
                            gpuFallbackUsed = true
                        }
                    }
                    if (candidate == null) {
                        val cpu = Engine(
                            EngineConfig(
                                modelPath = modelFile.absolutePath,
                                backend = Backend.CPU(threadCount = 4),
                                maxNumTokens = MAX_TOKENS,
                                cacheDir = cacheDir,
                            )
                        )
                        cpu.initialize()
                        candidate = cpu
                        resolved = "cpu"
                    }
                    if (!coroutineContext.isActive || shuttingDown.get()) {
                        runCatching { candidate.close() }
                        return@launch
                    }
                    engine = candidate
                    activeBackend = resolved
                    publishState("Loaded on ${resolved.uppercase()}" + if (gpuFallbackUsed) " (GPU fallback)" else "", overrideState = "loaded")
                } catch (e: Throwable) {
                    unloadLocked()
                    publishState(e.message ?: "Failed to load LiteRT-LM engine.", overrideState = "error", lastError = e.message)
                }
            }
        }
    }

    fun unload() {
        loadJob?.cancel()
        cancelActiveInference()
        synchronized(engineLock) { unloadLocked() }
        publishState("Unloaded from memory.")
    }

    fun deleteWeights() {
        downloadJob?.cancel()
        unload()
        partFile.delete()
        modelFile.delete()
        metadataFile.delete()
        publishState("Model weights deleted.", overrideState = "not_installed", downloadPercent = 0f)
    }

    suspend fun generateOnce(systemInstruction: String, prompt: String, timeoutMs: Long = 45_000L): Result<String> {
        val eng = engine ?: return Result.failure(IllegalStateException("Gemma 4 E2B is not loaded."))
        if (EmergencyStopBus.isStopped.value) return Result.failure(CancellationException("Emergency stop active."))
        publishState("Generating locally...", overrideState = "generating")
        val sb = StringBuilder()
        var conv: Conversation? = null
        val finished = AtomicBoolean(false)

        val result = withTimeoutOrNull(timeoutMs) {
            suspendCancellableCoroutine<Result<String>> { cont ->
                try {
                    conv = eng.createConversation(
                        ConversationConfig(
                            systemInstruction = systemInstruction.takeIf { it.isNotBlank() }?.let { Contents.of(it) },
                            samplerConfig = SamplerConfig(topK = 40, topP = 0.95, temperature = 0.4),
                        )
                    )
                    activeConversation = conv
                    cont.invokeOnCancellation { cancelActiveInference() }
                    conv?.sendMessageStream(
                        prompt,
                        object : MessageCallback {
                            override fun onMessage(message: Message) {
                                if (finished.get() || EmergencyStopBus.isStopped.value) return
                                sb.append(message.toString())
                            }

                            override fun onDone() {
                                if (finished.compareAndSet(false, true)) {
                                    closeConversation(conv)
                                    if (cont.isActive) cont.resume(Result.success(sb.toString().trim()))
                                }
                            }

                            override fun onError(throwable: Throwable) {
                                if (finished.compareAndSet(false, true)) {
                                    closeConversation(conv)
                                    if (cont.isActive) cont.resume(Result.failure(throwable))
                                }
                            }
                        }
                    )
                } catch (e: Throwable) {
                    if (finished.compareAndSet(false, true)) {
                        closeConversation(conv)
                        if (cont.isActive) cont.resume(Result.failure(e))
                    }
                }
            }
        }
        publishState("Loaded on ${activeBackend.uppercase()}")
        return result ?: run {
            cancelActiveInference()
            Result.failure(IllegalStateException("Local inference timed out."))
        }
    }

    fun cancelActiveInference() {
        val conv = activeConversation
        activeConversation = null
        if (conv != null) {
            runCatching { if (conv.isAlive) conv.cancelProcess() }
            runCatching { if (conv.isAlive) conv.close() }
        }
    }

    private fun closeConversation(conv: Conversation?) {
        if (conv == null) return
        if (activeConversation === conv) activeConversation = null
        runCatching { if (conv.isAlive) conv.close() }
    }

    private fun unloadLocked() {
        cancelActiveInference()
        val eng = engine
        engine = null
        activeBackend = "none"
        if (eng != null) runCatching { eng.close() }
    }

    private fun openHttpsWithRedirects(initialUrl: String): HttpURLConnection {
        var current = initialUrl
        for (hop in 0..5) {
            val (ok, errOrUrl) = LocalGemmaConfig.validateHttpsDownloadUrl(current)
            if (!ok) throw SecurityException("Blocked redirect: $errOrUrl")
            val conn = (URL(errOrUrl).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 20_000
                readTimeout = 30_000
                requestMethod = "GET"
                setRequestProperty("User-Agent", "NEXUS2-Android-LiteRT-LM/2.0")
            }
            val code = conn.responseCode
            if (code in listOf(301, 302, 303, 307, 308)) {
                val loc = conn.getHeaderField("Location")?.trim().orEmpty()
                conn.disconnect()
                if (loc.isEmpty()) throw IllegalStateException("Redirect missing Location header.")
                current = URI(errOrUrl).resolve(loc).toString()
                continue
            }
            return conn
        }
        throw IllegalStateException("Too many redirects.")
    }

    fun shutdown() {
        shuttingDown.set(true)
        downloadJob?.cancel()
        loadJob?.cancel()
        synchronized(engineLock) { unloadLocked() }
        scope.cancel()
    }

    companion object {
        private const val MODELS_DIR_NAME = "nexus_models"
        private const val MIN_BUFFER_BYTES = 512L * 1024L * 1024L
        private const val MIN_IMPORTED_BYTES = 1L * 1024L * 1024L
        private const val MAX_TOKENS = 4096
        private const val BUFFER_SIZE = 64 * 1024
    }
}
