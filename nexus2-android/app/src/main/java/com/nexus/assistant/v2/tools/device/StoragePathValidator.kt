package com.nexus.assistant.v2.tools.device

import java.io.File

/**
 * Pure Kotlin canonical path validator that prevents path traversal attacks
 * (e.g., `/sdcard/../data/...` or prefix collisions like `/sdcard2`).
 */
object StoragePathValidator {
    fun isWithinAllowedRoot(targetPath: String, allowedRoots: List<String>): Boolean {
        if (targetPath.isBlank() || targetPath.contains('\u0000')) return false
        val targetCanonical = runCatching { File(targetPath).canonicalPath }.getOrNull() ?: return false
        return allowedRoots.any { root ->
            val rootCanonical = runCatching { File(root).canonicalPath }.getOrNull() ?: return@any false
            targetCanonical == rootCanonical || targetCanonical.startsWith(rootCanonical + File.separator)
        }
    }
}
