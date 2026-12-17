import type { RepeatRule, ScheduleReminder } from '../../core/types';

const SCHEDULES_STORAGE_KEY = 'nexus_schedules_v1';

export function loadReminders(): ScheduleReminder[] {
  try {
    const raw = window.localStorage.getItem(SCHEDULES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ScheduleReminder[];
    return Array.isArray(parsed) ? sortReminders(parsed) : [];
  } catch {
    return [];
  }
}

export function saveReminders(items: ScheduleReminder[]): void {
  try {
    window.localStorage.setItem(SCHEDULES_STORAGE_KEY, JSON.stringify(sortReminders(items)));
  } catch {
    // Ignore storage errors
  }
}

export function sortReminders(items: ScheduleReminder[]): ScheduleReminder[] {
  return [...items].sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1;
    return a.dueAt.localeCompare(b.dueAt);
  });
}

export function createReminder(params: {
  title: string;
  note?: string;
  dueAt: string;
  repeat: RepeatRule;
}): ScheduleReminder {
  return {
    id: `rem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: params.title.trim(),
    note: params.note?.trim() ?? '',
    dueAt: params.dueAt,
    repeat: params.repeat,
    completed: false,
    createdAt: new Date().toISOString(),
  };
}

export function computeNextOccurrence(dueIso: string, repeat: RepeatRule): string | null {
  if (repeat === 'once') return null;
  const date = new Date(dueIso);
  if (Number.isNaN(date.getTime())) return null;

  if (repeat === 'daily') {
    date.setDate(date.getDate() + 1);
  } else if (repeat === 'weekly') {
    date.setDate(date.getDate() + 7);
  } else if (repeat === 'weekdays') {
    do {
      date.setDate(date.getDate() + 1);
    } while (date.getDay() === 0 || date.getDay() === 6);
  }
  return date.toISOString();
}

export function findDueReminders(
  reminders: ScheduleReminder[],
  now = new Date()
): ScheduleReminder[] {
  const nowMs = now.getTime();
  return reminders.filter((r) => {
    if (r.completed) return false;
    const dueMs = new Date(r.dueAt).getTime();
    if (Number.isNaN(dueMs)) return false;
    return dueMs <= nowMs && r.notifiedForDueAt !== r.dueAt;
  });
}

export function formatDueLabel(dueIso: string): string {
  const date = new Date(dueIso);
  if (Number.isNaN(date.getTime())) return 'Invalid time';
  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function matchQuickReminderCommand(rawText: string): {
  title: string;
  dueAt: string;
  repeat: RepeatRule;
} | null {
  const text = rawText.trim();

  // "remind me in 15 minutes to drink water"
  const inMatch = /^remind\s+me\s+in\s+(\d+)\s*(minute|minutes|min|mins|hour|hours|hr|hrs)\s+(?:to\s+)?(.+)$/i.exec(
    text
  );
  if (inMatch) {
    const amount = Number(inMatch[1]);
    const unit = inMatch[2].toLowerCase();
    const title = inMatch[3].trim();
    if (amount > 0 && title) {
      const target = new Date(
        Date.now() + amount * (unit.startsWith('h') ? 3600_000 : 60_000)
      );
      return { title, dueAt: target.toISOString(), repeat: 'once' };
    }
  }

  // "remind me at 18:30 to call mom"
  const atMatch = /^remind\s+me\s+at\s+(\d{1,2}):(\d{2})\s+(?:to\s+)?(.+)$/i.exec(text);
  if (atMatch) {
    const hh = Number(atMatch[1]);
    const mm = Number(atMatch[2]);
    const title = atMatch[3].trim();
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59 && title) {
      const target = new Date();
      target.setHours(hh, mm, 0, 0);
      if (target.getTime() <= Date.now()) {
        target.setDate(target.getDate() + 1);
      }
      return { title, dueAt: target.toISOString(), repeat: 'once' };
    }
  }

  return null;
}
