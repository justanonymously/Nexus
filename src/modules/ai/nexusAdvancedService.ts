import {
  accessibilityClickAtNative,
  accessibilityClickTextNative,
  accessibilityScrollNative,
  accessibilityTypeTextNative,
  apiUrl,
  dumpScreenNative,
  isNativeAccessibilityEnabled,
  isNativeAndroidApk,
  performNativeGlobalAction,
} from '../../core/nativeBridge';
import type {
  AgentStepDecision,
  DecoupledTask,
  GeminiModelId,
  NexusMacro,
  NexusProfile,
  ScreenDump,
} from '../../core/types';

const MACROS_STORAGE_KEY = 'nexus_recorded_macros_v1';
const PROFILE_STORAGE_KEY = 'nexus_evolving_profile_v1';

const DEFAULT_NEXUS_PROFILE: NexusProfile = {
  coreIdentity:
    'I am NEXUS — a crisp, autonomous personal Android intelligence running natively with direct device sensors, Accessibility vision, and local memory.',
  operatorProfile:
    'Primary operator on OPPO / ColorOS Android. Prefers direct execution, concise answers, and seamless multi-app control.',
  agentProtocols:
    '1. Execute unambiguous phone & hardware requests immediately.\n2. Confirm irreversible actions only when safety mode is enabled.\n3. Keep voice and chat briefings succinct and high-signal.',
};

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
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, model }),
  });

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { message?: string };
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
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(err.message || `Screen Agent planner failed (HTTP ${res.status}).`);
  }

  return (await res.json()) as AgentStepDecision;
}

export async function evolveNexusProfile(params: {
  currentProfile: NexusProfile;
  memories: string[];
  recentHistory: string[];
  model: GeminiModelId;
}): Promise<{ operatorProfile: string; agentProtocols: string; summary: string }> {
  const res = await fetch(apiUrl('/api/ai/evolve'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { message?: string };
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

  const maxSteps = params.maxSteps ?? 12;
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

    if (decision.action === 'click') {
      if (typeof decision.x === 'number' && typeof decision.y === 'number') {
        ok = accessibilityClickAtNative(decision.x, decision.y);
      } else if (decision.text) {
        ok = accessibilityClickTextNative(decision.text);
      } else {
        ok = false;
      }
    } else if (decision.action === 'type') {
      ok = decision.text ? accessibilityTypeTextNative(decision.text, true) : false;
    } else if (decision.action === 'scroll') {
      ok = accessibilityScrollNative(decision.direction ?? 'down');
    } else if (decision.action === 'press_key') {
      ok = performNativeGlobalAction(decision.key ?? 'back');
    } else if (decision.action === 'wait') {
      ok = true;
    }

    history.push(
      `Action=${decision.action} (${decision.summary}) -> ${ok ? 'OK' : 'FAILED'}`
    );
    params.onStep({
      step: i,
      thought: decision.thought,
      action: decision.action,
      summary: decision.summary,
      ok,
    });

    await sleep(decision.action === 'wait' ? 1600 : 1150);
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
