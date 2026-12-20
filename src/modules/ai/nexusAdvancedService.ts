import {
  accessibilityClickAtNative,
  accessibilityClickTextNative,
  accessibilityScrollNative,
  accessibilityTypeTextNative,
  apiUrl,
  clearBackgroundTasksNative,
  dumpScreenNative,
  isNativeAccessibilityEnabled,
  isNativeAndroidApk,
  launchNativeAppByName,
  openNativeUrl,
  performNativeGlobalAction,
} from '../../core/nativeBridge';
import { getApiAuthHeaders, handleBackendUnauthorized } from '../../core/apiAuth';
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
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

export async function runAutonomousScreenAgent(params: {
  goal: string;
  model: GeminiModelId;
  maxSteps?: number;
  signal: AbortSignal;
  onStep: (entry: AgentStepLog) => void;
}): Promise<{ completed: boolean; finalSummary: string }> {
  if (!isNativeAndroidApk()) {
    return {
      completed: false,
      finalSummary: 'Autonomous Screen Agent requires the installed Android APK.',
    };
  }
  if (!isNativeAccessibilityEnabled()) {
    return {
      completed: false,
      finalSummary:
        'NEXUS Accessibility Service is OFF. Enable "NEXUS Assistant Control" in the Phone tab first.',
    };
  }

  const maxSteps = params.maxSteps ?? 16;
  const history: string[] = [];

  for (let i = 1; i <= maxSteps; i++) {
    if (params.signal.aborted) {
      return { completed: false, finalSummary: 'Screen Agent stopped by user.' };
    }

    const screenDump = dumpScreenNative();
    if (screenDump.error === 'SERVICE_OFF') {
      return {
        completed: false,
        finalSummary: 'NEXUS Accessibility Service disconnected.',
      };
    }

    const decision = await requestAgentNextStep({
      goal: params.goal,
      stepIndex: i,
      history,
      screenState: screenDump,
      model: params.model,
    });

    if (params.signal.aborted) {
      return { completed: false, finalSummary: 'Screen Agent stopped by user.' };
    }

    let ok = true;
    let waitMs = 1150;

    if (decision.action === 'done') {
      params.onStep({
        step: i,
        thought: decision.thought,
        action: 'done',
        summary: decision.summary,
        ok: true,
      });
      return { completed: true, finalSummary: decision.summary || 'Goal completed.' };
    }

    if (decision.action === 'fail') {
      params.onStep({
        step: i,
        thought: decision.thought,
        action: 'fail',
        summary: decision.summary,
        ok: false,
      });
      return { completed: false, finalSummary: decision.summary || 'Goal could not be completed.' };
    }

    if (decision.action === 'launch_app') {
      const target = decision.appName || decision.text || '';
      const launched = target ? launchNativeAppByName(target) : '';
      ok = Boolean(launched);
      waitMs = 1750;
    } else if (decision.action === 'open_url') {
      ok = decision.url ? openNativeUrl(decision.url) : false;
      waitMs = 1850;
    } else if (decision.action === 'clear_recents') {
      ok = clearBackgroundTasksNative();
      waitMs = 1600;
    } else if (decision.action === 'click') {
      if (typeof decision.x === 'number' && typeof decision.y === 'number' && decision.x > 0 && decision.y > 0) {
        ok = accessibilityClickAtNative(decision.x, decision.y);
      } else if (decision.text) {
        ok = accessibilityClickTextNative(decision.text);
      } else {
        ok = false;
      }
      waitMs = 1350;
    } else if (decision.action === 'type') {
      ok = decision.text
        ? accessibilityTypeTextNative(decision.text, decision.submit !== false)
        : false;
      waitMs = decision.submit !== false ? 1850 : 1000;
    } else if (decision.action === 'scroll') {
      ok = accessibilityScrollNative(decision.direction ?? 'down');
    } else if (decision.action === 'press_key') {
      ok = performNativeGlobalAction(decision.key ?? 'back');
    } else if (decision.action === 'wait') {
      ok = true;
      waitMs = 1750;
    }

    history.push(
      `Step ${i} [${screenDump.packageName || 'unknown'}]: Action=${decision.action} (${decision.summary}) -> ${ok ? 'OK' : 'FAILED'}`
    );
    params.onStep({
      step: i,
      thought: decision.thought,
      action: decision.action,
      summary: decision.summary,
      ok,
    });

    await sleep(waitMs);
  }

  return {
    completed: false,
    finalSummary: `Reached max step limit (${maxSteps}) without explicit completion.`,
  };
}

export async function replayNexusMacro(
  macro: NexusMacro,
  onProgress?: (msg: string) => void
): Promise<{ executed: number; total: number }> {
  let executed = 0;
  for (let i = 0; i < macro.steps.length; i++) {
    const step = macro.steps[i];
    let ok = false;
    if (step.type === 'click') {
      if (step.label) {
        ok = accessibilityClickTextNative(step.label);
      }
      if (!ok && typeof step.x === 'number' && typeof step.y === 'number' && step.x > 0) {
        ok = accessibilityClickAtNative(step.x, step.y);
      }
      onProgress?.(`Step ${i + 1}: Tap "${step.label || `${step.x},${step.y}`}"`);
    } else if (step.type === 'type' && step.text) {
      ok = accessibilityTypeTextNative(step.text, false);
      onProgress?.(`Step ${i + 1}: Type "${step.text}"`);
    } else if (step.type === 'scroll') {
      ok = accessibilityScrollNative(step.direction ?? 'down');
      onProgress?.(`Step ${i + 1}: Scroll ${step.direction ?? 'down'}`);
    }
    if (ok) executed++;
    await sleep(750);
  }
  return { executed, total: macro.steps.length };
}
