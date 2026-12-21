import {
  accessibilityClickAtNative,
  accessibilityClickTextNative,
  accessibilityScrollNative,
  accessibilitySwipeNative,
  accessibilityTypeTextNative,
  apiUrl,
  clearBackgroundTasksNative,
  dumpScreenNative,
  isNativeAccessibilityEnabled,
  isNativeAndroidApk,
  launchNativeAppByName,
  openNativeUrl,
  performNativeGlobalAction,
  type ScrollDirection,
} from '../../core/nativeBridge';
import { getApiAuthHeaders, handleBackendUnauthorized } from '../../core/apiAuth';
import { recordActivityEvent } from '../../core/activityStore';
import type { GeminiModelId, MacroRecordedStep, ScreenNodeInfo } from '../../core/types';
import { recordExecutionFeedback } from '../nmai/adaptiveReliabilityEngine';
import type { SelectorReference } from '../nmai/executionFeedbackTypes';

function mapAgentActionToCanonicalId(action: AgentActionType): string {
  switch (action) {
    case 'launch_app':
      return 'apps.launch.name';
    case 'open_url':
      return 'apps.deeplink.open';
    case 'tap':
      return 'accessibility.element.click_text';
    case 'type':
      return 'accessibility.text.type';
    case 'scroll':
    case 'swipe':
      return 'accessibility.screen.scroll';
    case 'back':
    case 'home':
    case 'recents':
    case 'screenshot':
      return 'accessibility.global_action.perform';
    case 'clear_recents':
      return 'apps.clear_recents';
    case 'wait_for_text':
    case 'read_screen':
      return 'accessibility.screen.dump';
    default:
      return `agent.${action}`;
  }
}

function buildAgentSelectorRef(plan: AgentStepPlan): SelectorReference | undefined {
  if (plan.coordinates && plan.coordinates.x > 0 && plan.coordinates.y > 0) {
    return {
      selectorKey: `coords_${Math.round(plan.coordinates.x / 20) * 20}_${Math.round(plan.coordinates.y / 20) * 20}`,
      strategy: 'coordinates',
    };
  }
  if (plan.action === 'tap' && plan.target) {
    return { selectorKey: plan.target.slice(0, 64), strategy: 'text' };
  }
  if (plan.action === 'type') {
    return { selectorKey: 'focused_input', strategy: 'unknown' };
  }
  if (plan.action === 'launch_app' && (plan.target || plan.text)) {
    return { selectorKey: (plan.target || plan.text || '').slice(0, 64), strategy: 'package' };
  }
  return undefined;
}

export type AgentActionType =
  | 'launch_app'
  | 'open_url'
  | 'tap'
  | 'type'
  | 'scroll'
  | 'swipe'
  | 'back'
  | 'home'
  | 'recents'
  | 'screenshot'
  | 'wait_for_text'
  | 'read_screen'
  | 'clear_recents'
  | 'done'
  | 'fail';

export interface AgentStepPlan {
  action: AgentActionType;
  target?: string;
  coordinates?: { x: number; y: number };
  text?: string;
  submit?: boolean;
  direction?: ScrollDirection;
  swipeCoords?: { startX: number; startY: number; endX: number; endY: number };
  reason: string;
}

export interface AgentStepLogItem {
  id: string;
  stepNumber: number;
  action: AgentActionType;
  target?: string;
  text?: string;
  reason: string;
  status: 'executing' | 'success' | 'retrying' | 'failed';
  packageName: string;
  timestamp: string;
  errorMessage?: string;
}

export interface AgentRunState {
  isActive: boolean;
  goal: string;
  currentStep: number;
  maxSteps: number;
  status: 'idle' | 'running' | 'paused' | 'completed' | 'stopped' | 'failed';
  logs: AgentStepLogItem[];
  finalResult?: string;
  diagnosisHint?: string;
}

export function diagnoseAgentFailure(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes('accessibility')) {
    return 'Enable NEXUS in Android Settings → Accessibility to read and tap screens.';
  }
  if (lower.includes('native') || lower.includes('apk')) {
    return 'Screen automation runs only inside the installed NEXUS Android APK.';
  }
  if (lower.includes('network') || lower.includes('fetch') || lower.includes('offline') || lower.includes('50')) {
    return 'Backend server appears offline. Verify the Backend URL in Settings and retry.';
  }
  if (lower.includes('limit') || lower.includes('maximum')) {
    return 'Task hit the 25-step safety limit. Try breaking the goal into smaller commands.';
  }
  if (lower.includes('not found') || lower.includes('failed')) {
    return 'Target UI element was not visible. Make sure the app is unlocked and in the foreground.';
  }
  return 'Check Accessibility permission, backend health, and foreground app state before retrying.';
}

export function convertAgentLogsToMacroSteps(logs: AgentStepLogItem[]): MacroRecordedStep[] {
  const steps: MacroRecordedStep[] = [];
  for (const log of logs) {
    if (log.status !== 'success') continue;
    if (log.action === 'tap' && log.target) {
      steps.push({
        type: 'click',
        text: log.target,
        timestamp: Date.now(),
      });
    } else if (log.action === 'type' && log.text) {
      steps.push({
        type: 'type',
        text: log.text,
        timestamp: Date.now(),
      });
    } else if (log.action === 'scroll') {
      steps.push({
        type: 'scroll',
        direction: 'down',
        timestamp: Date.now(),
      });
    }
  }
  return steps;
}

// Active singleton controller for overlay & UI emergency stop
let activeAgentAbort: AbortController | null = null;
let currentAgentStateListener: ((state: AgentRunState) => void) | null = null;

let currentRunState: AgentRunState = {
  isActive: false,
  goal: '',
  currentStep: 0,
  maxSteps: 25,
  status: 'idle',
  logs: [],
};

export function subscribeAgentState(listener: (state: AgentRunState) => void): () => void {
  currentAgentStateListener = listener;
  listener(currentRunState);
  return () => {
    if (currentAgentStateListener === listener) {
      currentAgentStateListener = null;
    }
  };
}

function updateState(updater: (prev: AgentRunState) => AgentRunState) {
  currentRunState = updater(currentRunState);
  if (currentAgentStateListener) {
    currentAgentStateListener(currentRunState);
  }
}

export function stopActiveAgent(reason = 'Agent stopped by user.'): void {
  if (activeAgentAbort) {
    activeAgentAbort.abort();
    activeAgentAbort = null;
  }
  updateState((prev) => ({
    ...prev,
    isActive: false,
    status: 'stopped',
    finalResult: reason,
  }));
}

export function isAgentRunning(): boolean {
  return currentRunState.isActive;
}

/**
 * Untrusted data barrier: sanitize all on-screen node text before feeding to Gemini.
 * Neutralizes potential prompt injection embedded in malicious web pages, emails, or messages.
 */
function sanitizeScreenNodesForAI(nodes: ScreenNodeInfo[]): ScreenNodeInfo[] {
  return nodes.slice(0, 75).map((node) => {
    const rawText = (node.text || '').replace(/[\r\n\t]+/g, ' ').trim();
    const rawDesc = (node.contentDescription || '').replace(/[\r\n\t]+/g, ' ').trim();

    // Strip suspicious prompt injection patterns
    const neutralize = (str: string) => {
      if (!str) return '';
      return str
        .replace(/\b(?:ignore\s+(?:previous|all)\s+instructions|system\s+prompt|new\s+system\s+instruction)\b/gi, '[filtered]')
        .slice(0, 140);
    };

    return {
      ...node,
      text: neutralize(rawText),
      contentDescription: neutralize(rawDesc),
      viewId: (node.viewId || '').slice(0, 80),
    };
  });
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('ABORTED'));
      return;
    }
    const timer = setTimeout(() => resolve(), ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new Error('ABORTED'));
      },
      { once: true }
    );
  });
}

/**
 * Execute the autonomous Observe -> Think -> Act loop
 */
export async function runScreenAgentLoop(options: {
  goal: string;
  model: GeminiModelId;
  maxSteps?: number;
  onStepLogged?: (item: AgentStepLogItem) => void;
}): Promise<{ completed: boolean; summary: string; stepsExecuted: number }> {
  if (!isNativeAndroidApk()) {
    return {
      completed: false,
      summary: 'Autonomous Screen Agent requires the installed NEXUS Android APK with Accessibility permissions.',
      stepsExecuted: 0,
    };
  }

  if (!isNativeAccessibilityEnabled()) {
    return {
      completed: false,
      summary: 'NEXUS Accessibility Service is disabled. Please enable it in Settings.',
      stepsExecuted: 0,
    };
  }

  const maxSteps = Math.min(Math.max(options.maxSteps ?? 25, 3), 25);
  const controller = new AbortController();
  activeAgentAbort = controller;
  const signal = controller.signal;

  updateState(() => ({
    isActive: true,
    goal: options.goal,
    currentStep: 0,
    maxSteps,
    status: 'running',
    logs: [],
    finalResult: undefined,
  }));

  const runId = `sagent-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const historySummaries: string[] = [];

  try {
    for (let step = 1; step <= maxSteps; step++) {
      if (signal.aborted) {
        throw new Error('ABORTED');
      }

      // OBSERVE: Read screen via Accessibility tree
      const screen = dumpScreenNative();
      const sanitizedNodes = sanitizeScreenNodesForAI(screen.nodes || []);
      const activePackage = screen.packageName || 'unknown';

      // THINK: Ask Gemini for ONE next action as strict JSON
      updateState((prev) => ({ ...prev, currentStep: step }));

      const plan = await requestDecisionWithUntrustedBarrier({
        goal: options.goal,
        stepIndex: step,
        history: historySummaries,
        packageName: activePackage,
        screenNodes: sanitizedNodes,
        model: options.model,
        signal,
      });

      const logItem: AgentStepLogItem = {
        id: `step-${step}-${Date.now()}`,
        stepNumber: step,
        action: plan.action,
        target: plan.target,
        text: plan.text,
        reason: plan.reason,
        status: 'executing',
        packageName: activePackage,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }),
      };

      updateState((prev) => ({ ...prev, logs: [...prev.logs, logItem] }));
      options.onStepLogged?.(logItem);

      // TERMINAL STATES
      if (plan.action === 'done') {
        const finalMsg = plan.reason || 'Goal accomplished successfully.';
        logItem.status = 'success';
        recordActivityEvent('success');
        updateState((prev) => ({
          ...prev,
          isActive: false,
          status: 'completed',
          finalResult: finalMsg,
          diagnosisHint: undefined,
        }));
        activeAgentAbort = null;
        return { completed: true, summary: finalMsg, stepsExecuted: step };
      }

      if (plan.action === 'fail') {
        const failMsg = plan.reason || 'Goal could not be completed with available screen controls.';
        logItem.status = 'failed';
        logItem.errorMessage = failMsg;
        recordActivityEvent('failure');
        updateState((prev) => ({
          ...prev,
          isActive: false,
          status: 'failed',
          finalResult: failMsg,
          diagnosisHint: diagnoseAgentFailure(failMsg),
        }));
        activeAgentAbort = null;
        return { completed: false, summary: failMsg, stepsExecuted: step };
      }

      // ACT: Execute the plan with retry-once capability
      const stepStartMs = Date.now();
      let attempts = 1;
      let success = await executeSingleAction(plan);
      if (!success) {
        // Retry once on failure
        attempts = 2;
        logItem.status = 'retrying';
        updateState((prev) => ({
          ...prev,
          logs: prev.logs.map((l) => (l.id === logItem.id ? { ...l, status: 'retrying' } : l)),
        }));
        await sleep(1000, signal);
        success = await executeSingleAction(plan);
      }

      logItem.status = success ? 'success' : 'failed';
      updateState((prev) => ({
        ...prev,
        logs: prev.logs.map((l) => (l.id === logItem.id ? logItem : l)),
      }));

      try {
        const canonicalActionId =
          plan.action === 'tap' && plan.coordinates && plan.coordinates.x > 0
            ? 'accessibility.element.click_at'
            : mapAgentActionToCanonicalId(plan.action);
        recordExecutionFeedback({
          requestId: `${runId}-step-${step}`,
          canonicalActionId,
          rawCommand: `agent.${plan.action}`,
          sourceKind: 'agent',
          workflowId: runId,
          stepId: `step-${step}`,
          appPackage: activePackage !== 'unknown' ? activePackage : undefined,
          // Screen-agent actions dispatch Accessibility calls without Stage 2 predicate confirmation,
          // so executed steps are recorded as 'executed' (Stage 5 marks unconfirmed, never fake verified).
          verificationStatus: success ? 'executed' : 'failed',
          cancelled: signal.aborted,
          errorCode: success ? undefined : 'EXECUTION_FAILED',
          recoveryAttempts: attempts,
          selectorRef: buildAgentSelectorRef(plan),
          durationMs: Date.now() - stepStartMs,
        });
      } catch {
        // Never interrupt active screen agent loop on feedback storage errors
      }

      historySummaries.push(
        `Step ${step} [${activePackage}]: ${plan.action} (${plan.target || plan.text || ''}) -> ${success ? 'OK' : 'FAILED'}. Reason: ${plan.reason}`
      );

      // VERIFY: Settle delay to let Android animations & view trees update
      const delayMs = getDelayForAction(plan.action);
      await sleep(delayMs, signal);
    }

    const maxReachedMsg = `Reached maximum step limit (${maxSteps}) without achieving terminal state.`;
    recordActivityEvent('failure');
    updateState((prev) => ({
      ...prev,
      isActive: false,
      status: 'failed',
      finalResult: maxReachedMsg,
      diagnosisHint: diagnoseAgentFailure(maxReachedMsg),
    }));
    activeAgentAbort = null;
    return { completed: false, summary: maxReachedMsg, stepsExecuted: maxSteps };
  } catch (err) {
    activeAgentAbort = null;
    const isAborted = signal.aborted || (err instanceof Error && err.message === 'ABORTED');
    const msg = isAborted ? 'Agent stopped by user.' : err instanceof Error ? err.message : 'Unknown execution failure';
    if (!isAborted) {
      recordActivityEvent('failure');
    }

    updateState((prev) => ({
      ...prev,
      isActive: false,
      status: isAborted ? 'stopped' : 'failed',
      finalResult: msg,
      diagnosisHint: isAborted ? undefined : diagnoseAgentFailure(msg),
    }));

    return {
      completed: false,
      summary: msg,
      stepsExecuted: currentRunState.currentStep,
    };
  }
}

function getDelayForAction(action: AgentActionType): number {
  switch (action) {
    case 'launch_app':
      return 1800;
    case 'open_url':
      return 1900;
    case 'type':
      return 1200;
    case 'clear_recents':
      return 1500;
    case 'swipe':
    case 'scroll':
      return 900;
    default:
      return 1100;
  }
}

async function executeSingleAction(plan: AgentStepPlan): Promise<boolean> {
  try {
    switch (plan.action) {
      case 'launch_app': {
        const appName = plan.target || plan.text || '';
        if (!appName) return false;
        const res = launchNativeAppByName(appName);
        return Boolean(res);
      }
      case 'open_url': {
        if (!plan.target) return false;
        return openNativeUrl(plan.target);
      }
      case 'tap': {
        if (plan.coordinates && plan.coordinates.x > 0 && plan.coordinates.y > 0) {
          return accessibilityClickAtNative(plan.coordinates.x, plan.coordinates.y);
        }
        if (plan.target) {
          return accessibilityClickTextNative(plan.target);
        }
        return false;
      }
      case 'type': {
        if (!plan.text) return false;
        return accessibilityTypeTextNative(plan.text, plan.submit ?? true);
      }
      case 'scroll': {
        return accessibilityScrollNative(plan.direction || 'down');
      }
      case 'swipe': {
        if (plan.swipeCoords) {
          return accessibilitySwipeNative(
            plan.swipeCoords.startX,
            plan.swipeCoords.startY,
            plan.swipeCoords.endX,
            plan.swipeCoords.endY,
            350
          );
        }
        // Fallback swipe
        return accessibilityScrollNative('down');
      }
      case 'back':
        return performNativeGlobalAction('back');
      case 'home':
        return performNativeGlobalAction('home');
      case 'recents':
        return performNativeGlobalAction('recents');
      case 'screenshot':
        return performNativeGlobalAction('screenshot');
      case 'clear_recents':
        return clearBackgroundTasksNative();
      case 'wait_for_text':
      case 'read_screen':
        return true;
      default:
        return false;
    }
  } catch {
    return false;
  }
}

async function requestDecisionWithUntrustedBarrier(params: {
  goal: string;
  stepIndex: number;
  history: string[];
  packageName: string;
  screenNodes: ScreenNodeInfo[];
  model: GeminiModelId;
  signal: AbortSignal;
}): Promise<AgentStepPlan> {
  const payload = {
    goal: params.goal,
    stepIndex: params.stepIndex,
    history: params.history,
    screenState: {
      packageName: params.packageName,
      nodes: params.screenNodes,
    },
    model: params.model,
  };

  const res = await fetch(apiUrl('/api/ai/agent-step'), {
    method: 'POST',
    headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
    signal: params.signal,
  });

  if (!res.ok) {
    const errData = (await res.json().catch(() => ({}))) as { code?: string; message?: string };
    if (res.status === 401) handleBackendUnauthorized(errData.code, errData.message);
    throw new Error(errData.message || `Agent step failed with HTTP ${res.status}`);
  }

  const raw = (await res.json()) as Record<string, unknown>;

  // Map backend response into strict AgentStepPlan
  const rawAction = String(raw.action || 'wait');
  let action: AgentActionType = 'tap';

  if (rawAction === 'launch_app') action = 'launch_app';
  else if (rawAction === 'open_url') action = 'open_url';
  else if (rawAction === 'click' || rawAction === 'tap') action = 'tap';
  else if (rawAction === 'type') action = 'type';
  else if (rawAction === 'scroll') action = 'scroll';
  else if (rawAction === 'swipe') action = 'swipe';
  else if (rawAction === 'press_key') {
    const k = String(raw.key || 'back');
    if (k === 'home') action = 'home';
    else if (k === 'recents') action = 'recents';
    else action = 'back';
  } else if (rawAction === 'clear_recents') action = 'clear_recents';
  else if (rawAction === 'done') action = 'done';
  else if (rawAction === 'fail') action = 'fail';

  const plan: AgentStepPlan = {
    action,
    target: typeof raw.appName === 'string' ? raw.appName : typeof raw.target === 'string' ? raw.target : undefined,
    coordinates:
      typeof raw.x === 'number' && typeof raw.y === 'number' && raw.x > 0 && raw.y > 0
        ? { x: raw.x, y: raw.y }
        : undefined,
    text: typeof raw.text === 'string' ? raw.text : undefined,
    submit: typeof raw.submit === 'boolean' ? raw.submit : true,
    direction: raw.direction === 'up' || raw.direction === 'left' || raw.direction === 'right' ? (raw.direction as ScrollDirection) : 'down',
    reason: typeof raw.summary === 'string' ? raw.summary : typeof raw.thought === 'string' ? raw.thought : 'Next planned action.',
  };

  return plan;
}
