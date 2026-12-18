import {
  accessibilityClickAtNative,
  accessibilityClickTextNative,
  accessibilityScrollNative,
  accessibilityTypeTextNative,
  isMacroRecordingNative,
  isNativeAccessibilityEnabled,
  isNativeAndroidApk,
  startMacroRecordingNative,
  stopMacroRecordingNative,
} from '../../core/nativeBridge';
import type { MacroRecordedStep } from '../../core/types';
import { recordAuditLog } from '../safety/safetyGuardrails';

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
  onStepProgress?: (stepIdx: number, total: number) => void
): Promise<{ success: boolean; executedSteps: number; note?: string }> {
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
    return { success: false, executedSteps: 0, note };
  }

  let count = 0;
  for (let i = 0; i < macro.steps.length; i++) {
    const step = macro.steps[i];
    onStepProgress?.(i + 1, macro.steps.length);

    try {
      let ok = false;
      if (step.type === 'click' && step.x != null && step.y != null) {
        ok = accessibilityClickAtNative(step.x, step.y);
      } else if (step.type === 'click' && step.text) {
        ok = accessibilityClickTextNative(step.text);
      } else if (step.type === 'type' && step.text) {
        ok = accessibilityTypeTextNative(step.text, true);
      } else if (step.type === 'scroll' && step.direction) {
        ok = accessibilityScrollNative(step.direction);
      }
      if (ok) count++;
    } catch {
      // Step failed
    }

    await sleep(650);
  }

  const success = count > 0;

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
    note: success ? `Completed ${count}/${macro.steps.length} steps` : 'No steps executed',
  });

  recordAuditLog({
    actionType: 'macro-replay',
    title: `Replayed Macro: ${macro.name}`,
    target: `${count}/${macro.steps.length} steps executed`,
    status: success ? 'executed' : 'failed',
    executedBy: 'user',
  });

  return { success, executedSteps: count };
}
