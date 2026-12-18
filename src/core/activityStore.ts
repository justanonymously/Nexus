export interface DailyActivityBucket {
  date: string; // YYYY-MM-DD
  label: string; // e.g. Mon, Tue
  interactions: number;
  succeeded: number;
  failed: number;
}

export interface ActivityStatsSnapshot {
  totalInteractions: number;
  dailyTasksCompleted: number;
  successfulTasks: number;
  failedTasks: number;
  days: DailyActivityBucket[];
}

const STORAGE_KEY = 'nexus_activity_stats_v1';

interface StoredActivityData {
  byDate: Record<string, { interactions: number; succeeded: number; failed: number }>;
}

function getDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function loadRaw(): StoredActivityData {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { byDate: {} };
    const parsed = JSON.parse(raw) as StoredActivityData;
    if (parsed && typeof parsed.byDate === 'object' && parsed.byDate !== null) {
      return parsed;
    }
    return { byDate: {} };
  } catch {
    return { byDate: {} };
  }
}

function saveRaw(data: StoredActivityData): void {
  try {
    // Prune older than 30 days to keep storage lean
    const keys = Object.keys(data.byDate).sort();
    while (keys.length > 30) {
      const oldest = keys.shift();
      if (oldest) delete data.byDate[oldest];
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    window.dispatchEvent(new CustomEvent('nexus-activity-updated'));
  } catch {
    // Ignore storage write errors
  }
}

export function recordActivityEvent(outcome: 'interaction' | 'success' | 'failure'): void {
  const data = loadRaw();
  const key = getDateKey();
  const bucket = data.byDate[key] ?? { interactions: 0, succeeded: 0, failed: 0 };

  if (outcome === 'interaction') {
    bucket.interactions += 1;
  } else if (outcome === 'success') {
    bucket.interactions += 1;
    bucket.succeeded += 1;
  } else if (outcome === 'failure') {
    bucket.interactions += 1;
    bucket.failed += 1;
  }

  data.byDate[key] = bucket;
  saveRaw(data);
}

export function getActivityStatsSnapshot(numDays = 7): ActivityStatsSnapshot {
  const data = loadRaw();
  const todayKey = getDateKey();
  let totalInteractions = 0;
  let successfulTasks = 0;
  let failedTasks = 0;

  for (const bucket of Object.values(data.byDate)) {
    totalInteractions += bucket.interactions || 0;
    successfulTasks += bucket.succeeded || 0;
    failedTasks += bucket.failed || 0;
  }

  const today = data.byDate[todayKey] ?? { interactions: 0, succeeded: 0, failed: 0 };
  const days: DailyActivityBucket[] = [];

  for (let i = numDays - 1; i >= 0; i--) {
    const dt = new Date();
    dt.setDate(dt.getDate() - i);
    const key = getDateKey(dt);
    const label = dt.toLocaleDateString([], { weekday: 'short' });
    const b = data.byDate[key] ?? { interactions: 0, succeeded: 0, failed: 0 };
    days.push({
      date: key,
      label,
      interactions: b.interactions,
      succeeded: b.succeeded,
      failed: b.failed,
    });
  }

  return {
    totalInteractions,
    dailyTasksCompleted: today.succeeded,
    successfulTasks,
    failedTasks,
    days,
  };
}

export function resetActivityStats(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    window.dispatchEvent(new CustomEvent('nexus-activity-updated'));
  } catch {
    // Ignore storage removal errors
  }
}

export function subscribeActivityStats(onUpdate: (snap: ActivityStatsSnapshot) => void): () => void {
  const handler = () => onUpdate(getActivityStatsSnapshot());
  window.addEventListener('nexus-activity-updated', handler);
  return () => window.removeEventListener('nexus-activity-updated', handler);
}
