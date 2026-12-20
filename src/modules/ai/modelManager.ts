import type { GeminiModelId, NexusModelId } from '../../core/types.ts';

export interface ModelMetricRecord {
  model: NexusModelId;
  requests: number;
  errors: number;
  totalLatencyMs: number;
  lastLatencyMs: number;
  lastUsedAt?: string;
}

export interface ModelRoutingRule {
  taskType: 'chat' | 'planning' | 'vision' | 'memory-extract' | 'evolution';
  label: string;
  model: GeminiModelId;
  fallback: GeminiModelId;
  supportsVision: boolean;
  supportsJson: boolean;
}

const METRICS_KEY = 'nexus_model_metrics_v1';
const ROUTING_KEY = 'nexus_model_routing_v1';

export const DEFAULT_ROUTING_RULES: ModelRoutingRule[] = [
  { taskType: 'chat', label: 'Daily Chat & Voice Replies', model: 'gemini-3.5-flash-lite', fallback: 'gemini-4-hydrogen', supportsVision: true, supportsJson: true },
  { taskType: 'planning', label: 'Multi-Agent Goal Planning', model: 'gemini-4-hydrogen', fallback: 'gemini-3.5-flash-lite', supportsVision: false, supportsJson: true },
  { taskType: 'vision', label: 'Screenshots, OCR & Camera', model: 'gemini-3.5-flash-lite', fallback: 'gemini-4-hydrogen', supportsVision: true, supportsJson: true },
  { taskType: 'memory-extract', label: 'Auto Memory Extraction', model: 'gemini-3.5-flash-lite', fallback: 'gemini-4-hydrogen', supportsVision: false, supportsJson: true },
  { taskType: 'evolution', label: 'Self-Evolution Code Planning', model: 'gemini-4-hydrogen', fallback: 'gemini-3.5-flash-lite', supportsVision: false, supportsJson: true },
];

export function loadModelMetrics(): Record<NexusModelId, ModelMetricRecord> {
  const defaults: Record<NexusModelId, ModelMetricRecord> = {
    'gemini-3.5-flash-lite': { model: 'gemini-3.5-flash-lite', requests: 0, errors: 0, totalLatencyMs: 0, lastLatencyMs: 0 },
    'gemini-4-hydrogen': { model: 'gemini-4-hydrogen', requests: 0, errors: 0, totalLatencyMs: 0, lastLatencyMs: 0 },
    'gemma-4-e2b-it': { model: 'gemma-4-e2b-it', requests: 0, errors: 0, totalLatencyMs: 0, lastLatencyMs: 0 },
  };
  try {
    const raw = window.localStorage.getItem(METRICS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<Record<NexusModelId, ModelMetricRecord>>;
    return {
      'gemini-3.5-flash-lite': { ...defaults['gemini-3.5-flash-lite'], ...parsed['gemini-3.5-flash-lite'] },
      'gemini-4-hydrogen': { ...defaults['gemini-4-hydrogen'], ...parsed['gemini-4-hydrogen'] },
      'gemma-4-e2b-it': { ...defaults['gemma-4-e2b-it'], ...parsed['gemma-4-e2b-it'] },
    };
  } catch {
    return defaults;
  }
}

export function recordModelCall(model: NexusModelId, latencyMs: number, failed: boolean): void {
  try {
    const all = loadModelMetrics();
    const cur = all[model];
    all[model] = {
      ...cur,
      requests: cur.requests + 1,
      errors: cur.errors + (failed ? 1 : 0),
      totalLatencyMs: cur.totalLatencyMs + Math.max(0, Math.round(latencyMs)),
      lastLatencyMs: Math.max(0, Math.round(latencyMs)),
      lastUsedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(METRICS_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage errors
  }
}

export function loadRoutingRules(): ModelRoutingRule[] {
  try {
    const raw = window.localStorage.getItem(ROUTING_KEY);
    if (!raw) return DEFAULT_ROUTING_RULES;
    const overrides = JSON.parse(raw) as Record<string, GeminiModelId>;
    return DEFAULT_ROUTING_RULES.map((rule) => {
      const m = overrides[rule.taskType];
      if (m === 'gemini-3.5-flash-lite' || m === 'gemini-4-hydrogen') {
        return { ...rule, model: m, fallback: m === 'gemini-3.5-flash-lite' ? 'gemini-4-hydrogen' : 'gemini-3.5-flash-lite' };
      }
      return rule;
    });
  } catch {
    return DEFAULT_ROUTING_RULES;
  }
}

export function saveRoutingRule(taskType: ModelRoutingRule['taskType'], model: GeminiModelId): ModelRoutingRule[] {
  const next = loadRoutingRules().map((r) =>
    r.taskType === taskType
      ? { ...r, model, fallback: (model === 'gemini-3.5-flash-lite' ? 'gemini-4-hydrogen' : 'gemini-3.5-flash-lite') as GeminiModelId }
      : r
  );
  try {
    const map: Record<string, GeminiModelId> = {};
    for (const r of next) map[r.taskType] = r.model;
    window.localStorage.setItem(ROUTING_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
  return next;
}

export function resolveModelForTask(
  taskType: ModelRoutingRule['taskType'],
  override?: GeminiModelId
): { model: GeminiModelId; fallback: GeminiModelId; rule: ModelRoutingRule } {
  const rules = loadRoutingRules();
  const rule = rules.find((r) => r.taskType === taskType) ?? DEFAULT_ROUTING_RULES[0];
  const primary: GeminiModelId =
    override === 'gemini-3.5-flash-lite' || override === 'gemini-4-hydrogen'
      ? override
      : rule.model;
  return {
    model: primary,
    fallback: primary === 'gemini-3.5-flash-lite' ? 'gemini-4-hydrogen' : 'gemini-3.5-flash-lite',
    rule,
  };
}

export function isWithinQuietHours(
  now: Date,
  startHHMM: string,
  endHHMM: string
): boolean {
  const parseMinutes = (str: string): number | null => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(str.trim());
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 60 + min;
  };
  const start = parseMinutes(startHHMM);
  const end = parseMinutes(endHHMM);
  if (start === null || end === null || start === end) return false;
  const cur = now.getHours() * 60 + now.getMinutes();
  // Handle overnight ranges such as 23:00 -> 07:00
  if (start > end) {
    return cur >= start || cur < end;
  }
  return cur >= start && cur < end;
}

