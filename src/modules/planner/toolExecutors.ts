/**
 * NEXUS 2.1 — Phase 4.2: Registered Tool Execution Adapters
 *
 * Connects the 18-tool catalog from Phase 4.1 directly to real implemented
 * NEXUS services. Never invents tools, never simulates success, and never
 * marks a step SUCCESS without verifying its actual output.
 */

import { isNativeAndroidApk } from '../../core/nativeBridge';
import { dispatchNativeCommand } from '../native/nativeCommandLayer';
import { streamGeminiChat } from '../ai/aiService';
import { generateEvolutionProposal } from '../agents/orchestrator';
import { searchMemoriesContextual } from '../memory/memoryService';
import {
  createReminder,
  loadReminders,
  matchQuickReminderCommand,
  saveReminders,
} from '../schedules/scheduleService';
import {
  executeHardwareSkill,
  executeMapsSkill,
  executeRobloxSkill,
  executeSpotifySkill,
  executeYouTubeSkill,
} from '../skills/skillsRegistry';
import type { TaskToolId } from './taskPlannerTypes';
import type { ToolExecutorContext, ToolExecutorFn, ToolExecutionResult } from './executionTypes';

function extractQuery(objective: string, stripWords: RegExp): string {
  const stripped = objective.replace(stripWords, ' ').replace(/\s+/g, ' ').trim();
  return stripped.length >= 2 ? stripped : objective.trim();
}

function isTransientError(message: string): boolean {
  return /\b(timeout|timed out|network|fetch failed|econnreset|429|502|503|504|temporar|rate limit|unavailable)\b/i.test(
    message
  );
}

/**
 * Strictly validate every tool output before permitting SUCCESS status.
 */
export function validateToolExecutionResult(result: ToolExecutionResult): {
  valid: boolean;
  reason?: string;
} {
  if (!result || typeof result !== 'object') {
    return { valid: false, reason: 'Tool returned an empty or malformed result object.' };
  }
  if (!result.ok) {
    return { valid: false, reason: result.errorMessage || result.outputSummary || 'Tool reported failure.' };
  }
  if (!result.verified) {
    return {
      valid: false,
      reason: 'Tool reported ok=true without verification evidence — refusing to mark SUCCESS.',
    };
  }
  if (typeof result.outputSummary !== 'string' || result.outputSummary.trim().length === 0) {
    return { valid: false, reason: 'Tool returned empty output summary.' };
  }
  return { valid: true };
}

export const REAL_TOOL_EXECUTORS: Record<TaskToolId, ToolExecutorFn> = {
  'memory.search': async (ctx) => {
    const hits = searchMemoriesContextual(ctx.memories, ctx.step.objective, 5);
    return {
      ok: true,
      verified: true,
      outputSummary:
        hits.length > 0
          ? `Found ${hits.length} memory record(s): ${hits.map((h) => h.title).join(', ')}.`
          : `Searched ${ctx.memories.length} local memory record(s); 0 strong matches.`,
      data: { memoryCount: ctx.memories.length, matchCount: hits.length },
    };
  },

  'ai.chat': async (ctx) => {
    try {
      const result = await streamGeminiChat({
        message: ctx.step.objective,
        model: ctx.model,
        signal: ctx.signal,
        onDelta: () => {},
      });
      const text = result.fullText.trim();
      if (!text) {
        return {
          ok: false,
          verified: false,
          retryable: true,
          errorCode: 'EMPTY_AI_RESPONSE',
          errorMessage: 'AI reasoning returned an empty response.',
          outputSummary: 'AI returned no text.',
        };
      }
      return {
        ok: true,
        verified: true,
        outputSummary: text.slice(0, 220),
        data: { responseChars: text.length, model: ctx.model },
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return {
          ok: false,
          verified: false,
          retryable: false,
          errorCode: 'ABORTED',
          errorMessage: 'AI reasoning aborted by cancellation or timeout.',
          outputSummary: 'Request cancelled.',
        };
      }
      const msg = err instanceof Error ? err.message : 'AI request failed.';
      return {
        ok: false,
        verified: false,
        retryable: isTransientError(msg),
        errorCode: 'AI_CHAT_FAILED',
        errorMessage: msg,
        outputSummary: msg,
      };
    }
  },

  'ai.vision': async () => ({
    ok: false,
    verified: false,
    retryable: false,
    errorCode: 'REQUIRES_USER_INPUT',
    errorMessage:
      'Vision analysis requires you to select a photo or capture a camera frame in the Vision tab.',
    outputSummary: 'Awaiting user-provided image input.',
  }),

  'device.diagnostics': async (ctx) => {
    const mode = ctx.plannerContext.isNativeAndroid ? 'Native Android APK' : 'Web/PWA Browser';
    let batteryInfo = 'unavailable';
    try {
      if (typeof navigator !== 'undefined' && 'getBattery' in navigator) {
        const battery = await (
          navigator as Navigator & {
            getBattery: () => Promise<{ level: number; charging: boolean }>;
          }
        ).getBattery();
        batteryInfo = `${Math.round(battery.level * 100)}% (${battery.charging ? 'charging' : 'discharging'})`;
      }
    } catch {
      batteryInfo = 'restricted';
    }
    return {
      ok: true,
      verified: true,
      outputSummary: `Runtime: ${mode} · Online=${ctx.plannerContext.isOnline} · Server=${ctx.plannerContext.serverOnline ? 'online' : 'offline'} · Battery=${batteryInfo}.`,
      data: {
        nativeAndroid: ctx.plannerContext.isNativeAndroid,
        online: ctx.plannerContext.isOnline,
        serverOnline: ctx.plannerContext.serverOnline,
        batteryInfo,
      },
    };
  },

  'device.torch': async (ctx) => {
    const lower = ctx.step.objective.toLowerCase();
    const enabled = /\boff\b/.test(lower) ? false : /\bon\b/.test(lower) ? true : undefined;
    const res = await dispatchNativeCommand<{ torchOn?: boolean }>({
      command: 'device.set_torch',
      params: enabled === undefined ? {} : { enabled },
      signal: ctx.signal,
    });
    const ok = res.ok && res.verified;
    return {
      ok,
      verified: ok,
      verificationStatus: res.verificationStatus ?? (ok ? 'verified' : 'failed'),
      verificationReason: res.verificationReason,
      verificationEvidence: res.verificationEvidence ?? null,
      canonicalActionId: res.canonicalActionId,
      requestId: res.requestId,
      structuredError: res.structuredError,
      retryable: res.structuredError?.retryable ?? false,
      outputSummary: ok
        ? `Flashlight verified ${res.data?.torchOn ? 'ON' : 'OFF'}.`
        : res.verificationReason ?? res.errorMessage ?? 'Flashlight control unavailable.',
      errorCode: ok ? undefined : res.structuredError?.errorCode ?? res.errorCode ?? 'EXECUTION_FAILED',
      errorMessage: ok ? undefined : res.errorMessage ?? res.verificationReason,
    };
  },

  'device.volume': async (ctx) => {
    const lower = ctx.step.objective.toLowerCase();
    if (/\bunmute\b|\bmute\b|\bsilence\b/.test(lower)) {
      const muted = !/\bunmute\b/.test(lower);
      const res = await dispatchNativeCommand({
        command: 'device.set_mute',
        params: { muted },
        signal: ctx.signal,
      });
      const ok = res.ok && res.verified;
      return {
        ok,
        verified: ok,
        verificationStatus: res.verificationStatus ?? (ok ? 'verified' : 'failed'),
        verificationReason: res.verificationReason,
        verificationEvidence: res.verificationEvidence ?? null,
        canonicalActionId: res.canonicalActionId,
        requestId: res.requestId,
        structuredError: res.structuredError,
        retryable: res.structuredError?.retryable ?? false,
        outputSummary: ok
          ? muted
            ? 'Device muted.'
            : 'Device unmuted.'
          : res.verificationReason ?? res.errorMessage ?? 'Volume mute failed.',
        errorCode: ok ? undefined : res.structuredError?.errorCode ?? res.errorCode ?? 'EXECUTION_FAILED',
        errorMessage: ok ? undefined : res.errorMessage ?? res.verificationReason,
      };
    }
    const delta = /\bdown\b|\blower\b/.test(lower) ? -1 : 1;
    const res = await dispatchNativeCommand<{ percent?: number }>({
      command: 'device.set_volume',
      params: { stream: 'media', delta },
      signal: ctx.signal,
    });
    const ok = res.ok && res.verified;
    return {
      ok,
      verified: ok,
      verificationStatus: res.verificationStatus ?? (ok ? 'verified' : 'failed'),
      verificationReason: res.verificationReason,
      verificationEvidence: res.verificationEvidence ?? null,
      canonicalActionId: res.canonicalActionId,
      requestId: res.requestId,
      structuredError: res.structuredError,
      retryable: res.structuredError?.retryable ?? false,
      outputSummary: ok
        ? `Media volume verified at ${res.data?.percent ?? '?'}%.`
        : res.verificationReason ?? res.errorMessage ?? 'Volume adjustment failed.',
      errorCode: ok ? undefined : res.structuredError?.errorCode ?? res.errorCode ?? 'EXECUTION_FAILED',
      errorMessage: ok ? undefined : res.errorMessage ?? res.verificationReason,
    };
  },

  'device.brightness': async (ctx) => {
    const match = ctx.step.objective.match(/(\d{1,3})\s*%/);
    const pct = match ? Math.min(100, Math.max(1, Number(match[1]))) : 50;
    const res = await dispatchNativeCommand<{ actualPercent?: number; percent?: number }>({
      command: 'device.set_brightness',
      params: { percent: pct },
      signal: ctx.signal,
    });
    const ok = res.ok && res.verified;
    const observedPct = res.data?.actualPercent ?? res.data?.percent ?? pct;
    return {
      ok,
      verified: ok,
      verificationStatus: res.verificationStatus ?? (ok ? 'verified' : 'failed'),
      verificationReason: res.verificationReason,
      verificationEvidence: res.verificationEvidence ?? null,
      canonicalActionId: res.canonicalActionId,
      requestId: res.requestId,
      structuredError: res.structuredError,
      retryable: res.structuredError?.retryable ?? false,
      outputSummary: ok
        ? `Brightness verified at ${observedPct}%.`
        : res.verificationReason ?? res.errorMessage ?? 'Brightness adjustment failed.',
      errorCode: ok ? undefined : res.structuredError?.errorCode ?? res.errorCode ?? 'EXECUTION_FAILED',
      errorMessage: ok ? undefined : res.errorMessage ?? res.verificationReason,
    };
  },

  'device.settings': async (ctx) => {
    const lower = ctx.step.objective.toLowerCase();
    const screen = /\bbluetooth\b/.test(lower) ? 'bluetooth' : 'wifi';
    const res = await dispatchNativeCommand({
      command: 'device.open_settings',
      params: { screen },
      signal: ctx.signal,
    });
    const ok = res.ok && res.verified;
    return {
      ok,
      verified: ok,
      verificationStatus: res.verificationStatus ?? (ok ? 'verified' : 'failed'),
      verificationReason: res.verificationReason,
      verificationEvidence: res.verificationEvidence ?? null,
      canonicalActionId: res.canonicalActionId,
      requestId: res.requestId,
      structuredError: res.structuredError,
      retryable: res.structuredError?.retryable ?? false,
      outputSummary: ok
        ? `Opened Android ${screen} settings.`
        : res.verificationReason ?? res.errorMessage ?? 'Settings open failed.',
      errorCode: ok ? undefined : res.structuredError?.errorCode ?? res.errorCode ?? 'EXECUTION_FAILED',
      errorMessage: ok ? undefined : res.errorMessage ?? res.verificationReason,
    };
  },

  'app.launch': async (ctx) => {
    if (!isNativeAndroidApk()) {
      return {
        ok: false,
        verified: false,
        verificationStatus: 'failed',
        retryable: false,
        errorCode: 'NATIVE_BRIDGE_UNAVAILABLE',
        errorMessage: 'App launching requires the installed Android APK (com.nexus.assistant).',
        outputSummary: 'Unavailable in browser mode.',
      };
    }
    const appName = extractQuery(
      ctx.step.objective,
      /\b(open|launch|start|the|app|application|on|device|via|intent)\b/gi
    );
    const res = await dispatchNativeCommand<{ launchedName?: string }>({
      command: 'apps.launch_name',
      params: { query: appName },
      signal: ctx.signal,
    });
    const launchedName = res.data?.launchedName ?? '';
    const ok = res.ok && res.verified && Boolean(launchedName);
    return {
      ok,
      verified: ok,
      verificationStatus: res.verificationStatus ?? (ok ? 'verified' : 'failed'),
      verificationReason: res.verificationReason,
      verificationEvidence: res.verificationEvidence ?? null,
      canonicalActionId: res.canonicalActionId,
      requestId: res.requestId,
      structuredError: res.structuredError,
      retryable: res.structuredError?.retryable ?? false,
      outputSummary: ok
        ? `Launched native app "${appName}" (${launchedName}).`
        : res.verificationReason ?? res.errorMessage ?? `Could not launch "${appName}".`,
      data: ok ? { packageName: launchedName } : undefined,
      errorCode: ok ? undefined : res.structuredError?.errorCode ?? res.errorCode ?? 'APP_LAUNCH_FAILED',
      errorMessage: ok ? undefined : res.errorMessage ?? res.verificationReason ?? `Android did not launch "${appName}".`,
    };
  },

  'app.youtube': async (ctx) => {
    const q = extractQuery(
      ctx.step.objective,
      /\b(open|play|search|launch|youtube|video|with|the|requested|query|deep|link|to|on|for)\b/gi
    );
    const res = await executeYouTubeSkill({ action: 'play', query: q });
    return {
      ok: res.success,
      verified: res.success,
      retryable: false,
      outputSummary: res.message,
      errorCode: res.success ? undefined : 'YOUTUBE_FAILED',
      errorMessage: res.success ? undefined : res.message,
    };
  },

  'app.spotify': async (ctx) => {
    const q = extractQuery(
      ctx.step.objective,
      /\b(open|play|search|launch|spotify|music|track|playlist|with|the|requested|deep|link|on)\b/gi
    );
    const res = executeSpotifySkill(q);
    return {
      ok: res.success,
      verified: res.success,
      retryable: false,
      outputSummary: res.message,
      errorCode: res.success ? undefined : 'SPOTIFY_FAILED',
      errorMessage: res.success ? undefined : res.message,
    };
  },

  'app.maps': async (ctx) => {
    const dest = extractQuery(
      ctx.step.objective,
      /\b(prepare|open|launch|google|maps|navigation|navigate|directions|route|to)\b/gi
    );
    const res = executeMapsSkill(dest);
    return {
      ok: res.success,
      verified: res.success,
      retryable: false,
      outputSummary: res.message,
      errorCode: res.success ? undefined : 'MAPS_FAILED',
      errorMessage: res.success ? undefined : res.message,
    };
  },

  'app.roblox': async (ctx) => {
    const q = extractQuery(
      ctx.step.objective,
      /\b(open|play|launch|roblox|experience|via|saved|placeid|link|deep)\b/gi
    );
    const res = await executeRobloxSkill(q);
    return {
      ok: res.success,
      verified: res.success,
      retryable: false,
      outputSummary: res.message,
      errorCode: res.success ? undefined : 'ROBLOX_FAILED',
      errorMessage: res.success ? undefined : res.message,
    };
  },

  'screen.agent': async () => ({
    ok: false,
    verified: false,
    retryable: false,
    errorCode: 'MANUAL_SCREEN_AGENT_REQUIRED',
    errorMessage:
      'Interactive Screen Agent actions require active Accessibility Service permission on the Android APK and dedicated owner start.',
    outputSummary: 'Screen Agent automation not executed automatically.',
  }),

  'schedule.reminder': async (ctx) => {
    const matched = matchQuickReminderCommand(ctx.step.objective);
    const fallbackDue = new Date(Date.now() + 60 * 60_000).toISOString();
    const reminder = createReminder({
      title: matched?.title || ctx.step.objective.replace(/^create\s+reminder\s*:?\s*/i, '').trim() || 'NEXUS Reminder',
      note: `Created by execution run ${ctx.runId}`,
      dueAt: matched?.dueAt || fallbackDue,
      repeat: matched?.repeat || 'once',
    });
    const existing = loadReminders();
    const next = [reminder, ...existing];
    saveReminders(next);
    // Verify real persistence before declaring success
    const verifiedExists = loadReminders().some((r) => r.id === reminder.id);
    if (!verifiedExists) {
      return {
        ok: false,
        verified: false,
        retryable: false,
        errorCode: 'STORAGE_VERIFY_FAILED',
        errorMessage: 'Reminder could not be verified in local storage after save.',
        outputSummary: 'Reminder persistence verification failed.',
      };
    }
    return {
      ok: true,
      verified: true,
      outputSummary: `Saved & verified reminder "${reminder.title}" (${reminder.dueAt}).`,
      data: { reminderId: reminder.id, dueAt: reminder.dueAt },
    };
  },

  'evolution.proposal': async (ctx) => {
    try {
      const proposal = await generateEvolutionProposal({
        prompt: ctx.step.objective,
        model: ctx.model,
      });
      return {
        ok: true,
        verified: true,
        outputSummary: `Generated review-only proposal (${proposal.existingFiles.length} existing files verified).`,
        data: { track: proposal.track, verifiedFiles: proposal.existingFiles.length },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Evolution proposal failed.';
      return {
        ok: false,
        verified: false,
        retryable: isTransientError(msg),
        errorCode: 'EVOLUTION_FAILED',
        errorMessage: msg,
        outputSummary: msg,
      };
    }
  },

  'verify.outcome': async (ctx) => {
    const deps = ctx.step.dependencies.length > 0
      ? ctx.step.dependencies.map((id) => ctx.priorResults[id]).filter(Boolean)
      : Object.values(ctx.priorResults).filter((r) => r.stepId !== ctx.step.id);

    const failed = deps.filter((d) => d.state === 'FAILED' || d.state === 'SKIPPED' || d.state === 'CANCELLED');
    const unverified = deps.filter((d) => d.state === 'SUCCESS' && !d.verified);
    const succeeded = deps.filter((d) => d.state === 'SUCCESS' && d.verified);

    if (failed.length > 0 || unverified.length > 0) {
      const reasons = [
        ...failed.map((f) => `${f.stepId}=${f.state}`),
        ...unverified.map((u) => `${u.stepId}=unverified`),
      ].join(', ');
      return {
        ok: false,
        verified: false,
        retryable: false,
        errorCode: 'VERIFICATION_FAILED',
        errorMessage: `Verification failed: ${reasons}.`,
        outputSummary: `Verified ${succeeded.length}/${deps.length} prerequisite step(s); blocked by: ${reasons}.`,
      };
    }

    return {
      ok: true,
      verified: true,
      outputSummary: `Verified all ${succeeded.length} prerequisite step(s) completed with real evidence.`,
      data: { verifiedCount: succeeded.length },
    };
  },

  'user.clarify': async (ctx) => ({
    ok: false,
    verified: false,
    retryable: false,
    errorCode: 'REQUIRES_USER_CLARIFICATION',
    errorMessage: `Owner clarification required before proceeding: "${ctx.step.objective}".`,
    outputSummary: 'Awaiting user clarification.',
  }),
};

export function resolveToolExecutor(
  toolId: TaskToolId,
  overrides?: Partial<Record<TaskToolId, ToolExecutorFn>>
): ToolExecutorFn | null {
  if (overrides && typeof overrides[toolId] === 'function') {
    return overrides[toolId]!;
  }
  return REAL_TOOL_EXECUTORS[toolId] ?? null;
}

export async function runWithTimeout(
  executor: ToolExecutorFn,
  ctx: ToolExecutorContext,
  timeoutMs: number
): Promise<ToolExecutionResult> {
  if (ctx.signal?.aborted) {
    return {
      ok: false,
      verified: false,
      retryable: false,
      errorCode: 'CANCELLED',
      errorMessage: 'Step cancelled before execution.',
      outputSummary: 'Cancelled before execution.',
    };
  }
  if (timeoutMs <= 0) {
    return executor(ctx);
  }

  const stepController = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onParentAbort: (() => void) | undefined;

  const abortPromise = new Promise<ToolExecutionResult>((resolve) => {
    onParentAbort = () => {
      stepController.abort(ctx.signal?.reason);
      resolve({
        ok: false,
        verified: false,
        retryable: false,
        errorCode: 'CANCELLED',
        errorMessage: 'Step cancelled.',
        outputSummary: 'Cancelled.',
      });
    };
    ctx.signal?.addEventListener('abort', onParentAbort, { once: true });
    timer = setTimeout(() => {
      stepController.abort();
      resolve({
        ok: false,
        verified: false,
        retryable: true,
        errorCode: 'TIMEOUT',
        errorMessage: `Step timed out after ${timeoutMs}ms.`,
        outputSummary: `Timed out after ${timeoutMs}ms.`,
      });
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      executor({ ...ctx, signal: stepController.signal }),
      abortPromise,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (onParentAbort) ctx.signal?.removeEventListener('abort', onParentAbort);
  }
}
