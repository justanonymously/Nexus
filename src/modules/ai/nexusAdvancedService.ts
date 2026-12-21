import {
  accessibilityClickAtNative,
  accessibilityClickTextNative,
  accessibilityScrollNative,
  accessibilityTypeTextNative,
  apiUrl,
  launchNativeAppByName,
  openNativeUrl,
  performNativeGlobalAction,
} from '../../core/nativeBridge';
import { getApiAuthHeaders, handleBackendUnauthorized } from '../../core/apiAuth';
import { runScreenAgentLoop, stopActiveAgent } from '../agent/screenAgentEngine';
import { replayMacro } from '../automation/macroService';
import type {
  AgentStepDecision,
  DecoupledTask,
  GeminiModelId,
  LiveMonitorConfig,
  LiveMonitorDecision,
  NexusMacro,
  NexusProfile,
  ScreenDump,
  ScreenNodeInfo,
} from '../../core/types';

const MACROS_STORAGE_KEY = 'nexus_recorded_macros_v1';
const PROFILE_STORAGE_KEY = 'nexus_evolving_profile_v1';
const LIVE_MONITOR_CONFIG_KEY = 'nexus_live_monitor_config_v1';

export const DEFAULT_LIVE_MONITOR_CONFIG: LiveMonitorConfig = {
  enabled: false,
  directive:
    'Auto-skip ads, dismiss annoying popups or permission prompts, and alert or assist if stuck.',
  autoSkipAds: true,
  autoDismissPopups: true,
  speakAlerts: true,
};

const DEFAULT_NEXUS_PROFILE: NexusProfile = {
  coreIdentity:
    'I am NEXUS — a crisp, autonomous personal Android intelligence running natively with direct device sensors, Accessibility vision, and local memory.',
  operatorProfile:
    'Primary operator on OPPO / ColorOS Android. Prefers direct execution, concise answers, and seamless multi-app control.',
  agentProtocols:
    '1. Execute unambiguous phone & hardware requests immediately.\n2. Confirm irreversible actions only when safety mode is enabled.\n3. Keep voice and chat briefings succinct and high-signal.',
};

export function loadLiveMonitorConfig(): LiveMonitorConfig {
  if (typeof window === 'undefined') return DEFAULT_LIVE_MONITOR_CONFIG;
  try {
    const raw = window.localStorage.getItem(LIVE_MONITOR_CONFIG_KEY);
    if (!raw) return DEFAULT_LIVE_MONITOR_CONFIG;
    const parsed = JSON.parse(raw) as Partial<LiveMonitorConfig>;
    return {
      ...DEFAULT_LIVE_MONITOR_CONFIG,
      ...parsed,
      enabled: false, // always start safe on fresh boot until user arms or toggles
      directive: parsed.directive?.trim() || DEFAULT_LIVE_MONITOR_CONFIG.directive,
    };
  } catch {
    return DEFAULT_LIVE_MONITOR_CONFIG;
  }
}

export function saveLiveMonitorConfig(config: LiveMonitorConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LIVE_MONITOR_CONFIG_KEY, JSON.stringify(config));
  } catch {
    // Ignore quota errors
  }
}

export function loadNexusProfile(): NexusProfile {
  if (typeof window === 'undefined') return DEFAULT_NEXUS_PROFILE;
  try {
    const raw = window.localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return DEFAULT_NEXUS_PROFILE;
    const parsed = JSON.parse(raw) as Partial<NexusProfile>;
    return {
      coreIdentity: parsed.coreIdentity?.trim() || DEFAULT_NEXUS_PROFILE.coreIdentity,
      operatorProfile: parsed.operatorProfile?.trim() || DEFAULT_NEXUS_PROFILE.operatorProfile,
      agentProtocols: parsed.agentProtocols?.trim() || DEFAULT_NEXUS_PROFILE.agentProtocols,
      lastEvolvedAt: parsed.lastEvolvedAt,
    };
  } catch {
    return DEFAULT_NEXUS_PROFILE;
  }
}

export function saveNexusProfile(profile: NexusProfile): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // Ignore storage quota errors
  }
}

export function buildProfileContextString(profile: NexusProfile): string {
  return [
    `[NEXUS Core]: ${profile.coreIdentity}`,
    `[Operator Profile]: ${profile.operatorProfile}`,
    `[Protocols]: ${profile.agentProtocols}`,
  ].join('\n');
}

export function loadMacros(): NexusMacro[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(MACROS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as NexusMacro[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveMacros(macros: NexusMacro[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(MACROS_STORAGE_KEY, JSON.stringify(macros));
  } catch {
    // Ignore storage errors
  }
}

export async function decoupleBrainDump(
  text: string,
  model: GeminiModelId
): Promise<{ briefing: string; tasks: DecoupledTask[] }> {
  const res = await fetch(apiUrl('/api/ai/decouple'), {
    method: 'POST',
    headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ text, model }),
  });

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { code?: string; message?: string };
    if (res.status === 401) handleBackendUnauthorized(err.code, err.message);
    throw new Error(err.message || `Brain Dump parser failed (HTTP ${res.status}).`);
  }

  const data = (await res.json()) as { briefing?: string; tasks?: DecoupledTask[] };
  return {
    briefing: data.briefing || 'Parsed brain dump tasks.',
    tasks: Array.isArray(data.tasks) ? data.tasks : [],
  };
}

export async function requestAgentNextStep(params: {
  goal: string;
  stepIndex: number;
  history: string[];
  screenState: ScreenDump;
  model: GeminiModelId;
}): Promise<AgentStepDecision> {
  const res = await fetch(apiUrl('/api/ai/agent-step'), {
    method: 'POST',
    headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(params),
  });

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { code?: string; message?: string };
    if (res.status === 401) handleBackendUnauthorized(err.code, err.message);
    throw new Error(err.message || `Screen Agent planner failed (HTTP ${res.status}).`);
  }

  return (await res.json()) as AgentStepDecision;
}

export async function requestMonitorStep(params: {
  directive: string;
  recentActions: string[];
  screenState: ScreenDump;
}): Promise<LiveMonitorDecision> {
  const res = await fetch(apiUrl('/api/ai/monitor-step'), {
    method: 'POST',
    headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(params),
  });

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { code?: string; message?: string };
    if (res.status === 401) handleBackendUnauthorized(err.code, err.message);
    throw new Error(err.message || `Live monitor failed (HTTP ${res.status}).`);
  }

  return (await res.json()) as LiveMonitorDecision;
}

export function runLocalFastMonitorRules(
  screen: ScreenDump,
  autoSkipAds: boolean,
  autoDismissPopups: boolean
): { matched: boolean; action: string; reason: string } | null {
  const nodes: ScreenNodeInfo[] = Array.isArray(screen.nodes) ? screen.nodes : [];
  if (nodes.length === 0) return null;

  if (autoSkipAds) {
    const adBtn = nodes.find((n) => {
      const label = `${n.text} ${n.contentDescription}`.trim().toLowerCase();
      return (
        n.isClickable &&
        (label === 'skip' ||
          label === 'skip ad' ||
          label === 'skip ads' ||
          label === 'skip trial' ||
          label.startsWith('skip ad '))
      );
    });
    if (adBtn) {
      const clicked =
        accessibilityClickAtNative(adBtn.centerX, adBtn.centerY) ||
        accessibilityClickTextNative(adBtn.text || adBtn.contentDescription || 'Skip');
      if (clicked) {
        return {
          matched: true,
          action: 'click',
          reason: `Auto-skipped video ad ("${adBtn.text || adBtn.contentDescription}")`,
        };
      }
    }
  }

  if (autoDismissPopups) {
    const dismissBtn = nodes.find((n) => {
      const label = `${n.text} ${n.contentDescription}`.trim().toLowerCase();
      return (
        n.isClickable &&
        (label === 'no thanks' ||
          label === 'not now' ||
          label === 'dismiss' ||
          label === 'reject all')
      );
    });
    if (dismissBtn) {
      const clicked =
        accessibilityClickAtNative(dismissBtn.centerX, dismissBtn.centerY) ||
        accessibilityClickTextNative(dismissBtn.text || dismissBtn.contentDescription);
      if (clicked) {
        return {
          matched: true,
          action: 'click',
          reason: `Auto-dismissed popup ("${dismissBtn.text || dismissBtn.contentDescription}")`,
        };
      }
    }
  }

  return null;
}

export function executeMonitorDecision(decision: LiveMonitorDecision): {
  executed: boolean;
  label: string;
} {
  if (decision.action === 'none' || decision.action === 'speak') {
    return { executed: decision.action === 'speak', label: decision.reason };
  }
  if (decision.action === 'launch_app' && decision.appName) {
    const launched = launchNativeAppByName(decision.appName);
    return { executed: Boolean(launched), label: `Opened ${launched || decision.appName}` };
  }
  if (decision.action === 'open_url' && decision.url) {
    return { executed: openNativeUrl(decision.url), label: `Opened ${decision.url}` };
  }
  if (decision.action === 'click') {
    const ok =
      (typeof decision.x === 'number' &&
        typeof decision.y === 'number' &&
        accessibilityClickAtNative(decision.x, decision.y)) ||
      (decision.text ? accessibilityClickTextNative(decision.text) : false);
    return { executed: ok, label: decision.reason };
  }
  if (decision.action === 'type' && decision.text) {
    return {
      executed: accessibilityTypeTextNative(decision.text, decision.submit !== false),
      label: `Typed "${decision.text}"`,
    };
  }
  if (decision.action === 'scroll') {
    return {
      executed: accessibilityScrollNative(decision.direction ?? 'down'),
      label: `Scrolled ${decision.direction ?? 'down'}`,
    };
  }
  if (decision.action === 'press_key') {
    return {
      executed: performNativeGlobalAction(decision.key ?? 'back'),
      label: `Pressed ${decision.key ?? 'back'}`,
    };
  }
  return { executed: false, label: decision.reason };
}

export async function evolveNexusProfile(params: {
  currentProfile: NexusProfile;
  memories: string[];
  recentHistory: string[];
  model: GeminiModelId;
}): Promise<{ operatorProfile: string; agentProtocols: string; summary: string }> {
  const res = await fetch(apiUrl('/api/ai/evolve'), {
    method: 'POST',
    headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(params),
  });

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { code?: string; message?: string };
    if (res.status === 401) handleBackendUnauthorized(err.code, err.message);
    throw new Error(err.message || `Self-evolution failed (HTTP ${res.status}).`);
  }

  return (await res.json()) as {
    operatorProfile: string;
    agentProtocols: string;
    summary: string;
  };
}

export interface AgentStepLog {
  step: number;
  thought: string;
  action: string;
  summary: string;
  ok: boolean;
}

/**
 * @deprecated Consolidated onto canonical `runScreenAgentLoop` in `src/modules/agent/screenAgentEngine.ts`.
 */
export async function runAutonomousScreenAgent(params: {
  goal: string;
  model: GeminiModelId;
  maxSteps?: number;
  signal: AbortSignal;
  onStep: (entry: AgentStepLog) => void;
}): Promise<{ completed: boolean; finalSummary: string }> {
  if (params.signal.aborted) {
    return { completed: false, finalSummary: 'Screen Agent stopped by user.' };
  }
  const onAbort = () => stopActiveAgent('Screen Agent stopped by user.');
  params.signal.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await runScreenAgentLoop({
      goal: params.goal,
      model: params.model,
      maxSteps: params.maxSteps ?? 16,
      onStepLogged: (item) => {
        params.onStep({
          step: item.stepNumber,
          thought: item.reason,
          action: item.action,
          summary: item.reason,
          ok: item.status !== 'failed',
        });
      },
    });
    return { completed: res.completed, finalSummary: res.summary };
  } finally {
    params.signal.removeEventListener('abort', onAbort);
  }
}

/**
 * @deprecated Consolidated onto canonical Stage 2/3/5 `replayMacro` in `src/modules/automation/macroService.ts`.
 */
export async function replayNexusMacro(
  macro: NexusMacro,
  onProgress?: (msg: string) => void
): Promise<{ executed: number; total: number }> {
  const outcome = await replayMacro(
    {
      id: macro.id,
      name: macro.name,
      description: '',
      steps: macro.steps,
      createdAt: macro.createdAt,
    },
    (stepIdx, total) => {
      onProgress?.(`Step ${stepIdx}/${total}`);
    }
  );
  return {
    executed: outcome.executedSteps,
    total: outcome.totalSteps,
  };
}
