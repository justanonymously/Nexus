package com.nexus.assistant.v2.ai.cloud

import com.nexus.assistant.v2.core.security.EmergencyStopBus
import com.nexus.assistant.v2.core.security.NotificationRedactor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

/**
 * Strictly opt-in cloud client (disabled by default in local-only mode).
 * - Uses a user-provided Gemini API key stored encrypted in Android Keystore.
 * - Zero hardcoded keys.
 * - Redacts OTP/PIN/passwords/tokens before leaving the device.
 */
class CloudGeminiClient {
    suspend fun generateText(
        apiKey: String,
        modelId: String,
        systemInstruction: String,
        prompt: String,
        timeoutMs: Int = 25_000,
    ): Result<String> = withContext(Dispatchers.IO) {
        if (EmergencyStopBus.isStopped.value) {
            return@withContext Result.failure(IllegalStateException("Emergency stop is active."))
        }
        val cleanKey = apiKey.trim()
        if (cleanKey.isEmpty()) {
            return@withContext Result.failure(IllegalStateException("No opt-in cloud API key configured."))
        }
        val cleanModel = modelId.trim().ifBlank { "gemini-2.5-flash" }
        if (!cleanModel.matches(Regex("^[a-zA-Z0-9._-]+$"))) {
            return@withContext Result.failure(IllegalArgumentException("Invalid model ID."))
        }

        // Egress privacy redaction: never send OTPs/passwords/tokens off device.
        val safePrompt = NotificationRedactor.redact(prompt).text
        val safeSystem = NotificationRedactor.redact(systemInstruction).text

        val endpoint = URL("https://generativelanguage.googleapis.com/v1beta/models/$cleanModel:generateContent")
        var conn: HttpURLConnection? = null
        try {
            conn = (endpoint.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 10_000
                readTimeout = timeoutMs
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                setRequestProperty("x-goog-api-key", cleanKey)
            }
            val body = JSONObject().apply {
                if (safeSystem.isNotBlank()) {
                    put("system_instruction", JSONObject().apply {
                        put("parts", JSONArray().put(JSONObject().put("text", safeSystem)))
                    })
                }
                put("contents", JSONArray().put(JSONObject().apply {
                    put("role", "user")
                    put("parts", JSONArray().put(JSONObject().put("text", safePrompt)))
                }))
                put("generationConfig", JSONObject().apply {
                    put("temperature", 0.3)
                    put("maxOutputTokens", 1024)
                })
            }
            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(body.toString()) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val raw = stream?.let { BufferedReader(InputStreamReader(it, Charsets.UTF_8)).use(BufferedReader::readText) }.orEmpty()
            if (code !in 200..299) {
                return@withContext Result.failure(IllegalStateException("Cloud API HTTP $code: ${raw.take(200)}"))
            }
            val json = JSONObject(raw)
            val text = json.optJSONArray("candidates")
                ?.optJSONObject(0)
                ?.optJSONObject("content")
                ?.optJSONArray("parts")
                ?.optJSONObject(0)
                ?.optString("text")
                .orEmpty()
                .trim()
            if (text.isEmpty()) Result.failure(IllegalStateException("Cloud returned empty text."))
            else Result.success(text)
        } catch (e: Exception) {
            Result.failure(e)
        } finally {
            runCatching { conn?.disconnect() }
        }
    }
}
