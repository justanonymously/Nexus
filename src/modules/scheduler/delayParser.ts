/**
 * NEXUS Phase 5.1 — Natural Language Delay Parser
 *
 * Extracts delay duration and target action from natural language prompts like:
 *   - "Open YouTube after 10 seconds"
 *   - "Open Instagram in 2 minutes"
 *   - "Remind me after 30 seconds"
 *   - "Start diagnostics after 5 seconds"
 */

import type { DelayParseResult } from './schedulerTypes.ts';
import type { NativeCommandName } from '../native/nativeCommandLayer.ts';

export function parseDelayedCommandPrompt(prompt: string): DelayParseResult {
  const trimmed = prompt.trim();
  const lower = trimmed.toLowerCase();

  // Regex for delay phrase: e.g., "after 10 seconds", "in 2 minutes", "after 5 secs", "in 1 min"
  const delayRegex = /\b(?:after|in)\s+(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours)\b/i;
  const match = lower.match(delayRegex);

  if (!match) {
    return {
      success: false,
      actionTitle: trimmed,
      nativeCommand: 'device.diagnostics',
      params: {},
      delaySeconds: 0,
      error: 'Could not detect a valid time delay (e.g. "after 10 seconds" or "in 2 minutes").',
    };
  }

  const amount = parseInt(match[1], 10);
  const unit = match[2].toLowerCase();
  let delaySeconds = amount;

  if (unit.startsWith('m')) {
    delaySeconds = amount * 60;
  } else if (unit.startsWith('h')) {
    delaySeconds = amount * 3600;
  } else {
    delaySeconds = amount; // seconds
  }

  if (Number.isNaN(delaySeconds) || delaySeconds <= 0) {
    return {
      success: false,
      actionTitle: trimmed,
      nativeCommand: 'device.diagnostics',
      params: {},
      delaySeconds: 0,
      error: 'Detected delay duration must be greater than zero.',
    };
  }

  // Strip the delay clause from prompt to extract action part
  const actionPart = trimmed.replace(match[0], '').replace(/\b(?:after|in)\b/gi, '').trim();
  const lowerAction = actionPart.toLowerCase();

  let nativeCommand: NativeCommandName = 'apps.launch_name';
  let params: Record<string, unknown> = {};
  let actionTitle = actionPart || `Delayed Task (${delaySeconds}s)`;
  let canonicalActionId = 'apps.launch.name';

  if (/\b(?:youtube|yt)\b/.test(lowerAction)) {
    nativeCommand = 'apps.open_deep_link';
    params = { packageName: 'com.google.android.youtube', query: 'YouTube' };
    actionTitle = 'Open YouTube';
    canonicalActionId = 'apps.deeplink.open';
  } else if (/\b(?:instagram|insta)\b/.test(lowerAction)) {
    nativeCommand = 'apps.launch_name';
    params = { name: 'Instagram' };
    actionTitle = 'Open Instagram';
    canonicalActionId = 'apps.launch.name';
  } else if (/\b(?:spotify)\b/.test(lowerAction)) {
    nativeCommand = 'apps.open_deep_link';
    params = { packageName: 'com.spotify.music', query: 'Spotify' };
    actionTitle = 'Open Spotify';
    canonicalActionId = 'apps.deeplink.open';
  } else if (/\b(?:settings)\b/.test(lowerAction)) {
    nativeCommand = 'device.open_settings';
    params = {};
    actionTitle = 'Open Settings';
    canonicalActionId = 'device.settings.open';
  } else if (/\b(?:diagnostics|telemetry)\b/.test(lowerAction)) {
    nativeCommand = 'device.diagnostics';
    params = {};
    actionTitle = 'Read Device Diagnostics';
    canonicalActionId = 'device.diagnostics.read';
  } else {
    // General app launch or fallback
    const targetApp = actionPart.replace(/^(?:open|launch|start|run|go\s+to)\s+/i, '').trim();
    if (targetApp) {
      nativeCommand = 'apps.launch_name';
      params = { name: targetApp };
      actionTitle = `Open ${targetApp}`;
      canonicalActionId = 'apps.launch.name';
    } else {
      nativeCommand = 'device.diagnostics';
      params = {};
      actionTitle = 'Delayed System Check';
      canonicalActionId = 'device.diagnostics.read';
    }
  }

  return {
    success: true,
    actionTitle,
    nativeCommand,
    params,
    delaySeconds,
    canonicalActionId,
  };
}
