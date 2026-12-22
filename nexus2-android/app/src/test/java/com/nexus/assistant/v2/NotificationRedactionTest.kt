package com.nexus.assistant.v2

import com.nexus.assistant.v2.core.security.NotificationRedactor
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationRedactionTest {
    @Test
    fun redactsOtpPinPasswordAndBearerTokens() {
        val otp = NotificationRedactor.redact("Your OTP is 482910 for login")
        assertTrue(otp.wasRedacted)
        assertFalse(otp.text.contains("482910"))

        val pwd = NotificationRedactor.redact("password: SuperSecret123")
        assertTrue(pwd.wasRedacted)
        assertFalse(pwd.text.contains("SuperSecret123"))

        val bearer = NotificationRedactor.redact("Authorization Bearer abc.def.ghi")
        assertTrue(bearer.wasRedacted)
        assertFalse(bearer.text.contains("abc.def.ghi"))
    }

    @Test
    fun leavesNormalTextUntouched() {
        val normal = NotificationRedactor.redact("Meeting moved to 3 PM in conference room B.")
        assertFalse(normal.wasRedacted)
        assertTrue(normal.text.contains("Meeting moved"))
    }
}
