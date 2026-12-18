import { Component, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  Cpu,
  LayoutDashboard,
  Settings,
  Smartphone,
  Terminal,
  X,
} from 'lucide-react';
import { AppControlView } from './components/AppControlView';
import { AutomationView } from './components/AutomationView';
import { CommandDock, type CommandEntry } from './components/CommandDock';
import { DeveloperConsole } from './components/DeveloperConsole';
import { HeaderBar } from './components/HeaderBar';
import { MemoryView } from './components/MemoryView';
import { ModuleCardsGrid } from './components/ModuleCardsGrid';
import { ModuleDetailView } from './components/ModuleDetailView';
import { NexusCoreOrb } from './components/NexusCoreOrb';
import { SchedulesView } from './components/SchedulesView';
import { SettingsView } from './components/SettingsView';
import { VisionView } from './components/VisionView';
import {
  createLogEntry,
  fetchServerStatus,
  probeDeviceTelemetry,
  probePermissions,
} from './core/diagnostics';
import {
  cancelNativeAlarm,
  isNativeAndroidApk,
  openNativeAccessibilitySettings,
  requestNativeOverlayPermission,
  requestNativeRuntimePermission,
  requestNativeWriteSettingsPermission,
  scheduleNativeAlarm,
} from './core/nativeBridge';
import {
  applyThemeVariables,
  loadSettings,
  resetSettings,
  saveSettings,
} from './core/settingsStore';
import type {
  AssistantState,
  AutomationRoutine,
  DeviceTelemetry,
  DiagnosticLogEntry,
  MemoryCategory,
  MemoryEntry,
  ModuleId,
  NavSection,
  NexusSettings,
  PermissionSnapshot,
  RepeatRule,
  RoutineExecutionLog,
  ScheduleReminder,
  SystemStatusResponse,
} from './core/types';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import {
  BUILTIN_ANDROID_SHORTCUTS,
  loadCustomShortcuts,
  saveCustomShortcuts,
  type AppShortcut,
} from './modules/android/phoneControlService';
import {
  loadRoutineLogs,
  loadRoutines,
  saveRoutineLogs,
  saveRoutines,
} from './modules/automation/automationService';
import {
  buildMemoryContextForAI,
  createMemoryEntry,
  loadMemories,
  persistAllMemories,
} from './modules/memory/memoryService';
import {
  computeNextOccurrence,
  createReminder,
  findDueReminders,
  loadReminders,
  saveReminders,
  sortReminders,
} from './modules/schedules/scheduleService';
import { speakText } from './modules/voice/voiceService';

const NAV_ITEMS: {
  id: NavSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'phone', label: 'Phone', icon: Smartphone },
  { id: 'modules', label: 'Modules', icon: Cpu },
  { id: 'console', label: 'Console', icon: Terminal },
  { id: 'settings', label: 'Settings', icon: Settings },
];

type ModuleWorkspaceTab = 'vision' | 'memory' | 'schedules' | 'automation' | 'specs';

const MODULE_TABS: { id: ModuleWorkspaceTab; label: string }[] = [
  { id: 'vision', label: 'Vision' },
  { id: 'memory', label: 'Memory' },
  { id: 'schedules', label: 'Schedules' },
  { id: 'automation', label: 'Automation' },
  { id: 'specs', label: 'Specs & APK' },
];

class ViewErrorBoundary extends Component<
  { viewKey: string; onResetView: () => void; children: ReactNode },
  { errorMessage: string | null }
> {
  state = { errorMessage: null as string | null };

  static getDerivedStateFromError(error: Error) {
    return { errorMessage: error?.message || 'Unexpected UI error.' };
  }

  componentDidUpdate(prevProps: { viewKey: string }) {
    if (prevProps.viewKey !== this.props.viewKey && this.state.errorMessage) {
      this.setState({ errorMessage: null });
    }
  }

  render() {
    if (this.state.errorMessage) {
      return (
        <div className="nexus-panel rounded-2xl p-5 space-y-3 text-xs text-red-200 border border-red-400/35">
          <p className="font-display text-sm font-semibold text-red-100">
            View failed to render
          </p>
          <p className="text-red-200/90">{this.state.errorMessage}</p>
          <button
            type="button"
            onClick={() => {
              this.setState({ errorMessage: null });
              this.props.onResetView();
            }}
            className="min-h-[40px] rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950"
          >
            Return to Dashboard
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const isOnline = useOnlineStatus();
  const [activeNav, setActiveNav] = useState<NavSection>('dashboard');
  const [selectedModule, setSelectedModule] = useState<ModuleId | null>('vision');
  const [moduleTab, setModuleTab] = useState<ModuleWorkspaceTab>('vision');
  const [coreState, setCoreState] = useState<AssistantState>('idle');
  const [settings, setSettings] = useState<NexusSettings>(() => loadSettings());

  // Stage 4: Shortcuts
  const [customShortcuts, setCustomShortcuts] = useState<AppShortcut[]>(() =>
    loadCustomShortcuts()
  );
  const allShortcuts = useMemo(
    () => [...customShortcuts, ...BUILTIN_ANDROID_SHORTCUTS],
    [customShortcuts]
  );

  // Stage 5: Local Memory Vault
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [memoryBackend, setMemoryBackend] = useState<'IndexedDB' | 'localStorage'>(
    'IndexedDB'
  );
  const memoryContext = useMemo(
    () => buildMemoryContextForAI(memories),
    [memories]
  );

  // Stage 6: Schedules & Automation
  const [reminders, setReminders] = useState<ScheduleReminder[]>(() =>
    loadReminders()
  );
  const [dueAlerts, setDueAlerts] = useState<ScheduleReminder[]>([]);
  const [routines, setRoutines] = useState<AutomationRoutine[]>(() =>
    loadRoutines()
  );
  const [routineLogs, setRoutineLogs] = useState<RoutineExecutionLog[]>(() =>
    loadRoutineLogs()
  );
  const [notifPermission, setNotifPermission] = useState<string>(() =>
    typeof window !== 'undefined' && 'Notification' in window
      ? Notification.permission
      : 'unsupported'
  );

  const [telemetry, setTelemetry] = useState<DeviceTelemetry | null>(null);
  const [permissions, setPermissions] = useState<PermissionSnapshot[]>([]);
  const [serverStatus, setServerStatus] = useState<SystemStatusResponse | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [logs, setLogs] = useState<DiagnosticLogEntry[]>(() => [
    createLogEntry(
      'info',
      'NEXUS',
      'Stages 1–6 active: AI, Male Voice, Phone Control, Memory, Vision, Schedules & Routines initialized.'
    ),
  ]);

  const [commandHistory, setCommandHistory] = useState<CommandEntry[]>(() => [
    {
      id: 'welcome-1',
      role: 'nexus',
      text: 'NEXUS is online with all 6 stages active. Speak or type to chat, open apps ("open YouTube"), save memories ("remember that ..."), or set reminders ("remind me in 10 minutes to ...").',
      timestamp: new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }),
    },
  ]);

  const appendLog = useCallback(
    (level: DiagnosticLogEntry['level'], source: string, message: string) => {
      setLogs((prev) => [createLogEntry(level, source, message), ...prev].slice(0, 80));
    },
    []
  );

  const refreshProbes = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const [dev, perms, srv] = await Promise.all([
        probeDeviceTelemetry(),
        probePermissions(),
        fetchServerStatus(),
      ]);
      setTelemetry(dev);
      setPermissions(perms);
      setServerStatus(srv.data);
      setServerError(srv.error);
      if ('Notification' in window) {
        setNotifPermission(Notification.permission);
      }

      if (srv.error) {
        appendLog('warn', 'ServerProbe', `Backend check returned: ${srv.error}`);
      } else {
        appendLog('info', 'Diagnostics', 'Refreshed device telemetry and permission probes.');
      }
    } finally {
      setIsRefreshing(false);
    }
  }, [appendLog]);

  useEffect(() => {
    applyThemeVariables(settings);
    saveSettings(settings);
  }, [settings]);

  useEffect(() => {
    saveCustomShortcuts(customShortcuts);
  }, [customShortcuts]);

  useEffect(() => {
    saveReminders(reminders);
  }, [reminders]);

  useEffect(() => {
    saveRoutines(routines);
  }, [routines]);

  useEffect(() => {
    saveRoutineLogs(routineLogs);
  }, [routineLogs]);

  useEffect(() => {
    void loadMemories().then(({ entries, backend }) => {
      setMemories(entries);
      setMemoryBackend(backend);
    });
  }, []);

  useEffect(() => {
    void refreshProbes();
  }, [refreshProbes]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [activeNav]);

  // Stage 6 live reminder checker (every 12 seconds while NEXUS is active)
  useEffect(() => {
    const checkDue = () => {
      setReminders((prev) => {
        const due = findDueReminders(prev, new Date());
        if (due.length === 0) return prev;

        setDueAlerts((current) => {
          const seen = new Set(current.map((a) => a.id));
          return [...due.filter((d) => !seen.has(d.id)), ...current];
        });

        for (const rem of due) {
          if (
            'Notification' in window &&
            Notification.permission === 'granted'
          ) {
            try {
              new Notification(`NEXUS Reminder: ${rem.title}`, {
                body: rem.note || 'Scheduled reminder is due now.',
                icon: '/pwa-192x192.png',
              });
            } catch {
              // Ignore notification errors in restricted contexts
            }
          }
          appendLog('info', 'Schedules', `Reminder due: "${rem.title}"`);
        }

        if (settings.autoSpeakResponses) {
          const first = due[0];
          speakText({
            text: `Reminder due: ${first.title}.`,
            language: settings.speechLanguage,
            rate: settings.ttsRate,
            pitch: settings.ttsPitch,
            ttsEngine: settings.ttsEngine,
            geminiVoice: settings.geminiVoice,
            voiceProfile: settings.voiceProfile,
            selectedVoiceURI: settings.selectedVoiceURI,
            preferMale: settings.voiceProfile !== 'custom',
          });
        }

        const dueIds = new Set(due.map((d) => d.id));
        return prev.map((r) =>
          dueIds.has(r.id) ? { ...r, notifiedForDueAt: r.dueAt } : r
        );
      });
    };

    checkDue();
    const timer = window.setInterval(checkDue, 12_000);
    return () => window.clearInterval(timer);
  }, [
    appendLog,
    settings.autoSpeakResponses,
    settings.geminiVoice,
    settings.selectedVoiceURI,
    settings.speechLanguage,
    settings.ttsEngine,
    settings.ttsPitch,
    settings.ttsRate,
    settings.voiceProfile,
  ]);

  const handleUpdateSettings = (partial: Partial<NexusSettings>) => {
    setSettings((prev) => ({ ...prev, ...partial }));
    appendLog('info', 'Settings', `Updated ${Object.keys(partial).join(', ')}.`);
  };

  const handleResetSettings = () => {
    const defaults = resetSettings();
    setSettings(defaults);
    appendLog('info', 'Settings', 'Restored default NEXUS settings.');
  };

  const handleAddCustomShortcut = (shortcut: AppShortcut) => {
    setCustomShortcuts((prev) => [shortcut, ...prev]);
  };

  const handleRemoveCustomShortcut = (id: string) => {
    setCustomShortcuts((prev) => prev.filter((item) => item.id !== id));
    appendLog('info', 'AppControl', 'Removed custom app shortcut.');
  };

  // Stage 5 Memory handlers
  const handleAddMemory = (
    title: string,
    content: string,
    category: MemoryCategory,
    pinned = false
  ) => {
    const entry = createMemoryEntry({ title, content, category, pinned });
    setMemories((prev) => {
      const next = [entry, ...prev];
      void persistAllMemories(next);
      return next;
    });
  };

  const handleUpdateMemory = (updated: MemoryEntry) => {
    setMemories((prev) => {
      const next = prev.map((m) => (m.id === updated.id ? updated : m));
      void persistAllMemories(next);
      return next;
    });
  };

  const handleDeleteMemory = (id: string) => {
    setMemories((prev) => {
      const next = prev.filter((m) => m.id !== id);
      void persistAllMemories(next);
      return next;
    });
  };

  const handleImportMemories = (imported: MemoryEntry[]) => {
    setMemories((prev) => {
      const existingIds = new Set(prev.map((m) => m.id));
      const merged = [
        ...imported.filter((item) => !existingIds.has(item.id)),
        ...prev,
      ];
      void persistAllMemories(merged);
      return merged;
    });
  };

  const handleClearMemories = () => {
    setMemories([]);
    void persistAllMemories([]);
    appendLog('warn', 'Memory', 'Cleared all local memory records.');
  };

  // Stage 6 Schedule handlers
  const handleAddReminder = (
    title: string,
    dueAt: string,
    repeat: RepeatRule,
    note = ''
  ) => {
    const item = createReminder({ title, dueAt, repeat, note });
    setReminders((prev) => sortReminders([item, ...prev]));
    scheduleNativeAlarm(item.id, item.title, item.note, item.dueAt);
    appendLog('info', 'Schedules', `Created reminder "${item.title}".`);
  };

  const handleToggleReminderComplete = (id: string) => {
    setDueAlerts((prev) => prev.filter((a) => a.id !== id));
    setReminders((prev) => {
      const next: ScheduleReminder[] = [];
      for (const rem of prev) {
        if (rem.id !== id) {
          next.push(rem);
          continue;
        }
        const nextOcc = !rem.completed
          ? computeNextOccurrence(rem.dueAt, rem.repeat)
          : null;
        if (nextOcc) {
          scheduleNativeAlarm(rem.id, rem.title, rem.note, nextOcc);
          next.push({
            ...rem,
            dueAt: nextOcc,
            completed: false,
            notifiedForDueAt: undefined,
          });
        } else {
          cancelNativeAlarm(rem.id);
          next.push({ ...rem, completed: !rem.completed });
        }
      }
      return sortReminders(next);
    });
  };

  const handleSnoozeReminder = (id: string, minutes: number) => {
    setDueAlerts((prev) => prev.filter((a) => a.id !== id));
    const snoozedDue = new Date(Date.now() + minutes * 60_000).toISOString();
    setReminders((prev) =>
      sortReminders(
        prev.map((r) => {
          if (r.id !== id) return r;
          scheduleNativeAlarm(r.id, r.title, r.note, snoozedDue);
          return { ...r, dueAt: snoozedDue, notifiedForDueAt: undefined };
        })
      )
    );
    appendLog('info', 'Schedules', `Snoozed reminder by ${minutes} minutes.`);
  };

  const handleDeleteReminder = (id: string) => {
    cancelNativeAlarm(id);
    setDueAlerts((prev) => prev.filter((a) => a.id !== id));
    setReminders((prev) => prev.filter((r) => r.id !== id));
  };

  const handleClearCompletedReminders = () => {
    setReminders((prev) => prev.filter((r) => !r.completed));
  };

  // Stage 6 Automation handlers
  const handleAddRoutine = (routine: AutomationRoutine) => {
    setRoutines((prev) => [routine, ...prev]);
  };

  const handleDeleteRoutine = (id: string) => {
    setRoutines((prev) => prev.filter((r) => r.id !== id));
  };

  const handleRecordRoutineRun = (routineId: string, log: RoutineExecutionLog) => {
    setRoutines((prev) =>
      prev.map((r) =>
        r.id === routineId ? { ...r, lastRunAt: log.timestamp } : r
      )
    );
    setRoutineLogs((prev) => [log, ...prev].slice(0, 30));
  };

  const handleNavigate = (section: NavSection, moduleId?: ModuleId) => {
    setActiveNav(section);
    if (moduleId) {
      setSelectedModule(moduleId);
      if (
        moduleId === 'vision' ||
        moduleId === 'memory' ||
        moduleId === 'schedules' ||
        moduleId === 'automation'
      ) {
        setModuleTab(moduleId);
      }
    }
  };

  const handleSelectModule = (id: ModuleId) => {
    setSelectedModule(id);
    if (id === 'ai-chat') {
      setActiveNav('dashboard');
      return;
    }
    if (id === 'app-control') {
      setActiveNav('phone');
      appendLog('info', 'Navigation', 'Opened Stage 4 Phone & App Control.');
      return;
    }
    setModuleTab(id);
    setActiveNav('modules');
    appendLog('info', 'Navigation', `Opened ${id} workspace.`);
  };

  const handleTestPermission = async (permissionId: string) => {
    try {
      if (permissionId === 'overlay' && isNativeAndroidApk()) {
        requestNativeOverlayPermission();
        appendLog('info', 'Permissions', 'Opened Android Display Over Other Apps settings.');
      } else if (permissionId === 'accessibility' && isNativeAndroidApk()) {
        openNativeAccessibilitySettings();
        appendLog('info', 'Permissions', 'Opened Android Accessibility settings.');
      } else if (permissionId === 'write_settings' && isNativeAndroidApk()) {
        requestNativeWriteSettingsPermission();
        appendLog('info', 'Permissions', 'Opened Android Modify System Settings permission.');
      } else if (
        isNativeAndroidApk() &&
        (permissionId === 'microphone' ||
          permissionId === 'camera' ||
          permissionId === 'notifications' ||
          permissionId === 'call')
      ) {
        const alreadyGranted = requestNativeRuntimePermission(permissionId);
        appendLog(
          'info',
          'Permissions',
          alreadyGranted
            ? `${permissionId} permission is already granted.`
            : `Requested Android ${permissionId} permission.`
        );
      } else if (permissionId === 'notifications' && 'Notification' in window) {
        const result = await Notification.requestPermission();
        setNotifPermission(result);
        appendLog('info', 'Permissions', `Notification permission: ${result}`);
      } else if (permissionId === 'microphone' && navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((t) => t.stop());
        appendLog('info', 'Permissions', 'Microphone permission granted and test stream closed.');
      } else if (permissionId === 'camera' && navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        stream.getTracks().forEach((t) => t.stop());
        appendLog('info', 'Permissions', 'Camera permission granted and test stream closed.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Permission request rejected';
      appendLog('error', 'Permissions', `${permissionId}: ${msg}`);
    }
    void refreshProbes();
  };

  const activeReminderCount = reminders.filter((r) => !r.completed).length;

  return (
    <div className="min-h-screen bg-[#060B16] text-slate-100 flex flex-col">
      {/* Subtle atmospheric radial depth */}
      <div
        className="pointer-events-none fixed inset-0 z-0"
        style={{
          background:
            'radial-gradient(circle at 50% 0%, rgba(37, 99, 235, 0.14) 0%, rgba(6, 11, 22, 0) 58%)',
        }}
        aria-hidden="true"
      />

      <HeaderBar
        isOnline={isOnline}
        onOpenSettings={() => setActiveNav('settings')}
        onLogoClick={() => setActiveNav('dashboard')}
        onLogEvent={appendLog}
      />

      <div className="relative z-10 mx-auto flex w-full max-w-7xl flex-1 gap-6 px-4 pt-5 pb-24 sm:px-6 lg:pb-8">
        {/* Desktop Sidebar Navigation */}
        <aside
          aria-label="Primary Navigation"
          className="hidden lg:flex lg:w-60 lg:shrink-0 lg:flex-col lg:gap-1.5"
        >
          <div className="nexus-panel sticky top-20 rounded-2xl p-3 space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeNav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveNav(item.id)}
                  className={`flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-sky-500/18 text-sky-100 border border-sky-400/35'
                      : 'text-slate-400 hover:bg-slate-800/50 hover:text-slate-100 border border-transparent'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              );
            })}

            <div className="mt-4 border-t border-slate-800/80 pt-3 px-2 text-[11px] leading-relaxed text-slate-400">
              <p className="font-medium text-slate-300">Stages 1–6 Complete</p>
              <p className="mt-0.5">AI · Voice · Phone · Vision · Memory · Routines</p>
            </div>
          </div>
        </aside>

        {/* Main Viewport */}
        <main className="min-w-0 flex-1 space-y-6">
          {/* Live Due Reminder Alert Banner */}
          {dueAlerts.length > 0 && (
            <div className="space-y-2" role="status">
              {dueAlerts.map((alert) => (
                <div
                  key={alert.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-sky-400/45 bg-sky-500/15 px-4 py-3 text-xs text-sky-100"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Bell className="h-4 w-4 shrink-0 text-sky-300" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="font-semibold truncate">
                        Reminder Due: {alert.title}
                      </p>
                      {alert.note && (
                        <p className="text-sky-200/80 truncate">{alert.note}</p>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleSnoozeReminder(alert.id, 10)}
                      className="min-h-[34px] rounded-lg border border-sky-300/40 px-2.5 text-[11px] font-medium hover:bg-sky-500/20"
                    >
                      Snooze 10m
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleReminderComplete(alert.id)}
                      className="min-h-[34px] rounded-lg bg-sky-400 px-3 text-[11px] font-semibold text-slate-950 hover:bg-sky-300"
                    >
                      Complete
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDueAlerts((prev) => prev.filter((a) => a.id !== alert.id))
                      }
                      aria-label="Dismiss reminder alert"
                      className="text-sky-200 hover:text-white"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <ViewErrorBoundary
            viewKey={activeNav}
            onResetView={() => setActiveNav('dashboard')}
          >
          {activeNav === 'dashboard' && (
            <>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-12 items-stretch">
                <div className="xl:col-span-5">
                  <NexusCoreOrb
                    state={coreState}
                    density={settings.coreDensity}
                    onCycleState={(next) => {
                      setCoreState(next);
                      appendLog('info', 'CoreOrb', `Previewed core state: ${next}`);
                    }}
                  />
                </div>
                <div className="xl:col-span-7 flex flex-col">
                  <CommandDock
                    coreState={coreState}
                    selectedModel={settings.selectedModel}
                    thinkingLevel={settings.thinkingLevel}
                    ttsEngine={settings.ttsEngine}
                    geminiVoice={settings.geminiVoice}
                    voiceProfile={settings.voiceProfile}
                    selectedVoiceURI={settings.selectedVoiceURI}
                    speechLanguage={settings.speechLanguage}
                    ttsRate={settings.ttsRate}
                    ttsPitch={settings.ttsPitch}
                    autoSpeakResponses={settings.autoSpeakResponses}
                    geminiReady={serverStatus ? serverStatus.geminiKeyConfigured : null}
                    shortcuts={allShortcuts}
                    requireConfirmationForActions={settings.requireConfirmationForActions}
                    shareMemoryWithAI={settings.shareMemoryWithAI}
                    memoryContext={memoryContext}
                    history={commandHistory}
                    onSetCoreState={setCoreState}
                    onSetHistory={setCommandHistory}
                    onToggleAutoSpeak={() =>
                      handleUpdateSettings({
                        autoSpeakResponses: !settings.autoSpeakResponses,
                      })
                    }
                    onSaveMemory={(title, content, category) =>
                      handleAddMemory(title, content, category, false)
                    }
                    onAddQuickReminder={(title, dueAt, repeat) =>
                      handleAddReminder(title, dueAt, repeat)
                    }
                    onNavigate={handleNavigate}
                    onLogEvent={appendLog}
                  />
                </div>
              </div>

              <ModuleCardsGrid onSelectModule={handleSelectModule} />

              <DeveloperConsole
                isOnline={isOnline}
                settings={settings}
                telemetry={telemetry}
                permissions={permissions}
                serverStatus={serverStatus}
                serverError={serverError}
                logs={logs.slice(0, 6)}
                isRefreshing={isRefreshing}
                onRefresh={() => void refreshProbes()}
                onClearLogs={() => setLogs([])}
                onTestPermission={(id) => void handleTestPermission(id)}
              />
            </>
          )}

          {activeNav === 'phone' && (
            <AppControlView
              customShortcuts={customShortcuts}
              requireConfirmation={settings.requireConfirmationForActions}
              onAddCustomShortcut={handleAddCustomShortcut}
              onRemoveCustomShortcut={handleRemoveCustomShortcut}
              onLogEvent={appendLog}
            />
          )}

          {activeNav === 'modules' && (
            <div className="space-y-4">
              <div
                className="flex flex-wrap gap-1.5 rounded-2xl border border-slate-800/80 bg-[#060B16]/75 p-1.5"
                role="tablist"
                aria-label="NEXUS Module Workspaces"
              >
                {MODULE_TABS.map((tab) => {
                  const active = moduleTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setModuleTab(tab.id)}
                      className={`min-h-[40px] flex-1 rounded-xl px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-sky-500/20 text-sky-100 border border-sky-400/40'
                          : 'text-slate-400 hover:text-slate-200 border border-transparent'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              {moduleTab === 'vision' && (
                <VisionView
                  selectedModel={settings.selectedModel}
                  thinkingLevel={settings.thinkingLevel}
                  allowVisionUploads={settings.allowVisionUploads}
                  ttsEngine={settings.ttsEngine}
                  geminiVoice={settings.geminiVoice}
                  voiceProfile={settings.voiceProfile}
                  selectedVoiceURI={settings.selectedVoiceURI}
                  speechLanguage={settings.speechLanguage}
                  ttsRate={settings.ttsRate}
                  ttsPitch={settings.ttsPitch}
                  onEnableVisionUploads={(enabled) =>
                    handleUpdateSettings({ allowVisionUploads: enabled })
                  }
                  onSaveToMemory={(title, content, category) =>
                    handleAddMemory(title, content, category, false)
                  }
                  onLogEvent={appendLog}
                />
              )}

              {moduleTab === 'memory' && (
                <MemoryView
                  memories={memories}
                  storageBackend={memoryBackend}
                  shareMemoryWithAI={settings.shareMemoryWithAI}
                  onToggleShareMemory={(enabled) =>
                    handleUpdateSettings({ shareMemoryWithAI: enabled })
                  }
                  onAddMemory={handleAddMemory}
                  onUpdateMemory={handleUpdateMemory}
                  onDeleteMemory={handleDeleteMemory}
                  onImportMemories={handleImportMemories}
                  onClearMemories={handleClearMemories}
                  onLogEvent={appendLog}
                />
              )}

              {moduleTab === 'schedules' && (
                <SchedulesView
                  reminders={reminders}
                  notificationPermission={notifPermission}
                  onRequestNotificationPermission={() =>
                    void handleTestPermission('notifications')
                  }
                  onAddReminder={handleAddReminder}
                  onToggleComplete={handleToggleReminderComplete}
                  onSnoozeReminder={handleSnoozeReminder}
                  onDeleteReminder={handleDeleteReminder}
                  onClearCompleted={handleClearCompletedReminders}
                />
              )}

              {moduleTab === 'automation' && (
                <AutomationView
                  routines={routines}
                  logs={routineLogs}
                  shortcuts={allShortcuts}
                  activeReminderCount={activeReminderCount}
                  selectedModel={settings.selectedModel}
                  thinkingLevel={settings.thinkingLevel}
                  ttsEngine={settings.ttsEngine}
                  geminiVoice={settings.geminiVoice}
                  voiceProfile={settings.voiceProfile}
                  selectedVoiceURI={settings.selectedVoiceURI}
                  speechLanguage={settings.speechLanguage}
                  ttsRate={settings.ttsRate}
                  ttsPitch={settings.ttsPitch}
                  onAddRoutine={handleAddRoutine}
                  onDeleteRoutine={handleDeleteRoutine}
                  onRecordRun={handleRecordRoutineRun}
                  onClearLogs={() => setRoutineLogs([])}
                  onLogEvent={appendLog}
                />
              )}

              {moduleTab === 'specs' && (
                <ModuleDetailView
                  selectedModuleId={selectedModule}
                  onSelectModule={setSelectedModule}
                  onNavigate={handleNavigate}
                />
              )}
            </div>
          )}

          {activeNav === 'console' && (
            <DeveloperConsole
              isOnline={isOnline}
              settings={settings}
              telemetry={telemetry}
              permissions={permissions}
              serverStatus={serverStatus}
              serverError={serverError}
              logs={logs}
              isRefreshing={isRefreshing}
              onRefresh={() => void refreshProbes()}
              onClearLogs={() => setLogs([])}
              onTestPermission={(id) => void handleTestPermission(id)}
            />
          )}

          {activeNav === 'settings' && (
            <SettingsView
              settings={settings}
              permissions={permissions}
              serverStatus={serverStatus}
              onUpdateSettings={handleUpdateSettings}
              onResetSettings={handleResetSettings}
              onNavigateToConsole={() => setActiveNav('console')}
              onRefreshServer={() => void refreshProbes()}
            />
          )}
          </ViewErrorBoundary>
        </main>
      </div>

      {/* Mobile Thumb-Zone Bottom Tab Bar */}
      <nav
        aria-label="Mobile Navigation"
        className="fixed bottom-0 left-0 right-0 z-40 border-t border-slate-800/90 bg-[#060B16]/92 backdrop-blur-md pb-safe lg:hidden"
      >
        <div className="mx-auto grid h-16 max-w-lg grid-cols-5 items-center">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveNav(item.id)}
                className={`flex min-h-[48px] flex-col items-center justify-center gap-1 text-[10px] font-medium transition-colors ${
                  active ? 'text-sky-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
                <span className="whitespace-nowrap">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
