/**
 * NEXUS Phase 4.5 — Lightweight Local Knowledge Graph
 *
 * Implements the existing `KnowledgeGraphProvider` contract from `nexus21Contracts.ts`
 * with zero external dependencies. Maps people, projects, concepts, tasks/goals,
 * events, decisions/preferences, documents/notes, apps, and devices into typed nodes
 * and edges (`prefers`, `works-on`, `uses`, `depends-on`, `related-to`, `contradicts`,
 * `supersedes`, `triggers`).
 */

import type { MemoryEntry } from '../../core/types';
import type {
  KnowledgeEdge,
  KnowledgeGraphProvider,
  KnowledgeNode,
  KnowledgeNodeType,
  KnowledgeQuery,
  KnowledgeRelationType,
  KnowledgeSubgraph,
  NexusModuleDescriptor,
} from '../platform/nexus21Contracts';
import { fnv1aHex } from './memoryPrivacy';

const GRAPH_STORAGE_KEY = 'nexus_knowledge_graph_v1';

export interface KnowledgeGraphSnapshot {
  schemaVersion: 1;
  updatedAt: string;
  nodes: KnowledgeNode[];
  edges: KnowledgeEdge[];
}

export interface ExtendedKnowledgeNode extends KnowledgeNode {
  subtype?: 'task' | 'decision' | 'document' | 'workflow' | 'memory';
}

const KNOWN_APPS_RE = /\b(whatsapp|youtube|chrome|spotify|gmail|calendar|maps|camera|settings|telegram|discord|slack|notion|github|roblox|termux|android)\b/gi;
const PERSON_RE = /\b(?:with|for|call|message|email|meet|ask|boss|friend|manager|partner|colleague|client)\s+([A-Z][a-z]{2,18})\b/g;
const DOCUMENT_RE = /\b([A-Za-z0-9_-]{2,32}\.(?:pdf|docx?|md|txt|json|csv|xlsx?|pptx?|ts|tsx|kt|py))\b/gi;
const PROJECT_PHRASE_RE = /\b(?:project|app|system|repo|workspace)\s+(?:called\s+|named\s+)?([A-Z][A-Za-z0-9._-]{1,28})\b/g;
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'have', 'you', 'your',
  'will', 'want', 'need', 'use', 'using', 'into', 'when', 'what', 'where', 'always', 'never',
  'prefer', 'like', 'about', 'after', 'before', 'make', 'more', 'very', 'just', 'also',
]);

let memoryGraphCache: KnowledgeGraphSnapshot | null = null;

function hasLocalStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function makeNodeId(type: KnowledgeNodeType, label: string): string {
  const norm = label.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').slice(0, 32);
  return `kn-${type}-${norm || fnv1aHex(label)}`;
}

function makeEdgeId(fromId: string, toId: string, relation: KnowledgeRelationType): string {
  return `ke-${fnv1aHex(`${fromId}|${relation}|${toId}`)}`;
}

function mapCategoryToNodeType(entry: MemoryEntry): {
  type: KnowledgeNodeType;
  subtype?: ExtendedKnowledgeNode['subtype'];
} {
  switch (entry.category) {
    case 'project':
      return { type: 'project' };
    case 'goal':
      return { type: 'goal', subtype: 'task' };
    case 'preference':
    case 'behavioral':
    case 'correction':
      return { type: 'preference', subtype: 'decision' };
    case 'event':
    case 'vision':
      return { type: 'event' };
    case 'device-context':
      return { type: 'device' };
    case 'app-context':
    case 'shortcut':
    case 'roblox':
      return { type: 'app' };
    case 'workflow':
    case 'procedural':
    case 'skill':
    case 'macro':
      return { type: 'concept', subtype: 'workflow' };
    case 'note':
      return { type: 'fact', subtype: 'document' };
    default:
      return { type: 'fact', subtype: 'memory' };
  }
}

function extractEntityTokens(text: string): {
  people: string[];
  apps: string[];
  documents: string[];
  projects: string[];
  concepts: string[];
} {
  const people = new Set<string>();
  const apps = new Set<string>();
  const documents = new Set<string>();
  const projects = new Set<string>();
  const concepts = new Set<string>();

  let m: RegExpExecArray | null;

  PERSON_RE.lastIndex = 0;
  while ((m = PERSON_RE.exec(text)) !== null) {
    const candidate = m[1].trim();
    if (!/^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December|Nexus|Android|Google|Groq|Gemini|Today|Tomorrow)$/i.test(candidate)) {
      people.add(candidate);
    }
  }

  KNOWN_APPS_RE.lastIndex = 0;
  while ((m = KNOWN_APPS_RE.exec(text)) !== null) {
    apps.add(m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase());
  }

  DOCUMENT_RE.lastIndex = 0;
  while ((m = DOCUMENT_RE.exec(text)) !== null) {
    documents.add(m[1]);
  }

  PROJECT_PHRASE_RE.lastIndex = 0;
  while ((m = PROJECT_PHRASE_RE.exec(text)) !== null) {
    projects.add(m[1]);
  }

  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOP_WORDS.has(w) && !/^\d+$/.test(w));

  for (const w of words.slice(0, 10)) {
    concepts.add(w);
  }

  return {
    people: Array.from(people),
    apps: Array.from(apps),
    documents: Array.from(documents),
    projects: Array.from(projects),
    concepts: Array.from(concepts).slice(0, 6),
  };
}

export function buildKnowledgeGraphFromMemories(entries: MemoryEntry[]): KnowledgeGraphSnapshot {
  const nodes = new Map<string, ExtendedKnowledgeNode>();
  const edges = new Map<string, KnowledgeEdge>();
  const now = new Date().toISOString();

  const upsertNode = (
    type: KnowledgeNodeType,
    label: string,
    memoryId: string,
    confidence: number,
    opts?: { category?: MemoryEntry['category']; subtype?: ExtendedKnowledgeNode['subtype']; updatedAt?: string }
  ): ExtendedKnowledgeNode => {
    const id = makeNodeId(type, label);
    const existing = nodes.get(id);
    if (existing) {
      if (!existing.sourceMemoryIds.includes(memoryId)) {
        existing.sourceMemoryIds.push(memoryId);
      }
      existing.confidence = Math.max(existing.confidence, confidence);
      if (opts?.updatedAt && opts.updatedAt > existing.updatedAt) {
        existing.updatedAt = opts.updatedAt;
      }
      return existing;
    }
    const created: ExtendedKnowledgeNode = {
      id,
      type,
      label: label.slice(0, 80),
      sourceMemoryIds: [memoryId],
      category: opts?.category,
      confidence: Number(Math.min(1, Math.max(0.1, confidence)).toFixed(2)),
      updatedAt: opts?.updatedAt ?? now,
      subtype: opts?.subtype,
    };
    nodes.set(id, created);
    return created;
  };

  const upsertEdge = (
    fromNodeId: string,
    toNodeId: string,
    relation: KnowledgeRelationType,
    weight: number,
    evidence?: string,
    updatedAt?: string
  ) => {
    if (fromNodeId === toNodeId) return;
    const id = makeEdgeId(fromNodeId, toNodeId, relation);
    const existing = edges.get(id);
    if (existing) {
      existing.weight = Math.min(1, Math.max(existing.weight, weight));
      return;
    }
    edges.set(id, {
      id,
      fromNodeId,
      toNodeId,
      relation,
      weight: Number(Math.min(1, Math.max(0.1, weight)).toFixed(2)),
      evidence: evidence?.slice(0, 120),
      updatedAt: updatedAt ?? now,
    });
  };

  const memoryPrimaryNodeId = new Map<string, string>();
  const conceptToMemoryNodes = new Map<string, string[]>();

  for (const entry of entries) {
    const conf = entry.confidence ?? 0.82;
    const { type, subtype } = mapCategoryToNodeType(entry);
    const primary = upsertNode(type, entry.title || entry.content.slice(0, 48), entry.id, conf, {
      category: entry.category,
      subtype,
      updatedAt: entry.updatedAt,
    });
    memoryPrimaryNodeId.set(entry.id, primary.id);

    // Explicit project node link
    if (entry.projectId) {
      const projNode = upsertNode('project', entry.projectId, entry.id, conf, {
        updatedAt: entry.updatedAt,
      });
      upsertEdge(primary.id, projNode.id, 'works-on', 0.9, `Scoped to project ${entry.projectId}`, entry.updatedAt);
    }

    const entities = extractEntityTokens(`${entry.title} ${entry.content}`);
    for (const person of entities.people) {
      const pNode = upsertNode('person', person, entry.id, conf * 0.9, { updatedAt: entry.updatedAt });
      upsertEdge(primary.id, pNode.id, 'related-to', 0.72, 'Mentioned person', entry.updatedAt);
    }
    for (const app of entities.apps) {
      const aNode = upsertNode('app', app, entry.id, conf * 0.95, { updatedAt: entry.updatedAt });
      upsertEdge(
        primary.id,
        aNode.id,
        entry.category === 'preference' ? 'prefers' : 'uses',
        0.8,
        `App reference: ${app}`,
        entry.updatedAt
      );
    }
    for (const doc of entities.documents) {
      const dNode = upsertNode('fact', doc, entry.id, conf * 0.9, {
        subtype: 'document',
        updatedAt: entry.updatedAt,
      });
      upsertEdge(primary.id, dNode.id, 'uses', 0.75, `Document: ${doc}`, entry.updatedAt);
    }
    for (const proj of entities.projects) {
      const pNode = upsertNode('project', proj, entry.id, conf * 0.88, { updatedAt: entry.updatedAt });
      upsertEdge(primary.id, pNode.id, 'works-on', 0.82, `Project reference: ${proj}`, entry.updatedAt);
    }

    for (const tag of entry.tags ?? []) {
      if (tag.length >= 3 && tag !== 'auto' && tag !== 'auto-learned') {
        const list = conceptToMemoryNodes.get(tag.toLowerCase()) ?? [];
        if (!list.includes(primary.id)) list.push(primary.id);
        conceptToMemoryNodes.set(tag.toLowerCase(), list);
      }
    }
    for (const concept of entities.concepts) {
      const list = conceptToMemoryNodes.get(concept) ?? [];
      if (!list.includes(primary.id)) list.push(primary.id);
      conceptToMemoryNodes.set(concept, list);
    }
  }

  // Link explicit memory relationships, conflicts, and superseding updates
  for (const entry of entries) {
    const fromId = memoryPrimaryNodeId.get(entry.id);
    if (!fromId) continue;

    for (const conflictId of entry.conflictsWithIds ?? []) {
      const toId = memoryPrimaryNodeId.get(conflictId);
      if (toId) {
        upsertEdge(fromId, toId, 'contradicts', 0.95, 'Detected contradiction', entry.updatedAt);
      }
    }
    if (entry.supersededById) {
      const toId = memoryPrimaryNodeId.get(entry.supersededById);
      if (toId) {
        upsertEdge(toId, fromId, 'supersedes', 0.95, 'Newer update supersedes entry', entry.updatedAt);
      }
    }
    for (const relId of entry.relatedIds ?? []) {
      const toId = memoryPrimaryNodeId.get(relId);
      if (toId) {
        upsertEdge(fromId, toId, 'related-to', 0.7, 'Linked memory', entry.updatedAt);
      }
    }
    for (const rel of entry.relationships ?? []) {
      const toId = memoryPrimaryNodeId.get(rel.targetId);
      if (!toId) continue;
      const mapped: KnowledgeRelationType =
        rel.relation === 'depends-on'
          ? 'depends-on'
          : rel.relation === 'contradicts'
            ? 'contradicts'
            : rel.relation === 'supersedes'
              ? 'supersedes'
              : 'related-to';
      upsertEdge(fromId, toId, mapped, rel.weight, `Explicit ${rel.relation}`, rel.updatedAt);
    }
  }

  // Connect shared concepts that appear across 2+ memories (keep graph compact)
  for (const [concept, nodeIds] of conceptToMemoryNodes.entries()) {
    if (nodeIds.length >= 2 && nodeIds.length <= 8) {
      const cNode = upsertNode('concept', concept, nodeIds[0], 0.7, { updatedAt: now });
      for (const nId of nodeIds) {
        const targetNode = nodes.get(nId);
        if (targetNode) {
          for (const mid of targetNode.sourceMemoryIds) {
            if (!cNode.sourceMemoryIds.includes(mid)) cNode.sourceMemoryIds.push(mid);
          }
        }
        upsertEdge(nId, cNode.id, 'related-to', 0.6, `Shared concept: ${concept}`, now);
      }
    }
  }

  const snapshot: KnowledgeGraphSnapshot = {
    schemaVersion: 1,
    updatedAt: now,
    nodes: Array.from(nodes.values()),
    edges: Array.from(edges.values()),
  };
  saveKnowledgeGraphSnapshot(snapshot);
  return snapshot;
}

export function loadKnowledgeGraphSnapshot(): KnowledgeGraphSnapshot {
  if (memoryGraphCache) return memoryGraphCache;
  if (hasLocalStorage()) {
    try {
      const raw = window.localStorage.getItem(GRAPH_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as KnowledgeGraphSnapshot;
        if (parsed && Array.isArray(parsed.nodes) && Array.isArray(parsed.edges)) {
          memoryGraphCache = parsed;
          return parsed;
        }
      }
    } catch {
      // Fall through to empty snapshot
    }
  }
  return { schemaVersion: 1, updatedAt: new Date().toISOString(), nodes: [], edges: [] };
}

export function saveKnowledgeGraphSnapshot(snapshot: KnowledgeGraphSnapshot): void {
  memoryGraphCache = snapshot;
  if (!hasLocalStorage()) return;
  try {
    window.localStorage.setItem(GRAPH_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore quota errors (graph is rebuildable from Memory Vault)
  }
}

export function clearKnowledgeGraphCache(): void {
  memoryGraphCache = null;
  if (!hasLocalStorage()) return;
  try {
    window.localStorage.removeItem(GRAPH_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function queryKnowledgeSubgraph(
  snapshot: KnowledgeGraphSnapshot,
  query: KnowledgeQuery
): KnowledgeSubgraph {
  const limit = Math.min(80, Math.max(1, query.limit ?? 24));
  const seed = (query.seedText ?? '').trim().toLowerCase();
  const typeSet = query.nodeTypes && query.nodeTypes.length > 0 ? new Set(query.nodeTypes) : null;
  const relSet = query.relations && query.relations.length > 0 ? new Set(query.relations) : null;
  const maxDepth = Math.min(3, Math.max(0, query.maxDepth ?? 1));

  let matchedIds = new Set<string>();
  for (const node of snapshot.nodes) {
    if (typeSet && !typeSet.has(node.type)) continue;
    if (!seed || node.label.toLowerCase().includes(seed) || (node.category ?? '').toLowerCase().includes(seed)) {
      matchedIds.add(node.id);
    }
  }

  // BFS expansion up to maxDepth hops
  let frontier = new Set<string>(matchedIds);
  for (let d = 0; d < maxDepth && frontier.size > 0; d++) {
    const nextFrontier = new Set<string>();
    for (const edge of snapshot.edges) {
      if (relSet && !relSet.has(edge.relation)) continue;
      if (frontier.has(edge.fromNodeId) && !matchedIds.has(edge.toNodeId)) {
        matchedIds.add(edge.toNodeId);
        nextFrontier.add(edge.toNodeId);
      }
      if (frontier.has(edge.toNodeId) && !matchedIds.has(edge.fromNodeId)) {
        matchedIds.add(edge.fromNodeId);
        nextFrontier.add(edge.fromNodeId);
      }
    }
    frontier = nextFrontier;
  }

  const nodes = snapshot.nodes.filter((n) => matchedIds.has(n.id)).slice(0, limit);
  const keptNodeIds = new Set(nodes.map((n) => n.id));
  const edges = snapshot.edges.filter(
    (e) =>
      keptNodeIds.has(e.fromNodeId) &&
      keptNodeIds.has(e.toNodeId) &&
      (!relSet || relSet.has(e.relation))
  );

  return { nodes, edges, generatedAt: new Date().toISOString() };
}

/**
 * Returns memory IDs connected within 1 hop of nodes matching the query text,
 * weighted by edge weight (used to boost graph-aware retrieval without extra API calls).
 */
export function computeGraphBoostIds(
  snapshot: KnowledgeGraphSnapshot,
  queryText: string
): Map<string, number> {
  const boosts = new Map<string, number>();
  const tokens = queryText
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  if (tokens.length === 0) return boosts;

  const seedNodes = snapshot.nodes.filter((n) => {
    const label = n.label.toLowerCase();
    return tokens.some((tok) => label.includes(tok));
  });
  const seedIds = new Set(seedNodes.map((n) => n.id));
  if (seedIds.size === 0) return boosts;

  const nodeMap = new Map(snapshot.nodes.map((n) => [n.id, n]));
  for (const edge of snapshot.edges) {
    if (edge.relation === 'supersedes') continue;
    let neighborId: string | null = null;
    if (seedIds.has(edge.fromNodeId)) neighborId = edge.toNodeId;
    else if (seedIds.has(edge.toNodeId)) neighborId = edge.fromNodeId;
    if (!neighborId) continue;

    const neighbor = nodeMap.get(neighborId);
    if (!neighbor) continue;
    for (const memId of neighbor.sourceMemoryIds) {
      const prev = boosts.get(memId) ?? 0;
      boosts.set(memId, Math.min(2.0, prev + edge.weight * 0.9));
    }
  }
  return boosts;
}

export function createLocalKnowledgeGraphProvider(
  getMemories: () => Promise<MemoryEntry[]> | MemoryEntry[]
): KnowledgeGraphProvider {
  const descriptor: NexusModuleDescriptor = {
    id: 'knowledge-graph',
    name: 'Knowledge Graph',
    phase: 'NEXUS 2.1 · Phase 4.5',
    readiness: 'ready',
    description: 'Local typed entity/relationship graph with contradiction edges and subgraph retrieval over Memory Vault.',
    dependsOn: ['src/modules/memory/memoryService.ts', 'src/modules/memory/knowledgeGraph.ts'],
  };

  return {
    descriptor,
    async rebuildFromMemories(memoryIds?: string[]) {
      const all = await getMemories();
      const filtered = memoryIds && memoryIds.length > 0 ? all.filter((m) => memoryIds.includes(m.id)) : all;
      const snap = buildKnowledgeGraphFromMemories(filtered);
      return { nodeCount: snap.nodes.length, edgeCount: snap.edges.length };
    },
    async querySubgraph(query: KnowledgeQuery) {
      const snap = loadKnowledgeGraphSnapshot();
      return queryKnowledgeSubgraph(snap, query);
    },
    async findContradictions() {
      const snap = loadKnowledgeGraphSnapshot();
      return snap.edges.filter((e) => e.relation === 'contradicts');
    },
  };
}
