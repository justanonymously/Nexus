package com.nexus.assistant

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.net.URLConnection

class MainActivity : AppCompatActivity() {

    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private lateinit var nativeBridge: NexusNativeBridge
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingWebPermissionRequest: PermissionRequest? = null
    @Volatile
    private var isWebPageReady: Boolean = false
    @Volatile
    private var isWebViewPaused: Boolean = false
    @Volatile
    private var isActivityDestroyed: Boolean = false
    private val pendingLifecycleEvents = java.util.ArrayDeque<String>()
    private val pendingEventsLock = Any()

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        filePathCallback?.onReceiveValue(uris)
        filePathCallback = null
    }

    private val pickVisualMediaLauncher = registerForActivityResult(
        ActivityResultContracts.PickVisualMedia()
    ) { uri ->
        if (::nativeBridge.isInitialized) {
            if (uri != null) {
                nativeBridge.handleMediaPicked(uri, false)
            } else {
                nativeBridge.handleMediaPickCancelled()
            }
        }
    }

    private val openDocumentLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (::nativeBridge.isInitialized) {
            if (uri != null) {
                nativeBridge.handleMediaPicked(uri, true)
            } else {
                nativeBridge.handleMediaPickCancelled()
            }
        }
    }

    private val localModelPickerLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (::nativeBridge.isInitialized) {
            if (uri != null) {
                nativeBridge.handleLocalModelPicked(uri)
            } else {
                nativeBridge.handleLocalModelPickCancelled()
            }
        }
    }

    private val runtimePermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { _ ->
        if (::nativeBridge.isInitialized) {
            nativeBridge.checkAndEmitPermissionChanges()
        }
        val pending = pendingWebPermissionRequest ?: return@registerForActivityResult
        pendingWebPermissionRequest = null
        grantWebPermissionsIfAllowed(pending)
    }

    private fun emitEventToWeb(eventType: String, jsonPayload: String) {
        if (isActivityDestroyed || !::webView.isInitialized) return
        val parsedData = try {
            if (jsonPayload.trim().startsWith("{")) {
                JSONObject(jsonPayload)
            } else {
                JSONObject().put("raw", jsonPayload)
            }
        } catch (_: Exception) {
            JSONObject()
        }
        val resultRequestId = if (eventType == "command_result") {
            parsedData.optString("requestId", "")
        } else {
            ""
        }
        val safeDetailJson = JSONObject()
            .put("type", eventType)
            .put("data", parsedData)
            .toString()

        if (!isWebPageReady || isWebViewPaused) {
            // command_result payloads are already queued inside NexusNativeBridge.pendingCommandResults
            if (eventType != "command_result" && eventType != "voice_rms" && eventType != "screen_monitor_tick") {
                synchronized(pendingEventsLock) {
                    while (pendingLifecycleEvents.size >= 32) {
                        pendingLifecycleEvents.removeFirst()
                    }
                    pendingLifecycleEvents.addLast(safeDetailJson)
                }
            }
            return
        }

        dispatchDetailJsonToWebView(safeDetailJson, resultRequestId)
    }

    private fun dispatchDetailJsonToWebView(safeDetailJson: String, commandResultRequestId: String = "") {
        if (isActivityDestroyed || !::webView.isInitialized) return
        val js = """
            (function() {
              if (typeof window === 'undefined' || window.__nexusBridgeReady !== true) {
                return 'not_ready';
              }
              window.dispatchEvent(new CustomEvent('nexus-native-event', { detail: $safeDetailJson }));
              return 'delivered';
            })();
        """.trimIndent()
        webView.post {
            if (isActivityDestroyed || isWebViewPaused || !isWebPageReady) return@post
            try {
                webView.evaluateJavascript(js) { evalResult ->
                    if (evalResult == "\"delivered\"" && commandResultRequestId.isNotEmpty() && ::nativeBridge.isInitialized) {
                        nativeBridge.markCommandResultDelivered(commandResultRequestId)
                    }
                }
            } catch (_: Exception) {
                // Ignore evaluate failures during Activity teardown; pending queue preserves command_result
            }
        }
    }

    private fun flushPendingEventsToWeb() {
        if (isActivityDestroyed || !isWebPageReady || isWebViewPaused || !::webView.isInitialized) return
        val queuedEvents = mutableListOf<String>()
        synchronized(pendingEventsLock) {
            while (pendingLifecycleEvents.isNotEmpty()) {
                queuedEvents.add(pendingLifecycleEvents.removeFirst())
            }
        }
        for (detailJson in queuedEvents) {
            dispatchDetailJsonToWebView(detailJson)
        }
        if (::nativeBridge.isInitialized) {
            val pendingResults = nativeBridge.peekPendingCommandResults()
            for (resultJson in pendingResults) {
                try {
                    val data = JSONObject(resultJson)
                    val reqId = data.optString("requestId", "")
                    val detail = JSONObject()
                        .put("type", "command_result")
                        .put("data", data)
                        .toString()
                    dispatchDetailJsonToWebView(detail, reqId)
                } catch (_: Exception) {
                    // Ignore malformed queued entry
                }
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#060B16"))
            fitsSystemWindows = false
        }

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#060B16"))
        }

        rootContainer.addView(
            webView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )
        setContentView(rootContainer)

        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, windowInsets ->
            val insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime()
            )
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom)
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(rootContainer)

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/") { path ->
                serveBundledPublicAsset(path)
            }
            .build()

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            @Suppress("DEPRECATION")
            allowFileAccessFromFileURLs = false
            @Suppress("DEPRECATION")
            allowUniversalAccessFromFileURLs = false
            allowContentAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                safeBrowsingEnabled = true
            }
        }

        nativeBridge = NexusNativeBridge(
            context = this,
            permissionRequester = { permissions ->
                runOnUiThread {
                    runtimePermissionLauncher.launch(permissions)
                }
            },
            eventEmitter = { eventType, payload ->
                emitEventToWeb(eventType, payload)
            },
            mediaPickerRequester = { isDocument, mimeTypes ->
                runOnUiThread {
                    try {
                        if (isDocument) {
                            val types = if (mimeTypes.isNotEmpty()) mimeTypes else arrayOf("application/pdf", "image/*", "text/plain")
                            openDocumentLauncher.launch(types)
                        } else {
                            pickVisualMediaLauncher.launch(
                                androidx.activity.result.PickVisualMediaRequest(
                                    ActivityResultContracts.PickVisualMedia.ImageOnly
                                )
                            )
                        }
                    } catch (e: Exception) {
                        emitEventToWeb("vision_error", JSONObject().put("code", "LAUNCHER_FAILED").put("message", e.message ?: "Failed to open media picker.").toString())
                    }
                }
            },
            jsBridgeReadyFlusher = {
                runOnUiThread {
                    flushPendingEventsToWeb()
                }
            },
            localModelPickerRequester = {
                runOnUiThread {
                    try {
                        // Android SAF does not define a standard MIME type for .litertlm; allow octet-stream/all and enforce .litertlm check natively.
                        localModelPickerLauncher.launch(arrayOf("*/*"))
                    } catch (e: Exception) {
                        emitEventToWeb(
                            "local_llm_download_progress",
                            JSONObject()
                                .put("modelId", NexusLocalGemmaManager.MODEL_ID)
                                .put("phase", "error")
                                .put("downloadedBytes", 0)
                                .put("totalBytes", NexusLocalGemmaManager.EXPECTED_SIZE_BYTES)
                                .put("percent", 0)
                                .put("message", e.message ?: "Failed to open Android file picker.")
                                .put("error", e.message ?: "Failed to open Android file picker.")
                                .put("timestamp", System.currentTimeMillis())
                                .toString()
                        )
                    }
                }
            }
        )
        webView.addJavascriptInterface(nativeBridge, "NexusNative")

        webView.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                isWebPageReady = false
                super.onPageStarted(view, url, favicon)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                isWebPageReady = true
                flushPendingEventsToWeb()
            }

            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                val url = request.url
                if (url.host == "appassets.androidplatform.net") {
                    val intercepted = assetLoader.shouldInterceptRequest(url)
                    if (intercepted != null) return intercepted
                    if (request.isForMainFrame) {
                        return serveBundledPublicAsset("index.html")
                    }
                }
                return super.shouldInterceptRequest(view, request)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val uri = request.url
                val scheme = uri.scheme?.lowercase().orEmpty()
                if (scheme == "https" && uri.host == "appassets.androidplatform.net") {
                    return false
                }
                val safeExternalSchemes = setOf(
                    "https",
                    "http",
                    "geo",
                    "google.navigation",
                    "tel",
                    "smsto",
                    "sms",
                    "mailto",
                    "spotify",
                    "roblox",
                    "nexus"
                )
                return try {
                    if (scheme == "intent") {
                        val parsed = Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME)
                        // Strip explicit component/selector and reject self-package targeting to block internal activity hijacking.
                        if (parsed.`package` == packageName) {
                            return true
                        }
                        parsed.component = null
                        parsed.selector = null
                        parsed.action = Intent.ACTION_VIEW
                        val targetScheme = parsed.data?.scheme?.lowercase().orEmpty()
                        if (targetScheme !in safeExternalSchemes || targetScheme == "intent") {
                            val fallbackUrl = parsed.getStringExtra("browser_fallback_url")?.trim().orEmpty()
                            val fallbackUri = if (fallbackUrl.isNotEmpty()) Uri.parse(fallbackUrl) else null
                            val fallbackScheme = fallbackUri?.scheme?.lowercase().orEmpty()
                            if (fallbackUri != null && (fallbackScheme == "https" || fallbackScheme == "http")) {
                                val fallbackIntent = Intent(Intent.ACTION_VIEW, fallbackUri).apply {
                                    addCategory(Intent.CATEGORY_BROWSABLE)
                                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                }
                                startActivity(fallbackIntent)
                            }
                            return true
                        }
                        parsed.addCategory(Intent.CATEGORY_BROWSABLE)
                        parsed.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        startActivity(parsed)
                        true
                    } else if (scheme in safeExternalSchemes) {
                        val intent = Intent(Intent.ACTION_VIEW, uri).apply {
                            if (scheme == "https" || scheme == "http") {
                                addCategory(Intent.CATEGORY_BROWSABLE)
                            }
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        startActivity(intent)
                        true
                    } else {
                        // Cancel unsafe schemes (file://, content://, javascript:, data:, etc.) instead of letting WebView load them.
                        true
                    }
                } catch (_: Exception) {
                    true
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    val needed = mutableListOf<String>()
                    if (request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE) &&
                        !hasPermission(Manifest.permission.RECORD_AUDIO)
                    ) {
                        needed.add(Manifest.permission.RECORD_AUDIO)
                    }
                    if (request.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE) &&
                        !hasPermission(Manifest.permission.CAMERA)
                    ) {
                        needed.add(Manifest.permission.CAMERA)
                    }

                    if (needed.isEmpty()) {
                        grantWebPermissionsIfAllowed(request)
                    } else {
                        pendingWebPermissionRequest?.deny()
                        pendingWebPermissionRequest = request
                        runtimePermissionLauncher.launch(needed.toTypedArray())
                    }
                }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback
                if (filePathCallback == null || fileChooserParams == null) {
                    return false
                }

                return try {
                    val intent = fileChooserParams.createIntent()
                    fileChooserLauncher.launch(intent)
                    true
                } catch (_: Exception) {
                    this@MainActivity.filePathCallback = null
                    false
                }
            }
        }

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                    }
                }
            }
        )

        requestInitialRuntimePermissions()
        webView.loadUrl("https://appassets.androidplatform.net/index.html")
        forwardDeepLinkIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        forwardDeepLinkIntent(intent)
    }

    private fun forwardDeepLinkIntent(intent: Intent?) {
        val uri = intent?.data ?: return
        if (uri.scheme != "nexus") return
        val payload = JSONObject().apply {
            put("url", uri.toString().take(512))
            put("host", uri.host.orEmpty())
            put("path", uri.path.orEmpty())
            put("timestamp", System.currentTimeMillis())
        }.toString()
        emitEventToWeb("deep_link_received", payload)
    }

    override fun onStart() {
        super.onStart()
        if (::nativeBridge.isInitialized) {
            nativeBridge.notifyAppLifecycle("foreground")
        }
    }

    override fun onResume() {
        super.onResume()
        isWebViewPaused = false
        if (::webView.isInitialized) {
            webView.onResume()
            webView.resumeTimers()
        }
        if (::rootContainer.isInitialized) {
            ViewCompat.requestApplyInsets(rootContainer)
        }
        if (::nativeBridge.isInitialized) {
            nativeBridge.notifyAppLifecycle("resumed")
            nativeBridge.checkAndEmitPermissionChanges()
        }
        flushPendingEventsToWeb()
    }

    override fun onPause() {
        isWebViewPaused = true
        if (::nativeBridge.isInitialized) {
            nativeBridge.notifyAppLifecycle("paused")
            nativeBridge.onActivityPaused()
        }
        // Keep JS timers active while Accessibility Live Monitor or Screen Agent operates over other apps
        if (::webView.isInitialized && !NexusAccessibilityService.liveMonitorEnabled) {
            webView.onPause()
        }
        super.onPause()
    }

    override fun onStop() {
        if (::nativeBridge.isInitialized) {
            nativeBridge.notifyAppLifecycle("background")
        }
        super.onStop()
    }

    override fun onDestroy() {
        isActivityDestroyed = true
        isWebViewPaused = true
        isWebPageReady = false
        synchronized(pendingEventsLock) {
            pendingLifecycleEvents.clear()
        }
        if (::nativeBridge.isInitialized) {
            nativeBridge.shutdown()
        }
        if (::webView.isInitialized) {
            webView.destroy()
        }
        super.onDestroy()
    }

    private fun serveBundledPublicAsset(rawPath: String): WebResourceResponse? {
        val cleanPath = rawPath.trimStart('/').ifEmpty { "index.html" }
        val assetPath = "public/$cleanPath"
        return try {
            val stream = assets.open(assetPath)
            val mimeType = when {
                cleanPath.endsWith(".html", ignoreCase = true) -> "text/html"
                cleanPath.endsWith(".js", ignoreCase = true) ||
                    cleanPath.endsWith(".mjs", ignoreCase = true) -> "application/javascript"
                cleanPath.endsWith(".css", ignoreCase = true) -> "text/css"
                cleanPath.endsWith(".json", ignoreCase = true) ||
                    cleanPath.endsWith(".webmanifest", ignoreCase = true) -> "application/json"
                cleanPath.endsWith(".svg", ignoreCase = true) -> "image/svg+xml"
                cleanPath.endsWith(".png", ignoreCase = true) -> "image/png"
                cleanPath.endsWith(".jpg", ignoreCase = true) ||
                    cleanPath.endsWith(".jpeg", ignoreCase = true) -> "image/jpeg"
                cleanPath.endsWith(".webp", ignoreCase = true) -> "image/webp"
                cleanPath.endsWith(".woff2", ignoreCase = true) -> "font/woff2"
                cleanPath.endsWith(".woff", ignoreCase = true) -> "font/woff"
                else -> URLConnection.guessContentTypeFromName(cleanPath) ?: "application/octet-stream"
            }
            WebResourceResponse(mimeType, "UTF-8", stream)
        } catch (_: Exception) {
            null
        }
    }

    private fun requestInitialRuntimePermissions() {
        val missing = mutableListOf<String>()
        if (!hasPermission(Manifest.permission.RECORD_AUDIO)) {
            missing.add(Manifest.permission.RECORD_AUDIO)
        }
        if (!hasPermission(Manifest.permission.CAMERA)) {
            missing.add(Manifest.permission.CAMERA)
        }
        if (!hasPermission(Manifest.permission.CALL_PHONE)) {
            missing.add(Manifest.permission.CALL_PHONE)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            !hasPermission(Manifest.permission.POST_NOTIFICATIONS)
        ) {
            missing.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (missing.isNotEmpty()) {
            runtimePermissionLauncher.launch(missing.toTypedArray())
        }
    }

    private fun grantWebPermissionsIfAllowed(request: PermissionRequest) {
        val granted = mutableListOf<String>()
        for (res in request.resources) {
            when (res) {
                PermissionRequest.RESOURCE_AUDIO_CAPTURE -> {
                    if (hasPermission(Manifest.permission.RECORD_AUDIO)) granted.add(res)
                }
                PermissionRequest.RESOURCE_VIDEO_CAPTURE -> {
                    if (hasPermission(Manifest.permission.CAMERA)) granted.add(res)
                }
            }
        }
        if (granted.isNotEmpty()) {
            request.grant(granted.toTypedArray())
        } else {
            request.deny()
        }
    }

    private fun hasPermission(permission: String): Boolean {
        return ContextCompat.checkSelfPermission(this, permission) ==
            PackageManager.PERMISSION_GRANTED
    }
}
