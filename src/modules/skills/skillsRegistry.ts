import {
  accessibilityClickTextNative,
  adjustNativeVolume,
  isNativeAccessibilityEnabled,
  launchNativeAppByName,
  launchNativePackage,
  navigateNativeMaps,
  openNativeSystemSettings,
  openNativeUrl,
  performNativeGlobalAction,
  playNativeYouTube,
  setNativeBrightness,
  setNativeMute,
  setNativeTorch,
  toggleNativeTorch,
} from '../../core/nativeBridge';
import { recordActivityEvent } from '../../core/activityStore';
import { runScreenAgentLoop } from '../agent/screenAgentEngine';
import { recordAuditLog } from '../safety/safetyGuardrails';

export interface RobloxGameItem {
  id: string;
  name: string;
  placeId: string;
  category: string;
  icon?: string;
}

const ROBLOX_GAMES_KEY = 'nexus_roblox_games_v1';

export const DEFAULT_ROBLOX_GAMES: RobloxGameItem[] = [
  { id: 'blox-fruits', name: 'Blox Fruits', placeId: '2753915549', category: 'RPG' },
  { id: 'brookhaven', name: 'Brookhaven RP', placeId: '4924922222', category: 'Roleplay' },
  { id: 'adopt-me', name: 'Adopt Me!', placeId: '920587237', category: 'Pet Sim' },
  { id: 'tower-of-hell', name: 'Tower of Hell', placeId: '1962086868', category: 'Obby' },
  { id: 'bedwars', name: 'BedWars', placeId: '6872265039', category: 'Survival' },
  { id: 'doors', name: 'DOORS', placeId: '6516141723', category: 'Horror' },
];

export const POPULAR_ROBLOX_GAMES: RobloxGameItem[] = DEFAULT_ROBLOX_GAMES;

export function loadRobloxGames(): RobloxGameItem[] {
  try {
    const raw = window.localStorage.getItem(ROBLOX_GAMES_KEY);
    if (!raw) return [...DEFAULT_ROBLOX_GAMES];
    const parsed = JSON.parse(raw) as RobloxGameItem[];
    return Array.isArray(parsed) && parsed.length >= 0 ? parsed : [...DEFAULT_ROBLOX_GAMES];
  } catch {
    return [...DEFAULT_ROBLOX_GAMES];
  }
}

export function saveRobloxGames(games: RobloxGameItem[]): void {
  try {
    window.localStorage.setItem(ROBLOX_GAMES_KEY, JSON.stringify(games));
  } catch {
    // Ignore quota errors
  }
}

export function addRobloxGame(input: Omit<RobloxGameItem, 'id'>): RobloxGameItem[] {
  const cleanPlaceId = input.placeId.replace(/[^0-9]/g, '');
  const item: RobloxGameItem = {
    id: `rbx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: input.name.trim(),
    placeId: cleanPlaceId,
    category: input.category.trim() || 'Favorite',
  };
  const updated = [item, ...loadRobloxGames()];
  saveRobloxGames(updated);
  return updated;
}

export function updateRobloxGame(
  id: string,
  patch: Partial<Pick<RobloxGameItem, 'name' | 'placeId' | 'category'>>
): RobloxGameItem[] {
  const updated = loadRobloxGames().map((g) =>
    g.id === id
      ? {
          ...g,
          name: patch.name !== undefined ? patch.name.trim() : g.name,
          placeId:
            patch.placeId !== undefined ? patch.placeId.replace(/[^0-9]/g, '') : g.placeId,
          category: patch.category !== undefined ? patch.category.trim() || 'Favorite' : g.category,
        }
      : g
  );
  saveRobloxGames(updated);
  return updated;
}

export function removeRobloxGame(id: string): RobloxGameItem[] {
  const updated = loadRobloxGames().filter((g) => g.id !== id);
  saveRobloxGames(updated);
  return updated;
}

export interface MultiCommandStep {
  id: string;
  order: number;
  label: string;
  rawCommand: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  error?: string;
}

/**
 * YouTube Skill
 */
export async function executeYouTubeSkill(options: {
  action: 'play' | 'pause' | 'next' | 'like' | 'subscribe' | 'search_channel';
  query?: string;
  channelName?: string;
}): Promise<{ success: boolean; message: string }> {
  switch (options.action) {
    case 'play': {
      const q = (options.query || '').trim();
      if (!q) return { success: false, message: 'Please specify a video or song to play.' };
      const ok = playNativeYouTube(q, true);
      recordActivityEvent(ok ? 'success' : 'failure');
      recordAuditLog({
        actionType: 'youtube-play',
        title: `Play YouTube: ${q}`,
        target: q,
        status: ok ? 'executed' : 'failed',
        executedBy: 'user',
      });
      return {
        success: ok,
        message: ok
          ? `Searching & playing "${q}" on YouTube.`
          : `Failed to open YouTube for "${q}".`,
      };
    }
    case 'pause': {
      const ok = performNativeGlobalAction('back'); // or media toggle
      return { success: ok, message: 'Toggled YouTube playback.' };
    }
    case 'next': {
      const ok = accessibilityClickTextNative('Next video') || accessibilityClickTextNative('Next');
      return { success: ok, message: 'Skipped to next video.' };
    }
    case 'like': {
      const ok = accessibilityClickTextNative('Like') || accessibilityClickTextNative('thumbs up');
      return { success: ok, message: ok ? 'Liked current YouTube video.' : 'Like button not visible on screen.' };
    }
    case 'subscribe': {
      const ok = accessibilityClickTextNative('Subscribe') || accessibilityClickTextNative('Subscribed');
      return { success: ok, message: ok ? 'Subscribed to channel.' : 'Subscribe button not found on screen.' };
    }
    case 'search_channel': {
      const ch = options.channelName || options.query || '';
      const ok = playNativeYouTube(`${ch} channel`, false);
      return { success: ok, message: `Searching channel "${ch}" on YouTube.` };
    }
  }
}

/**
 * Roblox Skill
 */
export async function executeRobloxSkill(
  gameQuery: string
): Promise<{ success: boolean; message: string }> {
  const clean = gameQuery.trim().toLowerCase();
  const games = loadRobloxGames();
  const matched = games.find(
    (g) =>
      clean.includes(g.name.toLowerCase()) ||
      clean.includes(g.id.toLowerCase()) ||
      (g.placeId && clean === g.placeId)
  );

  if (matched && matched.placeId) {
    // Direct placeId deep link
    const deepLink = `roblox://placeId=${matched.placeId}`;
    const ok = openNativeUrl(deepLink);
    recordActivityEvent(ok ? 'success' : 'failure');
    recordAuditLog({
      actionType: 'roblox-launch-direct',
      title: `Launch Roblox: ${matched.name}`,
      target: deepLink,
      status: ok ? 'executed' : 'failed',
      executedBy: 'user',
    });
    return {
      success: ok,
      message: ok
        ? `Launched Roblox experience: "${matched.name}" via placeId link.`
        : `Could not open Roblox link for "${matched.name}".`,
    };
  }

  // Not in popular vault: launch Roblox and let screen agent search
  const launched = launchNativeAppByName('Roblox');
  if (!launched) {
    return {
      success: false,
      message: 'Roblox app is not installed on this device.',
    };
  }

  // If accessibility is on, initiate search
  if (isNativeAccessibilityEnabled() && clean) {
    const goal = `In Roblox app, search for game "${gameQuery}" and tap play`;
    void runScreenAgentLoop({
      goal,
      model: 'gemini-3.5-flash-lite',
      maxSteps: 10,
    });
    return {
      success: true,
      message: `Opened Roblox. Autonomous agent is searching for "${gameQuery}" and tapping Play.`,
    };
  }

  return {
    success: true,
    message: `Opened Roblox. Search "${gameQuery}" to enter the game.`,
  };
}

/**
 * Spotify Skill
 */
export function executeSpotifySkill(query: string): { success: boolean; message: string } {
  const q = query.trim();
  const deepLink = `spotify:search:${encodeURIComponent(q)}`;
  const ok = openNativeUrl(deepLink) || launchNativePackage('com.spotify.music');
  return {
    success: ok,
    message: ok ? `Searching "${q}" on Spotify.` : 'Could not launch Spotify.',
  };
}

/**
 * Google Maps Skill
 */
export function executeMapsSkill(destination: string): { success: boolean; message: string } {
  const d = destination.trim();
  const ok = navigateNativeMaps(d);
  return {
    success: ok,
    message: ok ? `Navigating to "${d}" on Google Maps.` : 'Could not launch Maps navigation.',
  };
}

/**
 * Hardware Controls Skill
 */
export function executeHardwareSkill(
  action: 'torch_toggle' | 'torch_on' | 'torch_off' | 'volume_up' | 'volume_down' | 'mute' | 'unmute' | 'brightness' | 'wifi' | 'bluetooth',
  value?: number
): { success: boolean; message: string } {
  switch (action) {
    case 'torch_toggle': {
      const ok = toggleNativeTorch();
      return {
        success: ok,
        message: ok ? 'Flashlight toggled (verified).' : 'Flashlight toggle failed or requires Android APK.',
      };
    }
    case 'torch_on': {
      const ok = setNativeTorch(true);
      return {
        success: ok,
        message: ok ? 'Flashlight turned ON (verified).' : 'Could not turn ON flashlight (requires Android APK).',
      };
    }
    case 'torch_off': {
      const ok = setNativeTorch(false);
      return {
        success: ok,
        message: ok ? 'Flashlight turned OFF (verified).' : 'Could not turn OFF flashlight (requires Android APK).',
      };
    }
    case 'volume_up': {
      const lvl = adjustNativeVolume('media', 1);
      return {
        success: lvl >= 0,
        message: lvl >= 0 ? `Media volume raised to ${lvl}%.` : 'Volume control requires native Android APK.',
      };
    }
    case 'volume_down': {
      const lvl = adjustNativeVolume('media', -1);
      return {
        success: lvl >= 0,
        message: lvl >= 0 ? `Media volume lowered to ${lvl}%.` : 'Volume control requires native Android APK.',
      };
    }
    case 'mute': {
      const ok = setNativeMute(true);
      return {
        success: ok,
        message: ok ? 'Device muted.' : 'Mute failed or requires native Android APK.',
      };
    }
    case 'unmute': {
      const ok = setNativeMute(false);
      return {
        success: ok,
        message: ok ? 'Device unmuted.' : 'Unmute failed or requires native Android APK.',
      };
    }
    case 'brightness': {
      const pct = Math.min(Math.max(value ?? 50, 0), 100);
      const ok = setNativeBrightness(pct);
      return {
        success: ok,
        message: ok
          ? `Brightness adjusted to ${pct}% (verified).`
          : 'Brightness adjustment failed or requires Modify System Settings permission.',
      };
    }
    case 'wifi': {
      const ok = openNativeSystemSettings('wifi');
      return {
        success: ok,
        message: ok ? 'Opened Wi-Fi settings.' : 'Opening Wi-Fi settings requires native Android APK.',
      };
    }
    case 'bluetooth': {
      const ok = openNativeSystemSettings('bluetooth');
      return {
        success: ok,
        message: ok ? 'Opened Bluetooth settings.' : 'Opening Bluetooth settings requires native Android APK.',
      };
    }
  }
}

/**
 * Multi-Command Parser: parses "do A, then B, then C" into sequential steps
 */
export function parseMultiCommand(rawInput: string): string[] {
  const normalized = rawInput.trim();
  const parts = normalized
    .split(/\b(?:and\s+then|then|after\s+that|next)\b/i)
    .map((p) => p.trim())
    .filter((p) => p.length > 2);

  return parts.length > 1 ? parts : [normalized];
}
