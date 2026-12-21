import {
  isMacroRecordingNative,
  isNativeAccessibilityEnabled,
  isNativeAndroidApk,
  startMacroRecordingNative,
  stopMacroRecordingNative,
} from '../../core/nativeBridge';
import type { MacroRecordedStep } from '../../core/types';
import { recordAuditLog } from '../safety/safetyGuardrails';
import {
  dispatchNativeCommand,
  type NativeCommandName,
} from '../native/nativeCommandLayer';
import type { VerificationEvidence } from '../nmai/verificationEngine';
import { resolveUnifiedAction } from '../nmai/unifiedActionRegistry';
import { recordExecutionFeedback } from '../nmai/adaptiveReliabilityEngine';
import type { SelectorReference } from '../nmai/executionFeedbackTypes';
import type { NmaiErrorCode } from '../nmai/errorRecovery';

export interface SavedMacro {
  id: string;
  name: string;
  description: string;
  voiceTrigger?: string;
  steps: MacroRecordedStep[];
  createdAt: string;
  lastRunAt?: string;
}

export interface MacroRunLog {
  id: string;
  macroId: string;
  macroName: string;
  timestamp: string;
  executedSteps: number;
  totalSteps: number;
  success: boolean;
  note?: string;
}

export interface ReplayMacroOptions {
  signal?: AbortSignal;
  approved?: boolean;
}

export interface MacroStepResult {
  stepIndex: number;
  type: string;
  command: NativeCommandName | 'unsupported';
  ok: boolean;
  verified: boolean;
  verificationStatus?: string;
  verificationEvidence?: VerificationEvidence | null;
  errorCode?: string;
  errorMessage?: string;
}

export interface MacroReplayOutcome {
  success: boolean;
  executedSteps: number;
  totalSteps: number;
  note?: string;
  stepResults?: MacroStepResult[];
}

const MACROS_STORAGE_KEY = 'nexus_saved_macros_v1';
const MACRO_HISTORY_KEY = 'nexus_macro_history_v1';

export function loadSavedMacros(): SavedMacro[] {
  try {
    const raw = window.localStorage.getItem(MACROS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SavedMacro[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveMacros(macros: SavedMacro[]): void {
  try {
    window.localStorage.setItem(MACROS_STORAGE_KEY, JSON.stringify(macros));
  } catch {
    // Ignore storage errors
  }
}

export function startRecording(): boolean {
  if (!isNativeAndroidApk()) return false;
  return startMacroRecordingNative();
}

export function isRecording(): boolean {
  return isMacroRecordingNative();
}

export function stopAndSaveRecording(name: string, description = '', voiceTrigger = ''): SavedMacro | null {
  const steps = stopMacroRecordingNative();
  if (!steps || steps.length === 0) return null;

  const newMacro: SavedMacro = {
    id: `macro-${Date.now()}`,
    name: name.trim() || `Macro ${new Date().toLocaleTimeString()}`,
    description: description.trim(),
    voiceTrigger: voiceTrigger.trim().toLowerCase(),
    steps,
    createdAt: new Date().toISOString(),
  };

  const existing = loadSavedMacros();
  saveMacros([newMacro, ...existing]);

  recordAuditLog({
    actionType: 'macro-create',
    title: `Created Macro: ${newMacro.name}`,
    target: `${steps.length} recorded steps`,
    status: 'executed',
    executedBy: 'user',
  });

  return newMacro;
}

export function loadMacroHistory(): MacroRunLog[] {
  try {
    const raw = window.localStorage.getItem(MACRO_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as MacroRunLog[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function appendMacroHistory(entry: Omit<MacroRunLog, 'id' | 'timestamp'>): MacroRunLog[] {
  const next: MacroRunLog = {
    id: `mrun-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    ...entry,
  };
  const updated = [next, ...loadMacroHistory()].slice(0, 60);
  try {
    window.localStorage.setItem(MACRO_HISTORY_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage errors
  }
  return updated;
}

export function createMacro(input: {
  name: string;
  description?: string;
  voiceTrigger?: string;
  steps: MacroRecordedStep[];
}): SavedMacro {
  const newMacro: SavedMacro = {
    id: `macro-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: input.name.trim() || `Macro ${new Date().toLocaleTimeString()}`,
    description: (input.description || '').trim(),
    voiceTrigger: (input.voiceTrigger || '').trim().toLowerCase(),
    steps: input.steps,
    createdAt: new Date().toISOString(),
  };

  const existing = loadSavedMacros();
  saveMacros([newMacro, ...existing]);

  recordAuditLog({
    actionType: 'macro-create',
    title: `Created Macro: ${newMacro.name}`,
    target: `${newMacro.steps.length} steps`,
    status: 'executed',
    executedBy: 'user',
  });

  return newMacro;
}

export function renameMacro(id: string, newName: string, newDescription?: string): SavedMacro[] {
  const trimmed = newName.trim();
  const updated = loadSavedMacros().map((m) =>
    m.id === id
      ? {
          ...m,
          name: trimmed || m.name,
          description: newDescription !== undefined ? newDescription.trim() : m.description,
        }
      : m
  );
  saveMacros(updated);
  return updated;
}

export function deleteMacro(id: string): void {
  const existing = loadSavedMacros();
  saveMacros(existing.filter((m) => m.id !== id));
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function replayMacro(
  macro: SavedMacro,
  onStepProgress?: (stepIdx: number, total: number) => void,
  options?: ReplayMacroOptions
): Promise<MacroReplayOutcome> {
  if (options?.signal?.aborted) {
    return {
      success: false,
      executedSteps: 0,
      totalSteps: macro.steps.length,
      note: 'Macro replay was cancelled before starting.',
      stepResults: [],
    };
  }

  if (!isNativeAndroidApk() || !isNativeAccessibilityEnabled()) {
    const note = !isNativeAndroidApk()
      ? 'Native Android APK required to replay UI macros.'
      : 'Accessibility Service must be enabled in Settings.';
    appendMacroHistory({
      macroId: macro.id,
      macroName: macro.name,
      executedSteps: 0,
      totalSteps: macro.steps.length,
      success: false,
      note,
    });
    return {
      success: false,
      executedSteps: 0,
      totalSteps: macro.steps.length,
      note,
      stepResults: [],
    };
  }

  const stepResults: MacroStepResult[] = [];
  let count = 0;

  for (let i = 0; i < macro.steps.length; i++) {
    if (options?.signal?.aborted) {
      break;
    }

    const step = macro.steps[i];
    onStepProgress?.(i + 1, macro.steps.length);

    let command: NativeCommandName | null = null;
    let params: Record<string, unknown> = {};

    if (step.type === 'click' && step.x != null && step.y != null) {
      command = 'accessibility.click_at';
      params = { x: step.x, y: step.y };
    } else if (step.type === 'click' && step.viewId) {
      command = 'accessibility.click_id';
      params = { viewId: step.viewId };
    } else if (step.type === 'click' && step.text) {
      command = 'accessibility.click_text';
      params = { query: step.text };
    } else if (step.type === 'type' && step.text) {
      command = 'accessibility.type_text';
      params = { text: step.text, clearFirst: true };
    } else if (step.type === 'scroll' && step.direction) {
      command = 'accessibility.scroll';
      params = { direction: step.direction };
    }

    if (!command) {
      stepResults.push({
        stepIndex: i + 1,
        type: step.type,
        command: 'unsupported',
        ok: false,
        verified: false,
        errorCode: 'INVALID_PARAMS',
        errorMessage: `Unrecognized macro step structure at index ${i + 1}`,
      });
      continue;
    }

    const stepStartMs = Date.now();
    const requestId = `macro-${macro.id}-s${i + 1}-${stepStartMs}`;
    let selectorRef: SelectorReference | undefined;
    if (command === 'accessibility.click_at' && step.x != null && step.y != null) {
      selectorRef = {
        selectorKey: `coords_${Math.round(step.x / 20) * 20}_${Math.round(step.y / 20) * 20}`,
        strategy: 'coordinates',
      };
    } else if (command === 'accessibility.click_id' && step.viewId) {
      selectorRef = { selectorKey: step.viewId, strategy: 'view_id' };
    } else if (command === 'accessibility.click_text' && step.text) {
      selectorRef = { selectorKey: step.text, strategy: 'text' };
    } else if (command === 'accessibility.type_text') {
      // Never retain raw typed text in Stage 5 feedback selector metadata
      selectorRef = { selectorKey: 'focused_input', strategy: 'unknown' };
    }

    const canonicalActionId = resolveUnifiedAction(command)?.canonicalActionId ?? command;

    try {
      const resp = await dispatchNativeCommand({
        command,
        params,
        approved: options?.approved ?? true,
        signal: options?.signal,
        requestId,
      });

      const stepOk = resp.ok && resp.verified;
      if (stepOk) {
        count++;
      }

      stepResults.push({
        stepIndex: i + 1,
        type: step.type,
        command,
        ok: resp.ok,
        verified: resp.verified,
        verificationStatus: resp.verificationStatus,
        verificationEvidence: resp.verificationEvidence,
        errorCode: resp.errorCode,
        errorMessage: resp.errorMessage ?? resp.verificationReason,
      });

      try {
        recordExecutionFeedback({
          requestId,
          canonicalActionId,
          rawCommand: command,
          sourceKind: 'macro',
          macroId: macro.id,
          stepId: `step-${i + 1}`,
          verificationStatus: resp.verificationStatus ?? (stepOk ? 'verified' : 'failed'),
          cancelled: options?.signal?.aborted || resp.errorCode === 'CANCELLED',
          errorCode: resp.errorCode as NmaiErrorCode | undefined,
          recoveryAttempts: 1,
          evidence: resp.verificationEvidence ?? null,
          selectorRef,
          durationMs: Date.now() - stepStartMs,
        });
      } catch {
        // Never disrupt macro replay on feedback storage failure
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      stepResults.push({
        stepIndex: i + 1,
        type: step.type,
        command,
        ok: false,
        verified: false,
        errorMessage: msg,
      });
      try {
        recordExecutionFeedback({
          requestId,
          canonicalActionId,
          rawCommand: command,
          sourceKind: 'macro',
          macroId: macro.id,
          stepId: `step-${i + 1}`,
          verificationStatus: 'failed',
          errorCode: 'EXECUTION_FAILED',
          recoveryAttempts: 1,
          selectorRef,
          durationMs: Date.now() - stepStartMs,
        });
      } catch {
        // Never disrupt macro replay on feedback storage failure
      }
    }

    await sleep(400);
  }

  const success = count > 0 && count === macro.steps.length;

  // Update last run timestamp
  const all = loadSavedMacros();
  saveMacros(
    all.map((m) => (m.id === macro.id ? { ...m, lastRunAt: new Date().toISOString() } : m))
  );

  appendMacroHistory({
    macroId: macro.id,
    macroName: macro.name,
    executedSteps: count,
    totalSteps: macro.steps.length,
    success,
    note: success
      ? `Completed and verified ${count}/${macro.steps.length} steps.`
      : `Executed ${count}/${macro.steps.length} verified steps.`,
  });

  recordAuditLog({
    actionType: 'macro-replay',
    title: `Replayed Macro: ${macro.name}`,
    target: `${count}/${macro.steps.length} steps verified`,
    status: success ? 'executed' : count > 0 ? 'executed' : 'failed',
    executedBy: 'user',
  });

  return {
    success,
    executedSteps: count,
    totalSteps: macro.steps.length,
    note: `Completed ${count}/${macro.steps.length} verified steps`,
    stepResults,
  };
}
