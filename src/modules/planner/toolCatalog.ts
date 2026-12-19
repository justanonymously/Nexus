/**
 * NEXUS 2.1 — Phase 4.1: Registered Tool Catalog & Availability Checker
 *
 * Maps every planner step's requiredTool to actual implemented NEXUS capabilities
 * so validation detects unavailable tools, APK-only requirements, network needs,
 * and missing permissions honestly before any execution is attempted.
 */

import type {
  PlannerContext,
  TaskToolId,
  ToolAvailability,
  ToolDescriptor,
} from './taskPlannerTypes';

export const TOOL_CATALOG: Record<TaskToolId, ToolDescriptor> = {
  'memory.search': {
    id: 'memory.search',
    label: 'Memory Vault Search',
    description: 'Search local on-device Memory Vault for relevant context and preferences.',
    agent: 'memory',
    requiresNativeAndroid: false,
    requiresNetwork: false,
    requiresUserApproval: false,
    reversible: true,
  },
  'ai.chat': {
    id: 'ai.chat',
    label: 'Gemini Reasoning',
    description: 'Synthesize answers, summaries, or drafts via the backend AI proxy.',
    agent: 'research',
    requiresNativeAndroid: false,
    requiresNetwork: true,
    requiresUserApproval: false,
    reversible: true,
  },
  'ai.vision': {
    id: 'ai.vision',
    label: 'Vision Analysis',
    description: 'Analyze screenshots or camera images with user consent.',
    agent: 'vision',
    requiresNativeAndroid: false,
    requiresNetwork: true,
    requiredPermission: 'camera',
    requiresUserApproval: true,
    reversible: true,
  },
  'device.diagnostics': {
    id: 'device.diagnostics',
    label: 'Device Diagnostics',
    description: 'Inspect real battery, connectivity, runtime mode, and permission states.',
    agent: 'diagnostic',
    requiresNativeAndroid: false,
    requiresNetwork: false,
    requiresUserApproval: false,
    reversible: true,
  },
  'device.torch': {
    id: 'device.torch',
    label: 'Flashlight Control',
    description: 'Toggle or set Android device torch (requires native Android APK).',
    agent: 'phone',
    requiresNativeAndroid: true,
    requiresNetwork: false,
    requiresUserApproval: false,
    reversible: true,
  },
  'device.volume': {
    id: 'device.volume',
    label: 'Volume & Mute Control',
    description: 'Adjust media volume or mute state (requires native Android APK).',
    agent: 'phone',
    requiresNativeAndroid: true,
    requiresNetwork: false,
    requiresUserApproval: false,
    reversible: true,
  },
  'device.brightness': {
    id: 'device.brightness',
    label: 'Brightness Control',
    description: 'Adjust screen brightness percentage (requires native Android APK).',
    agent: 'phone',
    requiresNativeAndroid: true,
    requiresNetwork: false,
    requiresUserApproval: false,
    reversible: true,
  },
  'device.settings': {
    id: 'device.settings',
    label: 'Android System Settings',
    description: 'Open Wi-Fi, Bluetooth, or app permission settings screens.',
    agent: 'phone',
    requiresNativeAndroid: true,
    requiresNetwork: false,
    requiresUserApproval: false,
    reversible: true,
  },
  'app.launch': {
    id: 'app.launch',
    label: 'App Launcher',
    description: 'Launch an installed Android app via package name or intent.',
    agent: 'phone',
    requiresNativeAndroid: true,
    requiresNetwork: false,
    requiresUserApproval: false,
    reversible: true,
  },
  'app.youtube': {
    id: 'app.youtube',
    label: 'YouTube Deep Link',
    description: 'Open YouTube search or video playback via deep link.',
    agent: 'phone',
    requiresNativeAndroid: false,
    requiresNetwork: true,
    requiresUserApproval: false,
    reversible: true,
  },
  'app.spotify': {
    id: 'app.spotify',
    label: 'Spotify Deep Link',
    description: 'Open Spotify search via deep link or Android package.',
    agent: 'phone',
    requiresNativeAndroid: false,
    requiresNetwork: true,
    requiresUserApproval: false,
    reversible: true,
  },
  'app.maps': {
    id: 'app.maps',
    label: 'Google Maps Navigation',
    description: 'Launch turn-by-turn directions in Google Maps.',
    agent: 'phone',
    requiresNativeAndroid: false,
    requiresNetwork: true,
    requiresUserApproval: false,
    reversible: true,
  },
  'app.roblox': {
    id: 'app.roblox',
    label: 'Roblox Deep Link',
    description: 'Launch Roblox experience via saved placeId deep link.',
    agent: 'phone',
    requiresNativeAndroid: false,
    requiresNetwork: true,
    requiresUserApproval: false,
    reversible: true,
  },
  'screen.agent': {
    id: 'screen.agent',
    label: 'Screen Automation Agent',
    description: 'Observe screen and perform interactive taps/swipes via Accessibility Service.',
    agent: 'phone',
    requiresNativeAndroid: true,
    requiresNetwork: true,
    requiredPermission: 'accessibility',
    requiresUserApproval: true,
    reversible: false,
  },
  'schedule.reminder': {
    id: 'schedule.reminder',
    label: 'Reminder Scheduler',
    description: 'Create a persistent local reminder (background alarms need APK permissions).',
    agent: 'planning',
    requiresNativeAndroid: false,
    requiresNetwork: false,
    requiredPermission: 'notifications',
    requiresUserApproval: false,
    reversible: true,
  },
  'evolution.proposal': {
    id: 'evolution.proposal',
    label: 'Evolution Proposal Analyzer',
    description: 'Generate review-only source code patch proposals (never auto-executes code).',
    agent: 'coding',
    requiresNativeAndroid: false,
    requiresNetwork: true,
    requiresUserApproval: true,
    reversible: true,
  },
  'verify.outcome': {
    id: 'verify.outcome',
    label: 'Outcome Verifier',
    description: 'Check real outputs and evidence before reporting a task complete.',
    agent: 'verification',
    requiresNativeAndroid: false,
    requiresNetwork: false,
    requiresUserApproval: false,
    reversible: true,
  },
  'user.clarify': {
    id: 'user.clarify',
    label: 'User Clarification Gate',
    description: 'Ask the user to confirm missing details or resolve contradictions.',
    agent: 'planning',
    requiresNativeAndroid: false,
    requiresNetwork: false,
    requiresUserApproval: false,
    reversible: true,
  },
};

export const ALL_TOOL_IDS = Object.keys(TOOL_CATALOG) as TaskToolId[];

const VALID_TOOL_SET = new Set<string>(ALL_TOOL_IDS);

export function isRegisteredTool(toolId: string): toolId is TaskToolId {
  return VALID_TOOL_SET.has(toolId);
}

export function getToolDescriptor(toolId: TaskToolId): ToolDescriptor {
  return TOOL_CATALOG[toolId];
}

export function evaluateToolAvailability(
  toolId: string,
  ctx: PlannerContext
): ToolAvailability {
  if (!isRegisteredTool(toolId)) {
    return {
      toolId: 'user.clarify',
      state: 'unavailable',
      reason: `Tool "${toolId}" is not registered in NEXUS.`,
    };
  }

  const descriptor = TOOL_CATALOG[toolId];

  if (descriptor.requiresNativeAndroid && !ctx.isNativeAndroid) {
    return {
      toolId,
      state: 'native-only',
      reason: `${descriptor.label} requires the installed Android APK (com.nexus.assistant).`,
    };
  }

  if (descriptor.requiresNetwork && (!ctx.isOnline || !ctx.serverOnline)) {
    return {
      toolId,
      state: 'requires-online',
      reason: !ctx.isOnline
        ? `${descriptor.label} requires an active internet connection.`
        : `${descriptor.label} requires the NEXUS backend server to be online.`,
    };
  }

  if (descriptor.requiredPermission && ctx.permissions) {
    const granted = ctx.permissions[descriptor.requiredPermission];
    if (granted === false) {
      return {
        toolId,
        state: 'requires-permission',
        reason: `${descriptor.label} requires the "${descriptor.requiredPermission}" permission to be granted.`,
      };
    }
  }

  return {
    toolId,
    state: 'available',
    reason: `${descriptor.label} is available in the current environment.`,
  };
}
