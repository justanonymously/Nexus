export type AssistantState = 'idle' | 'listening' | 'thinking' | 'speaking' | 'error';

export type NavSection = 'dashboard' | 'phone' | 'modules' | 'console' | 'settings';

export type ModuleId =
  | 'ai-chat'
  | 'app-control'
  | 'vision'
  | 'memory'
  | 'automation'
  | 'schedules';

export type AccentPresetId = 'cyan-arc' | 'electric-blue' | 'ice-cobalt';

export type GeminiModelId = 'gemini-4-hydrogen' | 'gemini-3.5-flash-lite';
export type ThinkingLevelPreset = 'low' | 'medium' | 'high';
export type VoiceProfilePreset = 'jarvis-male' | 'synthetic-robotic' | 'custom';
export type TtsEngineMode = 'gemini-male' | 'device-tts';
export type GeminiMaleVoice = 'Charon' | 'Fenrir' | 'Puck';

export interface NexusSettings {
  accentPreset: AccentPresetId;
  reducedMotion: boolean;
  coreDensity: 'minimal' | 'standard' | 'detailed';
  panelOpacity: number; // 0.55 to 0.90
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
  requireConfirmationForActions: boolean;
  shareMemoryWithAI: boolean;
  allowVisionUploads: boolean;
  developerDiagnosticsEnabled: boolean;
}

export type PermissionCheckState =
  | 'granted'
  | 'denied'
  | 'prompt'
  | 'unsupported'
  | 'native-only';

export interface PermissionSnapshot {
  id: string;
  label: string;
  androidEquivalent: string;
  state: PermissionCheckState;
  requiredFor: string;
  canTestInBrowser: boolean;
}

export interface DiagnosticLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  source: string;
  message: string;
}

export interface SystemStatusResponse {
  service: string;
  stage: number;
  serverOnline: boolean;
  geminiKeyConfigured: boolean;
  aiEndpointReady: boolean;
  aiStageNote: string;
  timestamp: string;
}

export interface DeviceTelemetry {
  online: boolean;
  standaloneMode: boolean;
  platformLabel: string;
  speechRecognitionSupported: boolean;
  speechSynthesisSupported: boolean;
  notificationsSupported: boolean;
  cameraSupported: boolean;
  batteryLevel: number | null;
  batteryCharging: boolean | null;
  connectionType: string | null;
  indexedDbSupported: boolean;
}

export interface NexusModuleDescriptor {
  id: ModuleId;
  title: string;
  stage: number;
  stageLabel: string;
  status: 'active' | 'in-development' | 'requires-native-android';
  summary: string;
  pwaCapabilities: string[];
  nativeAndroidRequirements: string[];
  permissionsNeeded: string[];
}

export type MemoryCategory = 'preference' | 'note' | 'fact' | 'vision';

export interface MemoryEntry {
  id: string;
  title: string;
  content: string;
  category: MemoryCategory;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export type RepeatRule = 'once' | 'daily' | 'weekdays' | 'weekly';

export interface ScheduleReminder {
  id: string;
  title: string;
  note: string;
  dueAt: string; // ISO string
  repeat: RepeatRule;
  completed: boolean;
  notifiedForDueAt?: string;
  createdAt: string;
}

export type RoutineStepKind =
  | 'device-telemetry'
  | 'ai-summary'
  | 'speak-briefing'
  | 'haptic-cue'
  | 'open-shortcut';

export interface RoutineStep {
  id: string;
  kind: RoutineStepKind;
  label: string;
  param?: string;
}

export interface AutomationRoutine {
  id: string;
  name: string;
  description: string;
  triggerLabel: string;
  steps: RoutineStep[];
  lastRunAt?: string;
  isBuiltin?: boolean;
}

export interface RoutineExecutionLog {
  id: string;
  routineId: string;
  routineName: string;
  timestamp: string;
  status: 'completed' | 'cancelled' | 'partial';
  summary: string;
}

