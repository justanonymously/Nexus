import type { DeviceTelemetry } from '../../core/types';
import { probeDeviceTelemetry } from '../../core/diagnostics';
import {
  getNativeInstalledApps,
  isNativeAndroidApk,
  type AudioStreamType,
  type MediaControlAction,
  type NativeGlobalAction,
  type ScrollDirection,
  type SystemSettingsScreen,
} from '../../core/nativeBridge';

export interface AppShortcut {
  id: string;
  name: string;
  category: 'Media' | 'Google' | 'Communication' | 'Utilities' | 'Custom';
  launchUrl: string;
  androidPackage: string;
  description: string;
  isCustom?: boolean;
}

export interface PendingPhoneAction {
  id: string;
  title: string;
  explanation: string;
  targetDisplay: string;
  permissionScope: string;
  kind: 'open-url' | 'web-share' | 'haptic' | 'telemetry';
  launchUrl?: string;
  shareText?: string;
}

export interface ActionExecutionResult {
  success: boolean;
  message: string;
  timestamp: string;
}

const CUSTOM_SHORTCUTS_KEY = 'nexus_custom_app_shortcuts_v1';

export const BUILTIN_ANDROID_SHORTCUTS: AppShortcut[] = [
  {
    id: 'youtube',
    name: 'YouTube',
    category: 'Media',
    launchUrl: 'https://m.youtube.com',
    androidPackage: 'com.google.android.youtube',
    description: 'Opens YouTube via Android App Link or mobile web',
  },
  {
    id: 'maps',
    name: 'Google Maps',
    category: 'Utilities',
    launchUrl: 'https://maps.google.com',
    androidPackage: 'com.google.android.apps.maps',
    description: 'Opens Google Maps navigation & location search',
  },
  {
    id: 'gmail',
    name: 'Gmail',
    category: 'Communication',
    launchUrl: 'https://mail.google.com',
    androidPackage: 'com.google.android.gm',
    description: 'Opens Gmail inbox via Android App Link or web',
  },
  {
    id: 'calendar',
    name: 'Google Calendar',
    category: 'Google',
    launchUrl: 'https://calendar.google.com',
    androidPackage: 'com.google.android.calendar',
    description: 'Opens Google Calendar events and reminders',
  },
  {
    id: 'drive',
    name: 'Google Drive',
    category: 'Google',
    launchUrl: 'https://drive.google.com',
    androidPackage: 'com.google.android.apps.docs',
    description: 'Opens Google Drive files and cloud storage',
  },
  {
    id: 'whatsapp',
    name: 'WhatsApp',
    category: 'Communication',
    launchUrl: 'https://wa.me/',
    androidPackage: 'com.whatsapp',
    description: 'Opens WhatsApp Android deep link',
  },
  {
    id: 'spotify',
    name: 'Spotify',
    category: 'Media',
    launchUrl: 'https://open.spotify.com',
    androidPackage: 'com.spotify.music',
    description: 'Opens Spotify player via App Link',
  },
  {
    id: 'dialer',
    name: 'Phone Dialer',
    category: 'Communication',
    launchUrl: 'tel:',
    androidPackage: 'com.android.dialer',
    description: 'Opens native Android phone dialer',
  },
  {
    id: 'messages',
    name: 'Messages (SMS)',
    category: 'Communication',
    launchUrl: 'sms:',
    androidPackage: 'com.google.android.apps.messaging',
    description: 'Opens native Android SMS composer',
  },
];

const APP_ALIASES: Record<string, string[]> = {
  yt: ['youtube', 'com.google.android.youtube'],
  youtube: ['youtube', 'com.google.android.youtube'],
  wa: ['whatsapp', 'com.whatsapp'],
  whatsapp: ['whatsapp', 'com.whatsapp'],
  ig: ['instagram', 'com.instagram.android'],
  insta: ['instagram', 'com.instagram.android'],
  instagram: ['instagram', 'com.instagram.android'],
  fb: ['facebook', 'com.facebook.katana'],
  facebook: ['facebook', 'com.facebook.katana'],
  chrome: ['chrome', 'com.android.chrome'],
  brave: ['brave', 'brave browser', 'com.brave.browser'],
  edge: ['edge', 'com.microsoft.emmx'],
  firefox: ['firefox', 'org.mozilla.firefox'],
  opera: ['opera', 'com.opera.browser'],
  browser: ['chrome', 'brave', 'browser'],
  playstore: ['google play store', 'play store', 'com.android.vending'],
  'play store': ['google play store', 'play store', 'com.android.vending'],
  calc: ['calculator'],
  cam: ['camera'],
  snap: ['snapchat', 'com.snapchat.android'],
  snapchat: ['snapchat', 'com.snapchat.android'],
  tg: ['telegram', 'org.telegram.messenger'],
  telegram: ['telegram', 'org.telegram.messenger'],
};

function cleanTargetPhrase(raw: string): string {
  return raw
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(/\b(?:directly|right\s+now|now|please|pls|quickly|automatically|auto|for\s+me|my|the|app|application)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function loadCustomShortcuts(): AppShortcut[] {
  try {
    const raw = window.localStorage.getItem(CUSTOM_SHORTCUTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as AppShortcut[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCustomShortcuts(items: AppShortcut[]): void {
  try {
    window.localStorage.setItem(CUSTOM_SHORTCUTS_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage errors
  }
}

export function isValidLaunchUrl(url: string): boolean {
  const trimmed = url.trim().toLowerCase();
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('tel:') ||
    trimmed.startsWith('sms:') ||
    trimmed.startsWith('mailto:')
  );
}

export async function getLiveDeviceSnapshot(): Promise<
  DeviceTelemetry & {
    shareSupported: boolean;
    vibrateSupported: boolean;
    screenLabel: string;
  }
> {
  const base = await probeDeviceTelemetry();
  return {
    ...base,
    shareSupported: typeof navigator !== 'undefined' && typeof navigator.share === 'function',
    vibrateSupported:
      typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function',
    screenLabel:
      typeof window !== 'undefined'
        ? `${window.screen.width} × ${window.screen.height}`
        : 'Unknown',
  };
}

export async function executeWebShare(
  title: string,
  text: string
): Promise<ActionExecutionResult> {
  const timestamp = new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
    return {
      success: false,
      message:
        'Web Share API is unavailable in this browser. It works natively in Chrome on Android.',
      timestamp,
    };
  }

  try {
    await navigator.share({ title, text });
    return {
      success: true,
      message: 'Opened Android system Share sheet and completed share.',
      timestamp,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return {
        success: false,
        message: 'Share cancelled by user.',
        timestamp,
      };
    }
    return {
      success: false,
      message: err instanceof Error ? err.message : 'Share failed.',
      timestamp,
    };
  }
}

export function triggerHapticPulse(): ActionExecutionResult {
  const timestamp = new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
    return {
      success: false,
      message: 'Vibration API is not supported on this device or browser.',
      timestamp,
    };
  }

  const triggered = navigator.vibrate([45, 35, 70]);
  return {
    success: triggered,
    message: triggered
      ? 'Triggered Android haptic pulse ([45ms, pause 35ms, 70ms]).'
      : 'Device declined vibration request (check silent/haptic settings).',
    timestamp,
  };
}

export type MatchedPhoneCommand =
  | { type: 'launch-app'; app: AppShortcut }
  | { type: 'open-url'; url: string }
  | { type: 'web-search'; query: string }
  | { type: 'youtube-play'; query: string; autoPlay: boolean }
  | { type: 'search-in-app'; appName: string; query: string }
  | { type: 'maps-navigate'; destination: string }
  | { type: 'call-number'; phoneNumber: string; directCall: boolean }
  | { type: 'send-sms'; phoneNumber: string; body: string }
  | { type: 'send-whatsapp'; message: string }
  | { type: 'set-timer'; seconds: number; label: string }
  | { type: 'set-alarm'; hour24: number; minute: number; label: string }
  | { type: 'volume-adjust'; stream: AudioStreamType; delta: number }
  | { type: 'volume-set'; stream: AudioStreamType; percent: number }
  | { type: 'mute'; muted: boolean }
  | { type: 'media-control'; action: MediaControlAction }
  | { type: 'brightness-set'; percent: number }
  | { type: 'battery-info' }
  | { type: 'network-info' }
  | { type: 'share-text'; text: string }
  | { type: 'haptic' }
  | { type: 'torch'; enabled?: boolean; toggle?: boolean }
  | { type: 'overlay'; enabled?: boolean; openSettings?: boolean }
  | { type: 'accessibility'; action?: NativeGlobalAction; openSettings?: boolean }
  | { type: 'scroll-screen'; direction: ScrollDirection }
  | { type: 'tap-text'; query: string }
  | { type: 'type-text'; text: string; submit: boolean }
  | { type: 'read-screen' }
  | { type: 'read-sms' }
  | { type: 'read-emails' }
  | { type: 'system-diagnostics' }
  | { type: 'charging-telemetry' }
  | { type: 'screen-time' }
  | { type: 'network-audit' }
  | { type: 'air-gestures'; enabled: boolean }
  | { type: 'sentry-mode'; enabled: boolean }
  | { type: 'code-black' }
  | { type: 'self-evolve' }
  | { type: 'brain-dump'; text?: string }
  | { type: 'agent-goal'; goal: string }
  | { type: 'clear-recents' }
  | { type: 'live-monitor'; enabled: boolean; directive?: string }
  | { type: 'storage-list'; folder: string }
  | { type: 'storage-save'; folder: string; fileName: string; content: string }
  | { type: 'system-settings'; screen: SystemSettingsScreen; label: string }
  | { type: 'native-restricted'; requestedName: string; reason: string };

function isCompoundMultiStepCommand(lower: string): boolean {
  const hasSequencer = /\b(?:then|and\s+then|after\s+that|next\s+(?:search|click|tap|play|open|type|scroll))\b/.test(
    lower
  );
  if (hasSequencer && /\b(?:open|search|searc|play|click|tap|type|scroll|find|go\s+to)\b/.test(lower)) {
    return true;
  }
  const verbMatches = lower.match(
    /\b(?:open|launch|search|searc|play|click|tap|type|scroll|watch|find|close|clear)\b/g
  );
  if ((verbMatches?.length ?? 0) >= 3) {
    return true;
  }
  if (
    /\b(?:open|launch)\s+(?:brave|chrome|browser|edge|firefox|opera|youtube)\b/.test(lower) &&
    /\b(?:and|then)\b/.test(lower) &&
    /\b(?:play|click|tap|scroll|type)\b/.test(lower)
  ) {
    return true;
  }
  return false;
}

export function matchStage4Command(
  rawText: string,
  allShortcuts: AppShortcut[]
): MatchedPhoneCommand | null {
  const trimmed = rawText.trim();
  const lower = trimmed.toLowerCase();
  const nativeMode = isNativeAndroidApk();

  // 0. Security, Sensors, Inbox, Diagnostics, Storage, Screen Agent & Brain Dump
  if (
    lower === 'code black' ||
    /\b(?:initiate|activate|enable|start|trigger)\s+(?:code\s*black|lockdown|security\s+lockout)\b/.test(
      lower
    )
  ) {
    return { type: 'code-black' };
  }

  if (/\b(?:air\s*gestures?|zero\s*touch|wave\s*control)\b/.test(lower)) {
    const off = /\b(?:off|disable|stop|disarm)\b/.test(lower);
    return { type: 'air-gestures', enabled: !off };
  }

  if (/\b(?:sentry\s*mode|anti[\s-]*theft|watchdog|motion\s*guard)\b/.test(lower)) {
    const off = /\b(?:off|disable|stop|disarm)\b/.test(lower);
    return { type: 'sentry-mode', enabled: !off };
  }

  if (
    /\b(?:read|check|show|get|open)\s+(?:my\s+)?(?:sms|text\s+messages?|texts|messages\s+inbox)\b/.test(
      lower
    ) ||
    lower === 'read sms' ||
    lower === 'check messages'
  ) {
    return { type: 'read-sms' };
  }

  if (
    /\b(?:read|check|show|get)\s+(?:my\s+)?(?:emails?|gmail|inbox|unread\s+mails?)\b/.test(
      lower
    ) ||
    lower === 'check email' ||
    lower === 'read emails'
  ) {
    return { type: 'read-emails' };
  }

  if (
    /\b(?:charging\s+(?:telemetry|speed|wattage|watts|stats)|charger\s+speed|voltage)\b/.test(lower)
  ) {
    return { type: 'charging-telemetry' };
  }

  if (
    /\b(?:system\s+(?:diagnostics|specs|health|stats)|ram\s+(?:usage|status)|storage\s+(?:status|info|left))\b/.test(
      lower
    )
  ) {
    return { type: 'system-diagnostics' };
  }

  if (
    /\b(?:screen\s*time|app\s+usage|most\s+used\s+apps|usage\s+stats)\b/.test(lower)
  ) {
    return { type: 'screen-time' };
  }

  if (
    /\b(?:network\s+(?:audit|scan|devices)|arp\s+table|scan\s+(?:wi-?fi|lan)|devices\s+on\s+wifi)\b/.test(
      lower
    )
  ) {
    return { type: 'network-audit' };
  }

  if (
    /\b(?:self[\s-]*evolve|evolve\s+(?:profile|nexus|memory)|update\s+operator\s+profile)\b/.test(
      lower
    )
  ) {
    return { type: 'self-evolve' };
  }

  if (lower === 'brain dump' || lower === 'open brain dump') {
    return { type: 'brain-dump' };
  }
  const brainDumpMatch = /^(?:brain\s*dump|multi\s*task)\s*:\s*(.+)$/i.exec(trimmed);
  if (brainDumpMatch && brainDumpMatch[1].trim()) {
    return { type: 'brain-dump', text: brainDumpMatch[1].trim() };
  }

  const agentMatch = /^(?:agent|auto|automate|autonomous)\s*:\s*(.+)$/i.exec(trimmed);
  if (agentMatch && agentMatch[1].trim()) {
    return { type: 'agent-goal', goal: agentMatch[1].trim() };
  }

  // Clear / close all background apps & recents
  if (
    /\b(?:clear|close|kill|dismiss|clean|remove)\s+(?:all\s+)?(?:background\s+(?:tasks?|apps?|processes?)|recent\s+apps?|recents|all\s+apps?)\b/.test(
      lower
    )
  ) {
    return { type: 'clear-recents' };
  }

  // Live Screen Monitoring & Auto-Action commands
  const liveMonOff = /\b(?:stop|disable|turn\s+off|pause)\s+(?:live\s+)?(?:screen\s+)?(?:monitor|monitoring|watch)\b/.test(
    lower
  );
  if (liveMonOff) {
    return { type: 'live-monitor', enabled: false };
  }
  const liveMonDirective =
    /^(?:start\s+)?(?:live\s+)?(?:monitor|watch)(?:\s+(?:screen|live\s+screen|my\s+screen))?(?:\s+(?:and|for|to|:)\s+(.+))?$/i.exec(
      trimmed
    );
  if (
    liveMonDirective &&
    (/\b(?:monitor|watch)\s+(?:screen|live)\b/.test(lower) || /\blive\s+monitor\b/.test(lower))
  ) {
    return {
      type: 'live-monitor',
      enabled: true,
      directive: liveMonDirective[1]?.trim() || undefined,
    };
  }

  // Route multi-step / 3-4 operation chains directly to Autonomous Multi-Step Screen Agent
  if (isCompoundMultiStepCommand(lower)) {
    return { type: 'agent-goal', goal: trimmed };
  }

  const listFilesMatch =
    /^(?:list|show)\s+files(?:\s+in\s+(downloads?|documents?|pictures?|music|dcim))?$/i.exec(
      lower
    );
  if (listFilesMatch) {
    return { type: 'storage-list', folder: listFilesMatch[1] || 'downloads' };
  }

  const saveFileMatch =
    /^(?:save|create|write)\s+file\s+([^\s]+)\s+(?:in\s+(downloads?|documents?)\s+)?(?:with\s+|:\s*)(.+)$/i.exec(
      trimmed
    );
  if (saveFileMatch) {
    return {
      type: 'storage-save',
      fileName: saveFileMatch[1].trim(),
      folder: (saveFileMatch[2] || 'downloads').toLowerCase(),
      content: saveFileMatch[3].trim(),
    };
  }

  // 1. Torch / Flashlight (flexible natural phrasing)
  if (/\b(?:torch|flashlight|flash\s*light)\b/.test(lower)) {
    if (/\b(?:off|disable|stop|close|kill|down)\b/.test(lower)) {
      return { type: 'torch', enabled: false };
    }
    if (/\b(?:toggle|switch)\b/.test(lower) && !/\b(?:on|off)\b/.test(lower)) {
      return { type: 'torch', toggle: true };
    }
    if (/\b(?:on|enable|start|open|activate|light)\b/.test(lower) || lower === 'torch' || lower === 'flashlight') {
      return { type: 'torch', enabled: true };
    }
  }

  // 2. Display Over Apps / Floating Orb
  if (
    lower.includes('display over apps') ||
    lower.includes('overlay permission') ||
    lower === 'open overlay settings'
  ) {
    return { type: 'overlay', openSettings: true };
  }
  if (
    /(?:show|enable|start|turn\s+on|open)\s+(?:the\s+)?(?:floating\s+orb|overlay)/.test(lower)
  ) {
    return { type: 'overlay', enabled: true };
  }
  if (
    /(?:hide|disable|stop|turn\s+off|close)\s+(?:the\s+)?(?:floating\s+orb|overlay)/.test(lower)
  ) {
    return { type: 'overlay', enabled: false };
  }

  // 3. Accessibility Settings & Global System Controls
  if (
    lower.includes('accessibility permission') ||
    lower.includes('accessibility settings') ||
    lower === 'open accessibility' ||
    lower === 'enable accessibility'
  ) {
    return { type: 'accessibility', openSettings: true };
  }
  if (/\b(?:take|capture)\s+(?:a\s+)?screenshot\b/.test(lower) || lower === 'screenshot') {
    return { type: 'accessibility', action: 'screenshot' };
  }
  if (/\block\s+(?:the\s+)?(?:screen|phone|device)\b/.test(lower) || lower === 'lock screen') {
    return { type: 'accessibility', action: 'lock-screen' };
  }
  if (/\b(?:power\s+menu|power\s+dialog)\b/.test(lower)) {
    return { type: 'accessibility', action: 'power-dialog' };
  }
  if (/\bsplit\s+screen\b/.test(lower)) {
    return { type: 'accessibility', action: 'split-screen' };
  }
  if (/^(?:go\s+home|home\s+screen)$/.test(lower)) {
    return { type: 'accessibility', action: 'home' };
  }
  if (/^(?:go\s+back|navigate\s+back)$/.test(lower)) {
    return { type: 'accessibility', action: 'back' };
  }
  if (lower.includes('open notifications') || lower.includes('show notifications')) {
    return { type: 'accessibility', action: 'notifications' };
  }
  if (lower.includes('quick settings')) {
    return { type: 'accessibility', action: 'quick-settings' };
  }
  if (lower === 'show recents' || lower === 'recent apps' || lower === 'open recents') {
    return { type: 'accessibility', action: 'recents' };
  }

  // 4. Screen Automation: Scroll, Tap, Type, Read Screen
  const scrollMatch = /^scroll\s+(up|down|left|right)\b/i.exec(lower);
  if (scrollMatch) {
    return { type: 'scroll-screen', direction: scrollMatch[1] as ScrollDirection };
  }

  const tapMatch = /^(?:tap|click|press)\s+(?:on\s+)?["']?(.+?)["']?$/i.exec(trimmed);
  if (tapMatch && tapMatch[1].trim()) {
    return { type: 'tap-text', query: tapMatch[1].trim() };
  }

  const typeMatch = /^type\s+["']?(.+?)["']?$/i.exec(trimmed);
  if (typeMatch && typeMatch[1].trim()) {
    return { type: 'type-text', text: typeMatch[1].trim(), submit: true };
  }

  if (
    lower === 'what is on screen' ||
    lower === "what's on screen" ||
    lower === 'read screen'
  ) {
    return { type: 'read-screen' };
  }

  // 5. Volume, Mute, Media Playback & Brightness
  const volSetMatch =
    /(?:set\s+)?(?:(media|ring|alarm|notification|call)\s+)?volume\s+(?:to\s+)?(\d{1,3})\s*%?/i.exec(
      lower
    );
  if (volSetMatch) {
    const stream = (volSetMatch[1] as AudioStreamType | undefined) ?? 'media';
    const pct = Math.max(0, Math.min(100, Number(volSetMatch[2])));
    return { type: 'volume-set', stream, percent: pct };
  }
  if (/\b(?:volume\s+up|increase\s+volume|louder|turn\s+up\s+(?:the\s+)?volume)\b/.test(lower)) {
    return { type: 'volume-adjust', stream: 'media', delta: 1 };
  }
  if (/\b(?:volume\s+down|decrease\s+volume|quieter|lower\s+volume|turn\s+down\s+(?:the\s+)?volume)\b/.test(lower)) {
    return { type: 'volume-adjust', stream: 'media', delta: -1 };
  }
  if (lower === 'mute' || /\bmute\s+(?:phone|media|audio|sound|volume)\b/.test(lower)) {
    return { type: 'mute', muted: true };
  }
  if (lower === 'unmute' || /\bunmute\s+(?:phone|media|audio|sound|volume)\b/.test(lower)) {
    return { type: 'mute', muted: false };
  }
  if (/\b(?:pause\s+(?:music|video|media|playback)|resume\s+(?:music|video|media)|play\s+pause)\b/.test(lower)) {
    return { type: 'media-control', action: 'play-pause' };
  }
  if (/\b(?:next\s+(?:song|track|video)|skip\s+(?:song|track))\b/.test(lower)) {
    return { type: 'media-control', action: 'next' };
  }
  if (/\b(?:previous\s+(?:song|track|video)|prev\s+(?:song|track))\b/.test(lower)) {
    return { type: 'media-control', action: 'previous' };
  }

  const brightMatch =
    /(?:set\s+)?brightness\s+(?:to\s+)?(\d{1,3})\s*%?/i.exec(lower);
  if (brightMatch) {
    return {
      type: 'brightness-set',
      percent: Math.max(1, Math.min(100, Number(brightMatch[1]))),
    };
  }

  // 6. Native Android Clock Timer & Alarm
  const timerMatch =
    /(?:set|start)\s+(?:a\s+)?timer\s+(?:for\s+)?(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?)/i.exec(
      lower
    );
  if (timerMatch) {
    const num = Number(timerMatch[1]);
    const unit = timerMatch[2];
    const seconds = unit.startsWith('h')
      ? num * 3600
      : unit.startsWith('m')
        ? num * 60
        : num;
    return { type: 'set-timer', seconds, label: `NEXUS Timer (${num} ${unit})` };
  }

  const alarmMatch =
    /(?:set|create)\s+(?:an?\s+)?alarm\s+(?:for|at)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(
      lower
    );
  if (alarmMatch) {
    let hour = Number(alarmMatch[1]);
    const minute = alarmMatch[2] ? Number(alarmMatch[2]) : 0;
    const ampm = alarmMatch[3];
    if (ampm === 'pm' && hour < 12) hour += 12;
    if (ampm === 'am' && hour === 12) hour = 0;
    return { type: 'set-alarm', hour24: hour, minute, label: 'NEXUS Alarm' };
  }

  // 7. YouTube Auto-Search & Auto-Play
  const ytPlayMatch1 =
    /^(?:open\s+youtube\s+and\s+)?(?:play|watch|search|find)\s+(.+?)\s+(?:on|in)\s+(?:youtube|yt)(?:\s+automatically|\s+directly)?$/i.exec(
      trimmed
    );
  if (ytPlayMatch1) {
    const q = ytPlayMatch1[1].replace(/\b(?:video|song|automatically|directly)\b/gi, ' ').trim();
    return { type: 'youtube-play', query: q || ytPlayMatch1[1].trim(), autoPlay: true };
  }

  const ytPlayMatch2 =
    /^(?:youtube|yt)\s+(?:play|search|watch)\s+(.+)$/i.exec(trimmed);
  if (ytPlayMatch2) {
    return { type: 'youtube-play', query: ytPlayMatch2[1].trim(), autoPlay: true };
  }

  const autoVideoMatch =
    /^(?:play\s+(?:the\s+)?video|auto\s*play\s+video)\s+(.+)$/i.exec(trimmed);
  if (autoVideoMatch) {
    return { type: 'youtube-play', query: autoVideoMatch[1].trim(), autoPlay: true };
  }

  // 8. Browser / Google Search & Search Inside Any App
  const searchOnAppMatch =
    /^(?:open\s+(.+?)\s+and\s+search(?:\s+for)?\s+(.+)|search(?:\s+for)?\s+(.+?)\s+(?:on|in)\s+(.+))$/i.exec(
      trimmed
    );
  if (searchOnAppMatch) {
    const appRaw = (searchOnAppMatch[1] || searchOnAppMatch[4] || '').trim();
    const qRaw = (searchOnAppMatch[2] || searchOnAppMatch[3] || '').trim();
    const appClean = cleanTargetPhrase(appRaw).toLowerCase();
    if (
      appClean === 'google' ||
      appClean === 'browser' ||
      appClean === 'chrome' ||
      appClean === 'web' ||
      appClean === 'internet'
    ) {
      return { type: 'web-search', query: qRaw };
    }
    if (appClean === 'youtube' || appClean === 'yt') {
      return { type: 'youtube-play', query: qRaw, autoPlay: true };
    }
    return { type: 'search-in-app', appName: appClean || appRaw, query: qRaw };
  }

  const googleSearchMatch =
    /^(?:google|search\s+web|web\s+search|browser\s+search|search\s+for|search)\s+(.+)$/i.exec(
      trimmed
    );
  if (googleSearchMatch && googleSearchMatch[1].trim()) {
    return { type: 'web-search', query: googleSearchMatch[1].trim() };
  }

  // 9. Maps Navigation
  const mapsMatch =
    /^(?:navigate\s+to|directions\s+to|route\s+to|open\s+maps\s+(?:to|for))\s+(.+)$/i.exec(
      trimmed
    );
  if (mapsMatch && mapsMatch[1].trim()) {
    return { type: 'maps-navigate', destination: mapsMatch[1].trim() };
  }

  // 10. Direct Phone Call, Dialer, SMS & WhatsApp
  const callMatch = /^(call|dial)\s+([+\d][\d\s-]{2,})$/i.exec(trimmed);
  if (callMatch) {
    return {
      type: 'call-number',
      phoneNumber: callMatch[2].trim(),
      directCall: callMatch[1].toLowerCase() === 'call',
    };
  }

  const smsMatch = /^(?:send\s+)?(?:sms|text)\s+([+\d][\d\s-]{2,})(?:\s+(.+))?$/i.exec(trimmed);
  if (smsMatch) {
    return {
      type: 'send-sms',
      phoneNumber: smsMatch[1].trim(),
      body: (smsMatch[2] || '').trim(),
    };
  }

  const waMsgMatch =
    /^(?:send\s+)?whatsapp\s+(?:message\s+)?(.+)$/i.exec(trimmed);
  if (waMsgMatch && !/^whatsapp\s*(?:directly|now|please|app)?$/i.test(trimmed)) {
    return { type: 'send-whatsapp', message: waMsgMatch[1].trim() };
  }

  // 11. Telemetry & Haptics & Share
  if (
    lower.includes('battery') ||
    lower === 'power status' ||
    lower === 'check battery'
  ) {
    return { type: 'battery-info' };
  }

  if (
    lower.includes('network status') ||
    lower.includes('connectivity') ||
    lower === 'check network' ||
    lower === 'wifi status'
  ) {
    return { type: 'network-info' };
  }

  if (lower === 'vibrate' || lower === 'test vibration' || lower === 'haptic test') {
    return { type: 'haptic' };
  }

  if (lower.startsWith('share ')) {
    const shareBody = trimmed.slice(6).trim();
    if (shareBody) {
      return { type: 'share-text', text: shareBody };
    }
  }

  // 12. Open System Settings, Websites, or Any Installed App
  const openMatch = /^(?:open|launch|start|run|go\s+to)\s+(.+)$/i.exec(trimmed);
  if (openMatch) {
    const rawTarget = openMatch[1].trim().replace(/[.!?]+$/, '');
    const targetClean = cleanTargetPhrase(rawTarget);
    const targetLower = (targetClean || rawTarget).toLowerCase();

    // Direct website URL like "open youtube.com" or "go to https://github.com"
    if (/^(?:https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}(?:\/.*)?$/i.test(rawTarget) && !rawTarget.includes(' ')) {
      const url = /^https?:\/\//i.test(rawTarget) ? rawTarget : `https://${rawTarget}`;
      return { type: 'open-url', url };
    }

    const settingsRoutes: { keys: string[]; screen: SystemSettingsScreen; label: string }[] = [
      { keys: ['wifi', 'wi-fi', 'wifi settings', 'wi-fi settings'], screen: 'wifi', label: 'Wi-Fi Settings' },
      { keys: ['bluetooth', 'bluetooth settings'], screen: 'bluetooth', label: 'Bluetooth Settings' },
      { keys: ['display settings', 'screen settings'], screen: 'display', label: 'Display Settings' },
      { keys: ['sound settings', 'volume settings', 'audio settings'], screen: 'sound', label: 'Sound Settings' },
      { keys: ['battery settings', 'power settings'], screen: 'battery', label: 'Battery Settings' },
      { keys: ['storage settings'], screen: 'storage', label: 'Storage Settings' },
      { keys: ['location settings', 'gps settings'], screen: 'location', label: 'Location Settings' },
      { keys: ['app settings', 'app info', 'app permissions'], screen: 'app-details', label: 'NEXUS App Info & Permissions' },
      { keys: ['android settings', 'system settings', 'phone settings'], screen: 'settings', label: 'Android Settings' },
    ];

    for (const route of settingsRoutes) {
      if (route.keys.includes(targetLower)) {
        if (nativeMode) {
          return { type: 'system-settings', screen: route.screen, label: route.label };
        }
        return {
          type: 'native-restricted',
          requestedName: rawTarget,
          reason: `Opening Android / ColorOS ${route.label} requires the native Kotlin APK.`,
        };
      }
    }

    const aliasCandidates = APP_ALIASES[targetLower] ?? [targetLower];

    if (nativeMode) {
      const installed = getNativeInstalledApps();
      for (const candidate of aliasCandidates) {
        const nativeHit =
          installed.find((app) => app.name.toLowerCase() === candidate) ??
          installed.find((app) => app.packageName.toLowerCase() === candidate) ??
          installed.find((app) => app.name.toLowerCase().includes(candidate)) ??
          installed.find((app) => candidate.includes(app.name.toLowerCase()) && app.name.length >= 3);
        if (nativeHit) {
          return {
            type: 'launch-app',
            app: {
              id: `pkg-${nativeHit.packageName}`,
              name: nativeHit.name,
              category: 'Utilities',
              launchUrl: `android-app://${nativeHit.packageName}`,
              androidPackage: nativeHit.packageName,
              description: `Installed Android app (${nativeHit.packageName})`,
            },
          };
        }
      }
    }

    for (const candidate of aliasCandidates) {
      const found = allShortcuts.find(
        (s) =>
          s.name.toLowerCase() === candidate ||
          s.id.toLowerCase() === candidate ||
          s.androidPackage.toLowerCase() === candidate ||
          s.name.toLowerCase().includes(candidate)
      );
      if (found) {
        return { type: 'launch-app', app: found };
      }
    }

    return {
      type: 'native-restricted',
      requestedName: rawTarget,
      reason: nativeMode
        ? `Could not find "${rawTarget}" among installed Android apps. Open the Phone tab to search all installed apps.`
        : `"${rawTarget}" is not in your verified Stage 4 App Shortcuts list. Sync & install the latest APK build to launch any installed app directly.`,
    };
  }

  return null;
}
