import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ExternalLink,
  Loader2,
  Mic,
  MicOff,
  RotateCcw,
  Send,
  ShieldCheck,
  Square,
  Terminal,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react';
import type {
  AssistantState,
  GeminiMaleVoice,
  GeminiModelId,
  MemoryCategory,
  ModuleId,
  NavSection,
  RepeatRule,
  ThinkingLevelPreset,
  TtsEngineMode,
  VoiceProfilePreset,
} from '../core/types';
import {
  canDrawNativeOverlays,
  getApiBaseUrl,
  isNativeAndroidApk,
  launchNativePackage,
  openNativeAccessibilitySettings,
  openNativeSystemSettings,
  performNativeGlobalAction,
  requestNativeOverlayPermission,
  setNativeOverlayEnabled,
  setNativeTorch,
} from '../core/nativeBridge';
import { AiServiceError, streamGeminiChat } from '../modules/ai/aiService';
import {
  executeWebShare,
  getLiveDeviceSnapshot,
  matchStage4Command,
  triggerHapticPulse,
  type AppShortcut,
  type PendingPhoneAction,
} from '../modules/android/phoneControlService';
import { matchMemorySaveCommand } from '../modules/memory/memoryService';
import {
  formatDueLabel,
  matchQuickReminderCommand,
} from '../modules/schedules/scheduleService';
import {
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  speakText,
  startPushToTalk,
  stopSpeaking,
  unlockAudioPlayback,
  type PushToTalkSession,
} from '../modules/voice/voiceService';

export interface CommandEntry {
  id: string;
  role: 'user' | 'nexus';
  text: string;
  timestamp: string;
  isError?: boolean;
  pendingAction?: PendingPhoneAction;
  actionStatus?: 'pending' | 'approved' | 'cancelled';
  actionResultNote?: string;
}

interface CommandDockProps {
  coreState: AssistantState;
  selectedModel: GeminiModelId;
  thinkingLevel: ThinkingLevelPreset;
  ttsEngine: TtsEngineMode;
  geminiVoice: GeminiMaleVoice;
  voiceProfile: VoiceProfilePreset;
  selectedVoiceURI: string;
  speechLanguage: string;
  ttsRate: number;
  ttsPitch: number;
  autoSpeakResponses: boolean;
  geminiReady: boolean | null;
  shortcuts: AppShortcut[];
  requireConfirmationForActions: boolean;
  shareMemoryWithAI: boolean;
  memoryContext: string[];
  history: CommandEntry[];
  onSetCoreState: (state: AssistantState) => void;
  onSetHistory: React.Dispatch<React.SetStateAction<CommandEntry[]>>;
  onToggleAutoSpeak: () => void;
  onSaveMemory: (title: string, content: string, category: MemoryCategory) => void;
  onAddQuickReminder: (title: string, dueAt: string, repeat: RepeatRule) => void;
  onNavigate: (section: NavSection, moduleId?: ModuleId) => void;
  onLogEvent: (level: 'info' | 'warn' | 'error', source: string, msg: string) => void;
}

function nowTime(): string {
  return new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export const CommandDock: React.FC<CommandDockProps> = ({
  coreState,
  selectedModel,
  thinkingLevel,
  ttsEngine,
  geminiVoice,
  voiceProfile,
  selectedVoiceURI,
  speechLanguage,
  ttsRate,
  ttsPitch,
  autoSpeakResponses,
  geminiReady,
  shortcuts,
  requireConfirmationForActions,
  shareMemoryWithAI,
  memoryContext,
  history,
  onSetCoreState,
  onSetHistory,
  onToggleAutoSpeak,
  onSaveMemory,
  onAddQuickReminder,
  onNavigate,
  onLogEvent,
}) => {
  const [input, setInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const pttSessionRef = useRef<PushToTalkSession | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  const speechRecAvailable = isSpeechRecognitionSupported();
  const ttsAvailable = ttsEngine === 'gemini-male' || isSpeechSynthesisSupported();

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
  }, [history]);

  useEffect(() => {
    return () => {
      pttSessionRef.current?.abort();
      stopSpeaking();
    };
  }, []);

  const appendMessage = (msg: Omit<CommandEntry, 'id' | 'timestamp'>) => {
    onSetHistory((prev) => [
      ...prev,
      {
        ...msg,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: nowTime(),
      },
    ]);
  };

  const speakResponse = (text: string, logSource = 'TTS') => {
    if (!ttsAvailable || !text.trim()) return;

    const started = speakText({
      text,
      language: speechLanguage,
      rate: ttsRate,
      pitch: ttsPitch,
      ttsEngine,
      geminiVoice,
      voiceProfile,
      selectedVoiceURI,
      preferMale: voiceProfile !== 'custom' || !selectedVoiceURI,
      onStart: () => {
        onSetCoreState('speaking');
        onLogEvent(
          'info',
          logSource,
          `Speaking (${ttsEngine === 'gemini-male' ? geminiVoice : speechLanguage}).`
        );
      },
      onEnd: () => {
        onSetCoreState('idle');
      },
      onError: (errMsg) => {
        onSetCoreState('idle');
        setVoiceError(errMsg);
        onLogEvent('warn', logSource, errMsg);
      },
    });

    if (!started) {
      onSetCoreState('idle');
    }
  };

  const handleStopSpeaking = () => {
    stopSpeaking();
    onSetCoreState('idle');
    onLogEvent('info', 'TTS', 'User stopped spoken playback.');
  };

  const handleNewConversation = () => {
    if (isStreaming) {
      abortRef.current?.abort();
    }
    if (isListening) {
      pttSessionRef.current?.abort();
      setIsListening(false);
    }
    stopSpeaking();
    setVoiceError(null);
    setInterimTranscript('');
    onSetHistory([
      {
        id: `reset-${Date.now()}`,
        role: 'nexus',
        text: 'Started a fresh conversation. Tap the microphone to speak or type a message.',
        timestamp: nowTime(),
      },
    ]);
    onSetCoreState('idle');
    onLogEvent('info', 'AI', 'Reset conversation context.');
  };

  const handleCancelRequest = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsStreaming(false);
    onSetCoreState('idle');
    onLogEvent('warn', 'AI', 'User cancelled active Gemini request.');
  };

  const handleConfirmChatAction = async (
    entryId: string,
    action: PendingPhoneAction
  ) => {
    if (action.kind === 'web-share') {
      const res = await executeWebShare('NEXUS Assistant', action.shareText ?? '');
      onSetHistory((prev) =>
        prev.map((entry) =>
          entry.id === entryId
            ? {
                ...entry,
                actionStatus: res.success ? 'approved' : 'cancelled',
                actionResultNote: res.message,
              }
            : entry
        )
      );
      onLogEvent(res.success ? 'info' : 'warn', 'PhoneControl', res.message);
      return;
    }

    if (action.kind === 'haptic') {
      const res = triggerHapticPulse();
      onSetHistory((prev) =>
        prev.map((entry) =>
          entry.id === entryId
            ? {
                ...entry,
                actionStatus: res.success ? 'approved' : 'cancelled',
                actionResultNote: res.message,
              }
            : entry
        )
      );
      onLogEvent(res.success ? 'info' : 'warn', 'PhoneControl', res.message);
      return;
    }

    if (action.kind === 'open-url') {
      if (isNativeAndroidApk() && action.launchUrl?.startsWith('android-app://')) {
        const pkg = action.launchUrl.replace('android-app://', '');
        const launched = launchNativePackage(pkg);
        const note = launched
          ? `Approved & launched ${action.title} natively via Android PackageManager.`
          : `Could not launch package ${pkg}.`;
        onSetHistory((prev) =>
          prev.map((entry) =>
            entry.id === entryId
              ? {
                  ...entry,
                  actionStatus: launched ? 'approved' : 'cancelled',
                  actionResultNote: note,
                }
              : entry
          )
        );
        onLogEvent(launched ? 'info' : 'warn', 'KotlinBridge', note);
        return;
      }

      const note = `Approved & opened ${action.title} via Android Chrome deep link.`;
      onSetHistory((prev) =>
        prev.map((entry) =>
          entry.id === entryId
            ? {
                ...entry,
                actionStatus: 'approved',
                actionResultNote: note,
              }
            : entry
        )
      );
      onLogEvent('info', 'AppControl', note);
    }
  };

  const handleCancelChatAction = (entryId: string, actionTitle: string) => {
    onSetHistory((prev) =>
      prev.map((entry) =>
        entry.id === entryId
          ? {
              ...entry,
              actionStatus: 'cancelled',
              actionResultNote: 'Cancelled by user before execution.',
            }
          : entry
      )
    );
    onLogEvent('info', 'PhoneControl', `Cancelled action: ${actionTitle}.`);
  };

  const executeCommand = async (rawText: string, shouldSpeakReply = false) => {
    const trimmed = rawText.trim();
    if (!trimmed || isStreaming) return;

    setVoiceError(null);
    stopSpeaking();
    appendMessage({ role: 'user', text: trimmed });
    setInput('');

    const cmd = trimmed.toLowerCase();

    if (cmd === 'help' || cmd === 'commands') {
      const reply =
        'All 6 NEXUS stages active (' +
        selectedModel +
        '). Try: "turn on torch", "turn off torch", "show floating orb", "open accessibility", "open youtube", "battery status", "remember that ...", "remind me in 10 minutes to ...", "vision", "memory", "schedules", "phone", or "settings".';
      appendMessage({ role: 'nexus', text: reply });
      if (shouldSpeakReply && autoSpeakResponses) speakResponse(reply);
      onLogEvent('info', 'CommandDock', 'Executed local help command.');
      return;
    }

    if (cmd === 'phone' || cmd === 'apps' || cmd === 'app control') {
      onNavigate('phone');
      appendMessage({
        role: 'nexus',
        text: 'Opened Phone & App Control dashboard.',
      });
      return;
    }

    if (cmd === 'vision' || cmd === 'open vision' || cmd === 'analyze image') {
      onNavigate('modules', 'vision');
      appendMessage({
        role: 'nexus',
        text: 'Opened Camera & Gallery Vision studio.',
      });
      return;
    }

    if (cmd === 'memory' || cmd === 'open memory' || cmd === 'vault') {
      onNavigate('modules', 'memory');
      appendMessage({
        role: 'nexus',
        text: 'Opened Local Memory Vault.',
      });
      return;
    }

    if (cmd === 'schedules' || cmd === 'reminders' || cmd === 'open schedules') {
      onNavigate('modules', 'schedules');
      appendMessage({
        role: 'nexus',
        text: 'Opened Schedules & Reminders.',
      });
      return;
    }

    if (cmd === 'automation' || cmd === 'routines' || cmd === 'open automation') {
      onNavigate('modules', 'automation');
      appendMessage({
        role: 'nexus',
        text: 'Opened Automation Routines.',
      });
      return;
    }

    const memorySave = matchMemorySaveCommand(trimmed);
    if (memorySave) {
      onSaveMemory('Quick Voice/Chat Note', memorySave, 'note');
      const reply = `Saved to your on-device Memory Vault: "${memorySave}".`;
      appendMessage({ role: 'nexus', text: reply });
      if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
        speakResponse(reply, 'Memory');
      }
      onLogEvent('info', 'Memory', `Saved local note: "${memorySave}".`);
      return;
    }

    const quickReminder = matchQuickReminderCommand(trimmed);
    if (quickReminder) {
      onAddQuickReminder(
        quickReminder.title,
        quickReminder.dueAt,
        quickReminder.repeat
      );
      const reply = `Scheduled reminder "${quickReminder.title}" for ${formatDueLabel(
        quickReminder.dueAt
      )}.`;
      appendMessage({ role: 'nexus', text: reply });
      if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
        speakResponse(reply, 'Schedules');
      }
      onLogEvent('info', 'Schedules', reply);
      return;
    }

    if (cmd === 'status' || cmd === 'console' || cmd === 'diagnostics') {
      onNavigate('console');
      appendMessage({
        role: 'nexus',
        text: 'Opened Developer Console to inspect live system and permission status.',
      });
      return;
    }

    if (cmd === 'settings') {
      onNavigate('settings');
      appendMessage({
        role: 'nexus',
        text: 'Opened NEXUS Settings.',
      });
      return;
    }

    if (cmd === 'modules') {
      onNavigate('modules');
      appendMessage({
        role: 'nexus',
        text: 'Opened Module Architecture overview.',
      });
      return;
    }

    if (cmd === 'new chat' || cmd === 'clear') {
      handleNewConversation();
      return;
    }

    if (cmd.startsWith('state ')) {
      const target = cmd.replace('state ', '').trim() as AssistantState;
      const valid: AssistantState[] = [
        'idle',
        'listening',
        'thinking',
        'speaking',
        'error',
      ];
      if (valid.includes(target)) {
        onSetCoreState(target);
        appendMessage({
          role: 'nexus',
          text: `Core visual state switched to "${target}".`,
        });
        onLogEvent('info', 'CoreOrb', `Switched state to ${target} via command.`);
        return;
      }
    }

    // Stage 4 Phone Integration & App Control commands
    const matchedPhoneCmd = matchStage4Command(trimmed, shortcuts);
    if (matchedPhoneCmd) {
      if (matchedPhoneCmd.type === 'battery-info') {
        const snap = await getLiveDeviceSnapshot();
        const reply =
          snap.batteryLevel !== null
            ? `Live battery level is ${snap.batteryLevel}%${
                snap.batteryCharging === true
                  ? ' (charging connected).'
                  : snap.batteryCharging === false
                    ? ' (on battery power).'
                    : '.'
              }`
            : 'Battery telemetry is restricted by this browser. Native ColorOS APK builds can read BatteryManager directly.';
        appendMessage({ role: 'nexus', text: reply });
        if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
          speakResponse(reply, 'PhoneTelemetry');
        }
        onLogEvent('info', 'PhoneTelemetry', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'network-info') {
        const snap = await getLiveDeviceSnapshot();
        const reply = `Device is currently ${snap.online ? 'Online' : 'Offline'}${
          snap.connectionType ? ` (${snap.connectionType.toUpperCase()})` : ''
        } · Screen ${snap.screenLabel}.`;
        appendMessage({ role: 'nexus', text: reply });
        if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
          speakResponse(reply, 'PhoneTelemetry');
        }
        onLogEvent('info', 'PhoneTelemetry', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'torch') {
        if (!isNativeAndroidApk()) {
          const reply = 'Flashlight / Torch control requires the installed Android APK.';
          appendMessage({ role: 'nexus', text: reply });
          return;
        }
        const ok = setNativeTorch(matchedPhoneCmd.enabled);
        const reply = ok
          ? `Turned ${matchedPhoneCmd.enabled ? 'ON' : 'OFF'} your device flashlight.`
          : 'Could not toggle the camera flashlight on this device.';
        appendMessage({ role: 'nexus', text: reply });
        if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
          speakResponse(reply, 'Torch');
        }
        onLogEvent(ok ? 'info' : 'warn', 'Torch', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'overlay') {
        if (!isNativeAndroidApk()) {
          appendMessage({
            role: 'nexus',
            text: 'Display Over Other Apps requires the installed Android APK.',
          });
          return;
        }
        if (matchedPhoneCmd.openSettings || (matchedPhoneCmd.enabled && !canDrawNativeOverlays())) {
          requestNativeOverlayPermission();
          const reply =
            'Opened Display Over Other Apps permission screen. Allow NEXUS to display over other apps, then say "show floating orb".';
          appendMessage({ role: 'nexus', text: reply });
          if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
            speakResponse(reply, 'Overlay');
          }
          onLogEvent('info', 'Overlay', reply);
          return;
        }
        const enable = Boolean(matchedPhoneCmd.enabled);
        const ok = setNativeOverlayEnabled(enable);
        const reply = ok
          ? enable
            ? 'Floating NEXUS orb is now active over other apps.'
            : 'Floating NEXUS orb hidden.'
          : 'Unable to update floating overlay state.';
        appendMessage({ role: 'nexus', text: reply });
        if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
          speakResponse(reply, 'Overlay');
        }
        onLogEvent(ok ? 'info' : 'warn', 'Overlay', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'accessibility') {
        if (!isNativeAndroidApk()) {
          appendMessage({
            role: 'nexus',
            text: 'Accessibility Service control requires the installed Android APK.',
          });
          return;
        }
        if (matchedPhoneCmd.openSettings || !matchedPhoneCmd.action) {
          openNativeAccessibilitySettings();
          const reply =
            'Opened Android Accessibility Settings. Tap "NEXUS Assistant Control" and turn it ON.';
          appendMessage({ role: 'nexus', text: reply });
          if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
            speakResponse(reply, 'Accessibility');
          }
          onLogEvent('info', 'Accessibility', reply);
          return;
        }
        const ok = performNativeGlobalAction(matchedPhoneCmd.action);
        const reply = ok
          ? `Executed Android Accessibility action (${matchedPhoneCmd.action}).`
          : 'NEXUS Accessibility Service is not enabled yet. Say "open accessibility" to enable it.';
        appendMessage({ role: 'nexus', text: reply });
        onLogEvent(ok ? 'info' : 'warn', 'Accessibility', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'system-settings') {
        const ok = openNativeSystemSettings(matchedPhoneCmd.screen);
        const reply = ok
          ? `Opened ${matchedPhoneCmd.label}.`
          : `Could not open ${matchedPhoneCmd.label}.`;
        appendMessage({ role: 'nexus', text: reply });
        onLogEvent(ok ? 'info' : 'warn', 'SystemSettings', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'launch-app') {
        const { app } = matchedPhoneCmd;
        if (
          isNativeAndroidApk() &&
          !requireConfirmationForActions &&
          app.launchUrl.startsWith('android-app://')
        ) {
          const pkg = app.launchUrl.replace('android-app://', '');
          const launched = launchNativePackage(pkg);
          const reply = launched
            ? `Launched ${app.name}.`
            : `Could not launch ${app.name} (${pkg}).`;
          appendMessage({ role: 'nexus', text: reply });
          if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
            speakResponse(reply, 'AppControl');
          }
          onLogEvent(launched ? 'info' : 'warn', 'KotlinBridge', reply);
          return;
        }

        const promptText = isNativeAndroidApk()
          ? `Ready to launch ${app.name}. Tap Approve to open it on your phone.`
          : `Ready to open ${app.name}. Please confirm before NEXUS hands off to Android Chrome.`;
        appendMessage({
          role: 'nexus',
          text: promptText,
          actionStatus: 'pending',
          pendingAction: {
            id: `chat-open-${Date.now()}`,
            title: `Open ${app.name}`,
            explanation: isNativeAndroidApk()
              ? `NEXUS will launch ${app.name} directly using Android PackageManager.`
              : `NEXUS will ask Android Chrome to open ${app.name} via its verified App Link.`,
            targetDisplay: `${app.launchUrl} (${app.androidPackage})`,
            permissionScope: 'External app navigation (user-approved)',
            kind: 'open-url',
            launchUrl: app.launchUrl,
          },
        });
        if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
          speakResponse(`Ready to open ${app.name}. Tap Approve to proceed.`, 'AppControl');
        }
        onLogEvent('info', 'AppControl', `Requested confirmation to open ${app.name}.`);
        return;
      }

      if (matchedPhoneCmd.type === 'share-text') {
        const promptText = 'Ready to open the Android Share sheet. Please approve to hand off your text.';
        appendMessage({
          role: 'nexus',
          text: promptText,
          actionStatus: 'pending',
          pendingAction: {
            id: `chat-share-${Date.now()}`,
            title: 'Open Android Share Sheet',
            explanation: 'Android requires a direct tap confirmation to open the system Share dialog.',
            targetDisplay: matchedPhoneCmd.text,
            permissionScope: 'Web Share API (user chooses destination app)',
            kind: 'web-share',
            shareText: matchedPhoneCmd.text,
          },
        });
        onLogEvent('info', 'PhoneControl', 'Requested confirmation for Web Share action.');
        return;
      }

      if (matchedPhoneCmd.type === 'haptic') {
        if (!requireConfirmationForActions) {
          const res = triggerHapticPulse();
          appendMessage({ role: 'nexus', text: res.message });
          onLogEvent(res.success ? 'info' : 'warn', 'PhoneControl', res.message);
          return;
        }
        appendMessage({
          role: 'nexus',
          text: 'Confirm haptic feedback pulse on your device?',
          actionStatus: 'pending',
          pendingAction: {
            id: `chat-haptic-${Date.now()}`,
            title: 'Trigger Device Haptic Pulse',
            explanation: 'NEXUS will briefly vibrate the device motor (45ms · pause 35ms · 70ms).',
            targetDisplay: 'Navigator Vibration API',
            permissionScope: 'Foreground device haptic motor',
            kind: 'haptic',
          },
        });
        onLogEvent('info', 'PhoneControl', 'Requested confirmation for haptic pulse.');
        return;
      }

      if (matchedPhoneCmd.type === 'native-restricted') {
        appendMessage({
          role: 'nexus',
          text: matchedPhoneCmd.reason,
        });
        if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
          speakResponse(matchedPhoneCmd.reason, 'AppControl');
        }
        onLogEvent('warn', 'AppControl', matchedPhoneCmd.reason);
        return;
      }
    }

    // Route conversational prompt to Gemini via server proxy
    const replyId = `ai-${Date.now()}`;
    const controller = new AbortController();
    abortRef.current = controller;
    setIsStreaming(true);
    onSetCoreState('thinking');

    onSetHistory((prev) => [
      ...prev,
      {
        id: replyId,
        role: 'nexus',
        text: '',
        timestamp: nowTime(),
      },
    ]);

    const recentContext = history
      .filter(
        (item) =>
          !item.isError &&
          item.id !== 'welcome-1' &&
          !item.id.startsWith('reset-') &&
          item.text.trim().length > 0
      )
      .slice(-8)
      .map((item) => ({ role: item.role, text: item.text }));

    try {
      const result = await streamGeminiChat({
        message: trimmed,
        model: selectedModel,
        thinkingLevel,
        recentHistory: recentContext,
        memoryContext: shareMemoryWithAI && memoryContext.length > 0 ? memoryContext : undefined,
        signal: controller.signal,
        onDelta: (chunk) => {
          onSetHistory((prev) =>
            prev.map((entry) =>
              entry.id === replyId
                ? { ...entry, text: entry.text + chunk }
                : entry
            )
          );
        },
      });

      const finalReply = result.fullText.trim();
      if (!finalReply) {
        onSetHistory((prev) =>
          prev.map((entry) =>
            entry.id === replyId
              ? {
                  ...entry,
                  text: 'Gemini completed without returning text output.',
                }
              : entry
          )
        );
        onSetCoreState('idle');
      } else if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
        speakResponse(finalReply, 'VoiceReply');
      } else {
        onSetCoreState('idle');
      }

      onLogEvent('info', 'GeminiAI', `Completed response using ${selectedModel}.`);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        onSetHistory((prev) =>
          prev.map((entry) =>
            entry.id === replyId
              ? {
                  ...entry,
                  text: entry.text
                    ? `${entry.text}\n\n[Request cancelled]`
                    : 'Request cancelled.',
                }
              : entry
          )
        );
        onSetCoreState('idle');
        return;
      }

      const errorCode = err instanceof AiServiceError ? err.code : 'AI_ERROR';
      const rawErr =
        err instanceof AiServiceError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unexpected error communicating with Gemini.';
      const isNetworkFailure =
        errorCode === 'NETWORK_ERROR' ||
        rawErr.toLowerCase().includes('failed to fetch') ||
        rawErr.toLowerCase().includes('could not reach') ||
        rawErr.toLowerCase().includes('network');
      const errorMessage =
        isNativeAndroidApk() && isNetworkFailure
          ? `Cannot reach AI server (${getApiBaseUrl()}). Private "ais-pre-..." preview URLs require Google sign-in. In AI Studio, tap Publish to get your public Cloud Run URL, then paste it into Settings → APK Backend Server URL. (Local commands like "turn on torch", "open WhatsApp", and "show floating orb" still work right now!)`
          : rawErr;

      onSetHistory((prev) =>
        prev.map((entry) =>
          entry.id === replyId
            ? { ...entry, text: errorMessage, isError: true }
            : entry
        )
      );
      onSetCoreState('error');
      onLogEvent('error', 'GeminiAI', `${errorCode}: ${errorMessage}`);
    } finally {
      abortRef.current = null;
      setIsStreaming(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    unlockAudioPlayback();
    void executeCommand(input, autoSpeakResponses);
  };

  const handleTogglePushToTalk = () => {
    if (isStreaming) return;
    unlockAudioPlayback();

    if (isListening) {
      pttSessionRef.current?.stop();
      setIsListening(false);
      return;
    }

    stopSpeaking();
    setVoiceError(null);
    setInterimTranscript('');

    if (!speechRecAvailable) {
      const msg =
        'Speech recognition is unavailable in this browser. Use Android Chrome for Push-to-Talk or type your command below.';
      setVoiceError(msg);
      onSetCoreState('error');
      onLogEvent('warn', 'VoiceSTT', msg);
      return;
    }

    const session = startPushToTalk({
      language: speechLanguage,
      onStart: () => {
        setIsListening(true);
        onSetCoreState('listening');
        onLogEvent('info', 'VoiceSTT', `Listening (${speechLanguage})...`);
      },
      onInterim: (text) => {
        setInterimTranscript(text);
      },
      onFinal: (finalText) => {
        setIsListening(false);
        setInterimTranscript('');
        onLogEvent('info', 'VoiceSTT', `Recognized voice command: "${finalText}"`);
        void executeCommand(finalText, true);
      },
      onError: (err) => {
        setIsListening(false);
        setInterimTranscript('');
        if (err.code === 'aborted') {
          onSetCoreState('idle');
          return;
        }
        setVoiceError(err.message);
        onSetCoreState('error');
        onLogEvent('error', 'VoiceSTT', `${err.code}: ${err.message}`);
      },
      onEnd: () => {
        setIsListening(false);
        pttSessionRef.current = null;
      },
    });

    pttSessionRef.current = session;
  };

  return (
    <section
      aria-label="Command Interaction"
      className="nexus-panel flex h-full flex-col rounded-2xl p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-sky-400" aria-hidden="true" />
          <h2 className="font-display text-sm font-semibold tracking-wide text-slate-100">
            AI & Voice Interface
          </h2>
        </div>

        <div className="flex items-center gap-2">
          <span className="hidden sm:inline text-xs text-slate-400">
            {selectedModel === 'gemini-3.5-flash-lite' ? 'Fast Mode' : 'Hydrogen'} ·{' '}
            {geminiReady === false ? 'Key missing' : 'Ready'}
            {shareMemoryWithAI && memoryContext.length > 0
              ? ` · ${memoryContext.length} Memory`
              : ''}
          </span>

          <button
            type="button"
            onClick={onToggleAutoSpeak}
            disabled={!ttsAvailable}
            title={
              ttsAvailable
                ? autoSpeakResponses
                  ? 'Auto-speak replies: On'
                  : 'Auto-speak replies: Off'
                : 'Text-to-speech unavailable'
            }
            className={`flex min-h-[34px] items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
              autoSpeakResponses && ttsAvailable
                ? 'border-sky-400/40 bg-sky-500/15 text-sky-200'
                : 'border-slate-700/80 text-slate-400 hover:text-slate-200'
            }`}
          >
            {autoSpeakResponses && ttsAvailable ? (
              <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{autoSpeakResponses ? 'Voice On' : 'Muted'}</span>
          </button>

          <button
            type="button"
            onClick={handleNewConversation}
            title="Start new conversation"
            className="flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-700/80 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:border-sky-400/40 hover:text-sky-200 transition-colors"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            <span>New</span>
          </button>
        </div>
      </div>

      {geminiReady === false && (
        <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            Server <strong className="font-medium">GEMINI_API_KEY</strong> is not configured yet. Add it in AI Studio <strong className="font-medium">Settings &gt; Secrets</strong> to enable Gemini responses.
          </span>
        </div>
      )}

      {voiceError && (
        <div className="mt-3 flex items-start justify-between gap-2 rounded-xl border border-red-400/35 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
          <div className="flex items-start gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{voiceError}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setVoiceError(null);
              if (coreState === 'error') onSetCoreState('idle');
            }}
            className="shrink-0 text-[11px] font-medium text-red-100 underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {isListening && (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-cyan-400/40 bg-cyan-500/12 px-3.5 py-2.5 text-xs text-cyan-100">
          <div className="min-w-0 flex items-center gap-2">
            <Mic className="h-4 w-4 shrink-0 text-cyan-300" aria-hidden="true" />
            <span className="truncate">
              {interimTranscript
                ? `Heard: "${interimTranscript}"`
                : `Listening (${speechLanguage})... Speak now`}
            </span>
          </div>
          <button
            type="button"
            onClick={handleTogglePushToTalk}
            className="shrink-0 rounded-lg border border-cyan-300/40 bg-cyan-500/20 px-2.5 py-1 text-[11px] font-medium text-cyan-100 hover:bg-cyan-500/30"
          >
            Stop
          </button>
        </div>
      )}

      {/* Response feed */}
      <div
        className="mt-3 flex-1 max-h-80 min-h-[180px] space-y-2.5 overflow-y-auto pr-1"
        aria-live="polite"
      >
        {history.map((item) => (
          <div
            key={item.id}
            className={`rounded-xl px-3.5 py-2.5 text-sm leading-relaxed ${
              item.isError
                ? 'mr-4 border border-red-400/35 bg-red-500/10 text-red-200'
                : item.role === 'user'
                  ? 'ml-6 bg-sky-500/12 border border-sky-400/25 text-sky-100'
                  : 'mr-4 bg-slate-900/75 border border-slate-800/90 text-slate-200'
            }`}
          >
            <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-slate-400">
              <span className="font-medium text-slate-300">
                {item.role === 'user' ? 'You' : item.isError ? 'NEXUS Error' : 'NEXUS'}
              </span>
              <div className="flex items-center gap-2">
                {item.role === 'nexus' && !item.isError && item.text && ttsAvailable && (
                  <button
                    type="button"
                    onClick={() => {
                      unlockAudioPlayback();
                      speakResponse(item.text, 'ManualReplay');
                    }}
                    className="flex items-center gap-1 text-[11px] text-sky-300 hover:text-sky-200"
                    aria-label="Speak this reply aloud"
                    title="Speak aloud"
                  >
                    <Volume2 className="h-3 w-3" aria-hidden="true" />
                    <span>Speak</span>
                  </button>
                )}
                <span className="font-mono-tabular">{item.timestamp}</span>
              </div>
            </div>
            {item.text ? (
              <p className="whitespace-pre-wrap break-words">{item.text}</p>
            ) : (
              <div className="flex items-center gap-2 text-xs text-sky-300">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                <span>Thinking...</span>
              </div>
            )}

            {item.isError && isNativeAndroidApk() && (
              <div className="mt-2">
                <button
                  type="button"
                  onClick={() => onNavigate('settings')}
                  className="min-h-[36px] rounded-lg border border-sky-400/40 bg-sky-500/15 px-3 text-xs font-medium text-sky-100 hover:bg-sky-500/25"
                >
                  Open Server Settings
                </button>
              </div>
            )}

            {item.pendingAction && (
              <div className="mt-2.5 rounded-xl border border-slate-700/80 bg-[#060B16]/85 p-3 text-xs space-y-2">
                <div className="flex items-center gap-1.5 font-medium text-sky-200">
                  <ShieldCheck className="h-3.5 w-3.5 text-sky-400 shrink-0" aria-hidden="true" />
                  <span>{item.pendingAction.title}</span>
                </div>
                <p className="text-slate-400 break-all">
                  <strong className="text-slate-300">Target:</strong>{' '}
                  {item.pendingAction.targetDisplay}
                </p>
                <p className="text-slate-400">
                  <strong className="text-slate-300">Scope:</strong>{' '}
                  {item.pendingAction.permissionScope}
                </p>

                {item.actionStatus === 'pending' ? (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {item.pendingAction.kind === 'open-url' &&
                    item.pendingAction.launchUrl &&
                    !item.pendingAction.launchUrl.startsWith('android-app://') ? (
                      <a
                        href={item.pendingAction.launchUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() =>
                          void handleConfirmChatAction(item.id, item.pendingAction!)
                        }
                        className="flex min-h-[40px] items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                      >
                        <span>Approve & Open</span>
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          void handleConfirmChatAction(item.id, item.pendingAction!)
                        }
                        className="min-h-[40px] rounded-lg bg-sky-500 px-3.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                      >
                        Approve & Execute
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        handleCancelChatAction(item.id, item.pendingAction!.title)
                      }
                      className="min-h-[40px] rounded-lg border border-slate-700 px-3.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <p
                    className={`pt-1 text-[11px] font-medium ${
                      item.actionStatus === 'approved'
                        ? 'text-sky-300'
                        : 'text-slate-400'
                    }`}
                  >
                    {item.actionResultNote}
                  </p>
                )}
              </div>
            )}
          </div>
        ))}
        <div ref={feedEndRef} />
      </div>

      {/* Contextual action controls */}
      {(isStreaming || coreState === 'speaking') && (
        <div className="mt-3 flex justify-end gap-2">
          {isStreaming && (
            <button
              type="button"
              onClick={handleCancelRequest}
              className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-red-400/40 bg-red-500/15 px-3.5 py-2 text-xs font-medium text-red-200 hover:bg-red-500/25 transition-colors"
            >
              <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Cancel Request</span>
            </button>
          )}
          {coreState === 'speaking' && (
            <button
              type="button"
              onClick={handleStopSpeaking}
              className="flex min-h-[40px] items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-500/15 px-3.5 py-2 text-xs font-medium text-amber-200 hover:bg-amber-500/25 transition-colors"
            >
              <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              <span>Stop Speaking</span>
            </button>
          )}
        </div>
      )}

      {/* Input & Controls */}
      <form onSubmit={handleSubmit} className="mt-3 flex items-center gap-2">
        <button
          type="button"
          onClick={handleTogglePushToTalk}
          disabled={isStreaming}
          className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border transition-colors focus-visible:outline-2 focus-visible:outline-sky-400 ${
            isListening
              ? 'border-cyan-300 bg-cyan-500 text-slate-950'
              : speechRecAvailable
                ? 'border-sky-400/35 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25'
                : 'border-slate-700 bg-slate-800/70 text-slate-400'
          }`}
          aria-label={isListening ? 'Stop listening' : 'Start push-to-talk voice input'}
          title={
            isListening
              ? 'Stop listening'
              : speechRecAvailable
                ? 'Push-to-Talk Voice Input'
                : 'Speech recognition unavailable in this browser'
          }
        >
          {isListening ? (
            <MicOff className="h-5 w-5" aria-hidden="true" />
          ) : (
            <Mic className="h-5 w-5" aria-hidden="true" />
          )}
        </button>

        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={isStreaming}
          placeholder={
            isListening
              ? 'Listening... or type here'
              : 'Tap mic to speak, or type a message...'
          }
          aria-label="Command or AI prompt input"
          className="h-12 min-w-0 flex-1 rounded-xl border border-slate-700/80 bg-[#060B16]/90 px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none disabled:opacity-60"
        />

        <button
          type="submit"
          disabled={!input.trim() || isStreaming}
          className="flex h-12 min-w-[48px] shrink-0 items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 text-sm font-medium text-slate-950 transition-colors hover:bg-sky-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
          aria-label="Send message"
        >
          <Send className="h-4 w-4" aria-hidden="true" />
          <span className="hidden sm:inline">Send</span>
        </button>
      </form>
    </section>
  );
};
