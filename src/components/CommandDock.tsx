import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Brain,
  ExternalLink,
  Eye,
  Hand,
  Loader2,
  Mic,
  MicOff,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Square,
  Terminal,
  Volume2,
  VolumeX,
  XCircle,
  Zap,
} from 'lucide-react';
import type {
  AssistantState,
  GeminiMaleVoice,
  GeminiModelId,
  MemoryCategory,
  ModuleId,
  NavSection,
  NexusModelId,
  NexusProfile,
  RepeatRule,
  ThinkingLevelPreset,
  TtsEngineMode,
  VoiceProfilePreset,
} from '../core/types';
import {
  accessibilityClickTextNative,
  accessibilityScrollNative,
  accessibilityTypeTextNative,
  adjustNativeVolume,
  canDrawNativeOverlays,
  canWriteNativeSettings,
  clearBackgroundTasksNative,
  controlNativeMedia,
  dialOrCallNative,
  getApiBaseUrl,
  getAppUsageStatsNative,
  getChargingTelemetryNative,
  getEmailNotificationsNative,
  getNativeScreenSummary,
  getNetworkArpTableNative,
  getSmsMessagesNative,
  getSystemDiagnosticsNative,
  hasStorageManagePermissionNative,
  hasUsageStatsPermissionNative,
  isAirGesturesArmedNative,
  isNativeAccessibilityEnabled,
  isNativeAndroidApk,
  isNotificationListenerEnabledNative,
  isSentryArmedNative,
  launchNativeAppByName,
  launchNativePackage,
  manageStorageFileNative,
  navigateNativeMaps,
  openNativeAccessibilitySettings,
  openNativeSms,
  openNativeSystemSettings,
  openNativeUrl,
  openNotificationListenerSettingsNative,
  openStorageManageSettingsNative,
  openUsageStatsSettingsNative,
  performNativeGlobalAction,
  playNativeYouTube,
  requestNativeOverlayPermission,
  requestNativeRuntimePermission,
  searchNativeInApp,
  searchNativeWeb,
  sendNativeWhatsApp,
  setNativeBrightness,
  setNativeClockAlarm,
  setNativeClockTimer,
  setNativeMute,
  setNativeOverlayEnabled,
  setNativeTorch,
  setNativeVolumePercent,
  startAirGesturesNative,
  startSentryModeNative,
  stopAirGesturesNative,
  stopSentryModeNative,
  toggleNativeTorch,
  vibrateNativeDevice,
} from '../core/nativeBridge';
import {
  AiServiceError,
  isLocalGemmaModelId,
  streamGeminiChat,
  streamLocalGemmaChat,
} from '../modules/ai/aiService';
import { defaultLocalGemmaBridge } from '../modules/ai/providers/localGemmaBridge';
import { evaluateHybridRoute } from '../modules/ai/router/hybridRouter';
import {
  buildProfileContextString,
  evolveNexusProfile,
  runAutonomousScreenAgent,
} from '../modules/ai/nexusAdvancedService';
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
  createStreamingSpeechController,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  speakText,
  startPushToTalk,
  stopSpeaking,
  unlockAudioPlayback,
  type PushToTalkSession,
} from '../modules/voice/voiceService';

function stripMarkdownArtifacts(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^\s*\*\s+/gm, '• ')
    .replace(/^#{1,6}\s+/gm, '');
}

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
  selectedModel: NexusModelId;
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
  nexusProfile: NexusProfile;
  history: CommandEntry[];
  onSetCoreState: (state: AssistantState) => void;
  onSetHistory: React.Dispatch<React.SetStateAction<CommandEntry[]>>;
  onToggleAutoSpeak: () => void;
  onSaveMemory: (title: string, content: string, category: MemoryCategory) => void;
  onAddQuickReminder: (title: string, dueAt: string, repeat: RepeatRule) => void;
  onUpdateNexusProfile: (profile: NexusProfile) => void;
  liveMonitorEnabled: boolean;
  onToggleLiveMonitor: (
    enabled: boolean,
    customDirective?: string
  ) => { ok: boolean; message: string };
  onOpenBrainDump: (initialText?: string) => void;
  onTriggerCodeBlack: () => void;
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
  nexusProfile,
  history,
  onSetCoreState,
  onSetHistory,
  onToggleAutoSpeak,
  onSaveMemory,
  onAddQuickReminder,
  onUpdateNexusProfile,
  liveMonitorEnabled,
  onToggleLiveMonitor,
  onOpenBrainDump,
  onTriggerCodeBlack,
  onNavigate,
  onLogEvent,
}) => {
  const [input, setInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [airArmed, setAirArmed] = useState(() =>
    isNativeAndroidApk() ? isAirGesturesArmedNative() : false
  );
  const [sentryArmed, setSentryArmed] = useState(() =>
    isNativeAndroidApk() ? isSentryArmedNative() : false
  );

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
        'All NEXUS systems active (' +
        selectedModel +
        '). Try: "turn on torch", "play Believer on YouTube", "agent: open Chrome and search AI news", "brain dump", "read sms", "read emails", "system diagnostics", "charging speed", "screen time", "network audit", "air gestures on", "sentry mode on", "code black", "self evolve", or "list files in downloads".';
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

    // Stage 4+ Phone Integration, Sensors, Diagnostics, Screen Agent & App Control commands
    const matchedPhoneCmd = matchStage4Command(trimmed, shortcuts);
    if (matchedPhoneCmd) {
      if (matchedPhoneCmd.type === 'code-black') {
        onTriggerCodeBlack();
        appendMessage({
          role: 'nexus',
          text: 'Code Black integrity lockdown engaged.',
        });
        return;
      }

      if (matchedPhoneCmd.type === 'brain-dump') {
        onOpenBrainDump(matchedPhoneCmd.text);
        appendMessage({
          role: 'nexus',
          text: matchedPhoneCmd.text
            ? 'Opened NEXUS Brain Dump Multi-Tasker with your dictation.'
            : 'Opened NEXUS Brain Dump Multi-Tasker.',
        });
        return;
      }

      if (matchedPhoneCmd.type === 'air-gestures') {
        if (!isNativeAndroidApk()) {
          appendMessage({
            role: 'nexus',
            text: 'Proximity Air Gestures require the installed Android APK.',
          });
          return;
        }
        const ok = matchedPhoneCmd.enabled
          ? startAirGesturesNative()
          : stopAirGesturesNative();
        setAirArmed(isAirGesturesArmedNative());
        const reply = ok
          ? matchedPhoneCmd.enabled
            ? 'Zero-Touch Air Gestures armed: Single wave = Next track, Double wave = Screenshot, Palm hover = Play/Pause.'
            : 'Zero-Touch Air Gestures disarmed.'
          : 'Proximity sensor unavailable on this device.';
        appendMessage({ role: 'nexus', text: reply });
        if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) speakResponse(reply, 'AirGestures');
        onLogEvent(ok ? 'info' : 'warn', 'AirGestures', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'sentry-mode') {
        if (!isNativeAndroidApk()) {
          appendMessage({
            role: 'nexus',
            text: 'Sentry Watchdog requires the installed Android APK.',
          });
          return;
        }
        const ok = matchedPhoneCmd.enabled
          ? startSentryModeNative()
          : stopSentryModeNative();
        setSentryArmed(isSentryArmedNative());
        const reply = ok
          ? matchedPhoneCmd.enabled
            ? 'Sentry Watchdog armed. Motion triggers deterrence alert + silent front camera snapshot.'
            : 'Sentry Watchdog disarmed.'
          : 'Accelerometer sensor unavailable on this device.';
        appendMessage({ role: 'nexus', text: reply });
        if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) speakResponse(reply, 'Sentry');
        onLogEvent(ok ? 'info' : 'warn', 'Sentry', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'read-sms') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'SMS Inbox reading requires the installed Android APK.' });
          return;
        }
        const msgs = getSmsMessagesNative(6);
        if (msgs.length === 0) {
          requestNativeRuntimePermission('read_sms');
          const reply = 'Requested SMS Inbox permission (or no recent SMS found). Check notification permission if using OTP listener.';
          appendMessage({ role: 'nexus', text: reply });
          return;
        }
        const lines = msgs.map((m, idx) => `${idx + 1}. ${m.title}: ${m.text.slice(0, 120)}`);
        const reply = `Latest SMS Messages:\n${lines.join('\n')}`;
        appendMessage({ role: 'nexus', text: reply });
        if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) speakResponse(lines[0] || reply, 'SMSInbox');
        onLogEvent('info', 'SMSInbox', `Read ${msgs.length} SMS messages.`);
        return;
      }

      if (matchedPhoneCmd.type === 'read-emails') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'Email notification reading requires the installed Android APK.' });
          return;
        }
        if (!isNotificationListenerEnabledNative()) {
          openNotificationListenerSettingsNative();
          appendMessage({
            role: 'nexus',
            text: 'Opened Notification Access settings. Enable NEXUS Notification Listener so it can read incoming Gmail & Outlook alerts.',
          });
          return;
        }
        const emails = getEmailNotificationsNative();
        const reply =
          emails.length > 0
            ? `Recent Email Alerts (${emails.length}):\n${emails
                .slice(0, 6)
                .map((e, i) => `${i + 1}. ${e.title} — ${e.text.slice(0, 120)}`)
                .join('\n')}`
            : 'No recent email notifications captured yet. Keep Notification Access enabled.';
        appendMessage({ role: 'nexus', text: reply });
        if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) speakResponse(reply, 'EmailInbox');
        return;
      }

      if (matchedPhoneCmd.type === 'charging-telemetry') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'Detailed charging wattage & voltage require the installed Android APK.' });
          return;
        }
        const t = getChargingTelemetryNative();
        const reply = t
          ? `Charging Telemetry: ${t.batteryLevel}% · ${t.chargeType} · ${t.wattage}W (${t.voltageMv} mV, ${t.currentMa} mA, ${t.temperatureC}°C).`
          : 'Unable to read BatteryManager telemetry.';
        appendMessage({ role: 'nexus', text: reply });
        if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) speakResponse(reply, 'Telemetry');
        return;
      }

      if (matchedPhoneCmd.type === 'system-diagnostics') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'RAM/ROM hardware diagnostics require the installed Android APK.' });
          return;
        }
        const d = getSystemDiagnosticsNative();
        const reply = d
          ? `${d.manufacturer} ${d.model} (${d.androidVersion})\nRAM: ${d.usedRamMb} MB used / ${d.totalRamMb} MB total (${d.availRamMb} MB free)\nStorage: ${d.usedRomGb} GB used / ${d.totalRomGb} GB total (${d.freeRomGb} GB free)\nBattery: ${d.batteryLevel}% · ${d.temperatureC}°C · ${d.wattage}W`
          : 'Could not query Android ActivityManager / StatFs diagnostics.';
        appendMessage({ role: 'nexus', text: reply });
        if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) speakResponse(reply, 'Diagnostics');
        return;
      }

      if (matchedPhoneCmd.type === 'screen-time') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'App usage statistics require the installed Android APK.' });
          return;
        }
        if (!hasUsageStatsPermissionNative()) {
          openUsageStatsSettingsNative();
          appendMessage({
            role: 'nexus',
            text: 'Opened Android Usage Access settings. Enable NEXUS to inspect daily Screen Time.',
          });
          return;
        }
        const stats = getAppUsageStatsNative();
        const reply =
          stats.length > 0
            ? `Today's Top App Usage:\n${stats
                .slice(0, 6)
                .map((s, i) => `${i + 1}. ${s.name}: ${s.formatted}`)
                .join('\n')}`
            : 'No foreground app usage recorded yet today.';
        appendMessage({ role: 'nexus', text: reply });
        return;
      }

      if (matchedPhoneCmd.type === 'network-audit') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'ARP network neighbor table audit requires the installed Android APK.' });
          return;
        }
        const devices = getNetworkArpTableNative();
        const reply =
          devices.length > 0
            ? `Local Network ARP Neighbors (${devices.length}):\n${devices
                .map((dev) => `• ${dev.ip} (${dev.mac}) [${dev.device}]`)
                .join('\n')}`
            : 'No reachable ARP peers cached in /proc/net/arp right now.';
        appendMessage({ role: 'nexus', text: reply });
        return;
      }

      if (matchedPhoneCmd.type === 'storage-list') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'Direct phone storage browsing requires the installed Android APK.' });
          return;
        }
        if (!hasStorageManagePermissionNative()) {
          openStorageManageSettingsNative();
          appendMessage({
            role: 'nexus',
            text: 'Opened All Files Access settings. Grant permission to NEXUS to manage Downloads & Documents.',
          });
          return;
        }
        const res = manageStorageFileNative('list', matchedPhoneCmd.folder);
        const list = res.files ?? [];
        const reply = res.success
          ? list.length > 0
            ? `Files in ${matchedPhoneCmd.folder} (${list.length}):\n${list
                .slice(0, 12)
                .map((f) => `• ${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB)`)
                .join('\n')}`
            : `Folder ${matchedPhoneCmd.folder} is empty.`
          : res.message || 'Storage read failed.';
        appendMessage({ role: 'nexus', text: reply });
        return;
      }

      if (matchedPhoneCmd.type === 'storage-save') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'Saving directly to phone storage requires the installed Android APK.' });
          return;
        }
        const res = manageStorageFileNative(
          'create',
          matchedPhoneCmd.folder,
          matchedPhoneCmd.fileName,
          matchedPhoneCmd.content,
          false
        );
        appendMessage({
          role: 'nexus',
          text: res.message || (res.success ? `Saved ${matchedPhoneCmd.fileName}.` : 'Save failed.'),
        });
        return;
      }

      if (matchedPhoneCmd.type === 'self-evolve') {
        const controller = new AbortController();
        abortRef.current = controller;
        setIsStreaming(true);
        onSetCoreState('thinking');
        try {
          const cloudModel: GeminiModelId = isLocalGemmaModelId(selectedModel)
            ? 'gemini-3.5-flash-lite'
            : selectedModel;
          const evolved = await evolveNexusProfile({
            currentProfile: nexusProfile,
            memories: memoryContext,
            recentHistory: history.slice(-10).map((h) => `${h.role}: ${h.text}`),
            model: cloudModel,
          });
          onUpdateNexusProfile({
            ...nexusProfile,
            operatorProfile: evolved.operatorProfile,
            agentProtocols: evolved.agentProtocols,
            lastEvolvedAt: new Date().toISOString(),
          });
          const reply = `NEXUS Self-Evolution complete: ${evolved.summary}`;
          appendMessage({ role: 'nexus', text: reply });
          if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) speakResponse(reply, 'Evolve');
        } catch (err) {
          appendMessage({
            role: 'nexus',
            text: err instanceof Error ? err.message : 'Self-evolution failed.',
            isError: true,
          });
        } finally {
          abortRef.current = null;
          setIsStreaming(false);
          onSetCoreState('idle');
        }
        return;
      }

      if (matchedPhoneCmd.type === 'clear-recents') {
        if (!isNativeAndroidApk()) {
          appendMessage({
            role: 'nexus',
            text: 'Clearing background apps automatically requires the installed Android APK.',
          });
          return;
        }
        if (!isNativeAccessibilityEnabled()) {
          openNativeAccessibilitySettings();
          const reply =
            'Opened Android Accessibility Settings. Enable NEXUS Assistant Control so NEXUS can automatically close all background tasks.';
          appendMessage({ role: 'nexus', text: reply });
          if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) speakResponse(reply, 'Recents');
          return;
        }
        const ok = clearBackgroundTasksNative();
        const reply = ok
          ? 'Opened Recent Apps and cleared all background tasks.'
          : 'Could not trigger Recent Apps cleanup.';
        appendMessage({ role: 'nexus', text: reply });
        if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) speakResponse(reply, 'Recents');
        onLogEvent(ok ? 'info' : 'warn', 'Accessibility', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'live-monitor') {
        const res = onToggleLiveMonitor(matchedPhoneCmd.enabled, matchedPhoneCmd.directive);
        appendMessage({ role: 'nexus', text: res.message });
        if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
          speakResponse(res.message, 'LiveMonitor');
        }
        return;
      }

      if (matchedPhoneCmd.type === 'agent-goal') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'Autonomous multi-step automation requires the installed Android APK.' });
          return;
        }
        if (!isNativeAccessibilityEnabled()) {
          openNativeAccessibilitySettings();
          const reply =
            'Opened Android Accessibility Settings. Enable NEXUS Assistant Control so the Autonomous Agent can navigate apps and complete multi-step tasks.';
          appendMessage({ role: 'nexus', text: reply });
          if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) speakResponse(reply, 'ScreenAgent');
          return;
        }
        const controller = new AbortController();
        abortRef.current = controller;
        setIsStreaming(true);
        onSetCoreState('thinking');
        const agentMsgId = `agent-${Date.now()}`;
        onSetHistory((prev) => [
          ...prev,
          {
            id: agentMsgId,
            role: 'nexus',
            text: `Running Autonomous Screen Agent: "${matchedPhoneCmd.goal}"...`,
            timestamp: nowTime(),
          },
        ]);
        try {
          const cloudModel: GeminiModelId = isLocalGemmaModelId(selectedModel)
            ? 'gemini-3.5-flash-lite'
            : selectedModel;
          const outcome = await runAutonomousScreenAgent({
            goal: matchedPhoneCmd.goal,
            model: cloudModel,
            maxSteps: 16,
            signal: controller.signal,
            onStep: (st) => {
              onSetHistory((prev) =>
                prev.map((entry) =>
                  entry.id === agentMsgId
                    ? {
                        ...entry,
                        text: `${entry.text}\nStep ${st.step} [${st.action}]: ${st.summary}`,
                      }
                    : entry
                )
              );
            },
          });
          onSetHistory((prev) =>
            prev.map((entry) =>
              entry.id === agentMsgId
                ? { ...entry, text: `${entry.text}\n\nResult: ${outcome.finalSummary}` }
                : entry
            )
          );
          if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
            speakResponse(outcome.finalSummary, 'ScreenAgent');
          }
        } catch (err) {
          appendMessage({
            role: 'nexus',
            text: err instanceof Error ? err.message : 'Screen Agent failed.',
            isError: true,
          });
        } finally {
          abortRef.current = null;
          setIsStreaming(false);
          onSetCoreState('idle');
        }
        return;
      }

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
        const ok = matchedPhoneCmd.toggle
          ? toggleNativeTorch()
          : setNativeTorch(Boolean(matchedPhoneCmd.enabled));
        const reply = ok
          ? matchedPhoneCmd.toggle
            ? 'Toggled your device flashlight.'
            : `Turned ${matchedPhoneCmd.enabled ? 'ON' : 'OFF'} your device flashlight.`
          : 'Could not toggle the camera flashlight. Grant Camera permission in Phone tab or close other camera apps.';
        appendMessage({ role: 'nexus', text: reply });
        if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
          speakResponse(reply, 'Torch');
        }
        onLogEvent(ok ? 'info' : 'warn', 'Torch', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'open-url') {
        if (isNativeAndroidApk()) {
          const ok = openNativeUrl(matchedPhoneCmd.url);
          const reply = ok
            ? `Opened ${matchedPhoneCmd.url}.`
            : `Could not open ${matchedPhoneCmd.url}.`;
          appendMessage({ role: 'nexus', text: reply });
          onLogEvent(ok ? 'info' : 'warn', 'BrowserControl', reply);
          return;
        }
        appendMessage({
          role: 'nexus',
          text: `Ready to open ${matchedPhoneCmd.url}.`,
          actionStatus: 'pending',
          pendingAction: {
            id: `chat-url-${Date.now()}`,
            title: `Open ${matchedPhoneCmd.url}`,
            explanation: 'Opens link in browser.',
            targetDisplay: matchedPhoneCmd.url,
            permissionScope: 'External browser link',
            kind: 'open-url',
            launchUrl: matchedPhoneCmd.url,
          },
        });
        return;
      }

      if (matchedPhoneCmd.type === 'web-search') {
        const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(matchedPhoneCmd.query)}`;
        if (isNativeAndroidApk()) {
          const ok = searchNativeWeb(matchedPhoneCmd.query);
          const reply = ok
            ? `Searching "${matchedPhoneCmd.query}" in your browser.`
            : `Could not launch browser search for "${matchedPhoneCmd.query}".`;
          appendMessage({ role: 'nexus', text: reply });
          if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
            speakResponse(reply, 'BrowserControl');
          }
          onLogEvent(ok ? 'info' : 'warn', 'BrowserControl', reply);
          return;
        }
        appendMessage({
          role: 'nexus',
          text: `Ready to search Google for "${matchedPhoneCmd.query}".`,
          actionStatus: 'pending',
          pendingAction: {
            id: `chat-search-${Date.now()}`,
            title: `Google Search: ${matchedPhoneCmd.query}`,
            explanation: 'Opens Google search in browser.',
            targetDisplay: searchUrl,
            permissionScope: 'External browser navigation',
            kind: 'open-url',
            launchUrl: searchUrl,
          },
        });
        return;
      }

      if (matchedPhoneCmd.type === 'youtube-play') {
        if (isNativeAndroidApk()) {
          const accOn = isNativeAccessibilityEnabled();
          const ok = playNativeYouTube(matchedPhoneCmd.query, matchedPhoneCmd.autoPlay);
          const reply = ok
            ? accOn && matchedPhoneCmd.autoPlay
              ? `Opening YouTube for "${matchedPhoneCmd.query}" and auto-playing the top video.`
              : `Opened YouTube search for "${matchedPhoneCmd.query}". Enable NEXUS Accessibility Service in the Phone tab to auto-tap the first video.`
            : `Could not open YouTube for "${matchedPhoneCmd.query}".`;
          appendMessage({ role: 'nexus', text: reply });
          if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
            speakResponse(reply, 'YouTube');
          }
          onLogEvent(ok ? 'info' : 'warn', 'YouTube', reply);
          return;
        }
        const ytUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(matchedPhoneCmd.query)}`;
        appendMessage({
          role: 'nexus',
          text: `Ready to open YouTube for "${matchedPhoneCmd.query}".`,
          actionStatus: 'pending',
          pendingAction: {
            id: `chat-yt-${Date.now()}`,
            title: `Search YouTube: ${matchedPhoneCmd.query}`,
            explanation: 'Opens YouTube search results.',
            targetDisplay: ytUrl,
            permissionScope: 'External app navigation',
            kind: 'open-url',
            launchUrl: ytUrl,
          },
        });
        return;
      }

      if (matchedPhoneCmd.type === 'search-in-app') {
        if (!isNativeAndroidApk()) {
          appendMessage({
            role: 'nexus',
            text: `Searching inside "${matchedPhoneCmd.appName}" requires the installed Android APK.`,
          });
          return;
        }
        const note = searchNativeInApp(matchedPhoneCmd.appName, matchedPhoneCmd.query);
        const reply =
          note ||
          `Could not find installed app "${matchedPhoneCmd.appName}" to search.`;
        appendMessage({ role: 'nexus', text: reply });
        if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
          speakResponse(reply, 'AppSearch');
        }
        onLogEvent(note ? 'info' : 'warn', 'AppSearch', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'maps-navigate') {
        if (isNativeAndroidApk()) {
          const ok = navigateNativeMaps(matchedPhoneCmd.destination);
          const reply = ok
            ? `Starting Google Maps directions to ${matchedPhoneCmd.destination}.`
            : `Could not open Google Maps for ${matchedPhoneCmd.destination}.`;
          appendMessage({ role: 'nexus', text: reply });
          if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
            speakResponse(reply, 'Maps');
          }
          onLogEvent(ok ? 'info' : 'warn', 'Maps', reply);
          return;
        }
        const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(matchedPhoneCmd.destination)}`;
        appendMessage({
          role: 'nexus',
          text: `Ready to open Google Maps for "${matchedPhoneCmd.destination}".`,
          actionStatus: 'pending',
          pendingAction: {
            id: `chat-maps-${Date.now()}`,
            title: `Maps: ${matchedPhoneCmd.destination}`,
            explanation: 'Opens Google Maps.',
            targetDisplay: mapsUrl,
            permissionScope: 'External app navigation',
            kind: 'open-url',
            launchUrl: mapsUrl,
          },
        });
        return;
      }

      if (matchedPhoneCmd.type === 'call-number') {
        if (!isNativeAndroidApk()) {
          appendMessage({
            role: 'nexus',
            text: `Direct phone calling requires the installed Android APK.`,
          });
          return;
        }
        const ok = dialOrCallNative(matchedPhoneCmd.phoneNumber, matchedPhoneCmd.directCall);
        const reply = ok
          ? `${matchedPhoneCmd.directCall ? 'Calling' : 'Opening dialer for'} ${matchedPhoneCmd.phoneNumber}.`
          : `Could not start call to ${matchedPhoneCmd.phoneNumber}.`;
        appendMessage({ role: 'nexus', text: reply });
        onLogEvent(ok ? 'info' : 'warn', 'PhoneCall', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'send-sms') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'SMS opening requires the installed Android APK.' });
          return;
        }
        const ok = openNativeSms(matchedPhoneCmd.phoneNumber, matchedPhoneCmd.body);
        const reply = ok
          ? `Opened SMS composer for ${matchedPhoneCmd.phoneNumber}.`
          : `Could not open SMS composer.`;
        appendMessage({ role: 'nexus', text: reply });
        onLogEvent(ok ? 'info' : 'warn', 'SMS', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'send-whatsapp') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'WhatsApp direct messaging requires the installed Android APK.' });
          return;
        }
        const ok = sendNativeWhatsApp(matchedPhoneCmd.message);
        const reply = ok
          ? `Opened WhatsApp to send: "${matchedPhoneCmd.message}".`
          : 'Could not open WhatsApp.';
        appendMessage({ role: 'nexus', text: reply });
        onLogEvent(ok ? 'info' : 'warn', 'WhatsApp', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'set-timer') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'Native Clock timers require the installed Android APK.' });
          return;
        }
        const ok = setNativeClockTimer(matchedPhoneCmd.seconds, matchedPhoneCmd.label);
        const reply = ok
          ? `Started Android Clock timer (${matchedPhoneCmd.label}).`
          : 'Could not start Android Clock timer.';
        appendMessage({ role: 'nexus', text: reply });
        if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
          speakResponse(reply, 'Clock');
        }
        onLogEvent(ok ? 'info' : 'warn', 'Clock', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'set-alarm') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'Native Clock alarms require the installed Android APK.' });
          return;
        }
        const ok = setNativeClockAlarm(
          matchedPhoneCmd.hour24,
          matchedPhoneCmd.minute,
          matchedPhoneCmd.label
        );
        const hh = String(matchedPhoneCmd.hour24).padStart(2, '0');
        const mm = String(matchedPhoneCmd.minute).padStart(2, '0');
        const reply = ok
          ? `Set Android alarm for ${hh}:${mm}.`
          : 'Could not set Android alarm.';
        appendMessage({ role: 'nexus', text: reply });
        if (shouldSpeakReply && autoSpeakResponses && ttsAvailable) {
          speakResponse(reply, 'Clock');
        }
        onLogEvent(ok ? 'info' : 'warn', 'Clock', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'volume-adjust') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'System volume control requires the installed Android APK.' });
          return;
        }
        const pct = adjustNativeVolume(matchedPhoneCmd.stream, matchedPhoneCmd.delta);
        const reply =
          pct >= 0
            ? `Adjusted ${matchedPhoneCmd.stream} volume to ${pct}%.`
            : 'Could not adjust volume.';
        appendMessage({ role: 'nexus', text: reply });
        onLogEvent(pct >= 0 ? 'info' : 'warn', 'Audio', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'volume-set') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'System volume control requires the installed Android APK.' });
          return;
        }
        const pct = setNativeVolumePercent(matchedPhoneCmd.stream, matchedPhoneCmd.percent);
        const reply =
          pct >= 0
            ? `Set ${matchedPhoneCmd.stream} volume to ${pct}%.`
            : 'Could not set volume.';
        appendMessage({ role: 'nexus', text: reply });
        onLogEvent(pct >= 0 ? 'info' : 'warn', 'Audio', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'mute') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'Audio mute control requires the installed Android APK.' });
          return;
        }
        const ok = setNativeMute(matchedPhoneCmd.muted);
        const reply = ok
          ? matchedPhoneCmd.muted
            ? 'Muted media audio.'
            : 'Unmuted media audio.'
          : 'Could not change mute state.';
        appendMessage({ role: 'nexus', text: reply });
        onLogEvent(ok ? 'info' : 'warn', 'Audio', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'media-control') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'Media playback control requires the installed Android APK.' });
          return;
        }
        const ok = controlNativeMedia(matchedPhoneCmd.action);
        const reply = ok
          ? `Sent media command: ${matchedPhoneCmd.action}.`
          : 'Could not send media playback command.';
        appendMessage({ role: 'nexus', text: reply });
        onLogEvent(ok ? 'info' : 'warn', 'Media', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'brightness-set') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'Screen brightness control requires the installed Android APK.' });
          return;
        }
        if (!canWriteNativeSettings()) {
          setNativeBrightness(matchedPhoneCmd.percent);
          const reply =
            'Opened "Modify System Settings" permission screen. Allow NEXUS, then set brightness again.';
          appendMessage({ role: 'nexus', text: reply });
          onLogEvent('info', 'Brightness', reply);
          return;
        }
        const ok = setNativeBrightness(matchedPhoneCmd.percent);
        const reply = ok
          ? `Set screen brightness to ${matchedPhoneCmd.percent}%.`
          : 'Could not update screen brightness.';
        appendMessage({ role: 'nexus', text: reply });
        onLogEvent(ok ? 'info' : 'warn', 'Brightness', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'scroll-screen') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'Screen scrolling requires the installed Android APK.' });
          return;
        }
        const ok = accessibilityScrollNative(matchedPhoneCmd.direction);
        const reply = ok
          ? `Scrolled ${matchedPhoneCmd.direction}.`
          : 'Enable NEXUS Accessibility Service in the Phone tab to scroll screens.';
        appendMessage({ role: 'nexus', text: reply });
        onLogEvent(ok ? 'info' : 'warn', 'Accessibility', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'tap-text') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'Screen tapping requires the installed Android APK.' });
          return;
        }
        const ok = accessibilityClickTextNative(matchedPhoneCmd.query);
        const reply = ok
          ? `Tapped "${matchedPhoneCmd.query}".`
          : isNativeAccessibilityEnabled()
            ? `Could not find "${matchedPhoneCmd.query}" on the active screen.`
            : 'Enable NEXUS Accessibility Service in the Phone tab first.';
        appendMessage({ role: 'nexus', text: reply });
        onLogEvent(ok ? 'info' : 'warn', 'Accessibility', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'type-text') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'Typing into apps requires the installed Android APK.' });
          return;
        }
        const ok = accessibilityTypeTextNative(matchedPhoneCmd.text, matchedPhoneCmd.submit);
        const reply = ok
          ? `Typed "${matchedPhoneCmd.text}" into active field.`
          : 'Enable NEXUS Accessibility Service in the Phone tab first.';
        appendMessage({ role: 'nexus', text: reply });
        onLogEvent(ok ? 'info' : 'warn', 'Accessibility', reply);
        return;
      }

      if (matchedPhoneCmd.type === 'read-screen') {
        if (!isNativeAndroidApk()) {
          appendMessage({ role: 'nexus', text: 'Screen reading requires the installed Android APK.' });
          return;
        }
        const summary = getNativeScreenSummary();
        const reply =
          summary ||
          'No active screen content detected (enable NEXUS Accessibility Service in the Phone tab).';
        appendMessage({ role: 'nexus', text: reply });
        onLogEvent(summary ? 'info' : 'warn', 'Accessibility', reply);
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
        if (isNativeAndroidApk() && !requireConfirmationForActions) {
          let launched = false;
          if (app.launchUrl.startsWith('android-app://')) {
            const pkg = app.launchUrl.replace('android-app://', '');
            launched = launchNativePackage(pkg);
          } else {
            const byPkg = app.androidPackage ? launchNativePackage(app.androidPackage) : false;
            const byName = byPkg ? app.name : launchNativeAppByName(app.name);
            launched = byPkg || Boolean(byName) || openNativeUrl(app.launchUrl);
          }
          const reply = launched
            ? `Opened ${app.name}.`
            : `Could not launch ${app.name}.`;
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
            permissionScope: 'External app navigation',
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
          if (isNativeAndroidApk() && vibrateNativeDevice(90)) {
            const reply = 'Triggered native Android vibration pulse (90ms).';
            appendMessage({ role: 'nexus', text: reply });
            onLogEvent('info', 'KotlinBridge', reply);
            return;
          }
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
            targetDisplay: 'Device Vibrator',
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

    const streamSpeech =
      shouldSpeakReply && autoSpeakResponses && ttsAvailable
        ? createStreamingSpeechController({
            language: speechLanguage,
            rate: ttsRate,
            pitch: ttsPitch,
            ttsEngine,
            geminiVoice,
            voiceProfile,
            selectedVoiceURI,
            preferMale: voiceProfile !== 'custom' || !selectedVoiceURI,
            onStart: () => onSetCoreState('speaking'),
            onEnd: () => onSetCoreState('idle'),
            onError: (errMsg) => {
              onSetCoreState('idle');
              onLogEvent('warn', 'StreamTTS', errMsg);
            },
          })
        : null;

    try {
      const explicitLocal = isLocalGemmaModelId(selectedModel);
      const routeDecision = evaluateHybridRoute({
        message: trimmed,
        historyTextLength: recentContext.reduce((acc, m) => acc + m.text.length, 0),
        mode: explicitLocal ? 'local-only' : 'intelligent',
        preferredModel: selectedModel,
        availability: {
          local: defaultLocalGemmaBridge.getStatus(),
          internetOnline: typeof navigator === 'undefined' ? true : navigator.onLine,
          cloudConfigured: geminiReady !== false,
        },
        privacy: {
          isPrivateConversation: explicitLocal,
          shareMemoryWithAI,
          allowCloudHistoryUpload: false,
          requireCloudConsentOnFallback: false,
        },
      });
      if (routeDecision.action === 'blocked' || routeDecision.action === 'request_consent' || routeDecision.action === 'manual_choice') {
        throw new AiServiceError(
          routeDecision.reason,
          routeDecision.action === 'blocked' ? 'ROUTING_BLOCKED' : 'CONSENT_REQUIRED'
        );
      }
      const useLocalGemma = routeDecision.action === 'execute_local';
      const result = useLocalGemma
        ? await streamLocalGemmaChat({
            message: trimmed,
            recentHistory: recentContext,
            memoryContext: shareMemoryWithAI && memoryContext.length > 0 ? memoryContext : undefined,
            personaContext: buildProfileContextString(nexusProfile),
            signal: controller.signal,
            onDelta: (chunk) => {
              streamSpeech?.pushDelta(chunk);
              onSetHistory((prev) =>
                prev.map((entry) =>
                  entry.id === replyId
                    ? { ...entry, text: stripMarkdownArtifacts(entry.text + chunk) }
                    : entry
                )
              );
            },
          })
        : await streamGeminiChat({
            message: trimmed,
            model:
              routeDecision.targetModelId === 'gemini-4-hydrogen'
                ? 'gemini-4-hydrogen'
                : 'gemini-3.5-flash-lite',
            thinkingLevel,
            recentHistory: routeDecision.stripHistoryForCloud ? undefined : recentContext,
            memoryContext:
              !routeDecision.stripMemoriesForCloud && memoryContext.length > 0
                ? memoryContext
                : undefined,
            personaContext: buildProfileContextString(nexusProfile),
            signal: controller.signal,
            onDelta: (chunk) => {
              streamSpeech?.pushDelta(chunk);
              onSetHistory((prev) =>
                prev.map((entry) =>
                  entry.id === replyId
                    ? { ...entry, text: stripMarkdownArtifacts(entry.text + chunk) }
                    : entry
                )
              );
            },
          });

      const finalReply = stripMarkdownArtifacts(result.fullText.trim());
      if (!finalReply) {
        streamSpeech?.cancel();
        onSetHistory((prev) =>
          prev.map((entry) =>
            entry.id === replyId
              ? {
                  ...entry,
                  text: useLocalGemma
                    ? 'Local Gemma completed without returning text output.'
                    : 'Gemini completed without returning text output.',
                }
              : entry
          )
        );
        onSetCoreState('idle');
      } else {
        onSetHistory((prev) =>
          prev.map((entry) =>
            entry.id === replyId ? { ...entry, text: finalReply } : entry
          )
        );
        if (streamSpeech) {
          streamSpeech.finish(finalReply);
        } else {
          onSetCoreState('idle');
        }
      }

      onLogEvent(
        'info',
        useLocalGemma ? 'LocalGemma' : 'GeminiAI',
        `Completed response using ${selectedModel}.`
      );
    } catch (err) {
      streamSpeech?.cancel();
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
      className="nexus-panel flex h-full flex-col rounded-3xl p-4 sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-3.5">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-white/[0.05] text-teal-300">
            <Terminal className="h-4 w-4" aria-hidden="true" />
          </span>
          <h2 className="font-display text-sm font-semibold tracking-tight text-slate-50">
            AI & Voice Interface
          </h2>
        </div>

        <div className="flex items-center gap-2">
          <span className="hidden sm:inline font-mono-tabular text-xs text-slate-400">
            {selectedModel === 'gemma-4-e2b-it'
              ? 'Gemma 4 E2B · Offline'
              : `${selectedModel === 'gemini-3.5-flash-lite' ? 'Fast Mode' : 'Hydrogen'} · ${geminiReady === false ? 'Key missing' : 'Ready'}`}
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
            className={`flex min-h-[34px] items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-medium transition-colors ${
              autoSpeakResponses && ttsAvailable
                ? 'border-teal-300/40 bg-teal-400/15 text-teal-100'
                : 'border-white/10 bg-white/[0.04] text-slate-400 hover:text-slate-200'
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
            className="flex min-h-[34px] items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-[11px] font-medium text-slate-300 hover:border-white/20 hover:bg-white/[0.08] hover:text-white transition-colors"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            <span>New</span>
          </button>
        </div>
      </div>

      {geminiReady === false && (
        <div className="mt-3 flex items-start gap-2 rounded-2xl border border-amber-400/30 bg-amber-400/10 px-3.5 py-2.5 text-xs text-amber-100">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-amber-300" aria-hidden="true" />
          <span>
            Server <strong className="font-medium">GEMINI_API_KEY</strong> is not configured yet. Add it in AI Studio <strong className="font-medium">Settings &gt; Secrets</strong> to enable Gemini responses.
          </span>
        </div>
      )}

      {voiceError && (
        <div className="mt-3 flex items-start justify-between gap-2 rounded-2xl border border-red-400/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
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
        <div className="mt-3 flex items-center justify-between gap-3 rounded-2xl border border-teal-300/35 bg-teal-400/12 px-3.5 py-2.5 text-xs text-teal-100">
          <div className="min-w-0 flex items-center gap-2">
            <Mic className="h-4 w-4 shrink-0 text-teal-300" aria-hidden="true" />
            <span className="truncate">
              {interimTranscript
                ? `Heard: "${interimTranscript}"`
                : `Listening (${speechLanguage})... Speak now`}
            </span>
          </div>
          <button
            type="button"
            onClick={handleTogglePushToTalk}
            className="shrink-0 rounded-full border border-teal-300/35 bg-teal-400/20 px-3 py-1 text-[11px] font-medium text-teal-100 hover:bg-teal-400/30"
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
            className={`rounded-2xl px-4 py-3 text-sm leading-relaxed ${
              item.isError
                ? 'mr-4 border border-red-400/30 bg-red-500/10 text-red-200'
                : item.role === 'user'
                  ? 'ml-6 bg-teal-400/12 border border-teal-300/25 text-slate-50'
                  : 'mr-4 bg-white/[0.04] border border-white/[0.08] text-slate-200'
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
                    className="flex items-center gap-1 text-[11px] text-teal-300 hover:text-teal-200"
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
              <div className="flex items-center gap-2 text-xs text-teal-300">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                <span>Thinking...</span>
              </div>
            )}

            {item.isError && isNativeAndroidApk() && (
              <div className="mt-2">
                <button
                  type="button"
                  onClick={() => onNavigate('settings')}
                  className="min-h-[36px] rounded-xl border border-teal-300/35 bg-teal-400/15 px-3 text-xs font-medium text-teal-100 hover:bg-teal-400/25"
                >
                  Open Server Settings
                </button>
              </div>
            )}

            {item.pendingAction && (
              <div className="mt-2.5 rounded-2xl border border-white/10 bg-black/25 p-3 text-xs space-y-2">
                <div className="flex items-center gap-1.5 font-medium text-teal-200">
                  <ShieldCheck className="h-3.5 w-3.5 text-teal-300 shrink-0" aria-hidden="true" />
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
                        className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-teal-400 px-3.5 text-xs font-semibold text-slate-950 hover:bg-teal-300"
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
                        className="min-h-[40px] rounded-xl bg-teal-400 px-3.5 text-xs font-semibold text-slate-950 hover:bg-teal-300"
                      >
                        Approve & Execute
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        handleCancelChatAction(item.id, item.pendingAction!.title)
                      }
                      className="min-h-[40px] rounded-xl border border-white/10 px-3.5 text-xs font-medium text-slate-300 hover:bg-white/[0.06]"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <p
                    className={`pt-1 text-[11px] font-medium ${
                      item.actionStatus === 'approved'
                        ? 'text-teal-300'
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
              className="flex min-h-[40px] items-center gap-1.5 rounded-full border border-red-400/35 bg-red-500/15 px-3.5 py-2 text-xs font-medium text-red-200 hover:bg-red-500/25 transition-colors"
            >
              <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Cancel Request</span>
            </button>
          )}
          {coreState === 'speaking' && (
            <button
              type="button"
              onClick={handleStopSpeaking}
              className="flex min-h-[40px] items-center gap-2 rounded-full border border-amber-400/35 bg-amber-400/15 px-3.5 py-2 text-xs font-medium text-amber-200 hover:bg-amber-400/25 transition-colors"
            >
              <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              <span>Stop Speaking</span>
            </button>
          )}
        </div>
      )}

      {/* Quick NEXUS Action Bar */}
      <div className="mt-3 flex flex-wrap gap-1.5 border-t border-white/[0.08] pt-3">
        <button
          type="button"
          onClick={() => onOpenBrainDump()}
          className="flex min-h-[34px] items-center gap-1.5 rounded-full border border-amber-400/35 bg-amber-400/15 px-3 text-[11px] font-medium text-amber-100 hover:bg-amber-400/25 transition-colors"
        >
          <Zap className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
          <span>Brain Dump</span>
        </button>
        <button
          type="button"
          onClick={() => onNavigate('modules', 'automation')}
          className="flex min-h-[34px] items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 text-[11px] font-medium text-slate-200 hover:border-teal-300/40 hover:bg-white/[0.08] transition-colors"
        >
          <Brain className="h-3.5 w-3.5 text-teal-300" aria-hidden="true" />
          <span>Screen Agent</span>
        </button>
        <button
          type="button"
          onClick={() => {
            const res = onToggleLiveMonitor(!liveMonitorEnabled);
            if (!res.ok) {
              appendMessage({ role: 'nexus', text: res.message });
            }
          }}
          className={`flex min-h-[34px] items-center gap-1.5 rounded-full border px-3 text-[11px] font-medium transition-colors ${
            liveMonitorEnabled
              ? 'border-teal-300/50 bg-teal-400/20 text-teal-50 shadow-[0_0_14px_rgba(34,227,212,0.22)]'
              : 'border-white/10 bg-white/[0.04] text-slate-300 hover:border-teal-300/40 hover:bg-white/[0.08]'
          }`}
        >
          <Eye className="h-3.5 w-3.5 text-teal-300" aria-hidden="true" />
          <span>{liveMonitorEnabled ? 'Live Monitor: ON' : 'Live Monitor'}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            if (!isNativeAndroidApk()) {
              appendMessage({ role: 'nexus', text: 'Air Gestures require the installed Android APK.' });
              return;
            }
            const ok = airArmed ? stopAirGesturesNative() : startAirGesturesNative();
            setAirArmed(isAirGesturesArmedNative());
            onLogEvent(ok ? 'info' : 'warn', 'AirGestures', airArmed ? 'Disarmed.' : 'Armed.');
          }}
          className={`flex min-h-[34px] items-center gap-1.5 rounded-full border px-3 text-[11px] font-medium transition-colors ${
            airArmed
              ? 'border-teal-300/50 bg-teal-400/20 text-teal-50'
              : 'border-white/10 bg-white/[0.04] text-slate-300 hover:border-teal-300/40 hover:bg-white/[0.08]'
          }`}
        >
          <Hand className="h-3.5 w-3.5 text-teal-300" aria-hidden="true" />
          <span>{airArmed ? 'Air Gestures: ON' : 'Air Gestures'}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            if (!isNativeAndroidApk()) {
              appendMessage({ role: 'nexus', text: 'Sentry Watchdog requires the installed Android APK.' });
              return;
            }
            const ok = sentryArmed ? stopSentryModeNative() : startSentryModeNative();
            setSentryArmed(isSentryArmedNative());
            onLogEvent(ok ? 'info' : 'warn', 'Sentry', sentryArmed ? 'Disarmed.' : 'Armed.');
          }}
          className={`flex min-h-[34px] items-center gap-1.5 rounded-full border px-3 text-[11px] font-medium transition-colors ${
            sentryArmed
              ? 'border-amber-400/50 bg-amber-400/20 text-amber-100'
              : 'border-white/10 bg-white/[0.04] text-slate-300 hover:border-amber-400/40 hover:bg-white/[0.08]'
          }`}
        >
          <Smartphone className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
          <span>{sentryArmed ? 'Sentry: ARMED' : 'Sentry'}</span>
        </button>
        <button
          type="button"
          onClick={onTriggerCodeBlack}
          className="flex min-h-[34px] items-center gap-1.5 rounded-full border border-red-400/30 bg-red-500/10 px-3 text-[11px] font-medium text-red-200 hover:bg-red-500/20 transition-colors"
        >
          <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Code Black</span>
        </button>
      </div>

      {/* Input & Controls */}
      <form onSubmit={handleSubmit} className="mt-3 flex items-center gap-2.5">
        <button
          type="button"
          onClick={handleTogglePushToTalk}
          disabled={isStreaming}
          className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full border transition-all focus-visible:outline-2 focus-visible:outline-teal-400 ${
            isListening
              ? 'border-amber-300 bg-amber-400 text-slate-950 shadow-[0_0_20px_rgba(245,166,35,0.45)]'
              : speechRecAvailable
                ? 'border-white/15 bg-white/[0.06] text-teal-300 hover:border-teal-300/50 hover:bg-teal-400/15'
                : 'border-white/10 bg-white/[0.03] text-slate-500'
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
          className="h-12 min-w-0 flex-1 rounded-2xl border border-white/10 bg-black/30 px-4 text-sm text-slate-100 placeholder:text-slate-500 focus:border-teal-300/55 focus:outline-none disabled:opacity-60"
        />

        <button
          type="submit"
          disabled={!input.trim() || isStreaming}
          className="hud-chamfer-btn flex h-12 min-w-[54px] shrink-0 items-center justify-center gap-2 bg-gradient-to-r from-teal-400 to-teal-300 px-5 text-sm font-semibold text-slate-950 transition-all hover:brightness-105 disabled:cursor-not-allowed disabled:bg-white/[0.06] disabled:from-white/[0.06] disabled:to-white/[0.06] disabled:text-slate-500 disabled:shadow-none"
          aria-label="Send message"
        >
          <Send className="h-4 w-4" aria-hidden="true" />
          <span className="hidden sm:inline font-display">Send</span>
        </button>
      </form>
    </section>
  );
};
