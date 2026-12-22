package com.nexus.assistant.v2.core.security

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.security.KeyStore
import java.util.concurrent.CopyOnWriteArrayList
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Default blocklist for banking, UPI, payment, password manager, and authenticator apps.
 * No reading, screenshots, or actions are permitted inside these packages (Section 9).
 */
object PrivacyBlocklist {
    private val exactPackages = setOf(
        // Payments / UPI / Banking
        "com.google.android.apps.nbu.paisa.user",
        "com.phonepe.app",
        "net.one97.paytm",
        "in.org.npci.upiapp",
        "in.amazon.mshop.android.shopping",
        "com.mobikwik_new",
        "com.freecharge.android",
        "com.paypal.android.p2pmobile",
        "com.venmo",
        "com.squareup.cash",
        "com.revolut.revolut",
        "com.sbi.lotusintouch",
        "com.snapwork.hdfc",
        "com.csam.icici.bank.imobile",
        "com.axis.mobile",
        "com.msf.kbank.mobile",
        // Password managers
        "com.x8bit.bitwarden",
        "com.agilebits.onepassword",
        "com.lastpass.lpandroid",
        "com.dashlane",
        "keepass2android.keepass2android",
        "com.kunzisoft.keepass.free",
        "proton.android.pass",
        // Authenticators
        "com.google.android.apps.authenticator2",
        "com.azure.authenticator",
        "com.authy.authy",
        "com.yubico.yubioath",
        "com.beemdevelopment.aegis",
        "com.twofasapp",
    )

    private val keywordPatterns = listOf(
        "bank",
        "banking",
        "upi",
        "wallet",
        "pay",
        "authenticator",
        "totp",
        "otp",
        "bitwarden",
        "1password",
        "onepassword",
        "lastpass",
        "keepass",
        "dashlane",
        "passwordmanager",
        "passman",
        "netbank",
        "yono",
        "imobile",
    )

    fun isBlockedPackage(packageName: String?): Boolean {
        if (packageName.isNullOrBlank()) return false
        val normalized = packageName.trim().lowercase()
        if (exactPackages.contains(normalized)) return true
        return keywordPatterns.any { kw ->
            normalized.contains(".$kw") || normalized.contains("$kw.") || normalized.endsWith(kw)
        }
    }

    fun blockedPackageCount(): Int = exactPackages.size
}

/**
 * Prevents NEXUS 2 from performing accessibility actions on its own windows or confirmations.
 */
object SelfWindowGuard {
    const val OWN_PACKAGE_NAME = "com.nexus.assistant.v2"
    const val LEGACY_V1_PACKAGE_NAME = "com.nexus.assistant"

    fun isOwnWindow(packageName: String?): Boolean {
        if (packageName.isNullOrBlank()) return false
        return packageName.trim().equals(OWN_PACKAGE_NAME, ignoreCase = true)
    }

    fun isBlockedTargetForAutomation(packageName: String?): Boolean {
        return isOwnWindow(packageName) || PrivacyBlocklist.isBlockedPackage(packageName)
    }
}

/**
 * Global emergency stop coordinator triggered by overlay STOP, notification STOP,
 * in-app STOP button, or volume-key long press.
 * Cancels active model inference, queued steps, and gestures immediately.
 */
object EmergencyStopBus {
    private val _isStopped = MutableStateFlow(false)
    val isStopped: StateFlow<Boolean> = _isStopped.asStateFlow()

    private val _lastTriggerReason = MutableStateFlow<String?>(null)
    val lastTriggerReason: StateFlow<String?> = _lastTriggerReason.asStateFlow()

    private val _lastTriggeredAtMs = MutableStateFlow<Long?>(null)
    val lastTriggeredAtMs: StateFlow<Long?> = _lastTriggeredAtMs.asStateFlow()

    private val listeners = CopyOnWriteArrayList<(String) -> Unit>()

    fun registerListener(listener: (reason: String) -> Unit): () -> Unit {
        listeners.add(listener)
        return { listeners.remove(listener) }
    }

    fun triggerStop(reason: String) {
        val cleanReason = reason.trim().ifEmpty { "manual_stop" }
        _lastTriggerReason.value = cleanReason
        _lastTriggeredAtMs.value = System.currentTimeMillis()
        _isStopped.value = true
        for (listener in listeners) {
            try {
                listener(cleanReason)
            } catch (_: Throwable) {
                // One failing listener must never block other emergency cancellations.
            }
        }
    }

    fun reset() {
        _isStopped.value = false
    }
}

/**
 * Hardware-backed Android Keystore AES-256-GCM helper for encrypting sensitive local records.
 * Keys never leave the Android Keystore.
 */
class KeystoreCrypto(
    private val keyAlias: String = DEFAULT_KEY_ALIAS,
) {
    companion object {
        const val DEFAULT_KEY_ALIAS = "nexus2_master_aes_key"
        private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val IV_LENGTH_BYTES = 12
        private const val TAG_LENGTH_BITS = 128
    }

    private fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
        val existing = ks.getKey(keyAlias, null) as? SecretKey
        if (existing != null) return existing

        val keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
        val spec = KeyGenParameterSpec.Builder(
            keyAlias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        keyGen.init(spec)
        return keyGen.generateKey()
    }

    fun encrypt(plaintext: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val iv = cipher.iv
        val ciphertext = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        val combined = ByteArray(iv.size + ciphertext.size)
        System.arraycopy(iv, 0, combined, 0, iv.size)
        System.arraycopy(ciphertext, 0, combined, iv.size, ciphertext.size)
        return Base64.encodeToString(combined, Base64.NO_WRAP)
    }

    fun decrypt(encoded: String): String {
        val combined = Base64.decode(encoded, Base64.NO_WRAP)
        require(combined.size > IV_LENGTH_BYTES) { "Invalid encrypted payload" }
        val iv = combined.copyOfRange(0, IV_LENGTH_BYTES)
        val ciphertext = combined.copyOfRange(IV_LENGTH_BYTES, combined.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(TAG_LENGTH_BITS, iv))
        return String(cipher.doFinal(ciphertext), Charsets.UTF_8)
    }
}
