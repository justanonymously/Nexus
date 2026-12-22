import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  LayoutDashboard,
  Palette,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Upload,
  UserCog,
} from 'lucide-react';
import {
  applyThemeVariables,
  BUILT_IN_CUSTOMIZATION_PRESETS,
  DEFAULT_DASHBOARD_WIDGETS,
  DEFAULT_SETTINGS,
  loadCustomPresets,
  saveCustomPresets,
} from '../core/settingsStore';
import type {
  CustomizationPresetId,
  DashboardWidgetConfig,
  NexusCustomPreset,
  NexusSettings,
  OrbShapePreset,
  PersonalityTone,
  ResponseVerbosity,
  ThemeMode,
} from '../core/types';
import { CoreRenderer } from './core/CoreRenderer';
import { CoreSelector } from './core/CoreSelector';

interface CustomizationStudioProps {
  settings: NexusSettings;
  onApply: (next: NexusSettings) => void;
  onClose: () => void;
}

type StudioTab = 'theme' | 'orb' | 'dashboard' | 'assistant' | 'presets';

export const CustomizationStudio: React.FC<CustomizationStudioProps> = ({
  settings,
  onApply,
  onClose,
}) => {
  const [tab, setTab] = useState<StudioTab>('theme');
  const [draft, setDraft] = useState<NexusSettings>(settings);
  const [customPresets, setCustomPresets] = useState<NexusCustomPreset[]>(() => loadCustomPresets());
  const [newPresetName, setNewPresetName] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Live preview: apply CSS tokens immediately while editing draft
  useEffect(() => {
    applyThemeVariables(draft);
  }, [draft]);

  const updateDraft = (patch: Partial<NexusSettings>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  const handleCancel = () => {
    applyThemeVariables(settings);
    onClose();
  };

  const handleApply = () => {
    onApply(draft);
    setStatusMsg('Customization applied and saved.');
    window.setTimeout(() => onClose(), 220);
  };

  const handleRestoreDefaults = () => {
    setDraft(DEFAULT_SETTINGS);
    setStatusMsg('Loaded defaults — press Apply to save.');
  };

  const handleApplyBuiltIn = (id: Exclude<CustomizationPresetId, 'custom'>) => {
    const preset = BUILT_IN_CUSTOMIZATION_PRESETS[id];
    updateDraft({ ...preset.patch });
    setStatusMsg(`Previewing "${preset.name}" preset — press Apply to save.`);
  };

  const handleSaveCustomPreset = () => {
    const name = newPresetName.trim();
    if (!name) return;
    const item: NexusCustomPreset = {
      id: `preset-${Date.now()}`,
      name,
      createdAt: new Date().toISOString(),
      settings: {
        themeMode: draft.themeMode,
        accentPreset: draft.accentPreset,
        customPrimaryColor: draft.customPrimaryColor,
        customSecondaryColor: draft.customSecondaryColor,
        customAmberColor: draft.customAmberColor,
        customBackgroundColor: draft.customBackgroundColor,
        glassBlurPx: draft.glassBlurPx,
        borderOpacity: draft.borderOpacity,
        glowIntensity: draft.glowIntensity,
        panelOpacity: draft.panelOpacity,
        orbShape: draft.orbShape,
        coreAppearance: draft.coreAppearance,
        coreQuality: draft.coreQuality,
        orbSizeScale: draft.orbSizeScale,
        orbSpeedScale: draft.orbSpeedScale,
        coreDensity: draft.coreDensity,
        assistantName: draft.assistantName,
        personalityTone: draft.personalityTone,
        responseVerbosity: draft.responseVerbosity,
      },
    };
    const next = [item, ...customPresets];
    setCustomPresets(next);
    saveCustomPresets(next);
    setNewPresetName('');
    setStatusMsg(`Saved custom preset "${name}".`);
  };

  const handleDeletePreset = (id: string) => {
    const next = customPresets.filter((p) => p.id !== id);
    setCustomPresets(next);
    saveCustomPresets(next);
  };

  const handleDuplicatePreset = (preset: NexusCustomPreset) => {
    const copy: NexusCustomPreset = {
      ...preset,
      id: `preset-${Date.now()}`,
      name: `${preset.name} Copy`,
      createdAt: new Date().toISOString(),
    };
    const next = [copy, ...customPresets];
    setCustomPresets(next);
    saveCustomPresets(next);
  };

  const handleExportPresets = () => {
    const payload = JSON.stringify({ draft, customPresets }, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nexus-customization-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMsg('Exported customization JSON.');
  };

  const handleImportPresets = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { draft?: Partial<NexusSettings>; customPresets?: NexusCustomPreset[] };
      if (parsed.draft && typeof parsed.draft === 'object') {
        updateDraft(parsed.draft);
      }
      if (Array.isArray(parsed.customPresets)) {
        const merged = [...parsed.customPresets, ...customPresets];
        setCustomPresets(merged);
        saveCustomPresets(merged);
      }
      setStatusMsg('Imported customization preset safely.');
    } catch {
      setStatusMsg('Invalid JSON preset file — no changes applied.');
    }
    e.target.value = '';
  };

  const moveWidget = (index: number, delta: number) => {
    const next = [...draft.dashboardWidgets];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    updateDraft({ dashboardWidgets: next });
  };

  const updateWidget = (id: DashboardWidgetConfig['id'], patch: Partial<DashboardWidgetConfig>) => {
    updateDraft({
      dashboardWidgets: draft.dashboardWidgets.map((w) => (w.id === id ? { ...w, ...patch } : w)),
    });
  };

  const tabs: { id: StudioTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'theme', label: 'Theme', icon: Palette },
    { id: 'orb', label: 'Orb', icon: Sparkles },
    { id: 'dashboard', label: 'Layout', icon: LayoutDashboard },
    { id: 'assistant', label: 'Persona', icon: UserCog },
    { id: 'presets', label: 'Presets', icon: Save },
  ];

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 pb-28 text-white">
      <div className="nexus-panel flex items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={handleCancel}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-slate-200 hover:text-white"
            aria-label="Cancel and go back"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0">
            <h2 className="font-display text-base font-bold truncate">Customization Studio</h2>
            <p className="text-[11px] text-[#8995A3]">Live preview — Apply to save permanently</p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleRestoreDefaults}
            title="Restore Defaults"
            className="rounded-xl border border-white/10 bg-white/5 p-2 text-slate-300 hover:text-white"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleApply}
            className="flex items-center gap-1.5 rounded-xl bg-[#19E6D4] px-3.5 py-2 text-xs font-bold text-[#0B0F14] transition-transform active:scale-95"
          >
            <Check className="h-3.5 w-3.5" />
            Apply
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="rounded-2xl border border-[#19E6D4]/30 bg-[#19E6D4]/10 px-4 py-2.5 text-xs text-[#BFFAF4]">
          {statusMsg}
        </div>
      )}

      {/* Tabs */}
      <div className="grid grid-cols-5 gap-1.5 rounded-2xl border border-white/10 bg-black/30 p-1.5">
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`flex flex-col items-center justify-center gap-1 rounded-xl py-2 text-[10px] font-semibold transition-all ${
                active
                  ? 'border border-[#19E6D4]/40 bg-[#19E6D4]/15 text-[#19E6D4]'
                  : 'border border-transparent text-[#8995A3] hover:text-white'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* THEME TAB */}
      {tab === 'theme' && (
        <div className="nexus-panel flex flex-col gap-4 p-4">
          <div>
            <p className="mb-2 font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">Theme Mode</p>
            <div className="grid grid-cols-4 gap-2">
              {(['dark', 'amoled', 'light', 'system'] as ThemeMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => updateDraft({ themeMode: mode })}
                  className={`rounded-xl border px-2 py-2.5 text-xs font-semibold capitalize ${
                    draft.themeMode === mode
                      ? 'border-[#19E6D4]/60 bg-[#19E6D4]/15 text-[#19E6D4]'
                      : 'border-white/10 bg-white/5 text-slate-300'
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {[
              { label: 'Primary Accent', key: 'customPrimaryColor' as const },
              { label: 'Secondary Accent', key: 'customSecondaryColor' as const },
              { label: 'HUD Amber', key: 'customAmberColor' as const },
              { label: 'Background Base', key: 'customBackgroundColor' as const },
            ].map((c) => (
              <label key={c.key} className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/25 px-3 py-2">
                <span className="text-[11px] text-slate-200">{c.label}</span>
                <input
                  type="color"
                  value={draft[c.key]}
                  onChange={(e) => updateDraft({ [c.key]: e.target.value })}
                  className="h-7 w-9 cursor-pointer rounded border-0 bg-transparent"
                />
              </label>
            ))}
          </div>

          <div className="flex flex-col gap-3">
            <SliderRow label="Glass Surface Opacity" value={draft.panelOpacity} min={0.35} max={0.92} step={0.01} unit="" format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => updateDraft({ panelOpacity: v })} />
            <SliderRow label="Frosted Glass Blur" value={draft.glassBlurPx} min={0} max={40} step={1} unit="px" onChange={(v) => updateDraft({ glassBlurPx: v })} />
            <SliderRow label="Border Highlight" value={draft.borderOpacity} min={0.04} max={0.35} step={0.01} unit="" format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => updateDraft({ borderOpacity: v })} />
            <SliderRow label="Glow Intensity" value={draft.glowIntensity} min={0} max={1.6} step={0.05} unit="" format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => updateDraft({ glowIntensity: v })} />
          </div>
        </div>
      )}

      {/* ORB TAB */}
      {tab === 'orb' && (
        <div className="flex flex-col gap-4">
          <div style={{ transform: `scale(${draft.orbSizeScale})`, transformOrigin: 'center top' }}>
            <CoreRenderer
              appearance={draft.coreAppearance}
              quality={draft.coreQuality}
              state="idle"
              density={draft.coreDensity}
              orbShape={draft.orbShape}
              speedScale={draft.orbSpeedScale}
              primaryColor={draft.customPrimaryColor}
              amberColor={draft.customAmberColor}
              assistantName={draft.assistantName}
              reducedMotion={draft.reducedMotion}
              onCycleState={() => {}}
            />
          </div>
          <div className="nexus-panel flex flex-col gap-4 p-4">
            <CoreSelector
              selected={draft.coreAppearance}
              quality={draft.coreQuality}
              reducedMotion={draft.reducedMotion}
              onSelect={(id) => updateDraft({ coreAppearance: id })}
              onSelectQuality={(q) => updateDraft({ coreQuality: q })}
              onRestoreDefault={() => {
                updateDraft({
                  coreAppearance: DEFAULT_SETTINGS.coreAppearance,
                  coreQuality: DEFAULT_SETTINGS.coreQuality,
                });
                setStatusMsg('Restored Default Core appearance — press Apply to save.');
              }}
            />
            <div className="border-t border-white/10 pt-3">
              <p className="mb-2 font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">Orb Frame Shape</p>
              <div className="grid grid-cols-4 gap-2">
                {(['sphere', 'ring', 'hex', 'pulse'] as OrbShapePreset[]).map((shape) => (
                  <button
                    key={shape}
                    type="button"
                    onClick={() => updateDraft({ orbShape: shape })}
                    className={`rounded-xl border px-2 py-2 text-xs font-semibold capitalize ${
                      draft.orbShape === shape
                        ? 'border-[#19E6D4]/60 bg-[#19E6D4]/15 text-[#19E6D4]'
                        : 'border-white/10 bg-white/5 text-slate-300'
                    }`}
                  >
                    {shape}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <p className="mb-2 font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">Particle Density</p>
              <div className="grid grid-cols-3 gap-2">
                {(['minimal', 'standard', 'detailed'] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => updateDraft({ coreDensity: d })}
                    className={`rounded-xl border px-2 py-2 text-xs font-semibold capitalize ${
                      draft.coreDensity === d
                        ? 'border-[#19E6D4]/60 bg-[#19E6D4]/15 text-[#19E6D4]'
                        : 'border-white/10 bg-white/5 text-slate-300'
                    }`}
                  >
                    {d}
                  </button>
                ))}
              </div>
            </div>
            <SliderRow label="Orb Size Scale" value={draft.orbSizeScale} min={0.75} max={1.25} step={0.02} unit="" format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => updateDraft({ orbSizeScale: v })} />
            <SliderRow label="Animation Speed" value={draft.orbSpeedScale} min={0.4} max={1.8} step={0.05} unit="x" onChange={(v) => updateDraft({ orbSpeedScale: v })} />
          </div>
        </div>
      )}

      {/* DASHBOARD EDITOR TAB */}
      {tab === 'dashboard' && (
        <div className="nexus-panel flex flex-col gap-3 p-4">
          <div className="flex items-center justify-between">
            <p className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">Home Widgets Order & Size</p>
            <button
              type="button"
              onClick={() => updateDraft({ dashboardWidgets: DEFAULT_DASHBOARD_WIDGETS })}
              className="text-[11px] font-semibold text-[#19E6D4] hover:underline"
            >
              Reset Layout
            </button>
          </div>
          {draft.dashboardWidgets.map((w, idx) => (
            <div key={w.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/25 p-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={() => updateWidget(w.id, { visible: !w.visible })}
                  className={`rounded-lg p-1.5 ${w.visible ? 'bg-[#19E6D4]/15 text-[#19E6D4]' : 'bg-white/5 text-[#8995A3]'}`}
                >
                  {w.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                </button>
                <span className={`text-xs font-semibold ${w.visible ? 'text-white' : 'text-[#8995A3] line-through'}`}>
                  {w.label}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <select
                  value={w.size}
                  onChange={(e) => updateWidget(w.id, { size: e.target.value as DashboardWidgetConfig['size'] })}
                  className="rounded-lg border border-white/10 bg-[#0F151D] px-2 py-1 text-[11px] text-slate-200"
                >
                  <option value="compact">Compact</option>
                  <option value="normal">Normal</option>
                  <option value="large">Large</option>
                </select>
                <button type="button" onClick={() => moveWidget(idx, -1)} disabled={idx === 0} className="rounded-lg border border-white/10 p-1.5 text-slate-300 disabled:opacity-30">
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button type="button" onClick={() => moveWidget(idx, 1)} disabled={idx === draft.dashboardWidgets.length - 1} className="rounded-lg border border-white/10 p-1.5 text-slate-300 disabled:opacity-30">
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ASSISTANT PERSONALIZATION TAB */}
      {tab === 'assistant' && (
        <div className="nexus-panel flex flex-col gap-4 p-4">
          <label className="flex flex-col gap-1.5">
            <span className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">Assistant Name</span>
            <input
              type="text"
              value={draft.assistantName}
              maxLength={24}
              onChange={(e) => updateDraft({ assistantName: e.target.value })}
              className="rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none focus:border-[#19E6D4]/60"
            />
          </label>
          <div>
            <p className="mb-2 font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">Personality Tone</p>
            <div className="grid grid-cols-3 gap-2">
              {(['jarvis', 'analytical', 'concise', 'warm', 'witty'] as PersonalityTone[]).map((tone) => (
                <button
                  key={tone}
                  type="button"
                  onClick={() => updateDraft({ personalityTone: tone })}
                  className={`rounded-xl border px-2 py-2 text-xs font-semibold capitalize ${
                    draft.personalityTone === tone
                      ? 'border-[#19E6D4]/60 bg-[#19E6D4]/15 text-[#19E6D4]'
                      : 'border-white/10 bg-white/5 text-slate-300'
                  }`}
                >
                  {tone}
                </button>
              ))}
            </div>
          </div>
          <div>
            <p className="mb-2 font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">Response Length</p>
            <div className="grid grid-cols-3 gap-2">
              {(['short', 'balanced', 'detailed'] as ResponseVerbosity[]).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => updateDraft({ responseVerbosity: v })}
                  className={`rounded-xl border px-2 py-2 text-xs font-semibold capitalize ${
                    draft.responseVerbosity === v
                      ? 'border-[#19E6D4]/60 bg-[#19E6D4]/15 text-[#19E6D4]'
                      : 'border-white/10 bg-white/5 text-slate-300'
                  }`}
                >
                  {v}
                </button>
              ))}
            </div>
          </div>
          <label className="flex flex-col gap-1.5">
            <span className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">Custom Behavioral Instructions</span>
            <textarea
              rows={3}
              value={draft.customInstructions}
              onChange={(e) => updateDraft({ customInstructions: e.target.value })}
              placeholder="e.g. Always reply with actionable bullet points. Remind me to focus when studying."
              className="rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white outline-none focus:border-[#19E6D4]/60"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-[11px] text-slate-300">
              Quiet Hours Start
              <input type="time" value={draft.quietHoursStart} onChange={(e) => updateDraft({ quietHoursStart: e.target.value })} className="rounded-xl border border-white/10 bg-black/30 px-2.5 py-2 text-xs text-white" />
            </label>
            <label className="flex flex-col gap-1 text-[11px] text-slate-300">
              Quiet Hours End
              <input type="time" value={draft.quietHoursEnd} onChange={(e) => updateDraft({ quietHoursEnd: e.target.value })} className="rounded-xl border border-white/10 bg-black/30 px-2.5 py-2 text-xs text-white" />
            </label>
          </div>
          <label className="flex items-center justify-between rounded-xl border border-white/10 bg-black/25 px-3 py-2.5 text-xs">
            <span>Automatic Conversational Memory Learning</span>
            <input type="checkbox" checked={draft.autoLearnMemories} onChange={(e) => updateDraft({ autoLearnMemories: e.target.checked })} className="h-4 w-4 accent-[#19E6D4]" />
          </label>
          <label className="flex items-center justify-between rounded-xl border border-white/10 bg-black/25 px-3 py-2.5 text-xs">
            <span>Proactive Suggestions & Routine Alerts</span>
            <input type="checkbox" checked={draft.proactiveEnabled} onChange={(e) => updateDraft({ proactiveEnabled: e.target.checked })} className="h-4 w-4 accent-[#19E6D4]" />
          </label>
        </div>
      )}

      {/* PRESETS TAB */}
      {tab === 'presets' && (
        <div className="flex flex-col gap-4">
          <div className="nexus-panel flex flex-col gap-3 p-4">
            <p className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">Built-In Presets</p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(Object.keys(BUILT_IN_CUSTOMIZATION_PRESETS) as Exclude<CustomizationPresetId, 'custom'>[]).map((id) => {
                const p = BUILT_IN_CUSTOMIZATION_PRESETS[id];
                const active = draft.activeCustomPresetId === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => handleApplyBuiltIn(id)}
                    className={`flex flex-col items-start gap-1 rounded-2xl border p-3 text-left transition-all ${
                      active
                        ? 'border-[#19E6D4]/60 bg-[#19E6D4]/12'
                        : 'border-white/10 bg-black/25 hover:border-white/25'
                    }`}
                  >
                    <span className="text-xs font-bold text-white">{p.name}</span>
                    <span className="text-[11px] text-[#8995A3]">{p.description}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="nexus-panel flex flex-col gap-3 p-4">
            <p className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">Save & Manage Custom Presets</p>
            <div className="flex gap-2">
              <input
                type="text"
                value={newPresetName}
                onChange={(e) => setNewPresetName(e.target.value)}
                placeholder="Preset name..."
                className="flex-1 rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white outline-none focus:border-[#19E6D4]/60"
              />
              <button type="button" onClick={handleSaveCustomPreset} className="rounded-xl bg-[#19E6D4] px-3 py-2 text-xs font-bold text-[#0B0F14]">
                Save
              </button>
            </div>
            {customPresets.map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/25 px-3 py-2">
                <button
                  type="button"
                  onClick={() => {
                    updateDraft({ ...p.settings, activeCustomPresetId: p.id });
                    setStatusMsg(`Previewing "${p.name}".`);
                  }}
                  className="text-left text-xs font-semibold text-white hover:text-[#19E6D4]"
                >
                  {p.name}
                </button>
                <div className="flex items-center gap-1">
                  <button type="button" onClick={() => handleDuplicatePreset(p)} className="rounded-lg p-1.5 text-slate-300 hover:text-white" aria-label="Duplicate preset">
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                  <button type="button" onClick={() => handleDeletePreset(p.id)} className="rounded-lg p-1.5 text-rose-300 hover:text-rose-200" aria-label="Delete preset">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
            <div className="flex flex-wrap gap-2 pt-1">
              <button type="button" onClick={handleExportPresets} className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-slate-200">
                <Download className="h-3.5 w-3.5" /> Export JSON
              </button>
              <label className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-slate-200">
                <Upload className="h-3.5 w-3.5" /> Import JSON
                <input type="file" accept=".json,application/json" onChange={handleImportPresets} className="hidden" />
              </label>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  format?: (val: number) => string;
  onChange: (val: number) => void;
}

const SliderRow: React.FC<SliderRowProps> = ({ label, value, min, max, step, unit, format, onChange }) => (
  <label className="flex flex-col gap-1">
    <div className="flex items-center justify-between text-[11px]">
      <span className="text-slate-200">{label}</span>
      <span className="font-mono text-[#19E6D4]">{format ? format(value) : `${value}${unit}`}</span>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className="h-1.5 w-full cursor-pointer accent-[#19E6D4]"
    />
  </label>
);
