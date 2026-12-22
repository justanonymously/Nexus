export type AssistantState =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'executing'
  | 'speaking'
  | 'success'
  | 'error'
  | 'offline';

export type NavSection =
  | 'home'
  | 'skills'
  | 'macros'
  | 'memory'
  | 'settings'
  | 'dashboard'
  | 'phone'
  | 'modules'
  | 'console';

export type ModuleId =
  | 'ai-chat'
  | 'app-control'
  | 'vision'
  | 'memory'
  | 'automation'
  | 'schedules';

export type AccentPresetId = 'cyan-arc' | 'electric-blue' | 'ice-cobalt' | 'grayscale' | 'smoked-glass';
export type AnimationIntensity = 'low' | 'balanced' | 'high';
export type ThemeMode = 'dark' | 'amoled' | 'light' | 'system';
export type OrbShapePreset = 'sphere' | 'ring' | 'hex' | 'pulse';
export type CoreAppearanceId = 'default' | 'reactive-3d';
export type CoreRenderQuality = 'auto' | 'low' | 'balanced' | 'high';
export type CustomizationPresetId = 'jarvis' | 'minimal' | 'cyberpunk' | 'amoled' | 'professional' | 'custom';
export type PersonalityTone = 'jarvis' | 'analytical' | 'concise' | 'warm' | 'witty';
export type ResponseVerbosity = 'short' | 'balanced' | 'detailed';

export interface DashboardWidgetConfig {
  id: 'orb' | 'voice' | 'quick-actions' | 'status' | 'memory-peek' | 'tasks-peek';
  label: string;
  visible: boolean;
  size: 'compact' | 'normal' | 'large';
}

export interface NexusCustomPreset {
  id: string;
  name: string;
  createdAt: string;
  settings: Partial<NexusSettings>;
}

export type GeminiModelId = 'gemini-4-hydrogen' | 'gemini-3.5-flash-lite';
export type LocalModelId = 'gemma-4-e2b-it';
export type NexusModelId = GeminiModelId | LocalModelId;
export type HybridRoutingMode = 'local-only' | 'cloud-only' | 'intelligent' | 'manual';
export type ThinkingLevelPreset = 'low' | 'medium' | 'high';
export type VoiceProfilePreset = 'jarvis-male' | 'synthetic-robotic' | 'custom';
export type TtsEngineMode = 'gemini-male' | 'device-tts';
export type GeminiMaleVoice = 'Charon' | 'Fenrir' | 'Puck';
export type VoiceLanguageMode = 'auto' | 'en-US' | 'en-IN' | 'hi-IN';

export interface NexusSettings {
  schemaVersion?: number;
  accentPreset: AccentPresetId;
  themeMode: ThemeMode;
  activeCustomPresetId: CustomizationPresetId | string;
  customPrimaryColor: string;
  customSecondaryColor: string;
  customAmberColor: string;
  customBackgroundColor: string;
  glassBlurPx: number; // 0 to 40
  borderOpacity: number; // 0.04 to 0.35
  glowIntensity: number; // 0 to 1.6
  orbShape: OrbShapePreset;
  coreAppearance?: CoreAppearanceId;
  coreQuality?: CoreRenderQuality;
  orbSizeScale: number; // 0.75 to 1.25
  orbSpeedScale: number; // 0.4 to 1.8
  reducedMotion: boolean;
  animationIntensity: AnimationIntensity;
  coreDensity: 'minimal' | 'standard' | 'detailed';
  panelOpacity: number; // 0.35 to 0.92
  backgroundEnabled: boolean;
  backgroundId: string | null;
  backgroundBlur: number; // 0 to 24 px
  backgroundDim: number; // 0 to 85 %
  backgroundFit: 'cover' | 'contain';
  assistantName: string;
  personalityTone: PersonalityTone;
  responseVerbosity: ResponseVerbosity;
  customInstructions: string;
  proactiveEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  dashboardWidgets: DashboardWidgetConfig[];
  selectedModel: NexusModelId;
  routingMode: HybridRoutingMode;
  privateConversationMode: boolean;
  allowCloudHistoryUpload: boolean;
  requireCloudConsentOnFallback: boolean;
  thinkingLevel: ThinkingLevelPreset;
  ttsEngine: TtsEngineMode;
  geminiVoice: GeminiMaleVoice;
  voiceProfile: VoiceProfilePreset;
  selectedVoiceURI: string;
  speechLanguage: string;
  voiceLanguageMode: VoiceLanguageMode;
  voiceListeningMode: 'manual' | 'auto';
  voiceSilenceMs: number;
  voiceVadSensitivity: number;
  ttsRate: number;
  ttsPitch: number;
  ttsVolume: number;
  autoSpeakResponses: boolean;
  wakeWordEnabled: boolean;
  wakeWordPhrase: string;
  continuousVoiceMode: boolean;
  foregroundVoiceSessionEnabled: boolean;
  voiceConsentAccepted: boolean;
  requireConfirmationForActions: boolean;
  shareMemoryWithAI: boolean;
  autoLearnMemories: boolean;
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
  authRequired?: boolean;
  authConfigured?: boolean;
  authNeedsClaim?: boolean;
  authMode?: 'env-key' | 'claimed-passphrase' | 'unclaimed';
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

export type MemoryCategory =
  | 'preference'
  | 'note'
  | 'fact'
  | 'vision'
  | 'shortcut'
  | 'roblox'
  | 'macro'
  | 'behavioral'
  | 'goal'
  | 'project'
  | 'skill'
  | 'procedural'
  | 'app-context'
  | 'device-context'
  | 'insight'
  | 'correction'
  | 'workflow'
  | 'short-term'
  | 'event';

export type MemoryLayer =
  | 'working'
  | 'short-term'
  | 'long-term'
  | 'episodic'
  | 'semantic'
  | 'procedural'
  | 'project'
  | 'preference';

export type MemoryFactStatus =
  | 'confirmed-fact'
  | 'user-stated'
  | 'assumption'
  | 'temporary'
  | 'ai-conclusion';

export type MemoryExpirationPolicy =
  | 'never'
  | 'session'
  | '24h'
  | '7d'
  | '30d'
  | '90d'
  | 'custom';

export interface MemoryRelationship {
  targetId: string;
  relation: 'related-to' | 'depends-on' | 'supports' | 'contradicts' | 'supersedes' | 'part-of';
  weight: number; // 0..1
  updatedAt: string;
}

export interface VisualMemoryMetadata {
  sourceKind: 'camera' | 'screenshot' | 'gallery' | 'document' | 'comparison';
  mimeType: string;
  width?: number;
  height?: number;
  fingerprint: string;
  ocrText?: string;
  documentName?: string;
  conversationId?: string;
  userConfirmed: boolean;
}

export interface MemoryEntry {
  id: string;
  title: string;
  content: string;
  category: MemoryCategory;
  pinned: boolean;
  importance?: number; // 1-10
  confidence?: number; // 0-1
  source?: 'user' | 'auto-learned' | 'correction' | 'import' | 'system';
  tags?: string[];
  version?: number;
  expiresAt?: string;
  relatedIds?: string[];
  // Phase 4.5 optional extensions (fully backward compatible with v1)
  schemaVersion?: number;
  memoryLayer?: MemoryLayer;
  factStatus?: MemoryFactStatus;
  expirationPolicy?: MemoryExpirationPolicy;
  lastVerifiedAt?: string;
  projectId?: string;
  conversationId?: string;
  supersededById?: string;
  conflictsWithIds?: string[];
  outdated?: boolean;
  accessCount?: number;
  lastAccessedAt?: string;
  redacted?: boolean;
  relationships?: MemoryRelationship[];
  // Phase 5.0 optional visual/document reference metadata (no raw base64 stored)
  visualMetadata?: VisualMemoryMetadata;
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

export interface ChargingTelemetry {
  isCharging: boolean;
  batteryLevel: number;
  voltageMv: number;
  temperatureC: number;
  currentMa: number;
  chargeType: string;
  wattage: number;
  timestamp: number;
}

export interface SystemDiagnostics extends ChargingTelemetry {
  androidVersion: string;
  manufacturer: string;
  model: string;
  device: string;
  totalRamMb: number;
  availRamMb: number;
  usedRamMb: number;
  totalRomGb: number;
  freeRomGb: number;
  usedRomGb: number;
}

export interface AppUsageStat {
  name: string;
  packageName: string;
  minutes: number;
  formatted: string;
}

export interface InboxMessage {
  id: string;
  title: string;
  text: string;
  timestamp: number;
  isRead?: boolean;
  package: string;
}

export interface ArpDevice {
  ip: string;
  mac: string;
  device: string;
}

export interface StorageFileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  lastModified: number;
}

export interface ScreenNodeInfo {
  index: number;
  text: string;
  contentDescription: string;
  className: string;
  viewId: string;
  isClickable: boolean;
  isEditable: boolean;
  isScrollable: boolean;
  isCheckable: boolean;
  isEnabled: boolean;
  left: number;
  top: number;
  right: number;
  bottom: number;
  centerX: number;
  centerY: number;
}

export interface ScreenDump {
  packageName?: string;
  screenWidth?: number;
  screenHeight?: number;
  screenHash?: string;
  timestamp?: number;
  error?: string;
  nodes: ScreenNodeInfo[];
}

export interface AgentStepDecision {
  thought: string;
  action:
    | 'launch_app'
    | 'open_url'
    | 'click'
    | 'type'
    | 'scroll'
    | 'press_key'
    | 'clear_recents'
    | 'wait'
    | 'done'
    | 'fail';
  appName?: string;
  url?: string;
  x?: number;
  y?: number;
  text?: string;
  submit?: boolean;
  direction?: 'up' | 'down' | 'left' | 'right';
  key?: 'home' | 'back' | 'recents' | 'notifications';
  summary: string;
}

export interface LiveMonitorDecision {
  action: 'none' | 'click' | 'type' | 'scroll' | 'press_key' | 'launch_app' | 'open_url' | 'speak';
  x?: number;
  y?: number;
  text?: string;
  submit?: boolean;
  direction?: 'up' | 'down' | 'left' | 'right';
  key?: 'home' | 'back' | 'recents' | 'notifications';
  appName?: string;
  url?: string;
  reason: string;
}

export interface LiveMonitorConfig {
  enabled: boolean;
  directive: string;
  autoSkipAds: boolean;
  autoDismissPopups: boolean;
  speakAlerts: boolean;
}

export interface LiveMonitorLogEntry {
  id: string;
  timestamp: string;
  packageName: string;
  action: string;
  reason: string;
  mode: 'reflex' | 'ai' | 'info';
}

export interface MacroRecordedStep {
  type: 'click' | 'type' | 'scroll';
  label?: string;
  x?: number;
  y?: number;
  text?: string;
  direction?: 'up' | 'down' | 'left' | 'right';
  packageName?: string;
  viewId?: string;
  timestamp?: number;
}

export interface NexusMacro {
  id: string;
  name: string;
  createdAt: string;
  steps: MacroRecordedStep[];
}

export interface NexusProfile {
  coreIdentity: string;
  operatorProfile: string;
  agentProtocols: string;
  lastEvolvedAt?: string;
}

export type DecoupledTaskKind =
  | 'reminder'
  | 'memory'
  | 'whatsapp'
  | 'sms'
  | 'call'
  | 'youtube'
  | 'web_search'
  | 'open_app'
  | 'device'
  | 'save_file'
  | 'answer';

export interface DecoupledTask {
  kind: DecoupledTaskKind;
  title: string;
  content?: string;
  query?: string;
  phoneNumber?: string;
  minutesFromNow?: number;
  deviceAction?:
    | 'torch_on'
    | 'torch_off'
    | 'air_gestures_on'
    | 'air_gestures_off'
    | 'sentry_on'
    | 'sentry_off'
    | 'volume_up'
    | 'volume_down'
    | 'mute'
    | 'unmute'
    | 'none';
  value?: string;
  folder?: string;
  fileName?: string;
  answer?: string;
}

export interface AirGestureEventData {
  gesture: 'wave' | 'double_wave' | 'palm_hover' | string;
  durationMs: number;
  action: string;
  timestamp: number;
}

export interface SentryBreachEventData {
  timestamp: number;
  delta: number;
  base64: string;
  path: string;
}


