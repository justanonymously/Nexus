import React, { useEffect, useState } from 'react';
import {
  AlarmClock,
  Camera,
  CheckCircle2,
  Folder,
  FileText,
  Gamepad2,
  ListChecks,
  MapPin,
  MessageSquare,
  Music,
  Pencil,
  Phone,
  Play,
  PlaySquare,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Sliders,
  Sun,
  ThumbsUp,
  Timer,
  Trash2,
  Volume2,
  Wifi,
  Workflow,
  Zap,
} from 'lucide-react';
import {
  addRobloxGame,
  executeHardwareSkill,
  executeMapsSkill,
  executeRobloxSkill,
  executeSpotifySkill,
  executeYouTubeSkill,
  loadRobloxGames,
  parseMultiCommand,
  removeRobloxGame,
  updateRobloxGame,
  type MultiCommandStep,
  type RobloxGameItem,
} from '../modules/skills/skillsRegistry';
import {
  dialOrCallNative,
  isNativeAndroidApk,
  isNativeTorchOn,
  launchNativeAppByName,
  manageStorageFileNative,
  openNativeSms,
  openNativeSystemSettings,
  sendNativeWhatsApp,
  setNativeClockAlarm,
  setNativeClockTimer,
} from '../core/nativeBridge';
import type { StorageFileEntry } from '../core/types';
import { recordActivityEvent } from '../core/activityStore';
import type { PendingCriticalAction } from '../modules/safety/safetyGuardrails';

export type SkillCategoryId =
  | 'entertainment'
  | 'communication'
  | 'navigation'
  | 'device'
  | 'productivity'
  | 'files'
  | 'automation';

interface SkillsViewProps {
  initialCategory?: string;
  onLogEvent: (level: 'info' | 'warn' | 'error', source: string, msg: string) => void;
  onRequestSafetyConfirmation: (action: PendingCriticalAction) => void;
  onRunAutonomousGoal: (goal: string) => void;
  onOpenView?: (view: 'macros' | 'schedules' | 'vision' | 'appcontrol') => void;
}

const CATEGORIES: { id: SkillCategoryId; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'entertainment', label: 'Entertainment', icon: PlaySquare },
  { id: 'communication', label: 'Communication', icon: MessageSquare },
  { id: 'navigation', label: 'Navigation', icon: MapPin },
  { id: 'device', label: 'Device Control', icon: Sliders },
  { id: 'productivity', label: 'Productivity', icon: AlarmClock },
  { id: 'files', label: 'Files', icon: Folder },
  { id: 'automation', label: 'Automation', icon: ListChecks },
];

export const SkillsView: React.FC<SkillsViewProps> = ({
  initialCategory,
  onLogEvent,
  onRequestSafetyConfirmation,
  onRunAutonomousGoal,
  onOpenView,
}) => {
  const validInitial = CATEGORIES.some((c) => c.id === initialCategory)
    ? (initialCategory as SkillCategoryId)
    : 'entertainment';
  const [activeCategory, setActiveCategory] = useState<SkillCategoryId>(validInitial);

  useEffect(() => {
    if (initialCategory && CATEGORIES.some((c) => c.id === initialCategory)) {
      setActiveCategory(initialCategory as SkillCategoryId);
    }
  }, [initialCategory]);

  // YouTube & Spotify
  const [ytQuery, setYtQuery] = useState('');
  const [ytFeedback, setYtFeedback] = useState<string | null>(null);
  const [spotifyQuery, setSpotifyQuery] = useState('');
  const [spotifyFeedback, setSpotifyFeedback] = useState<string | null>(null);

  // User-editable Roblox vault
  const [robloxGames, setRobloxGames] = useState<RobloxGameItem[]>(() => loadRobloxGames());
  const [robloxQuery, setRobloxQuery] = useState('');
  const [robloxFeedback, setRobloxFeedback] = useState<string | null>(null);
  const [showAddGame, setShowAddGame] = useState(false);
  const [newGameName, setNewGameName] = useState('');
  const [newGamePlaceId, setNewGamePlaceId] = useState('');
  const [newGameCategory, setNewGameCategory] = useState('Favorite');
  const [editingGameId, setEditingGameId] = useState<string | null>(null);
  const [editGameName, setEditGameName] = useState('');
  const [editGamePlaceId, setEditGamePlaceId] = useState('');

  // Communication
  const [phoneDial, setPhoneDial] = useState('');
  const [smsNumber, setSmsNumber] = useState('');
  const [smsBody, setSmsBody] = useState('');
  const [waMessage, setWaMessage] = useState('');

  // Navigation
  const [mapsDestination, setMapsDestination] = useState('');
  const [mapsFeedback, setMapsFeedback] = useState<string | null>(null);

  // Device Controls
  const [torchOn, setTorchOn] = useState(() => isNativeTorchOn());
  const [brightness, setBrightness] = useState(70);

  // Productivity (Alarms & Timers)
  const [alarmTime, setAlarmTime] = useState('07:30');
  const [alarmLabel, setAlarmLabel] = useState('NEXUS Wake Alarm');
  const [timerMinutes, setTimerMinutes] = useState(5);
  const [prodFeedback, setProdFeedback] = useState<string | null>(null);

  // Files
  const [storageFolder, setStorageFolder] = useState<'downloads' | 'documents'>('downloads');
  const [storageFiles, setStorageFiles] = useState<StorageFileEntry[]>([]);
  const [storageLoading, setStorageLoading] = useState(false);
  const [storageFeedback, setStorageFeedback] = useState<string | null>(null);
  const [newFileName, setNewFileName] = useState('');
  const [newFileContent, setNewFileContent] = useState('');
  const [showCreateFile, setShowCreateFile] = useState(false);

  // Multi-command real sequential runner
  const [multiInput, setMultiInput] = useState(
    'turn on flashlight then open YouTube then navigate to home'
  );
  const [multiSteps, setMultiSteps] = useState<MultiCommandStep[]>([]);
  const [multiRunning, setMultiRunning] = useState(false);

  const loadFiles = () => {
    setStorageLoading(true);
    const res = manageStorageFileNative('list', storageFolder);
    setStorageFiles(res.files || []);
    setStorageFeedback(
      res.success ? `Loaded ${res.files?.length ?? 0} item(s).` : res.message || 'Could not list files.'
    );
    setStorageLoading(false);
  };

  const handleYouTubeAction = async (
    action: 'play' | 'pause' | 'next' | 'like' | 'subscribe' | 'search_channel'
  ) => {
    recordActivityEvent('interaction');
    const res = await executeYouTubeSkill({ action, query: ytQuery, channelName: ytQuery });
    setYtFeedback(res.message);
    onLogEvent(res.success ? 'info' : 'warn', 'YouTubeSkill', res.message);
  };

  const handleLaunchRobloxGame = async (gameQuery: string) => {
    const q = gameQuery.trim();
    if (!q) return;
    recordActivityEvent('interaction');
    setRobloxFeedback(`Launching Roblox: ${q}...`);
    const res = await executeRobloxSkill(q);
    setRobloxFeedback(res.message);
    onLogEvent(res.success ? 'info' : 'warn', 'RobloxSkill', res.message);
  };

  const handleAddRobloxGame = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGameName.trim()) return;
    const updated = addRobloxGame({
      name: newGameName,
      placeId: newGamePlaceId,
      category: newGameCategory,
    });
    setRobloxGames(updated);
    setNewGameName('');
    setNewGamePlaceId('');
    setNewGameCategory('Favorite');
    setShowAddGame(false);
    setRobloxFeedback('Added game to your favorites vault.');
  };

  const handleSaveEditGame = (id: string) => {
    const updated = updateRobloxGame(id, {
      name: editGameName,
      placeId: editGamePlaceId,
    });
    setRobloxGames(updated);
    setEditingGameId(null);
  };

  const handleRemoveRobloxGame = (id: string) => {
    setRobloxGames(removeRobloxGame(id));
  };

  /**
   * Executes one concrete command step inside the multi-command sequential runner
   * without fake timeouts or stubbed successes.
   */
  const executeSingleParsedStep = async (cmd: string): Promise<{ ok: boolean; msg: string }> => {
    const lower = cmd.toLowerCase().trim();

    if (lower.includes('flashlight') || lower.includes('torch')) {
      if (lower.includes('off')) {
        const r = executeHardwareSkill('torch_off');
        setTorchOn(false);
        return { ok: r.success, msg: r.message };
      }
      if (lower.includes('on')) {
        const r = executeHardwareSkill('torch_on');
        setTorchOn(true);
        return { ok: r.success, msg: r.message };
      }
      const r = executeHardwareSkill('torch_toggle');
      setTorchOn(isNativeTorchOn());
      return { ok: r.success, msg: r.message };
    }

    if (lower.includes('volume up') || lower.includes('louder')) {
      const r = executeHardwareSkill('volume_up');
      return { ok: r.success, msg: r.message };
    }
    if (lower.includes('volume down') || lower.includes('quieter')) {
      const r = executeHardwareSkill('volume_down');
      return { ok: r.success, msg: r.message };
    }
    if (lower.includes('mute')) {
      const r = executeHardwareSkill('mute');
      return { ok: r.success, msg: r.message };
    }
    if (lower.includes('wifi') || lower.includes('wi-fi')) {
      const r = executeHardwareSkill('wifi');
      return { ok: r.success, msg: r.message };
    }
    if (lower.includes('bluetooth')) {
      const r = executeHardwareSkill('bluetooth');
      return { ok: r.success, msg: r.message };
    }

    const ytPlay = lower.match(/^play\s+(.+?)(?:\s+on\s+youtube)?$/i);
    if (ytPlay && !lower.includes('roblox') && !lower.includes('spotify')) {
      const r = await executeYouTubeSkill({ action: 'play', query: ytPlay[1].trim() });
      return { ok: r.success, msg: r.message };
    }

    if (lower.includes('spotify')) {
      const q = cmd.replace(/^(?:search|play|open)\s+/i, '').replace(/\s*on\s+spotify/i, '').trim();
      const r = executeSpotifySkill(q || 'focus music');
      return { ok: r.success, msg: r.message };
    }

    if (lower.includes('roblox')) {
      const q = cmd.replace(/^.*?roblox(?:\s+and\s+play|\s+play)?\s*/i, '').trim();
      const r = await executeRobloxSkill(q || 'Blox Fruits');
      return { ok: r.success, msg: r.message };
    }

    const navMatch = lower.match(/(?:navigate|directions|route|maps?)\s+(?:to\s+)?(.+)/i);
    if (navMatch) {
      const r = executeMapsSkill(navMatch[1].trim());
      return { ok: r.success, msg: r.message };
    }

    const openMatch = lower.match(/^(?:open|launch|start)\s+(.+)$/i);
    if (openMatch) {
      const appName = openMatch[1].trim();
      const res = launchNativeAppByName(appName);
      return {
        ok: Boolean(res),
        msg: res ? `Opened ${appName}` : `Could not launch "${appName}" on this device`,
      };
    }

    // Fallback: hand off to autonomous Screen Agent
    onRunAutonomousGoal(cmd);
    return { ok: true, msg: `Delegated "${cmd}" to autonomous agent` };
  };

  const handleRunMultiCommand = async () => {
    const rawParts = parseMultiCommand(multiInput);
    if (rawParts.length === 0) return;

    const steps: MultiCommandStep[] = rawParts.map((part, idx) => ({
      id: `step-${idx}-${Date.now()}`,
      order: idx + 1,
      label: part,
      rawCommand: part,
      status: 'pending',
    }));

    setMultiSteps(steps);
    setMultiRunning(true);
    recordActivityEvent('interaction');

    for (let i = 0; i < steps.length; i++) {
      setMultiSteps((prev) =>
        prev.map((s, idx) => (idx === i ? { ...s, status: 'in_progress' } : s))
      );

      const res = await executeSingleParsedStep(steps[i].rawCommand);
      onLogEvent(res.ok ? 'info' : 'warn', 'MultiCommand', `Step ${i + 1}: ${res.msg}`);

      setMultiSteps((prev) =>
        prev.map((s, idx) =>
          idx === i
            ? {
                ...s,
                status: res.ok ? 'completed' : 'failed',
                error: res.ok ? undefined : res.msg,
              }
            : s
        )
      );

      if (!res.ok) break;
    }

    setMultiRunning(false);
  };

  const availabilityBadge = isNativeAndroidApk()
    ? 'Native Ready'
    : 'APK for full control';

  return (
    <div className="mx-auto max-w-2xl space-y-5 pb-24 text-white">
      {/* 7 Category Chips */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
        {CATEGORIES.map((cat) => {
          const Icon = cat.icon;
          const active = activeCategory === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => setActiveCategory(cat.id)}
              className={`flex items-center gap-2 whitespace-nowrap rounded-2xl border px-3.5 py-2.5 text-xs font-semibold transition-all ${
                active
                  ? 'border-[#19E6D4]/45 bg-[#19E6D4]/15 text-[#19E6D4]'
                  : 'border-white/10 bg-[#121A22] text-[#8995A3] hover:text-white'
              }`}
            >
              <Icon className="h-4 w-4" />
              {cat.label}
            </button>
          );
        })}
      </div>

      {/* ENTERTAINMENT: YouTube, Spotify & User-Editable Roblox Vault */}
      {activeCategory === 'entertainment' && (
        <div className="space-y-4">
          {/* YouTube */}
          <div className="nexus-panel space-y-4 rounded-[24px] p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <div className="rounded-2xl border border-rose-500/25 bg-rose-500/15 p-2.5 text-rose-400">
                  <PlaySquare className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-display text-sm font-bold text-white">YouTube</h3>
                  <p className="text-xs text-[#8995A3]">Search intent, auto-tap top video & controls</p>
                </div>
              </div>
              <span className="font-mono text-[10px] text-[#19E6D4]">{availabilityBadge}</span>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={ytQuery}
                onChange={(e) => setYtQuery(e.target.value)}
                placeholder="Song, video, or channel..."
                className="flex-1 rounded-2xl border border-white/10 bg-[#0B0F14] px-3.5 py-2.5 text-xs text-white placeholder:text-[#8995A3]/70 focus:border-[#19E6D4]/50 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handleYouTubeAction('play')}
                className="flex items-center gap-1.5 rounded-2xl bg-[#19E6D4] px-4 py-2.5 text-xs font-bold text-[#0B0F14]"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Play
              </button>
            </div>

            {ytFeedback && (
              <p className="rounded-xl border border-[#19E6D4]/25 bg-[#19E6D4]/10 px-3 py-2 text-xs text-[#BFFAF4]">
                {ytFeedback}
              </p>
            )}

            <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
              {(
                [
                  { id: 'pause', label: 'Pause' },
                  { id: 'next', label: 'Next' },
                  { id: 'like', label: 'Like' },
                  { id: 'subscribe', label: 'Subscribe' },
                  { id: 'search_channel', label: 'Channel' },
                ] as const
              ).map((btn) => (
                <button
                  key={btn.id}
                  type="button"
                  onClick={() => void handleYouTubeAction(btn.id)}
                  className="flex items-center justify-center gap-1 rounded-xl border border-white/10 bg-[#0B0F14] px-2.5 py-2 text-[11px] font-medium text-slate-300 hover:border-[#19E6D4]/40 hover:text-white"
                >
                  {btn.id === 'like' && <ThumbsUp className="h-3 w-3" />}
                  {btn.label}
                </button>
              ))}
            </div>
          </div>

          {/* Spotify */}
          <div className="nexus-panel space-y-3 rounded-[24px] p-5">
            <div className="flex items-center gap-3">
              <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/15 p-2.5 text-emerald-400">
                <Music className="h-5 w-5" />
              </div>
              <div>
                <h3 className="font-display text-sm font-bold text-white">Spotify</h3>
                <p className="text-xs text-[#8995A3]">Search and launch music in Spotify</p>
              </div>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={spotifyQuery}
                onChange={(e) => setSpotifyQuery(e.target.value)}
                placeholder="Track, playlist, or artist..."
                className="flex-1 rounded-2xl border border-white/10 bg-[#0B0F14] px-3.5 py-2.5 text-xs text-white placeholder:text-[#8995A3]/70 focus:border-emerald-400/50 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  if (!spotifyQuery.trim()) return;
                  recordActivityEvent('interaction');
                  const res = executeSpotifySkill(spotifyQuery);
                  setSpotifyFeedback(res.message);
                  onLogEvent(res.success ? 'info' : 'warn', 'SpotifySkill', res.message);
                }}
                className="flex items-center gap-1.5 rounded-2xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-[#0B0F14]"
              >
                <Search className="h-3.5 w-3.5" />
                Search
              </button>
            </div>
            {spotifyFeedback && (
              <p className="text-xs text-emerald-300">{spotifyFeedback}</p>
            )}
          </div>

          {/* Roblox Favorites Vault (USER-EDITABLE) */}
          <div className="nexus-panel space-y-4 rounded-[24px] p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <div className="rounded-2xl border border-[#FF9F1C]/25 bg-[#FF9F1C]/15 p-2.5 text-[#FF9F1C]">
                  <Gamepad2 className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-display text-sm font-bold text-white">Roblox Favorites Vault</h3>
                  <p className="text-xs text-[#8995A3]">Editable placeId deep links + in-app search fallback</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowAddGame((v) => !v)}
                className="flex items-center gap-1 rounded-xl border border-[#FF9F1C]/40 bg-[#FF9F1C]/15 px-3 py-1.5 text-[11px] font-semibold text-[#FF9F1C]"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Game
              </button>
            </div>

            {showAddGame && (
              <form
                onSubmit={handleAddRobloxGame}
                className="space-y-2 rounded-2xl border border-[#FF9F1C]/30 bg-[#0B0F14] p-3.5"
              >
                <input
                  type="text"
                  required
                  value={newGameName}
                  onChange={(e) => setNewGameName(e.target.value)}
                  placeholder="Game name (e.g. Dress To Impress)"
                  className="w-full rounded-xl border border-white/10 bg-[#121A22] px-3 py-2 text-xs text-white"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={newGamePlaceId}
                    onChange={(e) => setNewGamePlaceId(e.target.value)}
                    placeholder="Place ID (numeric)"
                    className="rounded-xl border border-white/10 bg-[#121A22] px-3 py-2 font-mono text-xs text-white"
                  />
                  <input
                    type="text"
                    value={newGameCategory}
                    onChange={(e) => setNewGameCategory(e.target.value)}
                    placeholder="Category"
                    className="rounded-xl border border-white/10 bg-[#121A22] px-3 py-2 text-xs text-white"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddGame(false)}
                    className="px-3 py-1.5 text-xs text-[#8995A3]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-xl bg-[#FF9F1C] px-3.5 py-1.5 text-xs font-bold text-[#0B0F14]"
                  >
                    Save Game
                  </button>
                </div>
              </form>
            )}

            {robloxFeedback && (
              <p className="rounded-xl border border-[#FF9F1C]/25 bg-[#FF9F1C]/10 px-3 py-2 text-xs text-[#FFD294]">
                {robloxFeedback}
              </p>
            )}

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {robloxGames.map((game) => (
                <div
                  key={game.id}
                  className="rounded-2xl border border-white/[0.08] bg-[#0B0F14] p-3.5 space-y-2"
                >
                  {editingGameId === game.id ? (
                    <div className="space-y-2">
                      <input
                        type="text"
                        value={editGameName}
                        onChange={(e) => setEditGameName(e.target.value)}
                        className="w-full rounded-lg border border-white/10 bg-[#121A22] px-2.5 py-1.5 text-xs text-white"
                      />
                      <input
                        type="text"
                        value={editGamePlaceId}
                        onChange={(e) => setEditGamePlaceId(e.target.value)}
                        placeholder="Place ID"
                        className="w-full rounded-lg border border-white/10 bg-[#121A22] px-2.5 py-1.5 font-mono text-xs text-white"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingGameId(null)}
                          className="text-[11px] text-[#8995A3]"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveEditGame(game.id)}
                          className="rounded-lg bg-[#FF9F1C] px-2.5 py-1 text-[11px] font-bold text-[#0B0F14]"
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-bold text-white">{game.name}</p>
                        <p className="font-mono text-[10px] text-[#8995A3]">
                          {game.placeId ? `ID ${game.placeId}` : 'Search mode'} · {game.category}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleLaunchRobloxGame(game.name)}
                          className="flex items-center gap-1 rounded-xl bg-[#FF9F1C]/15 px-2.5 py-1.5 text-[11px] font-bold text-[#FF9F1C] hover:bg-[#FF9F1C] hover:text-[#0B0F14]"
                        >
                          <Play className="h-3 w-3 fill-current" />
                          Play
                        </button>
                        <button
                          type="button"
                          aria-label={`Edit ${game.name}`}
                          onClick={() => {
                            setEditingGameId(game.id);
                            setEditGameName(game.name);
                            setEditGamePlaceId(game.placeId);
                          }}
                          className="p-1 text-[#8995A3] hover:text-white"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove ${game.name}`}
                          onClick={() => handleRemoveRobloxGame(game.id)}
                          className="p-1 text-[#8995A3] hover:text-rose-400"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="flex gap-2 border-t border-white/10 pt-3">
              <input
                type="text"
                value={robloxQuery}
                onChange={(e) => setRobloxQuery(e.target.value)}
                placeholder="Any other Roblox game name..."
                className="flex-1 rounded-2xl border border-white/10 bg-[#0B0F14] px-3.5 py-2.5 text-xs text-white focus:border-[#FF9F1C]/50 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handleLaunchRobloxGame(robloxQuery)}
                className="rounded-2xl bg-[#FF9F1C] px-4 py-2.5 text-xs font-bold text-[#0B0F14]"
              >
                Launch
              </button>
            </div>
          </div>
        </div>
      )}

      {/* COMMUNICATION */}
      {activeCategory === 'communication' && (
        <div className="nexus-panel space-y-4 rounded-[24px] p-5">
          <div>
            <h3 className="font-display text-sm font-bold text-white">Calls, SMS & WhatsApp</h3>
            <p className="text-xs text-[#8995A3]">Every outgoing call or message requires safety confirmation</p>
          </div>

          <div className="space-y-2 rounded-2xl border border-white/[0.08] bg-[#0B0F14] p-4">
            <p className="font-mono text-[10px] uppercase text-[#8995A3]">Phone Call</p>
            <div className="flex gap-2">
              <input
                type="tel"
                value={phoneDial}
                onChange={(e) => setPhoneDial(e.target.value)}
                placeholder="Phone number or contact..."
                className="flex-1 rounded-xl border border-white/10 bg-[#121A22] px-3 py-2 text-xs text-white"
              />
              <button
                type="button"
                onClick={() => {
                  if (!phoneDial.trim()) return;
                  onRequestSafetyConfirmation({
                    id: `call-${Date.now()}`,
                    type: 'direct-call',
                    title: 'Place Phone Call',
                    description: `Call ${phoneDial.trim()} directly?`,
                    target: phoneDial.trim(),
                    onConfirm: () => {
                      dialOrCallNative(phoneDial.trim(), true);
                      recordActivityEvent('success');
                      onLogEvent('info', 'PhoneCall', `Calling ${phoneDial.trim()}`);
                    },
                  });
                }}
                className="flex items-center gap-1.5 rounded-xl bg-[#19E6D4] px-4 py-2 text-xs font-bold text-[#0B0F14]"
              >
                <Phone className="h-3.5 w-3.5" />
                Call
              </button>
            </div>
          </div>

          <div className="space-y-2 rounded-2xl border border-white/[0.08] bg-[#0B0F14] p-4">
            <p className="font-mono text-[10px] uppercase text-[#8995A3]">SMS Compose</p>
            <input
              type="tel"
              value={smsNumber}
              onChange={(e) => setSmsNumber(e.target.value)}
              placeholder="Recipient phone number..."
              className="w-full rounded-xl border border-white/10 bg-[#121A22] px-3 py-2 text-xs text-white"
            />
            <textarea
              rows={2}
              value={smsBody}
              onChange={(e) => setSmsBody(e.target.value)}
              placeholder="SMS message body..."
              className="w-full resize-none rounded-xl border border-white/10 bg-[#121A22] px-3 py-2 text-xs text-white"
            />
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  if (!smsNumber.trim() || !smsBody.trim()) return;
                  onRequestSafetyConfirmation({
                    id: `sms-${Date.now()}`,
                    type: 'send-message',
                    title: 'Send SMS Message',
                    description: `Open SMS to ${smsNumber.trim()}: "${smsBody.trim()}"`,
                    target: smsNumber.trim(),
                    onConfirm: () => {
                      openNativeSms(smsNumber.trim(), smsBody.trim());
                      recordActivityEvent('success');
                      onLogEvent('info', 'SMS', `Prepared SMS to ${smsNumber.trim()}`);
                      setSmsBody('');
                    },
                  });
                }}
                className="rounded-xl bg-[#19E6D4] px-4 py-2 text-xs font-bold text-[#0B0F14]"
              >
                Review & Compose SMS
              </button>
            </div>
          </div>

          <div className="space-y-2 rounded-2xl border border-white/[0.08] bg-[#0B0F14] p-4">
            <p className="font-mono text-[10px] uppercase text-[#8995A3]">WhatsApp Message</p>
            <textarea
              rows={2}
              value={waMessage}
              onChange={(e) => setWaMessage(e.target.value)}
              placeholder="Message text for WhatsApp..."
              className="w-full resize-none rounded-xl border border-white/10 bg-[#121A22] px-3 py-2 text-xs text-white"
            />
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  if (!waMessage.trim()) return;
                  onRequestSafetyConfirmation({
                    id: `wa-${Date.now()}`,
                    type: 'send-message',
                    title: 'Send WhatsApp Message',
                    description: `Transmit via WhatsApp: "${waMessage.trim()}"`,
                    target: 'WhatsApp',
                    onConfirm: () => {
                      sendNativeWhatsApp(waMessage.trim());
                      recordActivityEvent('success');
                      onLogEvent('info', 'WhatsApp', `Opened WhatsApp composer.`);
                      setWaMessage('');
                    },
                  });
                }}
                className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-[#0B0F14]"
              >
                Review & Send WhatsApp
              </button>
            </div>
          </div>
        </div>
      )}

      {/* NAVIGATION */}
      {activeCategory === 'navigation' && (
        <div className="nexus-panel space-y-4 rounded-[24px] p-5">
          <div className="flex items-center gap-3">
            <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/15 p-2.5 text-emerald-400">
              <MapPin className="h-5 w-5" />
            </div>
            <div>
              <h3 className="font-display text-sm font-bold text-white">Maps Navigation</h3>
              <p className="text-xs text-[#8995A3]">Launch turn-by-turn directions in Google Maps</p>
            </div>
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              value={mapsDestination}
              onChange={(e) => setMapsDestination(e.target.value)}
              placeholder="Destination address or place..."
              className="flex-1 rounded-2xl border border-white/10 bg-[#0B0F14] px-3.5 py-2.5 text-xs text-white"
            />
            <button
              type="button"
              onClick={() => {
                if (!mapsDestination.trim()) return;
                recordActivityEvent('interaction');
                const res = executeMapsSkill(mapsDestination);
                setMapsFeedback(res.message);
                onLogEvent(res.success ? 'info' : 'warn', 'Maps', res.message);
              }}
              className="rounded-2xl bg-[#19E6D4] px-4 py-2.5 text-xs font-bold text-[#0B0F14]"
            >
              Navigate
            </button>
          </div>
          {mapsFeedback && <p className="text-xs text-[#19E6D4]">{mapsFeedback}</p>}
        </div>
      )}

      {/* DEVICE CONTROL */}
      {activeCategory === 'device' && (
        <div className="nexus-panel space-y-5 rounded-[24px] p-5">
          <div>
            <h3 className="font-display text-sm font-bold text-white">Hardware & System Controls</h3>
            <p className="text-xs text-[#8995A3]">Works offline without backend server</p>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <button
              type="button"
              onClick={() => {
                const res = executeHardwareSkill('torch_toggle');
                setTorchOn(isNativeTorchOn());
                onLogEvent('info', 'Hardware', res.message);
              }}
              className={`flex flex-col items-center justify-center gap-2 rounded-2xl border p-4 transition-all ${
                torchOn
                  ? 'border-[#FF9F1C]/50 bg-[#FF9F1C]/20 text-[#FF9F1C]'
                  : 'border-white/10 bg-[#0B0F14] text-[#8995A3]'
              }`}
            >
              <Zap className="h-5 w-5" />
              <span className="font-mono text-[10px] font-bold">
                TORCH {torchOn ? 'ON' : 'OFF'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => executeHardwareSkill('wifi')}
              className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-white/10 bg-[#0B0F14] p-4 text-[#8995A3] hover:text-[#19E6D4]"
            >
              <Wifi className="h-5 w-5" />
              <span className="font-mono text-[10px] font-bold">WI-FI</span>
            </button>
            <button
              type="button"
              onClick={() => executeHardwareSkill('bluetooth')}
              className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-white/10 bg-[#0B0F14] p-4 text-[#8995A3] hover:text-[#19E6D4]"
            >
              <Radio className="h-5 w-5" />
              <span className="font-mono text-[10px] font-bold">BLUETOOTH</span>
            </button>
            <button
              type="button"
              onClick={() => openNativeSystemSettings('display')}
              className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-white/10 bg-[#0B0F14] p-4 text-[#8995A3] hover:text-[#19E6D4]"
            >
              <Sun className="h-5 w-5" />
              <span className="font-mono text-[10px] font-bold">DISPLAY</span>
            </button>
          </div>

          <div className="space-y-4 border-t border-white/10 pt-4">
            <div>
              <div className="mb-1.5 flex justify-between font-mono text-xs text-[#8995A3]">
                <span>Brightness</span>
                <span className="text-white">{brightness}%</span>
              </div>
              <input
                type="range"
                min="5"
                max="100"
                value={brightness}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setBrightness(val);
                  executeHardwareSkill('brightness', val);
                }}
                className="w-full accent-[#FF9F1C]"
              />
            </div>

            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 font-mono text-xs text-[#8995A3]">
                <Volume2 className="h-4 w-4 text-[#19E6D4]" /> Media Volume
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => executeHardwareSkill('volume_down')}
                  className="rounded-xl border border-white/10 bg-[#0B0F14] px-3 py-1.5 font-mono text-xs text-white"
                >
                  −
                </button>
                <button
                  type="button"
                  onClick={() => executeHardwareSkill('mute')}
                  className="rounded-xl border border-white/10 bg-[#0B0F14] px-3 py-1.5 font-mono text-xs text-[#FF9F1C]"
                >
                  Mute
                </button>
                <button
                  type="button"
                  onClick={() => executeHardwareSkill('volume_up')}
                  className="rounded-xl border border-white/10 bg-[#0B0F14] px-3 py-1.5 font-mono text-xs text-white"
                >
                  +
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* PRODUCTIVITY */}
      {activeCategory === 'productivity' && (
        <div className="space-y-4">
          <div className="nexus-panel space-y-4 rounded-[24px] p-5">
            <h3 className="font-display text-sm font-bold text-white">Alarms & Timers</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-2 rounded-2xl border border-white/[0.08] bg-[#0B0F14] p-4">
                <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase text-[#19E6D4]">
                  <AlarmClock className="h-3.5 w-3.5" /> Set Alarm
                </p>
                <input
                  type="time"
                  value={alarmTime}
                  onChange={(e) => setAlarmTime(e.target.value)}
                  className="w-full rounded-xl border border-white/10 bg-[#121A22] px-3 py-2 font-mono text-xs text-white"
                />
                <input
                  type="text"
                  value={alarmLabel}
                  onChange={(e) => setAlarmLabel(e.target.value)}
                  className="w-full rounded-xl border border-white/10 bg-[#121A22] px-3 py-2 text-xs text-white"
                />
                <button
                  type="button"
                  onClick={() => {
                    const [hh, mm] = alarmTime.split(':').map(Number);
                    const ok = setNativeClockAlarm(hh || 7, mm || 30, alarmLabel);
                    setProdFeedback(ok ? `Alarm set for ${alarmTime}` : 'Alarm API available in Android APK.');
                  }}
                  className="w-full rounded-xl bg-[#19E6D4] py-2 text-xs font-bold text-[#0B0F14]"
                >
                  Create Alarm
                </button>
              </div>

              <div className="space-y-2 rounded-2xl border border-white/[0.08] bg-[#0B0F14] p-4">
                <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase text-[#FF9F1C]">
                  <Timer className="h-3.5 w-3.5" /> Start Timer
                </p>
                <input
                  type="number"
                  min={1}
                  max={240}
                  value={timerMinutes}
                  onChange={(e) => setTimerMinutes(Number(e.target.value))}
                  className="w-full rounded-xl border border-white/10 bg-[#121A22] px-3 py-2 font-mono text-xs text-white"
                />
                <p className="text-[11px] text-[#8995A3]">Minutes countdown</p>
                <button
                  type="button"
                  onClick={() => {
                    const ok = setNativeClockTimer(Math.max(1, timerMinutes) * 60, 'NEXUS Timer');
                    setProdFeedback(ok ? `Started ${timerMinutes}m timer.` : 'Timer API available in Android APK.');
                  }}
                  className="w-full rounded-xl bg-[#FF9F1C] py-2 text-xs font-bold text-[#0B0F14]"
                >
                  Start {timerMinutes}m Timer
                </button>
              </div>
            </div>
            {prodFeedback && <p className="text-xs text-[#19E6D4]">{prodFeedback}</p>}
          </div>

          {onOpenView && (
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => onOpenView('vision')}
                className="nexus-panel flex items-center gap-3 rounded-[24px] p-4 text-left hover:border-[#19E6D4]/40"
              >
                <Camera className="h-5 w-5 text-[#19E6D4]" />
                <div>
                  <p className="text-xs font-bold text-white">Vision Scanner</p>
                  <p className="text-[10px] text-[#8995A3]">Camera & screen AI</p>
                </div>
              </button>
              <button
                type="button"
                onClick={() => onOpenView('appcontrol')}
                className="nexus-panel flex items-center gap-3 rounded-[24px] p-4 text-left hover:border-[#19E6D4]/40"
              >
                <Sliders className="h-5 w-5 text-[#FF9F1C]" />
                <div>
                  <p className="text-xs font-bold text-white">App Launcher</p>
                  <p className="text-[10px] text-[#8995A3]">Installed packages</p>
                </div>
              </button>
            </div>
          )}
        </div>
      )}

      {/* FILES */}
      {activeCategory === 'files' && (
        <div className="nexus-panel space-y-4 rounded-[24px] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-sm font-bold text-white">File Manager</h3>
              <p className="text-xs text-[#8995A3]">Find, create, and safely remove local files</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setStorageFolder((f) => (f === 'downloads' ? 'documents' : 'downloads'))
                }
                className="rounded-xl border border-white/10 bg-[#0B0F14] px-3 py-1.5 font-mono text-[11px] uppercase text-[#19E6D4]"
              >
                {storageFolder}
              </button>
              <button
                type="button"
                onClick={loadFiles}
                className="rounded-xl border border-white/10 bg-[#0B0F14] p-2 text-slate-300"
                title="Refresh files"
              >
                <RefreshCw className={`h-4 w-4 ${storageLoading ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => setShowCreateFile((v) => !v)}
                className="flex items-center gap-1 rounded-xl bg-[#19E6D4] px-3 py-1.5 text-xs font-bold text-[#0B0F14]"
              >
                <Plus className="h-3.5 w-3.5" />
                New
              </button>
            </div>
          </div>

          {storageFeedback && <p className="font-mono text-[11px] text-[#8995A3]">{storageFeedback}</p>}

          {showCreateFile && (
            <div className="space-y-2.5 rounded-2xl border border-[#19E6D4]/30 bg-[#0B0F14] p-4">
              <input
                type="text"
                placeholder="File name (e.g. notes.txt)"
                value={newFileName}
                onChange={(e) => setNewFileName(e.target.value)}
                className="w-full rounded-xl border border-white/10 bg-[#121A22] px-3 py-2 text-xs text-white"
              />
              <textarea
                rows={3}
                placeholder="File content..."
                value={newFileContent}
                onChange={(e) => setNewFileContent(e.target.value)}
                className="w-full resize-none rounded-xl border border-white/10 bg-[#121A22] px-3 py-2 text-xs text-white"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateFile(false)}
                  className="px-3 py-1.5 text-xs text-[#8995A3]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!newFileName.trim()) return;
                    manageStorageFileNative(
                      'create',
                      storageFolder,
                      newFileName.trim(),
                      newFileContent,
                      false
                    );
                    setShowCreateFile(false);
                    setNewFileName('');
                    setNewFileContent('');
                    loadFiles();
                  }}
                  className="rounded-xl bg-[#19E6D4] px-4 py-1.5 text-xs font-bold text-[#0B0F14]"
                >
                  Save
                </button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            {storageFiles.length === 0 ? (
              <p className="py-6 text-center font-mono text-xs text-[#8995A3]">
                Tap Refresh to list {storageFolder} on Android.
              </p>
            ) : (
              storageFiles.map((file) => (
                <div
                  key={file.path}
                  className="flex items-center justify-between rounded-2xl border border-white/[0.08] bg-[#0B0F14] px-3.5 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <FileText className="h-4 w-4 shrink-0 text-[#19E6D4]" />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-white">{file.name}</p>
                      <p className="font-mono text-[10px] text-[#8995A3]">
                        {Math.max(1, Math.round(file.size / 1024))} KB
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`Delete ${file.name}`}
                    onClick={() =>
                      onRequestSafetyConfirmation({
                        id: `del-${Date.now()}`,
                        type: 'delete-file',
                        title: `Delete File: ${file.name}`,
                        description: `Permanently delete ${file.name} from ${storageFolder}?`,
                        target: file.path,
                        onConfirm: () => {
                          manageStorageFileNative('delete', storageFolder, file.name);
                          loadFiles();
                        },
                      })
                    }
                    className="p-2 text-[#8995A3] hover:text-rose-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* AUTOMATION: Real Multi-Command Sequential Runner + Shortcuts */}
      {activeCategory === 'automation' && (
        <div className="space-y-4">
          <div className="nexus-panel space-y-4 rounded-[24px] p-5">
            <div>
              <h3 className="font-display text-sm font-bold text-white">
                Multi-Command Sequential Planner
              </h3>
              <p className="text-xs text-[#8995A3]">
                Runs "do A, then B, then C" step by step with live status
              </p>
            </div>

            <textarea
              rows={3}
              value={multiInput}
              onChange={(e) => setMultiInput(e.target.value)}
              className="w-full resize-none rounded-2xl border border-white/10 bg-[#0B0F14] p-3 font-mono text-xs text-white focus:border-[#19E6D4]/50 focus:outline-none"
            />

            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[11px] text-[#8995A3]">
                {parseMultiCommand(multiInput).length} sequential step(s)
              </span>
              <button
                type="button"
                disabled={multiRunning}
                onClick={() => void handleRunMultiCommand()}
                className="flex items-center gap-1.5 rounded-2xl bg-[#19E6D4] px-4 py-2 text-xs font-bold text-[#0B0F14] disabled:opacity-50"
              >
                {multiRunning ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5 fill-current" />
                )}
                Execute Plan
              </button>
            </div>

            {multiSteps.length > 0 && (
              <div className="space-y-2 border-t border-white/10 pt-3">
                {multiSteps.map((step) => (
                  <div
                    key={step.id}
                    className={`flex items-center justify-between gap-2 rounded-2xl border px-3 py-2 text-xs ${
                      step.status === 'completed'
                        ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                        : step.status === 'failed'
                          ? 'border-rose-400/35 bg-rose-500/10 text-rose-200'
                          : step.status === 'in_progress'
                            ? 'border-[#FF9F1C]/40 bg-[#FF9F1C]/10 text-[#FFD294]'
                            : 'border-white/[0.06] bg-[#0B0F14] text-[#8995A3]'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {step.status === 'completed' ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                      ) : (
                        <span className="font-mono text-[10px] font-bold">{step.order}</span>
                      )}
                      <span className="truncate">{step.label}</span>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] uppercase">
                      {step.status.replace('_', ' ')}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {onOpenView && (
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => onOpenView('macros')}
                className="nexus-panel flex items-center gap-3 rounded-[24px] p-4 text-left hover:border-[#19E6D4]/40"
              >
                <Workflow className="h-5 w-5 text-[#19E6D4]" />
                <div>
                  <p className="text-xs font-bold text-white">Macros Vault</p>
                  <p className="text-[10px] text-[#8995A3]">Record & replay</p>
                </div>
              </button>
              <button
                type="button"
                onClick={() => onOpenView('schedules')}
                className="nexus-panel flex items-center gap-3 rounded-[24px] p-4 text-left hover:border-[#19E6D4]/40"
              >
                <AlarmClock className="h-5 w-5 text-[#FF9F1C]" />
                <div>
                  <p className="text-xs font-bold text-white">Schedules</p>
                  <p className="text-[10px] text-[#8995A3]">Routines & timers</p>
                </div>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
