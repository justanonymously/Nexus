/**
 * NEXUS Phase 5.1 — Proactive Intelligence & Automation Dashboard Component
 *
 * Integrates:
 *   - Proactive Suggestions & Dismissal
 *   - Automated Rules (battery, event triggers, conditions)
 *   - Personal Routines (Morning, Evening, Work, Custom)
 *   - Quiet Hours & Notification Settings
 *   - Execution Audit Logs
 */

import React, { useState } from 'react';
import {
  Bell,
  CheckCircle,
  Clock,
  Cpu,
  Layers,
  Moon,
  Play,
  Plus,
  RefreshCw,
  Settings,
  ShieldAlert,
  Sparkles,
  ToggleLeft,
  ToggleRight,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  AutomationRule,
  PersonalRoutine,
  ProactiveSuggestion,
  ProactiveNotificationConfig,
} from '../modules/automation/automationTypes';

interface ProactiveHubViewProps {
  rules: AutomationRule[];
  routines: PersonalRoutine[];
  suggestions: ProactiveSuggestion[];
  notificationConfig: ProactiveNotificationConfig;
  onToggleRule: (ruleId: string) => void;
  onToggleRoutine: (routineId: string) => void;
  onDismissSuggestion: (suggestionId: string) => void;
  onRunRoutine: (routineId: string) => void;
  onUpdateNotificationConfig: (config: Partial<ProactiveNotificationConfig>) => void;
  onLogEvent: (level: 'info' | 'warn' | 'error', source: string, msg: string) => void;
}

export const ProactiveHubView: React.FC<ProactiveHubViewProps> = ({
  rules,
  routines,
  suggestions,
  notificationConfig,
  onToggleRule,
  onToggleRoutine,
  onDismissSuggestion,
  onRunRoutine,
  onUpdateNotificationConfig,
  onLogEvent,
}) => {
  const [activeTab, setActiveTab] = useState<'suggestions' | 'rules' | 'routines' | 'settings'>('suggestions');

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-100 flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-sky-400" aria-hidden="true" />
            Proactive Intelligence & Automation
          </h2>
          <p className="text-xs text-slate-400">
            Phase 5.1 · Autonomous routines, condition triggers, smart suggestions & quiet hours
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-white/10 pb-3">
        <button
          type="button"
          onClick={() => setActiveTab('suggestions')}
          className={`flex min-h-[38px] items-center gap-1.5 rounded-xl px-3.5 text-xs font-medium transition-colors ${
            activeTab === 'suggestions'
              ? 'bg-sky-500/20 text-sky-200 border border-sky-400/40'
              : 'border border-white/10 bg-black/25 text-slate-400 hover:text-slate-200'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5 text-sky-400" />
          <span>Suggestions ({suggestions.filter((s) => !s.dismissed).length})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('rules')}
          className={`flex min-h-[38px] items-center gap-1.5 rounded-xl px-3.5 text-xs font-medium transition-colors ${
            activeTab === 'rules'
              ? 'bg-sky-500/20 text-sky-200 border border-sky-400/40'
              : 'border border-white/10 bg-black/25 text-slate-400 hover:text-slate-200'
          }`}
        >
          <Zap className="h-3.5 w-3.5 text-sky-400" />
          <span>Automations ({rules.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('routines')}
          className={`flex min-h-[38px] items-center gap-1.5 rounded-xl px-3.5 text-xs font-medium transition-colors ${
            activeTab === 'routines'
              ? 'bg-sky-500/20 text-sky-200 border border-sky-400/40'
              : 'border border-white/10 bg-black/25 text-slate-400 hover:text-slate-200'
          }`}
        >
          <Clock className="h-3.5 w-3.5 text-sky-400" />
          <span>Routines ({routines.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('settings')}
          className={`flex min-h-[38px] items-center gap-1.5 rounded-xl px-3.5 text-xs font-medium transition-colors ${
            activeTab === 'settings'
              ? 'bg-sky-500/20 text-sky-200 border border-sky-400/40'
              : 'border border-white/10 bg-black/25 text-slate-400 hover:text-slate-200'
          }`}
        >
          <Settings className="h-3.5 w-3.5 text-sky-400" />
          <span>Quiet Hours & Alerts</span>
        </button>
      </div>

      {/* Tab 1: Proactive Suggestions */}
      {activeTab === 'suggestions' && (
        <div className="space-y-3">
          <div className="nexus-panel rounded-2xl p-4 sm:p-5 space-y-3">
            <h3 className="font-display text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-sky-400" />
              Active Recommendations ({suggestions.filter((s) => !s.dismissed).length})
            </h3>
            {suggestions.filter((s) => !s.dismissed).length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-400">
                No active proactive suggestions right now. NEXUS is monitoring your schedule, deadlines, and memory vault for helpful insights.
              </p>
            ) : (
              <div className="space-y-3">
                {suggestions
                  .filter((s) => !s.dismissed)
                  .map((sugg) => (
                    <div
                      key={sugg.id}
                      className="flex flex-col gap-3 rounded-xl border border-white/[0.08] bg-black/30 p-4 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="rounded-md bg-sky-500/15 px-2 py-0.5 font-mono text-[10px] text-sky-300 font-semibold uppercase">
                            {sugg.category}
                          </span>
                          <span className="font-display text-sm font-semibold text-slate-100">
                            {sugg.title}
                          </span>
                        </div>
                        <p className="text-xs text-slate-300 leading-relaxed">{sugg.explanation}</p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            onLogEvent('info', 'ProactiveHub', `Executed suggestion: ${sugg.actionObjective}`);
                            onDismissSuggestion(sugg.id);
                          }}
                          className="flex min-h-[38px] items-center gap-1 rounded-lg bg-sky-500 px-3 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                        >
                          <Play className="h-3.5 w-3.5 fill-current" />
                          <span>{sugg.actionLabel}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDismissSuggestion(sugg.id)}
                          className="flex min-h-[38px] items-center gap-1 rounded-lg border border-white/10 px-3 text-xs text-slate-400 hover:text-white"
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 2: Event Trigger Automations */}
      {activeTab === 'rules' && (
        <div className="space-y-3">
          <div className="nexus-panel rounded-2xl p-4 sm:p-5 space-y-3">
            <h3 className="font-display text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Zap className="h-4 w-4 text-sky-400" />
              Event-Driven Automation Rules ({rules.length})
            </h3>
            <div className="space-y-3">
              {rules.map((rule) => (
                <div
                  key={rule.id}
                  className="flex flex-col gap-3 rounded-xl border border-white/[0.08] bg-black/30 p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-display text-sm font-semibold text-slate-100">
                        {rule.title}
                      </span>
                      <span className="rounded-md bg-white/10 px-2 py-0.5 font-mono text-[10px] text-slate-300 uppercase">
                        {rule.triggerType}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400">{rule.description}</p>
                    <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-slate-400 font-mono">
                      <span>Executions: {rule.executionCount}</span>
                      <span>Conditions: {rule.conditions.length}</span>
                      {rule.lastExecutedAt && (
                        <span>Last: {new Date(rule.lastExecutedAt).toLocaleTimeString()}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <button
                      type="button"
                      onClick={() => onToggleRule(rule.id)}
                      className="flex items-center gap-1 text-slate-300 hover:text-white"
                      aria-label={`Toggle automation ${rule.title}`}
                    >
                      {rule.enabled ? (
                        <ToggleRight className="h-8 w-8 text-teal-400" />
                      ) : (
                        <ToggleLeft className="h-8 w-8 text-slate-600" />
                      )}
                      <span className="text-xs font-medium">{rule.enabled ? 'Enabled' : 'Disabled'}</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Tab 3: Personal Routines */}
      {activeTab === 'routines' && (
        <div className="space-y-3">
          <div className="nexus-panel rounded-2xl p-4 sm:p-5 space-y-3">
            <h3 className="font-display text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Clock className="h-4 w-4 text-sky-400" />
              Personal Daily & Weekly Routines ({routines.length})
            </h3>
            <div className="space-y-3">
              {routines.map((routine) => (
                <div
                  key={routine.id}
                  className="flex flex-col gap-3 rounded-xl border border-white/[0.08] bg-black/30 p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-display text-sm font-semibold text-slate-100">
                        {routine.title}
                      </span>
                      <span className="rounded-md bg-teal-500/15 px-2 py-0.5 font-mono text-[10px] text-teal-300 font-semibold">
                        {routine.scheduledTime}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400">{routine.description}</p>
                    <div className="flex items-center gap-3 text-xs text-slate-400">
                      <span>Streak: 🔥 {routine.streakCount} days</span>
                      <span>Steps: {routine.steps.length}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <button
                      type="button"
                      onClick={() => onRunRoutine(routine.id)}
                      className="flex min-h-[38px] items-center gap-1 rounded-lg bg-teal-500/20 border border-teal-400/40 px-3 text-xs font-semibold text-teal-200 hover:bg-teal-500/30"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" />
                      <span>Run Now</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleRoutine(routine.id)}
                      className="flex items-center gap-1 text-slate-300 hover:text-white"
                      aria-label={`Toggle routine ${routine.title}`}
                    >
                      {routine.enabled ? (
                        <ToggleRight className="h-8 w-8 text-teal-400" />
                      ) : (
                        <ToggleLeft className="h-8 w-8 text-slate-600" />
                      )}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Tab 4: Quiet Hours & Settings */}
      {activeTab === 'settings' && (
        <div className="space-y-3">
          <div className="nexus-panel rounded-2xl p-4 sm:p-5 space-y-4">
            <h3 className="font-display text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Moon className="h-4 w-4 text-sky-400" />
              Quiet Hours & Notification Settings
            </h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-300">Quiet Hours Start</label>
                <input
                  type="time"
                  value={notificationConfig.quietHoursStart}
                  onChange={(e) => onUpdateNotificationConfig({ quietHoursStart: e.target.value })}
                  className="h-11 w-full rounded-xl border border-white/12 bg-[#141A22] px-3 text-xs text-slate-100 focus:border-teal-300/60 focus:outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-300">Quiet Hours End</label>
                <input
                  type="time"
                  value={notificationConfig.quietHoursEnd}
                  onChange={(e) => onUpdateNotificationConfig({ quietHoursEnd: e.target.value })}
                  className="h-11 w-full rounded-xl border border-white/12 bg-[#141A22] px-3 text-xs text-slate-100 focus:border-teal-300/60 focus:outline-none"
                />
              </div>
            </div>

            <div className="space-y-3 pt-2 border-t border-white/10">
              <label className="flex items-center justify-between cursor-pointer">
                <div>
                  <span className="text-xs font-medium text-slate-200">Hide Private Content on Lock Screen</span>
                  <p className="text-[11px] text-slate-400">Prevent sensitive memory or notification body text from appearing on lock screen.</p>
                </div>
                <input
                  type="checkbox"
                  checked={notificationConfig.hidePrivateContentOnLockScreen}
                  onChange={(e) => onUpdateNotificationConfig({ hidePrivateContentOnLockScreen: e.target.checked })}
                  className="h-4 w-4 rounded border-white/20 bg-black/40 text-teal-400 focus:ring-0"
                />
              </label>

              <label className="flex items-center justify-between cursor-pointer">
                <div>
                  <span className="text-xs font-medium text-slate-200">Suppress Duplicate Notifications</span>
                  <p className="text-[11px] text-slate-400">Deduplicate identical alerts within a 15-minute window.</p>
                </div>
                <input
                  type="checkbox"
                  checked={notificationConfig.suppressDuplicates}
                  onChange={(e) => onUpdateNotificationConfig({ suppressDuplicates: e.target.checked })}
                  className="h-4 w-4 rounded border-white/20 bg-black/40 text-teal-400 focus:ring-0"
                />
              </label>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
