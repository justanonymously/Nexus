package com.nexus.assistant.v2.core.config

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.nexus.assistant.v2.core.model.AutonomyLevel
import com.nexus.assistant.v2.core.security.KeystoreCrypto
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

private val Context.nexusPrefsDataStore: DataStore<Preferences> by preferencesDataStore(
    name = "nexus2_settings"
)

data class NexusSettingsState(
    val autonomyLevel: AutonomyLevel = AutonomyLevel.ASSISTED,
    val localOnlyMode: Boolean = true,
    val cloudModeEnabled: Boolean = false,
    val hasCloudApiKey: Boolean = false,
    val cloudModelId: String = "gemini-2.5-flash",
    val preferGpuForLocalGemma: Boolean = false,
    val speakReplies: Boolean = true,
    val maxSteps: Int = 25,
    val maxDurationSeconds: Int = 180,
)

class AppPreferences(private val context: Context) {
    private val crypto = KeystoreCrypto()

    private object Keys {
        val AUTONOMY_LEVEL = stringPreferencesKey("autonomy_level")
        val LOCAL_ONLY_MODE = booleanPreferencesKey("local_only_mode")
        val CLOUD_MODE_ENABLED = booleanPreferencesKey("cloud_mode_enabled")
        val CLOUD_API_KEY_ENC = stringPreferencesKey("cloud_api_key_enc")
        val CLOUD_MODEL_ID = stringPreferencesKey("cloud_model_id")
        val PREFER_GPU = booleanPreferencesKey("prefer_gpu_local_gemma")
        val SPEAK_REPLIES = booleanPreferencesKey("speak_replies")
        val MAX_STEPS = intPreferencesKey("max_steps")
        val MAX_DURATION_SECONDS = intPreferencesKey("max_duration_seconds")
    }

    val settings: Flow<NexusSettingsState> = context.nexusPrefsDataStore.data.map { prefs ->
        val autonomy = prefs[Keys.AUTONOMY_LEVEL]
            ?.let { raw -> runCatching { AutonomyLevel.valueOf(raw) }.getOrNull() }
            ?: AutonomyLevel.ASSISTED
        val cloudEnabled = prefs[Keys.CLOUD_MODE_ENABLED] ?: false
        val localOnly = if (cloudEnabled) (prefs[Keys.LOCAL_ONLY_MODE] ?: false) else true
        NexusSettingsState(
            autonomyLevel = autonomy,
            localOnlyMode = localOnly,
            cloudModeEnabled = cloudEnabled,
            hasCloudApiKey = !prefs[Keys.CLOUD_API_KEY_ENC].isNullOrBlank(),
            cloudModelId = prefs[Keys.CLOUD_MODEL_ID].orEmpty().ifBlank { "gemini-2.5-flash" },
            preferGpuForLocalGemma = prefs[Keys.PREFER_GPU] ?: false,
            speakReplies = prefs[Keys.SPEAK_REPLIES] ?: true,
            maxSteps = (prefs[Keys.MAX_STEPS] ?: 25).coerceIn(5, 60),
            maxDurationSeconds = (prefs[Keys.MAX_DURATION_SECONDS] ?: 180).coerceIn(30, 900),
        )
    }

    suspend fun setAutonomyLevel(level: AutonomyLevel) {
        context.nexusPrefsDataStore.edit { it[Keys.AUTONOMY_LEVEL] = level.name }
    }

    suspend fun setCloudModeEnabled(enabled: Boolean) {
        context.nexusPrefsDataStore.edit {
            it[Keys.CLOUD_MODE_ENABLED] = enabled
            it[Keys.LOCAL_ONLY_MODE] = !enabled
        }
    }

    suspend fun setCloudApiKey(rawKey: String) {
        val clean = rawKey.trim()
        context.nexusPrefsDataStore.edit { prefs ->
            if (clean.isEmpty()) {
                prefs.remove(Keys.CLOUD_API_KEY_ENC)
            } else {
                prefs[Keys.CLOUD_API_KEY_ENC] = crypto.encrypt(clean)
            }
        }
    }

    suspend fun getCloudApiKey(): String? {
        val enc = context.nexusPrefsDataStore.data.first()[Keys.CLOUD_API_KEY_ENC] ?: return null
        return runCatching { crypto.decrypt(enc) }.getOrNull()?.takeIf { it.isNotBlank() }
    }

    suspend fun setCloudModelId(modelId: String) {
        val clean = modelId.trim().ifBlank { "gemini-2.5-flash" }
        context.nexusPrefsDataStore.edit { it[Keys.CLOUD_MODEL_ID] = clean }
    }

    suspend fun setPreferGpu(preferGpu: Boolean) {
        context.nexusPrefsDataStore.edit { it[Keys.PREFER_GPU] = preferGpu }
    }

    suspend fun setSpeakReplies(speak: Boolean) {
        context.nexusPrefsDataStore.edit { it[Keys.SPEAK_REPLIES] = speak }
    }

    suspend fun setLimits(maxSteps: Int, maxDurationSeconds: Int) {
        context.nexusPrefsDataStore.edit {
            it[Keys.MAX_STEPS] = maxSteps.coerceIn(5, 60)
            it[Keys.MAX_DURATION_SECONDS] = maxDurationSeconds.coerceIn(30, 900)
        }
    }
}
