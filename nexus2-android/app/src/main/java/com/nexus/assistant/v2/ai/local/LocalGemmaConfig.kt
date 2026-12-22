package com.nexus.assistant.v2.ai.local

import java.net.URI

/**
 * Pure Kotlin pinned model configuration & URL validator for Gemma 4 E2B (LiteRT-LM 0.21.0).
 * Unit-tested directly on JVM.
 */
object LocalGemmaConfig {
    const val MODEL_ID = "gemma-4-e2b-it"
    const val MODEL_FILE_NAME = "gemma-4-E2B-it.litertlm"
    const val RUNTIME_VERSION = "0.21.0"
    const val PINNED_COMMIT_SHA = "c6a1202a829ddd234650c1adaebfa7215c935c8b"
    const val EXPECTED_SIZE_BYTES = 2_588_147_712L
    const val EXPECTED_SHA256 = "3bbd6af6e175fec302cf1a0ebbbf13a0dd15a446215e20abec980042d9f27415"
    const val DEFAULT_DOWNLOAD_URL =
        "https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/resolve/$PINNED_COMMIT_SHA/$MODEL_FILE_NAME"

    fun validateHttpsDownloadUrl(rawUrl: String): Pair<Boolean, String> {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty()) return true to DEFAULT_DOWNLOAD_URL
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
}
