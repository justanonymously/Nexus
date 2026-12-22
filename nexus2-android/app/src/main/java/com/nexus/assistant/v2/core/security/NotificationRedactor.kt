package com.nexus.assistant.v2.core.security

/**
 * Pure Kotlin redactor for sensitive OTP, PIN, password, CVV, and bearer token text.
 * Shared across NotificationListenerService, SMS reader, and opt-in cloud egress guard.
 */
object NotificationRedactor {
    private val SENSITIVE_PATTERN = Regex(
        "(?i)\\b(?:otp|one[-\\s]?time\\s+(?:password|code)|verification\\s+code|passcode|pin|password|bearer\\s+[a-z0-9._-]+|token|secret|cvv|api[_-]?key)\\b[^\\n]{0,40}|\\b\\d{6,8}\\b"
    )

    data class RedactionResult(
        val text: String,
        val wasRedacted: Boolean,
    )

    fun redact(input: String): RedactionResult {
        if (input.isBlank()) return RedactionResult("", false)
        var changed = false
        val cleaned = SENSITIVE_PATTERN.replace(input) {
            changed = true
            "[REDACTED_SENSITIVE]"
        }
        return RedactionResult(cleaned, changed)
    }
}
