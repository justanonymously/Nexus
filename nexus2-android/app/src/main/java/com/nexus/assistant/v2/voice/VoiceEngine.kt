package com.nexus.assistant.v2.voice

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.core.content.ContextCompat
import com.nexus.assistant.v2.core.security.EmergencyStopBus
import com.nexus.assistant.v2.services.NexusVoiceService
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.util.Locale

data class VoiceUiState(
    val listening: Boolean = false,
    val speaking: Boolean = false,
    val ttsReady: Boolean = false,
    val recognitionAvailable: Boolean = false,
    val lastTranscript: String = "",
    val lastError: String? = null,
)

/**
 * Real Android SpeechRecognizer + offline-preferred TextToSpeech engine.
 * - Duplicate transcript suppression window (2s)
 * - Immediate stop on EmergencyStopBus
 * - Voice input NEVER satisfies R2/R3 confirmations (enforced by PolicyEngine)
 * - True low-power DSP wake word ("Hey Nexus") is NOT IMPLEMENTED without a bundled acoustic model.
 */
class VoiceEngine(private val context: Context) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    private var recognizer: SpeechRecognizer? = null
    private var tts: TextToSpeech? = null
    private var focusRequest: AudioFocusRequest? = null

    private var lastSubmittedText = ""
    private var lastSubmittedAtMs = 0L

    private val _state = MutableStateFlow(
        VoiceUiState(recognitionAvailable = SpeechRecognizer.isRecognitionAvailable(context))
    )
    val state: StateFlow<VoiceUiState> = _state.asStateFlow()

    @Volatile
    var onFinalTranscript: ((String) -> Unit)? = null

    init {
        initTts()
        NexusVoiceService.onStopRequested = { stopListening() }
        EmergencyStopBus.registerListener {
            stopListening()
            stopSpeaking()
        }
    }

    private fun initTts() {
        runCatching {
            tts = TextToSpeech(context.applicationContext) { status ->
                val ok = status == TextToSpeech.SUCCESS
                if (ok) {
                    tts?.language = Locale.US
                    runCatching {
                        val offline = tts?.voices?.firstOrNull {
                            !it.isNetworkConnectionRequired && it.locale.language == "en"
                        }
                        if (offline != null) tts?.voice = offline
                    }
                    tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                        override fun onStart(utteranceId: String?) {
                            _state.value = _state.value.copy(speaking = true)
                        }
                        override fun onDone(utteranceId: String?) {
                            abandonAudioFocus()
                            _state.value = _state.value.copy(speaking = false)
                        }
                        @Deprecated("Deprecated in Java")
                        override fun onError(utteranceId: String?) {
                            abandonAudioFocus()
                            _state.value = _state.value.copy(speaking = false)
                        }
                    })
                }
                _state.value = _state.value.copy(ttsReady = ok)
            }
        }
    }

    fun startListening(foregroundSession: Boolean = false) {
        if (EmergencyStopBus.isStopped.value) {
            _state.value = _state.value.copy(lastError = "Emergency stop is active.")
            return
        }
        val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
        if (!granted) {
            _state.value = _state.value.copy(lastError = "RECORD_AUDIO permission not granted.")
            return
        }
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            _state.value = _state.value.copy(recognitionAvailable = false, lastError = "Speech recognition unavailable on this device.")
            return
        }
        if (foregroundSession) {
            NexusVoiceService.start(context)
        }
        mainHandler.post {
            stopSpeaking()
            requestAudioFocus()
            destroyRecognizer()
            val sr = SpeechRecognizer.createSpeechRecognizer(context)
            sr.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {
                    _state.value = _state.value.copy(listening = true, lastError = null)
                }
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {
                    _state.value = _state.value.copy(listening = false)
                }
                override fun onError(error: Int) {
                    val msg = when (error) {
                        SpeechRecognizer.ERROR_AUDIO -> "Audio recording error"
                        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Missing microphone permission"
                        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "Network error (install offline speech pack)"
                        SpeechRecognizer.ERROR_NO_MATCH -> "No speech matched"
                        SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "Speech timed out"
                        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "Recognizer busy"
                        else -> "Speech error ($error)"
                    }
                    _state.value = _state.value.copy(listening = false, lastError = msg)
                    abandonAudioFocus()
                }
                override fun onResults(results: Bundle?) {
                    val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty()
                    val text = matches.firstOrNull()?.trim().orEmpty()
                    _state.value = _state.value.copy(listening = false, lastTranscript = text, lastError = null)
                    abandonAudioFocus()
                    if (text.isNotEmpty()) {
                        val now = System.currentTimeMillis()
                        if (text != lastSubmittedText || (now - lastSubmittedAtMs) > 2000L) {
                            lastSubmittedText = text
                            lastSubmittedAtMs = now
                            onFinalTranscript?.invoke(text)
                        }
                    }
                }
                override fun onPartialResults(partialResults: Bundle?) {
                    val p = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                    if (p.isNotBlank()) _state.value = _state.value.copy(lastTranscript = p)
                }
                override fun onEvent(eventType: Int, params: Bundle?) {}
            })
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag())
            }
            recognizer = sr
            runCatching { sr.startListening(intent) }.onFailure { err ->
                _state.value = _state.value.copy(listening = false, lastError = err.message)
            }
        }
    }

    fun stopListening() {
        mainHandler.post {
            runCatching { recognizer?.stopListening() }
            destroyRecognizer()
            _state.value = _state.value.copy(listening = false)
            abandonAudioFocus()
        }
        NexusVoiceService.stop(context)
    }

    fun speak(text: String): Boolean {
        val clean = text.trim()
        if (clean.isEmpty() || !_state.value.ttsReady || EmergencyStopBus.isStopped.value) return false
        requestAudioFocus()
        val id = "nexus-${System.currentTimeMillis()}"
        return tts?.speak(clean, TextToSpeech.QUEUE_FLUSH, null, id) == TextToSpeech.SUCCESS
    }

    fun stopSpeaking() {
        runCatching { tts?.stop() }
        _state.value = _state.value.copy(speaking = false)
        abandonAudioFocus()
    }

    private fun destroyRecognizer() {
        runCatching { recognizer?.destroy() }
        recognizer = null
    }

    private fun requestAudioFocus() {
        val am = audioManager ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ASSISTANT)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
                .build()
            focusRequest = req
            runCatching { am.requestAudioFocus(req) }
        }
    }

    private fun abandonAudioFocus() {
        val am = audioManager ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            focusRequest?.let { runCatching { am.abandonAudioFocusRequest(it) } }
            focusRequest = null
        }
    }

    fun shutdown() {
        stopListening()
        stopSpeaking()
        runCatching { tts?.shutdown() }
        tts = null
        NexusVoiceService.onStopRequested = null
    }
}
