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

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        filePathCallback?.onReceiveValue(uris)
        filePathCallback = null
    }

    private val runtimePermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { _ ->
        val pending = pendingWebPermissionRequest ?: return@registerForActivityResult
        pendingWebPermissionRequest = null
        grantWebPermissionsIfAllowed(pending)
    }

    private fun emitEventToWeb(eventType: String, jsonPayload: String) {
        if (!::webView.isInitialized) return
        val safeDetailJson = try {
            val parsedData = if (jsonPayload.trim().startsWith("{")) {
                JSONObject(jsonPayload)
            } else {
                JSONObject().put("raw", jsonPayload)
            }
            JSONObject()
                .put("type", eventType)
                .put("data", parsedData)
                .toString()
        } catch (_: Exception) {
            JSONObject()
                .put("type", eventType)
                .put("data", JSONObject())
                .toString()
        }

        val js = "window.dispatchEvent(new CustomEvent('nexus-native-event', { detail: $safeDetailJson }));"
        webView.post {
            try {
                webView.evaluateJavascript(js, null)
            } catch (_: Exception) {
                // Ignore evaluate failures during Activity teardown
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
            allowContentAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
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
            }
        )
        webView.addJavascriptInterface(nativeBridge, "NexusNative")

        webView.webViewClient = object : WebViewClient() {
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
                if (uri.host == "appassets.androidplatform.net") {
                    return false
                }
                return try {
                    val intent = if (uri.scheme == "intent") {
                        Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME)
                    } else {
                        Intent(Intent.ACTION_VIEW, uri)
                    }
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    startActivity(intent)
                    true
                } catch (_: Exception) {
                    false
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
    }

    override fun onResume() {
        super.onResume()
        if (::webView.isInitialized) {
            webView.onResume()
            webView.resumeTimers()
        }
        if (::rootContainer.isInitialized) {
            ViewCompat.requestApplyInsets(rootContainer)
        }
    }

    override fun onPause() {
        // Keep JS timers active while Accessibility Live Monitor or Screen Agent operates over other apps
        if (::webView.isInitialized && !NexusAccessibilityService.liveMonitorEnabled) {
            webView.onPause()
        }
        super.onPause()
    }

    override fun onDestroy() {
        nativeBridge.shutdown()
        webView.destroy()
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
