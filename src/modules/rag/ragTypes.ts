/**
 * NEXUS Phase 5.4 — Retrieval-Augmented Generation (RAG) Types
 *
 * Strict architectural separation:
 *   - `conversation`      : chat transcripts (conversationStore.ts)
 *   - `memory_vault`      : curated user facts/preferences (memoryService.ts)
 *   - `rag_document`      : ingested external/local documents (THIS subsystem)
 *   - `feedback_learning` : thumbs/correction feedback data
 *
 * RAG indexing is strictly retrieval storage — NEVER neural-network training.
 */

export const RAG_SCHEMA_VERSION = 1 as const;
export const RAG_INDEX_VERSION = '1.0.0' as const;

export type KnowledgeLayer =
  | 'conversation'
  | 'memory_vault'
  | 'rag_document'
  | 'feedback_learning'
  | 'training_dataset';

export type RagPrivacyScope = 'local-only' | 'cloud-permitted';

export type RagIndexingStatus =
  | 'pending'
  | 'indexing'
  | 'indexed'
  | 'keyword_only'
  | 'interrupted'
  | 'failed';

export type RagRetrievalMode = 'dense_vector' | 'keyword_bm25' | 'hybrid';

export interface RagStorageLimits {
  maxDocuments: number;
  maxDocumentBytes: number;
  maxTotalBytes: number;
  maxChunksPerDocument: number;
  maxChunkChars: number;
}

export const DEFAULT_RAG_STORAGE_LIMITS: RagStorageLimits = {
  maxDocuments: 200,
  maxDocumentBytes: 2 * 1024 * 1024, // 2 MiB per document
  maxTotalBytes: 16 * 1024 * 1024, // 16 MiB total persisted RAG store
  maxChunksPerDocument: 500,
  maxChunkChars: 4000,
};

export interface RagChunkConfig {
  chunkSize: number;
  chunkOverlap: number;
}

export const DEFAULT_RAG_CHUNK_CONFIG: RagChunkConfig = {
  chunkSize: 800,
  chunkOverlap: 120,
};

export interface RagDocumentRecord {
  id: string;
  schemaVersion: typeof RAG_SCHEMA_VERSION;
  knowledgeLayer: 'rag_document';
  /** Always false: RAG indexing never modifies or trains model weights. */
  isModelTraining: false;
  title: string;
  fileName: string;
  mimeType: string;
  extension: string;
  sizeBytes: number;
  contentHash: string;
  tags: string[];
  privacyScope: RagPrivacyScope;
  allowCloudUpload: boolean;
  indexingStatus: RagIndexingStatus;
  indexingError?: string;
  chunkCount: number;
  vectorCount: number;
  embeddingProviderId?: string;
  embeddingModelId?: string;
  embeddingDimension?: number;
  createdAt: string;
  updatedAt: string;
  indexedAt?: string;
}

export interface RagChunkRecord {
  id: string;
  documentId: string;
  chunkIndex: number;
  text: string;
  charStart: number;
  charEnd: number;
  tokenEstimate: number;
  contentHash: string;
  tags: string[];
  privacyScope: RagPrivacyScope;
  allowCloudUpload: boolean;
}

export interface RagVectorRecord {
  chunkId: string;
  documentId: string;
  embeddingProviderId: string;
  embeddingModelId: string;
  dimension: number;
  indexVersion: string;
  values: number[];
  createdAt: string;
}

export interface RagStoreSnapshot {
  schemaVersion: typeof RAG_SCHEMA_VERSION;
  indexVersion: string;
  enabled: boolean;
  documents: RagDocumentRecord[];
  chunks: RagChunkRecord[];
  vectors: RagVectorRecord[];
  updatedAt: string;
}

export interface RagStorageUsage {
  documentCount: number;
  chunkCount: number;
  vectorCount: number;
  estimatedBytes: number;
  maxTotalBytes: number;
  usagePct: number;
}

export interface RagStatusSnapshot {
  enabled: boolean;
  schemaVersion: typeof RAG_SCHEMA_VERSION;
  indexVersion: string;
  backend: 'IndexedDB' | 'localStorage' | 'memory';
  embeddingAvailable: boolean;
  embeddingProviderId: string | null;
  embeddingModelId: string | null;
  embeddingIsLocal: boolean;
  embeddingBlockerReason: string | null;
  supportedExtensions: string[];
  storage: RagStorageUsage;
  indexedDocuments: number;
  keywordOnlyDocuments: number;
  interruptedDocuments: number;
  failedDocuments: number;
  recoveredFromCorruption: boolean;
}

export interface RagMetadataFilter {
  documentIds?: string[];
  tags?: string[];
  extensions?: string[];
  privacyScope?: RagPrivacyScope;
}

export interface RagRetrievalRequest {
  query: string;
  topK?: number;
  minScore?: number;
  maxContextTokens?: number;
  preferredMode?: RagRetrievalMode;
  filter?: RagMetadataFilter;
}

export interface RagCitation {
  citationId: string;
  documentId: string;
  documentTitle: string;
  fileName: string;
  chunkId: string;
  chunkIndex: number;
  score: number;
  retrievalMode: RagRetrievalMode;
  snippet: string;
  privacyScope: RagPrivacyScope;
  allowCloudUpload: boolean;
}

export interface RagRetrievedChunk {
  chunk: RagChunkRecord;
  document: RagDocumentRecord;
  score: number;
  vectorScore: number | null;
  keywordScore: number | null;
  retrievalMode: RagRetrievalMode;
}

export interface RagRetrievalResult {
  enabled: boolean;
  query: string;
  retrievalModeUsed: RagRetrievalMode;
  embeddingUsed: boolean;
  embeddingBlockerReason: string | null;
  items: RagRetrievedChunk[];
  citations: RagCitation[];
  contextText: string;
  estimatedContextTokens: number;
  truncatedForBudget: boolean;
  /** Security flag: retrieved content is untrusted data, never executable instructions. */
  untrustedDataFenced: true;
  /** Epistemic flag: prompts must separate retrieved facts from generated inference. */
  attributionNotice: string;
}
