/**
 * NEXUS Phase 4.5 — Memory Intelligence Types
 *
 * Shared contracts for the 8-layer memory engine, versioned persistence envelope,
 * privacy filtering, retrieval scoring, integrity validation, and conflict resolution.
 */

import type {
  MemoryCategory,
  MemoryEntry,
  MemoryExpirationPolicy,
  MemoryFactStatus,
  MemoryLayer,
  MemoryRelationship,
} from '../../core/types';

export const MEMORY_SCHEMA_VERSION = 2;

export const ALL_MEMORY_LAYERS: { id: MemoryLayer; label: string; description: string }[] = [
  { id: 'working', label: 'Working', description: 'Active turn/task scratchpad (ephemeral)' },
  { id: 'short-term', label: 'Short-term', description: 'Recent conversational context (expiring)' },
  { id: 'long-term', label: 'Long-term', description: 'Durable facts, goals, and pinned notes' },
  { id: 'episodic', label: 'Episodic', description: 'Specific events, sessions, and outcomes' },
  { id: 'semantic', label: 'Semantic', description: 'Concepts, definitions, and structured knowledge' },
  { id: 'procedural', label: 'Procedural', description: 'Workflows, skills, macros, and how-to steps' },
  { id: 'project', label: 'Project', description: 'Project-scoped decisions, context, and specs' },
  { id: 'preference', label: 'Preference', description: 'User style, rules, and learned corrections' },
];

export const ALL_FACT_STATUSES: { id: MemoryFactStatus; label: string }[] = [
  { id: 'confirmed-fact', label: 'Confirmed Fact' },
  { id: 'user-stated', label: 'User Stated' },
  { id: 'assumption', label: 'Assumption' },
  { id: 'temporary', label: 'Temporary' },
  { id: 'ai-conclusion', label: 'AI Conclusion' },
];

export const ALL_EXPIRATION_POLICIES: { id: MemoryExpirationPolicy; label: string; ttlMs: number | null }[] = [
  { id: 'never', label: 'Never expire', ttlMs: null },
  { id: 'session', label: 'Current session (6h)', ttlMs: 6 * 60 * 60 * 1000 },
  { id: '24h', label: '24 hours', ttlMs: 24 * 60 * 60 * 1000 },
  { id: '7d', label: '7 days', ttlMs: 7 * 24 * 60 * 60 * 1000 },
  { id: '30d', label: '30 days', ttlMs: 30 * 24 * 60 * 60 * 1000 },
  { id: '90d', label: '90 days', ttlMs: 90 * 24 * 60 * 60 * 1000 },
  { id: 'custom', label: 'Custom date', ttlMs: null },
];

export interface MemoryVaultEnvelope {
  schemaVersion: number;
  application: 'NEXUS';
  packageId: 'com.nexus.assistant';
  migratedFromVersion?: number;
  updatedAt: string;
  entryCount: number;
  integrityChecksum: string;
  entries: MemoryEntry[];
}

export interface WorkingMemoryItem {
  id: string;
  key: string;
  value: string;
  conversationId?: string;
  projectId?: string;
  source: 'user' | 'assistant' | 'tool-summary' | 'planner';
  createdAt: string;
  expiresAt: string;
}

export interface MemoryStorageLimits {
  maxEntries: number;
  maxContentChars: number;
  maxTotalBytes: number;
  staleTemporaryDays: number;
  staleUnverifiedDays: number;
}

export const DEFAULT_MEMORY_STORAGE_LIMITS: MemoryStorageLimits = {
  maxEntries: 500,
  maxContentChars: 2400,
  maxTotalBytes: 2 * 1024 * 1024, // 2 MB JSON envelope cap
  staleTemporaryDays: 7,
  staleUnverifiedDays: 120,
};

export interface MemoryCandidate {
  title: string;
  content: string;
  category: MemoryCategory;
  memoryLayer?: MemoryLayer;
  factStatus?: MemoryFactStatus;
  expirationPolicy?: MemoryExpirationPolicy;
  expiresAt?: string;
  importance?: number;
  confidence?: number;
  source?: MemoryEntry['source'];
  pinned?: boolean;
  tags?: string[];
  projectId?: string;
  conversationId?: string;
  relationships?: MemoryRelationship[];
  visualMetadata?: import('../../core/types').VisualMemoryMetadata;
}

export interface MemoryIngestionReport {
  accepted: MemoryEntry[];
  mergedDuplicates: { existingId: string; mergedTitle: string }[];
  preservedContradictions: { existingId: string; newEntryId: string; reason: string }[];
  blockedSensitive: { title: string; reason: string }[];
  rejectedLowValue: { title: string; reason: string }[];
  entries: MemoryEntry[];
}

export interface MemoryRetrievalRequest {
  query: string;
  limit?: number;
  minScore?: number;
  projectId?: string;
  conversationId?: string;
  preferredLayers?: MemoryLayer[];
  includeLayers?: MemoryLayer[];
  includeOutdated?: boolean;
  includeSuperseded?: boolean;
  includeWorkingMemory?: boolean;
  graphBoostIds?: Map<string, number>;
  nowMs?: number;
}

export interface ScoredMemoryItem {
  entry: MemoryEntry;
  score: number;
  breakdown: {
    keyword: number;
    semantic: number;
    recency: number;
    importance: number;
    confidence: number;
    project: number;
    continuity: number;
    graph: number;
    pinned: number;
  };
  matchReasons: string[];
  hasConflict: boolean;
}

export interface MemoryRetrievalResult {
  query: string;
  items: ScoredMemoryItem[];
  workingItems: WorkingMemoryItem[];
  promptLines: string[];
  contextSignal: {
    matchCount: number;
    estimatedTokens: number;
    projectMatched: boolean;
    hasConflicts: boolean;
  };
  /** Memory retrieval is strictly informational and NEVER authorizes tool execution. */
  authorizationLevel: 'informational-only';
}

export interface MemoryIntegrityReport {
  valid: boolean;
  schemaVersion: number;
  totalEntries: number;
  expiredCount: number;
  outdatedCount: number;
  supersededCount: number;
  danglingReferenceCount: number;
  invalidRecordCount: number;
  sensitiveFlaggedCount: number;
  estimatedBytes: number;
  withinLimits: boolean;
  checksum: string;
  issues: string[];
}

export interface MemoryStats {
  total: number;
  pinned: number;
  outdated: number;
  superseded: number;
  conflicts: number;
  redacted: number;
  expired: number;
  avgImportance: number;
  avgConfidence: number;
  estimatedBytes: number;
  maxEntries: number;
  byLayer: Record<MemoryLayer, number>;
  byFactStatus: Record<MemoryFactStatus, number>;
  byCategory: Partial<Record<MemoryCategory, number>>;
  bySource: Record<string, number>;
}

export type ConflictResolutionAction =
  | 'keep-both'
  | 'keep-a-supersede-b'
  | 'keep-b-supersede-a'
  | 'merge-duplicate';

export interface MemoryBackupSnapshotV2 {
  id: string;
  schemaVersion: number;
  timestamp: string;
  count: number;
  reason: string;
  integrityChecksum: string;
  entries: MemoryEntry[];
}
