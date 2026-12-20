import { getApiAuthHeaders, handleBackendUnauthorized } from '../../core/apiAuth';
import { apiUrl, isNativeAndroidApk, launchNativeAppByName } from '../../core/nativeBridge';
import type { GeminiModelId, MemoryEntry } from '../../core/types';
import { recordModelCall, resolveModelForTask } from '../ai/modelManager';
import { searchMemoriesContextual } from '../memory/memoryService';
import {
  executeHardwareSkill,
  executeMapsSkill,
  executeRobloxSkill,
  executeSpotifySkill,
  executeYouTubeSkill,
} from '../skills/skillsRegistry';
import { recordTimelineEvent, updateTimelineEvent } from '../timeline/timelineStore';

export type AgentId =
  | 'orchestrator'
  | 'research'
  | 'memory'
  | 'phone'
  | 'planning'
  | 'vision'
  | 'voice'
  | 'coding'
  | 'diagnostic'
  | 'verification';

export type TaskStatus =
  | 'PLANNED'
  | 'RUNNING'
  | 'VERIFYING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'SIMULATED';

export interface AgentDescriptor {
  id: AgentId;
  name: string;
  role: string;
  status: 'idle' | 'working' | 'error';
  lastActivity: string;
  completedRuns: number;
  failedRuns: number;
}

export interface TaskStepRecord {
  id: string;
  agent: AgentId;
  action: string;
  detail: string;
  status: TaskStatus;
  outcome?: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface NexusTaskRecord {
  id: string;
  goal: string;
  status: TaskStatus;
  priority: 'low' | 'normal' | 'high';
  steps: TaskStepRecord[];
  resultSummary?: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

const TASKS_STORAGE_KEY = 'nexus_task_manager_v1';
const EVOLUTION_HISTORY_KEY = 'nexus_evolution_history_v1';

export const INITIAL_AGENTS: AgentDescriptor[] = [
  { id: 'orchestrator', name: 'Main Orchestrator', role: 'Goal routing, concurrency lock & step coordination', status: 'idle', lastActivity: 'Standing by', completedRuns: 0, failedRuns: 0 },
  { id: 'planning', name: 'Planning Agent', role: 'Decomposes high-level goals into bounded steps', status: 'idle', lastActivity: 'Standing by', completedRuns: 0, failedRuns: 0 },
  { id: 'memory', name: 'Memory Agent', role: 'Auto-extracts, deduplicates & retrieves long-term context', status: 'idle', lastActivity: 'Standing by', completedRuns: 0, failedRuns: 0 },
  { id: 'phone', name: 'Phone Agent', role: 'Executes Android intents, hardware toggles & Accessibility taps', status: 'idle', lastActivity: 'Standing by', completedRuns: 0, failedRuns: 0 },
  { id: 'research', name: 'Research Agent', role: 'Synthesizes information & checks factual consistency', status: 'idle', lastActivity: 'Standing by', completedRuns: 0, failedRuns: 0 },
  { id: 'vision', name: 'Vision Agent', role: 'Reads screenshots, OCR text & camera frames', status: 'idle', lastActivity: 'Standing by', completedRuns: 0, failedRuns: 0 },
  { id: 'voice', name: 'Voice Agent', role: 'Handles STT/TTS sessions & spoken briefings', status: 'idle', lastActivity: 'Standing by', completedRuns: 0, failedRuns: 0 },
  { id: 'coding', name: 'Coding Agent', role: 'Proposes architecture & source-level patch plans', status: 'idle', lastActivity: 'Standing by', completedRuns: 0, failedRuns: 0 },
  { id: 'diagnostic', name: 'Diagnostic Agent', role: 'Monitors permissions, backend health & failure causes', status: 'idle', lastActivity: 'Standing by', completedRuns: 0, failedRuns: 0 },
  { id: 'verification', name: 'Verification Agent', role: 'Validates action outcomes before marking done', status: 'idle', lastActivity: 'Standing by', completedRuns: 0, failedRuns: 0 },
];

export function loadTasks(): NexusTaskRecord[] {
  try {
    const raw = window.localStorage.getItem(TASKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as NexusTaskRecord[];
    return Array.isArray(parsed) ? parsed.slice(0, 40) : [];
  } catch {
    return [];
  }
}

export function saveTasks(tasks: NexusTaskRecord[]): void {
  try {
    window.localStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(tasks.slice(0, 40)));
  } catch {
    // Ignore storage errors
  }
}

async function fetchWithModelFallback(
  path: string,
  taskType: 'planning' | 'evolution',
  payload: Record<string, unknown>,
  preferredModel?: GeminiModelId
): Promise<Response> {
  const routed = resolveModelForTask(taskType, preferredModel);
  const candidates: GeminiModelId[] = [routed.model, routed.fallback];

  let lastRes: Response | null = null;
  for (const model of candidates) {
    const start = Date.now();
    try {
      const res = await fetch(apiUrl(path), {
        method: 'POST',
        headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ ...payload, model }),
      });
      recordModelCall(model, Date.now() - start, !res.ok);
      if (res.ok) return res;
      if (res.status === 401) {
        const err = (await res.clone().json().catch(() => ({}))) as { code?: string; message?: string };
        handleBackendUnauthorized(err.code, err.message);
        return res;
      }
      lastRes = res;
      // Retry with fallback on model-not-found or upstream availability errors
      if (res.status !== 404 && res.status !== 502 && res.status !== 503 && res.status !== 429) {
        return res;
      }
    } catch (err) {
      recordModelCall(model, Date.now() - start, true);
      if (model === candidates[candidates.length - 1]) throw err;
    }
  }
  return lastRes!;
}

export async function planMultiAgentGoal(params: {
  goal: string;
  model: GeminiModelId;
  contextHints?: string[];
}): Promise<{
  summary: string;
  steps: { agent: AgentId; action: string; detail: string }[];
  source: 'ai' | 'local-fallback';
}> {
  const planStart = Date.now();
  try {
    const res = await fetchWithModelFallback(
      '/api/ai/orchestrate',
      'planning',
      { goal: params.goal, contextHints: params.contextHints },
      params.model
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as {
      summary?: string;
      steps?: { agent?: string; action?: string; detail?: string }[];
    };
    const validAgents = new Set<AgentId>(INITIAL_AGENTS.map((a) => a.id));
    const steps = Array.isArray(data.steps)
      ? data.steps
          .filter((s) => s && typeof s.action === 'string')
          .map((s) => ({
            agent: (s.agent && validAgents.has(s.agent as AgentId) ? s.agent : 'orchestrator') as AgentId,
            action: String(s.action),
            detail: String(s.detail || ''),
          }))
      : [];
    if (steps.length > 0) {
      recordTimelineEvent({
        category: 'agent',
        status: 'success',
        title: 'Agent plan created',
        summary: `${steps.length} step(s): ${data.summary || params.goal.slice(0, 80)}`,
        source: 'Orchestrator',
        durationMs: Date.now() - planStart,
        metadata: { source: 'ai', stepCount: steps.length },
      });
      return { summary: data.summary || 'Multi-agent plan generated.', steps, source: 'ai' };
    }
  } catch (err) {
    recordTimelineEvent({
      category: 'agent',
      status: 'failure',
      title: 'Agent AI planning fallback',
      summary: 'Switched to local deterministic fallback planner.',
      source: 'Orchestrator',
      durationMs: Date.now() - planStart,
      errorMessage: err instanceof Error ? err.message : 'Backend unavailable',
    });
  }

  const lower = params.goal.toLowerCase();
  const fallbackSteps: { agent: AgentId; action: string; detail: string }[] = [
    { agent: 'planning', action: 'Decompose Objective', detail: `Analyze request: "${params.goal.slice(0, 90)}"` },
    { agent: 'memory', action: 'Retrieve Relevant Context', detail: 'Search local memory vault for matching facts and preferences.' },
  ];
  if (/(study|focus|youtube|roblox|spotify|maps|open|torch|flashlight|volume|mute|wifi|bluetooth)/i.test(lower)) {
    fallbackSteps.push({
      agent: 'phone',
      action: 'Execute Device Action',
      detail: 'Run matching registered tool or report if native Android access is required.',
    });
  } else if (/(status|battery|health|permission|diagnostic)/i.test(lower)) {
    fallbackSteps.push({ agent: 'diagnostic', action: 'Check Runtime Status', detail: 'Inspect live connectivity and platform state.' });
  } else if (/(code|build|patch|improve|redesign|upgrade)/i.test(lower)) {
    fallbackSteps.push({ agent: 'coding', action: 'Proposal Only', detail: 'Use Evolution Center for repo-aware source proposals.' });
  } else {
    fallbackSteps.push({ agent: 'research', action: 'Analyze Objective', detail: 'Requires backend AI chat to synthesize response.' });
  }
  fallbackSteps.push({
    agent: 'verification',
    action: 'Verify Outcome',
    detail: 'Confirm each preceding step executed with real evidence.',
  });
  return { summary: 'Local fallback plan generated (backend unavailable).', steps: fallbackSteps, source: 'local-fallback' };
}

export async function executeOrchestratedStep(params: {
  goal: string;
  step: TaskStepRecord;
  previousSteps: TaskStepRecord[];
  memories: MemoryEntry[];
  serverOnline: boolean;
}): Promise<{ status: TaskStatus; outcome: string }> {
  const { goal, step, previousSteps, memories, serverOnline } = params;
  const lowerGoal = goal.toLowerCase();
  const startedAt = Date.now();
  const pendingEvent = recordTimelineEvent({
    category: step.agent === 'phone' ? 'tool' : step.agent === 'memory' ? 'memory' : 'agent',
    status: 'pending',
    title: `${step.agent}: ${step.action}`,
    summary: step.detail,
    source: 'Orchestrator',
    metadata: { stepId: step.id, agent: step.agent },
  });
  const finish = (res: { status: TaskStatus; outcome: string }) => {
    if (pendingEvent) {
      updateTimelineEvent(pendingEvent.id, {
        status:
          res.status === 'FAILED'
            ? 'failure'
            : res.status === 'CANCELLED'
              ? 'cancelled'
              : 'success',
        summary: res.outcome,
        durationMs: Date.now() - startedAt,
        errorMessage: res.status === 'FAILED' ? res.outcome : undefined,
        metadata: { taskStatus: res.status },
      });
    }
    return res;
  };

  try {
    if (step.agent === 'planning') {
      return finish({
        status: 'COMPLETED',
        outcome: `Validated structured plan step: "${step.action}".`,
      });
    }

    if (step.agent === 'memory') {
      const hits = searchMemoriesContextual(memories, goal, 5);
      return finish({
        status: 'COMPLETED',
        outcome: hits.length > 0
          ? `Retrieved ${hits.length} matching memory record(s): ${hits.map((h) => h.title).join(', ')}.`
          : `Searched ${memories.length} local memory records (0 strong matches).`,
      });
    }

    if (step.agent === 'diagnostic') {
      const mode = isNativeAndroidApk() ? 'Native Android APK' : 'Web/PWA Browser';
      return finish({
        status: 'COMPLETED',
        outcome: `Verified runtime: ${mode} · Online=${navigator.onLine} · Server=${serverOnline ? 'online' : 'offline'}.`,
      });
    }

    if (step.agent === 'phone') {
      // Only execute real registered skills when the goal explicitly maps to one
      if (lowerGoal.includes('flashlight') || lowerGoal.includes('torch')) {
        const res = executeHardwareSkill(lowerGoal.includes('off') ? 'torch_off' : lowerGoal.includes('on') ? 'torch_on' : 'torch_toggle');
        return finish({ status: res.success ? 'COMPLETED' : 'FAILED', outcome: res.message });
      }
      if (lowerGoal.includes('volume up')) {
        const res = executeHardwareSkill('volume_up');
        return finish({ status: res.success ? 'COMPLETED' : 'FAILED', outcome: res.message });
      }
      if (lowerGoal.includes('volume down')) {
        const res = executeHardwareSkill('volume_down');
        return finish({ status: res.success ? 'COMPLETED' : 'FAILED', outcome: res.message });
      }
      if (lowerGoal.includes('mute')) {
        const res = executeHardwareSkill('mute');
        return finish({ status: res.success ? 'COMPLETED' : 'FAILED', outcome: res.message });
      }
      if (lowerGoal.includes('youtube')) {
        const q = goal.replace(/\b(?:play|search|open|on youtube|youtube|for)\b/gi, '').trim();
        const res = await executeYouTubeSkill({ action: 'play', query: q || goal });
        return finish({ status: res.success ? 'COMPLETED' : 'FAILED', outcome: res.message });
      }
      if (lowerGoal.includes('roblox')) {
        const q = goal.replace(/^.*?(?:roblox(?:\s+and\s+play|\s+play)?)\s*/i, '').trim();
        const res = await executeRobloxSkill(q || 'Blox Fruits');
        return finish({ status: res.success ? 'COMPLETED' : 'FAILED', outcome: res.message });
      }
      if (lowerGoal.includes('spotify')) {
        const q = goal.replace(/\b(?:play|search|open|on spotify|spotify)\b/gi, '').trim();
        const res = executeSpotifySkill(q || goal);
        return finish({ status: res.success ? 'COMPLETED' : 'FAILED', outcome: res.message });
      }
      const mapsMatch = lowerGoal.match(/(?:navigate|directions|route)\s+(?:to\s+)?(.+)/i);
      if (mapsMatch) {
        const res = executeMapsSkill(mapsMatch[1].trim());
        return finish({ status: res.success ? 'COMPLETED' : 'FAILED', outcome: res.message });
      }
      const openMatch = lowerGoal.match(/\b(?:open|launch)\s+([a-z0-9]+)/i);
      if (openMatch && isNativeAndroidApk()) {
        const ok = launchNativeAppByName(openMatch[1]);
        return finish({
          status: ok ? 'COMPLETED' : 'FAILED',
          outcome: ok ? `Launched native app "${openMatch[1]}".` : `Could not launch "${openMatch[1]}".`,
        });
      }
      return finish({
        status: 'SIMULATED',
        outcome: isNativeAndroidApk()
          ? `No direct registered skill matched "${step.action}". Use Screen Agent for interactive UI control.`
          : 'Simulated in browser: native Android hardware/app action requires the installed APK.',
      });
    }

    if (step.agent === 'verification') {
      const hasFailed = previousSteps.some((s) => s.status === 'FAILED');
      const hasSimulated = previousSteps.some((s) => s.status === 'SIMULATED');
      const completedCount = previousSteps.filter((s) => s.status === 'COMPLETED').length;
      if (hasFailed) {
        return finish({ status: 'FAILED', outcome: `Verification detected failed step(s). ${completedCount} completed.` });
      }
      if (hasSimulated) {
        return finish({ status: 'SIMULATED', outcome: `Partial verification: ${completedCount} executed, others require native Android/user action.` });
      }
      return finish({ status: 'COMPLETED', outcome: `Verified all ${completedCount} preceding step(s) completed with real outcomes.` });
    }

    // Research / Vision / Voice / Coding / Orchestrator steps that aren't directly wired to hardware
    return finish({
      status: 'SIMULATED',
      outcome: `Planned for ${step.agent} agent — run via dedicated ${step.agent === 'vision' ? 'Vision' : step.agent === 'coding' ? 'Evolution Center' : 'Chat/Voice'} tab for full execution.`,
    });
  } catch (err) {
    return finish({
      status: 'FAILED',
      outcome: err instanceof Error ? err.message : 'Unexpected step execution error.',
    });
  }
}

export interface EvolutionRecord {
  id: string;
  prompt: string;
  track: 'memory' | 'personality' | 'workflow' | 'source-code' | 'apk-build';
  summary: string;
  affectedModules: string[];
  existingFiles: string[];
  proposedNewFiles: string[];
  repoFilesScanned?: number;
  risks: string[];
  verificationSteps: string[];
  patchPreview: string;
  createdAt: string;
}

export function loadEvolutionHistory(): EvolutionRecord[] {
  try {
    const raw = window.localStorage.getItem(EVOLUTION_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as EvolutionRecord[];
    return Array.isArray(parsed) ? parsed.slice(0, 25) : [];
  } catch {
    return [];
  }
}

export function saveEvolutionHistory(items: EvolutionRecord[]): void {
  try {
    window.localStorage.setItem(EVOLUTION_HISTORY_KEY, JSON.stringify(items.slice(0, 25)));
  } catch {
    // Ignore storage errors
  }
}

export async function generateEvolutionProposal(params: {
  prompt: string;
  model: GeminiModelId;
}): Promise<EvolutionRecord> {
  const res = await fetchWithModelFallback(
    '/api/ai/evolution-plan',
    'evolution',
    { prompt: params.prompt },
    params.model
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(err.message || `Evolution analyzer returned HTTP ${res.status}`);
  }
  const data = (await res.json()) as Partial<EvolutionRecord>;
  return {
    id: `evo-${Date.now()}`,
    prompt: params.prompt,
    track:
      data.track === 'memory' ||
      data.track === 'personality' ||
      data.track === 'workflow' ||
      data.track === 'source-code' ||
      data.track === 'apk-build'
        ? data.track
        : 'source-code',
    summary: data.summary || 'Proposal generated for controlled review.',
    affectedModules: Array.isArray(data.affectedModules) ? data.affectedModules.map(String) : [],
    existingFiles: Array.isArray(data.existingFiles) ? data.existingFiles.map(String) : [],
    proposedNewFiles: Array.isArray(data.proposedNewFiles) ? data.proposedNewFiles.map(String) : [],
    repoFilesScanned: typeof data.repoFilesScanned === 'number' ? data.repoFilesScanned : undefined,
    risks: Array.isArray(data.risks) ? data.risks.map(String) : [],
    verificationSteps: Array.isArray(data.verificationSteps) ? data.verificationSteps.map(String) : [],
    patchPreview: typeof data.patchPreview === 'string' ? data.patchPreview : '',
    createdAt: new Date().toISOString(),
  };
}
