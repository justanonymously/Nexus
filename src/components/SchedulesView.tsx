import React, { useEffect, useMemo, useState } from 'react';
import {
  Bell,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Info,
  Play,
  Plus,
  StopCircle,
  Timer,
  Trash2,
} from 'lucide-react';
import type { RepeatRule, ScheduleReminder } from '../core/types';
import { formatDueLabel } from '../modules/schedules/scheduleService';
import {
  cancelScheduledTask,
  deleteScheduledTask,
  initSchedulerService,
  loadScheduledTasks,
  scheduleTaskFromPrompt,
  subscribeScheduler,
} from '../modules/scheduler/schedulerService';
import type { ScheduledTask } from '../modules/scheduler/schedulerTypes';

interface SchedulesViewProps {
  reminders: ScheduleReminder[];
  notificationPermission: string;
  onRequestNotificationPermission: () => void;
  onAddReminder: (title: string, dueAt: string, repeat: RepeatRule, note: string) => void;
  onToggleComplete: (id: string) => void;
  onSnoozeReminder: (id: string, minutes: number) => void;
  onDeleteReminder: (id: string) => void;
  onClearCompleted: () => void;
}

function defaultDatetimeLocal(): string {
  const d = new Date(Date.now() + 15 * 60_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

export const SchedulesView: React.FC<SchedulesViewProps> = ({
  reminders,
  notificationPermission,
  onRequestNotificationPermission,
  onAddReminder,
  onToggleComplete,
  onSnoozeReminder,
  onDeleteReminder,
  onClearCompleted,
}) => {
  const [title, setTitle] = useState('');
  const [dueLocal, setDueLocal] = useState(defaultDatetimeLocal);
  const [repeat, setRepeat] = useState<RepeatRule>('once');
  const [note, setNote] = useState('');

  // Phase 5.1 Scheduler state
  const [scheduledPrompt, setScheduledPrompt] = useState('');
  const [scheduledTasks, setScheduledTasks] = useState<ScheduledTask[]>([]);
  const [schedulerError, setSchedulerError] = useState<string | null>(null);

  useEffect(() => {
    initSchedulerService();
    setScheduledTasks(loadScheduledTasks());
    const unsubscribe = subscribeScheduler((tasks) => {
      setScheduledTasks([...tasks]);
    });
    return () => {
      unsubscribe();
    };
  }, []);

  const activeReminders = useMemo(
    () => reminders.filter((r) => !r.completed),
    [reminders]
  );
  const completedReminders = useMemo(
    () => reminders.filter((r) => r.completed),
    [reminders]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !dueLocal) return;
    const parsed = new Date(dueLocal);
    if (Number.isNaN(parsed.getTime())) return;

    onAddReminder(title.trim(), parsed.toISOString(), repeat, note.trim());
    setTitle('');
    setNote('');
    setDueLocal(defaultDatetimeLocal());
  };

  const handleSchedulePromptSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!scheduledPrompt.trim()) return;
    setSchedulerError(null);
    const res = scheduleTaskFromPrompt(scheduledPrompt.trim());
    if ('success' in res && !res.success) {
      setSchedulerError(res.error);
    } else {
      setScheduledPrompt('');
    }
  };

  return (
    <section aria-label="Schedules and Reminders" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-100">
            Schedules & Reminders
          </h2>
          <p className="text-xs text-slate-400">
            Phase 5.1 & Stage 6 · Delayed automation tasks, live countdowns, and reminders
          </p>
        </div>

        <button
          type="button"
          onClick={onRequestNotificationPermission}
          className="flex min-h-[44px] items-center gap-2 rounded-xl border border-white/12 bg-slate-900/80 px-3.5 text-xs font-medium text-slate-200 hover:border-sky-400/50"
        >
          <Bell className="h-4 w-4 text-sky-400" aria-hidden="true" />
          <span>
            Notifications:{' '}
            {notificationPermission === 'granted'
              ? 'Enabled'
              : notificationPermission === 'denied'
                ? 'Blocked'
                : 'Enable Alerts'}
          </span>
        </button>
      </div>

      {/* Phase 5.1 Delayed Automation Scheduler Panel */}
      <div className="nexus-panel rounded-2xl p-4 sm:p-5 space-y-3 border border-teal-500/30">
        <div className="flex items-center gap-2">
          <Timer className="h-4 w-4 text-teal-400" aria-hidden="true" />
          <h3 className="font-display text-sm font-semibold text-slate-100">
            Delayed Automation Task Scheduler (Phase 5.1)
          </h3>
        </div>
        <p className="text-xs text-slate-400">
          Schedule natural-language tasks with precise delays (e.g. &quot;Open YouTube after 10 seconds&quot;).
        </p>

        <form onSubmit={handleSchedulePromptSubmit} className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="text"
            placeholder="e.g. Open YouTube after 10 seconds or Instagram in 2 minutes"
            value={scheduledPrompt}
            onChange={(e) => setScheduledPrompt(e.target.value)}
            className="h-11 flex-1 rounded-xl border border-white/12 bg-[#141A22] px-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-teal-300/60 focus:outline-none"
          />
          <button
            type="submit"
            className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-teal-500 px-4 text-xs font-semibold text-slate-950 hover:bg-teal-400 shrink-0"
          >
            <Play className="h-4 w-4" aria-hidden="true" />
            <span>Schedule Task</span>
          </button>
        </form>

        {schedulerError && (
          <p className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg p-2">
            {schedulerError}
          </p>
        )}

        {/* Scheduled Tasks List */}
        {scheduledTasks.length > 0 && (
          <div className="mt-3 space-y-2.5">
            <h4 className="text-xs font-semibold text-slate-300">
              Active & Recent Scheduled Tasks ({scheduledTasks.length})
            </h4>
            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {scheduledTasks.map((t) => {
                const isActive = t.status === 'scheduled' || t.status === 'countdown' || t.status === 'waiting' || t.status === 'executing';
                return (
                  <div
                    key={t.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl border border-white/[0.08] bg-black/30 p-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-display font-medium text-slate-100">
                          {t.actionTitle}
                        </span>
                        <span className="rounded bg-teal-500/15 px-2 py-0.5 text-[10px] font-mono font-medium text-teal-300 uppercase">
                          {t.status}
                        </span>
                        {isActive && (
                          <span className="font-mono font-semibold text-amber-300">
                            ⏱️ {t.remainingSeconds}s remaining
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-400 truncate">
                        Prompt: &quot;{t.rawPrompt}&quot;
                      </p>
                      {t.executionResult && (
                        <p className="mt-1 text-[11px] text-sky-300">
                          Result: {t.executionResult.note || (t.executionResult.ok ? 'Verified Success' : 'Execution completed')}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {isActive && (
                        <button
                          type="button"
                          onClick={() => cancelScheduledTask(t.id)}
                          className="flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200 hover:bg-amber-500/20"
                        >
                          <StopCircle className="h-3.5 w-3.5" />
                          <span>Cancel</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => deleteScheduledTask(t.id)}
                        className="flex items-center justify-center p-1.5 rounded-lg text-slate-400 hover:text-red-300"
                        aria-label="Delete scheduled task record"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Create Reminder Form */}
      <form
        onSubmit={handleSubmit}
        className="nexus-panel rounded-2xl p-4 sm:p-5 space-y-3"
      >
        <div className="flex items-center gap-2">
          <CalendarClock className="h-4 w-4 text-sky-400" aria-hidden="true" />
          <h3 className="font-display text-sm font-semibold text-slate-100">
            Schedule New Reminder
          </h3>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <input
            type="text"
            required
            placeholder="Reminder title (e.g. Call Alex)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="h-11 rounded-xl border border-white/12 bg-[#141A22] px-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-teal-300/60 focus:outline-none sm:col-span-2"
          />
          <select
            value={repeat}
            onChange={(e) => setRepeat(e.target.value as RepeatRule)}
            aria-label="Repeat frequency"
            className="h-11 rounded-xl border border-white/12 bg-[#141A22] px-3 text-xs text-slate-100 focus:border-teal-300/60 focus:outline-none"
          >
            <option value="once">One-time</option>
            <option value="daily">Daily</option>
            <option value="weekdays">Weekdays (Mon–Fri)</option>
            <option value="weekly">Weekly</option>
          </select>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <input
            type="datetime-local"
            required
            value={dueLocal}
            onChange={(e) => setDueLocal(e.target.value)}
            aria-label="Due date and time"
            className="h-11 rounded-xl border border-white/12 bg-[#141A22] px-3 text-xs text-slate-100 focus:border-teal-300/60 focus:outline-none"
          />
          <input
            type="text"
            placeholder="Optional note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="h-11 rounded-xl border border-white/12 bg-[#141A22] px-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-teal-300/60 focus:outline-none sm:col-span-2"
          />
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            className="flex min-h-[44px] items-center gap-1.5 rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950 hover:bg-sky-400"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Add Reminder</span>
          </button>
        </div>
      </form>

      {/* Active Reminders */}
      <div className="nexus-panel rounded-2xl p-4 sm:p-5 space-y-3">
        <h3 className="font-display text-sm font-semibold text-slate-100">
          Upcoming & Active ({activeReminders.length})
        </h3>

        {activeReminders.length === 0 ? (
          <p className="py-5 text-center text-xs text-slate-400">
            No upcoming reminders. Add one above or say &quot;remind me in 10 minutes to stretch&quot; in chat.
          </p>
        ) : (
          <div className="space-y-2.5">
            {activeReminders.map((rem) => {
              const isOverdue = new Date(rem.dueAt).getTime() <= Date.now();
              return (
                <div
                  key={rem.id}
                  className="flex flex-col gap-3 rounded-xl border border-white/[0.08] bg-black/25 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-display text-sm font-semibold text-slate-100">
                        {rem.title}
                      </span>
                      <span
                        className={`text-[11px] font-mono-tabular ${
                          isOverdue ? 'text-amber-300 font-medium' : 'text-sky-300'
                        }`}
                      >
                        · {formatDueLabel(rem.dueAt)}
                      </span>
                      {rem.repeat !== 'once' && (
                        <span className="text-[11px] capitalize text-slate-400">
                          · {rem.repeat}
                        </span>
                      )}
                    </div>
                    {rem.note && (
                      <p className="mt-1 text-xs text-slate-400">{rem.note}</p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onSnoozeReminder(rem.id, 10)}
                      className="flex min-h-[38px] items-center gap-1 rounded-lg border border-slate-700 px-2.5 text-xs text-slate-300 hover:border-sky-400/50"
                    >
                      <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>+10m</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleComplete(rem.id)}
                      className="flex min-h-[38px] items-center gap-1 rounded-lg border border-sky-400/35 bg-sky-500/15 px-3 text-xs font-medium text-sky-200 hover:bg-sky-500/25"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Done</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteReminder(rem.id)}
                      aria-label={`Delete ${rem.title}`}
                      className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg text-slate-400 hover:text-red-300"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Completed History */}
      {completedReminders.length > 0 && (
        <div className="nexus-panel rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-sm font-semibold text-slate-100">
              Completed History ({completedReminders.length})
            </h3>
            <button
              type="button"
              onClick={onClearCompleted}
              className="text-xs text-slate-400 hover:text-red-300"
            >
              Clear History
            </button>
          </div>
          <div className="space-y-2">
            {completedReminders.map((rem) => (
              <div
                key={rem.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-black/25 px-3.5 py-2.5 text-xs text-slate-400"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-sky-400/70" aria-hidden="true" />
                  <span className="line-through truncate">{rem.title}</span>
                </div>
                <button
                  type="button"
                  onClick={() => onDeleteReminder(rem.id)}
                  className="text-slate-500 hover:text-red-300"
                  aria-label={`Remove ${rem.title}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex items-start gap-2.5 rounded-xl border border-white/[0.08] bg-black/25 p-3.5 text-xs leading-relaxed text-slate-400">
        <Info className="h-4 w-4 shrink-0 text-sky-400 mt-0.5" aria-hidden="true" />
        <span>
          Reminders fire live in-app banners, spoken voice cues, and browser Notifications while NEXUS is open. Guaranteed wake-up alarms when the app is completely closed on ColorOS 17 will use Android <code className="text-slate-300">AlarmManager</code> / <code className="text-slate-300">WorkManager</code> in the APK build.
        </span>
      </div>
    </section>
  );
};
