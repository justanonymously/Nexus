/**
 * NEXUS Phase 4.5 — Context-Aware Memory Retrieval Engine
 *
 * Ranks and selects ONLY relevant memories for the current user task using:
 *   - Keyword & exact phrase matching
 *   - Local semantic expansion (stemming + concept/synonym clusters; zero external API cost)
 *   - Recency weighting (exponential decay favoring recent & recently verified items)
 *   - Importance & confidence weighting
 *   - Project-based scoping & boosting
 *   - Conversation continuity boosting + active Working Memory inclusion
 *   - Lightweight Knowledge Graph 1-hop boost
 *
 * Privacy & safety guarantees:
 *   - Excludes expired, superseded, and irrelevant low-score items from prompts.
 *   - Explicitly annotates conflicting memories so AI never silently ignores contradictions.
 *   - Always marks output `authorizationLevel: 'informational-only'` (never grants tool rights).
 */

import type { MemoryEntry } from '../../core/types';
import { computeGraphBoostIds, loadKnowledgeGraphSnapshot } from './knowledgeGraph';
import { isEntryExpired, isEntryOutdated } from './memorySchema';
import type {
  MemoryRetrievalRequest,
  MemoryRetrievalResult,
  ScoredMemoryItem,
  WorkingMemoryItem,
} from './memoryTypes';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'have', 'you', 'your',
  'what', 'when', 'where', 'who', 'why', 'how', 'can', 'could', 'would', 'should', 'will',
  'about', 'into', 'just', 'like', 'very', 'also', 'please', 'tell', 'give', 'show', 'make',
  'does', 'did', 'been', 'being', 'there', 'their', 'they', 'them', 'our', 'his', 'her',
]);

// Lightweight local synonym / concept clusters for semantic recall offline
const SEMANTIC_CLUSTERS: string[][] = [
  ['reply', 'response', 'answer', 'tone', 'style', 'concise', 'brief', 'short', 'detailed', 'verbose', 'format'],
  ['dark', 'amoled', 'theme', 'light', 'bright', 'color', 'accent', 'appearance', 'ui'],
  ['model', 'provider', 'gemini', 'groq', 'router', 'routing', 'fallback', 'latency', 'llm'],
  ['memory', 'remember', 'vault', 'recall', 'note', 'fact', 'knowledge', 'graph'],
  ['plan', 'planner', 'task', 'step', 'workflow', 'schedule', 'deadline', 'priority', 'roadmap'],
  ['code', 'coding', 'debug', 'bug', 'error', 'fix', 'build', 'compile', 'typescript', 'react', 'kotlin', 'android'],
  ['voice', 'speak', 'tts', 'speech', 'audio', 'microphone', 'wake'],
  ['battery', 'power', 'charge', 'charging', 'storage', 'wifi', 'network', 'device', 'phone'],
  ['meeting', 'call', 'appointment', 'event', 'reminder', 'calendar', 'schedule'],
  ['project', 'app', 'nexus', 'assistant', 'architecture', 'backend', 'server', 'api'],
  ['privacy', 'secret', 'security', 'password', 'token', 'key', 'redact', 'permission'],
];

function stemWord(word: string): string {
  if (word.length <= 4) return word;
  return word.replace(/(?:ing|tion|ment|ness|able|ible|ies|ied|ers|est|ed|es|s)$/, (m) =>
    m === 'ies' || m === 'ied' ? 'y' : ''
  );
}

export function tokenizeSemantic(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  const out = new Set<string>();
  for (const w of words) {
    out.add(w);
    const stem = stemWord(w);
    if (stem.length >= 3) out.add(stem);
  }
  return out;
}

function expandSemanticClusterIds(tokens: Set<string>): Set<number> {
  const clusters = new Set<number>();
  for (let i = 0; i < SEMANTIC_CLUSTERS.length; i++) {
    const cluster = SEMANTIC_CLUSTERS[i];
    if (cluster.some((term) => tokens.has(term) || tokens.has(stemWord(term)))) {
      clusters.add(i);
    }
  }
  return clusters;
}

function computeRecencyScore(entry: MemoryEntry, nowMs: number): number {
  const iso = entry.lastVerifiedAt ?? entry.updatedAt ?? entry.createdAt;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return 0.3;
  const ageDays = Math.max(0, (nowMs - ms) / (24 * 60 * 60 * 1000));
  // Half-life ~ 21 days for smooth recency preference
  return Number((1.8 * Math.exp(-ageDays / 30)).toFixed(3));
}

export function retrieveRelevantMemories(
  entries: MemoryEntry[],
  request: MemoryRetrievalRequest,
  workingMemory: WorkingMemoryItem[] = []
): MemoryRetrievalResult {
  const nowMs = request.nowMs ?? Date.now();
  const q = request.query.trim();
  const qLower = q.toLowerCase();
  const limit = Math.min(16, Math.max(1, request.limit ?? 8));
  const minScore = request.minScore ?? 2.4;
  const qTokens = tokenizeSemantic(q);
  const qClusters = expandSemanticClusterIds(qTokens);
  const includeLayers = request.includeLayers ? new Set(request.includeLayers) : null;
  const preferredLayers = request.preferredLayers ? new Set(request.preferredLayers) : null;

  // Lightweight graph boost when caller didn't supply a precomputed map
  const graphBoosts =
    request.graphBoostIds ??
    (q.length >= 3 ? computeGraphBoostIds(loadKnowledgeGraphSnapshot(), q) : new Map<string, number>());

  const activeWorking =
    request.includeWorkingMemory === false
      ? []
      : workingMemory.filter((w) => {
          const exp = Date.parse(w.expiresAt);
          if (!Number.isNaN(exp) && exp <= nowMs) return false;
          if (request.conversationId && w.conversationId && w.conversationId !== request.conversationId) {
            return false;
          }
          return true;
        });

  // Skip prompt injection on pure empty/greeting-only turns (keep pinned/continuity minimal)
  const isGreetingOnly =
    q.length > 0 &&
    /^(?:hi|hello|hey|yo|sup|good\s+(?:morning|afternoon|evening)|thanks|thank\s+you|ok|okay|bye)[.!?\s]*$/i.test(
      q
    );

  const scored: ScoredMemoryItem[] = [];
  let projectMatched = false;

  for (const entry of entries) {
    if (isEntryExpired(entry, nowMs)) continue;
    if (entry.supersededById && !request.includeSuperseded) continue;
    if (includeLayers && entry.memoryLayer && !includeLayers.has(entry.memoryLayer)) continue;
    if (!request.includeOutdated && (entry.outdated || isEntryOutdated(entry, undefined, nowMs))) continue;

    const hay = `${entry.title} ${entry.content} ${entry.category} ${entry.projectId ?? ''} ${(entry.tags ?? []).join(' ')}`.toLowerCase();
    const eTokens = tokenizeSemantic(hay);
    const eClusters = expandSemanticClusterIds(eTokens);
    const matchReasons: string[] = [];

    let keyword = 0;
    if (qLower.length >= 3 && hay.includes(qLower)) {
      keyword += 5.5;
      matchReasons.push('exact phrase');
    }
    let overlapCount = 0;
    for (const tok of qTokens) {
      if (tok.length >= 3 && eTokens.has(tok)) overlapCount++;
    }
    if (overlapCount > 0) {
      keyword += Math.min(6, overlapCount * 2.1);
      matchReasons.push(`${overlapCount} keyword(s)`);
    }

    let semantic = 0;
    if (qClusters.size > 0) {
      let clusterMatches = 0;
      for (const cId of qClusters) {
        if (eClusters.has(cId)) clusterMatches++;
      }
      if (clusterMatches > 0) {
        semantic = Math.min(3.0, clusterMatches * 1.35);
        matchReasons.push('semantic cluster');
      }
    }

    let project = 0;
    if (request.projectId && entry.projectId && entry.projectId.toLowerCase() === request.projectId.toLowerCase()) {
      project = 2.8;
      projectMatched = true;
      matchReasons.push('project match');
    } else if (request.projectId && hay.includes(request.projectId.toLowerCase())) {
      project = 1.6;
      projectMatched = true;
      matchReasons.push('project mention');
    }

    let continuity = 0;
    if (request.conversationId && entry.conversationId === request.conversationId) {
      continuity = 2.0;
      matchReasons.push('active conversation');
    } else if (preferredLayers && entry.memoryLayer && preferredLayers.has(entry.memoryLayer)) {
      continuity = 0.8;
    }

    const graph = graphBoosts.get(entry.id) ?? 0;
    if (graph >= 0.5) {
      matchReasons.push('knowledge graph link');
    }

    // Never inject unrelated non-pinned memories just because they have high importance
    const lexicalOrContextSignal = keyword + semantic + project + continuity + graph;
    if (isGreetingOnly && !entry.pinned) continue;
    if (q.length > 0 && lexicalOrContextSignal < 1.2 && !entry.pinned) continue;
    if (q.length > 0 && entry.pinned && lexicalOrContextSignal === 0 && entry.memoryLayer !== 'preference') {
      continue;
    }

    const recency = computeRecencyScore(entry, nowMs);
    const importance = ((entry.importance ?? 5) / 10) * 1.6;
    const confidence = (entry.confidence ?? 0.8) * 0.9;
    const pinned = entry.pinned ? 1.5 : 0;

    // Slight discount for unverified assumptions / AI conclusions so confirmed facts rank first
    const statusFactor =
      entry.factStatus === 'confirmed-fact'
        ? 1.0
        : entry.factStatus === 'user-stated'
          ? 0.97
          : entry.factStatus === 'temporary'
            ? 0.9
            : 0.82;

    const total = (keyword + semantic + recency + importance + confidence + project + continuity + graph + pinned) * statusFactor;

    if (q.length > 0 && total < minScore) continue;

    scored.push({
      entry,
      score: Number(total.toFixed(2)),
      breakdown: {
        keyword: Number(keyword.toFixed(2)),
        semantic: Number(semantic.toFixed(2)),
        recency: Number(recency.toFixed(2)),
        importance: Number(importance.toFixed(2)),
        confidence: Number(confidence.toFixed(2)),
        project: Number(project.toFixed(2)),
        continuity: Number(continuity.toFixed(2)),
        graph: Number(graph.toFixed(2)),
        pinned: Number(pinned.toFixed(2)),
      },
      matchReasons,
      hasConflict: Boolean(entry.conflictsWithIds && entry.conflictsWithIds.length > 0),
    });
  }

  scored.sort((a, b) => b.score - a.score);
  // Suppress redundant near-duplicate memories in the returned set (never suppress conflicting entries!)
  const deduped: ScoredMemoryItem[] = [];
  const seenSignatures: Array<{ tokens: Set<string>; id: string }> = [];
  for (const item of scored) {
    if (deduped.length >= limit) break;
    const isConflictingWithKept = item.entry.conflictsWithIds?.some((cid) =>
      seenSignatures.some((s) => s.id === cid)
    );
    const eTokens = tokenizeSemantic(`${item.entry.title} ${item.entry.content}`);
    let isNearDup = false;
    if (!isConflictingWithKept && eTokens.size > 0) {
      for (const prev of seenSignatures) {
        let overlap = 0;
        for (const t of eTokens) if (prev.tokens.has(t)) overlap += 1;
        const union = eTokens.size + prev.tokens.size - overlap;
        if (union > 0 && overlap / union >= 0.88) {
          isNearDup = true;
          break;
        }
      }
    }
    if (isNearDup) continue;
    deduped.push(item);
    seenSignatures.push({ tokens: eTokens, id: item.entry.id });
  }
  const selected = deduped;

  const promptLines: string[] = [];
  for (const w of activeWorking.slice(0, 3)) {
    promptLines.push(`[working|temporary] ${w.key}: ${w.value.slice(0, 180)}`);
  }
  for (const item of selected) {
    const e = item.entry;
    const layer = e.memoryLayer ?? 'long-term';
    const status = e.factStatus ?? 'user-stated';
    const conflictNote = item.hasConflict ? '|CONFLICT' : '';
    promptLines.push(
      `[${layer}|${e.category}|${status}|imp:${e.importance ?? 5}${conflictNote}] ${e.title}: ${e.content}`
    );
  }

  const totalChars = promptLines.reduce((sum, l) => sum + l.length, 0);
  const hasConflicts = selected.some((s) => s.hasConflict);

  return {
    query: q,
    items: selected,
    workingItems: activeWorking.slice(0, 3),
    promptLines,
    contextSignal: {
      matchCount: promptLines.length,
      estimatedTokens: Math.ceil(totalChars / 4),
      projectMatched,
      hasConflicts,
    },
    authorizationLevel: 'informational-only',
  };
}
