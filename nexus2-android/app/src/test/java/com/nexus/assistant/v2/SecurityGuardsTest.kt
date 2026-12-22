package com.nexus.assistant.v2

import com.nexus.assistant.v2.core.model.ActionSource
import com.nexus.assistant.v2.core.model.UntrustedText
import com.nexus.assistant.v2.core.security.PrivacyBlocklist
import com.nexus.assistant.v2.core.security.SelfWindowGuard
import com.nexus.assistant.v2.tools.device.StoragePathValidator
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class SecurityGuardsTest {
    @Test
    fun blocksOwnAndSensitivePackages() {
        assertTrue(SelfWindowGuard.isOwnWindow("com.nexus.assistant.v2"))
        assertFalse(SelfWindowGuard.isOwnWindow("com.google.android.youtube"))
        assertTrue(PrivacyBlocklist.isBlockedPackage("com.google.android.apps.nbu.paisa.user"))
        assertTrue(PrivacyBlocklist.isBlockedPackage("com.x8bit.bitwarden"))
        assertTrue(PrivacyBlocklist.isBlockedPackage("com.example.mybank.app"))
        assertFalse(PrivacyBlocklist.isBlockedPackage("com.android.chrome"))
    }

    @Test
    fun storagePathValidatorPreventsTraversalAndPrefixCollision() {
        val base = File(System.getProperty("java.io.tmpdir"), "nexus_allowed").canonicalPath
        val sibling = File(System.getProperty("java.io.tmpdir"), "nexus_allowed_evil/secret.txt").path
        val traversal = "$base/../nexus_other/file.txt"
        val valid = "$base/notes.txt"

        assertTrue(StoragePathValidator.isWithinAllowedRoot(valid, listOf(base)))
        assertFalse(StoragePathValidator.isWithinAllowedRoot(sibling, listOf(base)))
        assertFalse(StoragePathValidator.isWithinAllowedRoot(traversal, listOf(base)))
    }

    @Test(expected = IllegalArgumentException::class)
    fun untrustedTextRejectsDirectUserSource() {
        UntrustedText("hello", ActionSource.USER_DIRECT)
    }
}
