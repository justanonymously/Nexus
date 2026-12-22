package com.nexus.assistant.v2

import com.nexus.assistant.v2.ai.local.LocalGemmaConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LocalGemmaConfigTest {
    @Test
    fun downloadUrlIsCommitPinnedAndNotMain() {
        assertTrue(LocalGemmaConfig.DEFAULT_DOWNLOAD_URL.contains("/resolve/${LocalGemmaConfig.PINNED_COMMIT_SHA}/"))
        assertFalse(LocalGemmaConfig.DEFAULT_DOWNLOAD_URL.contains("/resolve/main/"))
        assertEquals(
            "3bbd6af6e175fec302cf1a0ebbbf13a0dd15a446215e20abec980042d9f27415",
            LocalGemmaConfig.EXPECTED_SHA256,
        )
    }

    @Test
    fun validatorAcceptsBlankAsDefaultAndRejectsHttpOrCredentials() {
        val blank = LocalGemmaConfig.validateHttpsDownloadUrl("")
        assertTrue(blank.first)
        assertEquals(LocalGemmaConfig.DEFAULT_DOWNLOAD_URL, blank.second)

        assertFalse(LocalGemmaConfig.validateHttpsDownloadUrl("http://example.com/model.litertlm").first)
        assertFalse(LocalGemmaConfig.validateHttpsDownloadUrl("https://user:pass@example.com/m.litertlm").first)
        assertTrue(LocalGemmaConfig.validateHttpsDownloadUrl("https://huggingface.co/test/m.litertlm").first)
    }
}
