/**
 * NEXUS Phase 5.4 — Unified RAG Service & Phase 5.3 Privacy Gate
 *
 * Provides clean user controls for:
 *   - Adding/ingesting validated local documents
 *   - Deleting documents (with cascading chunk + vector removal)
 *   - Re-indexing individual or all documents
 *   - Enabling / disabling RAG without disturbing normal chat
 *   - Per-document privacy controls (`local-only` default)
 *   - Viewing indexing status & storage usage
 *   - Enforcing Phase 5.3 privacy rules before any retrieved content reaches Cloud Gemini
 *
 * Zero network requests. Never logs private document contents.
 */

import type { HybridProviderId } from '../ai/router/hybridRouter.ts';
import {
  prepareDocumentForIngestion,
  SUPPORTED_RAG_EXTENSIONS,
  type DocumentImportInput,
  type DocumentIngestionFailure,
} from './documentIngestion.ts';
import {
  UnavailableLocalEmbeddingProvider,
  validateVector,
  type EmbeddingProvider,
} from './embeddingProvider.ts';
import { retrieveRagContext } from './ragRetriever.ts';
import {
  calculateRagStorageUsage,
  createDefaultRagDriver,
  createEmptyRagSnapshot,
  estimateSnapshotBytes,
  parseAndRecoverRagSnapshot,
  removeDocumentCascade,
  type RagStorageDriver,
} from './ragStore.ts';
import {
  DEFAULT_RAG_STORAGE_LIMITS,
  RAG_INDEX_VERSION,
  RAG_SCHEMA_VERSION,
  type RagDocumentRecord,
  type RagPrivacyScope,
  type RagRetrievalRequest,
  type RagRetrievalResult,
  type RagStatusSnapshot,
  type RagStorageLimits,
  type RagStoreSnapshot,
  type RagVectorRecord,
} from './ragTypes.ts';

export interface RagCloudSharePolicyResult {
  allowedDocumentIds: string[];
  strippedDocumentIds: string[];
  requiresConsent: boolean;
  reason: string;
}

/**
 * Phase 5.3 privacy gate for RAG document chunks:
 *   - On `local-gemma`: all retrieved chunks remain on-device and are permitted.
 *   - On `gemini` (cloud): `local-only` or non-cloud-permitted chunks are STRIPPED
 *     unless explicitly authorized by the user for THIS request.
 */
export function evaluateRagCloudSharePolicy(params: {
  routingProvider: HybridProviderId | null;
  retrieval: RagRetrievalResult;
  userApprovedCloudRagUpload?: boolean;
  userApprovedDocumentIds?: string[];
}): RagCloudSharePolicyResult {
  const uniqueDocs = new Map<string, { allowCloudUpload: boolean; privacyScope: RagPrivacyScope }>();
  for (const c of params.retrieval.citations) {
    uniqueDocs.set(c.documentId, {
      allowCloudUpload: c.allowCloudUpload,
      privacyScope: c.privacyScope,
    });
  }

  const allDocIds = Array.from(uniqueDocs.keys());
  if (allDocIds.length === 0) {
    return {
      allowedDocumentIds: [],
      strippedDocumentIds: [],
      requiresConsent: false,
      reason: 'No retrieved documents attached.',
    };
  }

  if (params.routingProvider === 'local-gemma') {
    return {
      allowedDocumentIds: allDocIds,
      strippedDocumentIds: [],
      requiresConsent: false,
      reason: 'Local Gemma keeps all retrieved document context strictly on-device.',
    };
  }

  if (params.routingProvider !== 'gemini') {
    return {
      allowedDocumentIds: [],
      strippedDocumentIds: allDocIds,
      requiresConsent: true,
      reason: 'Cloud provider is not authorized yet; retrieved documents remain local.',
    };
  }

  const approvedSet = new Set(params.userApprovedDocumentIds ?? []);
  const allowedDocumentIds: string[] = [];
  const strippedDocumentIds: string[] = [];

  for (const [docId, meta] of uniqueDocs.entries()) {
    const explicitlyApproved =
      Boolean(params.userApprovedCloudRagUpload) || approvedSet.has(docId);
    const globallyPermitted = meta.privacyScope === 'cloud-permitted' && meta.allowCloudUpload;
    if (globallyPermitted || explicitlyApproved) {
      allowedDocumentIds.push(docId);
    } else {
      strippedDocumentIds.push(docId);
    }
  }

  if (strippedDocumentIds.length > 0) {
    return {
      allowedDocumentIds,
      strippedDocumentIds,
      requiresConsent: true,
      reason: `Stripped ${strippedDocumentIds.length} private local-only document(s) from Cloud Gemini request pending explicit user consent.`,
    };
  }

  return {
    allowedDocumentIds,
    strippedDocumentIds: [],
    requiresConsent: false,
    reason: 'All attached retrieved documents are permitted for Cloud Gemini.',
  };
}

export interface RagServiceOptions {
  driver?: RagStorageDriver;
  embeddingProvider?: EmbeddingProvider;
  limits?: RagStorageLimits;
}

export class RagService {
  private readonly driver: RagStorageDriver;
  private readonly embeddingProvider: EmbeddingProvider;
  private readonly limits: RagStorageLimits;
  private snapshot: RagStoreSnapshot = createEmptyRagSnapshot();
  private initialized = false;
  private recoveredFromCorruption = false;

  constructor(options: RagServiceOptions = {}) {
    this.driver = options.driver ?? createDefaultRagDriver();
    this.embeddingProvider = options.embeddingProvider ?? new UnavailableLocalEmbeddingProvider();
    this.limits = options.limits ?? DEFAULT_RAG_STORAGE_LIMITS;
  }

  async init(): Promise<RagStatusSnapshot> {
    if (this.initialized) return this.getStatus();
    const raw = await this.driver.load().catch(() => null);
    const recovered = parseAndRecoverRagSnapshot(raw);
    this.snapshot = recovered.snapshot;
    this.recoveredFromCorruption = recovered.recoveredFromCorruption;
    this.initialized = true;
    if (recovered.recoveredFromCorruption || recovered.interruptedDocsRecovered > 0) {
      await this.persist();
    }
    return this.getStatus();
  }

  private async ensureInit(): Promise<void> {
    if (!this.initialized) {
      await this.init();
    }
  }

  private async persist(): Promise<void> {
    this.snapshot.updatedAt = new Date().toISOString();
    await this.driver.save(JSON.stringify(this.snapshot));
  }

  async setEnabled(enabled: boolean): Promise<RagStatusSnapshot> {
    await this.ensureInit();
    this.snapshot.enabled = Boolean(enabled);
    await this.persist();
    return this.getStatus();
  }

  async listDocuments(): Promise<RagDocumentRecord[]> {
    await this.ensureInit();
    return this.snapshot.documents.map((d) => ({ ...d, tags: [...d.tags] }));
  }

  async getStorageUsage() {
    await this.ensureInit();
    return calculateRagStorageUsage(this.snapshot, this.limits);
  }

  async getStatus(): Promise<RagStatusSnapshot> {
    await this.ensureInit();
    const emb = this.embeddingProvider.getStatus();
    const storage = calculateRagStorageUsage(this.snapshot, this.limits);
    return {
      enabled: this.snapshot.enabled,
      schemaVersion: RAG_SCHEMA_VERSION,
      indexVersion: this.snapshot.indexVersion,
      backend: this.driver.backend,
      embeddingAvailable: emb.available,
      embeddingProviderId: emb.available ? emb.providerId : null,
      embeddingModelId: emb.available ? emb.modelId : null,
      embeddingIsLocal: emb.isLocal,
      embeddingBlockerReason: emb.blockerReason,
      supportedExtensions: [...SUPPORTED_RAG_EXTENSIONS],
      storage,
      indexedDocuments: this.snapshot.documents.filter((d) => d.indexingStatus === 'indexed').length,
      keywordOnlyDocuments: this.snapshot.documents.filter((d) => d.indexingStatus === 'keyword_only').length,
      interruptedDocuments: this.snapshot.documents.filter((d) => d.indexingStatus === 'interrupted').length,
      failedDocuments: this.snapshot.documents.filter((d) => d.indexingStatus === 'failed').length,
      recoveredFromCorruption: this.recoveredFromCorruption,
    };
  }

  async ingestDocument(
    input: DocumentImportInput,
    signal?: AbortSignal
  ): Promise<{ ok: true; document: RagDocumentRecord } | DocumentIngestionFailure> {
    await this.ensureInit();
    const currentBytes = estimateSnapshotBytes(this.snapshot);
    const prepared = prepareDocumentForIngestion(
      input,
      this.snapshot.documents,
      currentBytes,
      this.limits
    );
    if (!prepared.ok) {
      return prepared;
    }

    // Persist document & chunks first in 'indexing' state so interrupted crash recovery works
    const doc: RagDocumentRecord = {
      ...prepared.document,
      indexingStatus: 'indexing',
    };
    this.snapshot.documents.push(doc);
    this.snapshot.chunks.push(...prepared.chunks);
    await this.persist();

    await this.indexDocumentVectorsInternal(doc.id, signal);
    const finalDoc = this.snapshot.documents.find((d) => d.id === doc.id)!;
    return { ok: true, document: { ...finalDoc, tags: [...finalDoc.tags] } };
  }

  private async indexDocumentVectorsInternal(docId: string, signal?: AbortSignal): Promise<void> {
    const docIdx = this.snapshot.documents.findIndex((d) => d.id === docId);
    if (docIdx === -1) return;
    const doc = this.snapshot.documents[docIdx];
    const docChunks = this.snapshot.chunks.filter((c) => c.documentId === docId);

    // Clear prior vectors for this document before re-indexing
    this.snapshot.vectors = this.snapshot.vectors.filter((v) => v.documentId !== docId);

    const embStatus = this.embeddingProvider.getStatus();
    if (!embStatus.available) {
      // Honest degradation: BM25 keyword retrieval works offline with zero fake vectors.
      this.snapshot.documents[docIdx] = {
        ...doc,
        indexingStatus: 'keyword_only',
        vectorCount: 0,
        embeddingProviderId: undefined,
        embeddingModelId: undefined,
        embeddingDimension: undefined,
        indexingError: embStatus.blockerReason ?? undefined,
        updatedAt: new Date().toISOString(),
        indexedAt: new Date().toISOString(),
      };
      await this.persist();
      return;
    }

    try {
      if (signal?.aborted) {
        this.snapshot.documents[docIdx] = {
          ...doc,
          indexingStatus: 'interrupted',
          indexingError: 'Indexing cancelled before embedding completed.',
          updatedAt: new Date().toISOString(),
        };
        await this.persist();
        return;
      }

      const result = await this.embeddingProvider.embed(
        docChunks.map((c) => c.text),
        signal
      );

      if (result.vectors.length !== docChunks.length) {
        throw new Error('Embedding provider returned mismatched vector count.');
      }

      const nowIso = new Date().toISOString();
      const newVectors: RagVectorRecord[] = [];
      for (let i = 0; i < docChunks.length; i += 1) {
        const vec = result.vectors[i];
        if (!validateVector(vec, result.dimension)) {
          throw new Error(`Invalid embedding vector at chunk index ${i}.`);
        }
        newVectors.push({
          chunkId: docChunks[i].id,
          documentId: docId,
          embeddingProviderId: result.providerId,
          embeddingModelId: result.modelId,
          dimension: result.dimension,
          indexVersion: RAG_INDEX_VERSION,
          values: vec,
          createdAt: nowIso,
        });
      }

      this.snapshot.vectors.push(...newVectors);
      this.snapshot.documents[docIdx] = {
        ...doc,
        indexingStatus: 'indexed',
        vectorCount: newVectors.length,
        embeddingProviderId: result.providerId,
        embeddingModelId: result.modelId,
        embeddingDimension: result.dimension,
        indexingError: undefined,
        updatedAt: nowIso,
        indexedAt: nowIso,
      };
      await this.persist();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Embedding indexing failed.';
      this.snapshot.documents[docIdx] = {
        ...doc,
        indexingStatus: signal?.aborted ? 'interrupted' : 'failed',
        vectorCount: 0,
        indexingError: msg,
        updatedAt: new Date().toISOString(),
      };
      await this.persist();
    }
  }

  async reindexDocument(documentId: string, signal?: AbortSignal): Promise<RagDocumentRecord | null> {
    await this.ensureInit();
    const doc = this.snapshot.documents.find((d) => d.id === documentId);
    if (!doc) return null;
    doc.indexingStatus = 'indexing';
    await this.persist();
    await this.indexDocumentVectorsInternal(documentId, signal);
    const updated = this.snapshot.documents.find((d) => d.id === documentId);
    return updated ? { ...updated, tags: [...updated.tags] } : null;
  }

  async reindexAll(signal?: AbortSignal): Promise<RagStatusSnapshot> {
    await this.ensureInit();
    const ids = this.snapshot.documents.map((d) => d.id);
    for (const id of ids) {
      if (signal?.aborted) break;
      await this.reindexDocument(id, signal);
    }
    return this.getStatus();
  }

  async deleteDocument(documentId: string): Promise<{
    removed: boolean;
    removedChunks: number;
    removedVectors: number;
  }> {
    await this.ensureInit();
    const result = removeDocumentCascade(this.snapshot, documentId);
    if (result.removed) {
      this.snapshot = result.snapshot;
      await this.persist();
    }
    return {
      removed: result.removed,
      removedChunks: result.removedChunks,
      removedVectors: result.removedVectors,
    };
  }

  async setDocumentPrivacy(
    documentId: string,
    privacyScope: RagPrivacyScope,
    allowCloudUpload: boolean
  ): Promise<RagDocumentRecord | null> {
    await this.ensureInit();
    const docIdx = this.snapshot.documents.findIndex((d) => d.id === documentId);
    if (docIdx === -1) return null;
    const nextAllow = privacyScope === 'cloud-permitted' ? Boolean(allowCloudUpload) : false;
    const nowIso = new Date().toISOString();
    this.snapshot.documents[docIdx] = {
      ...this.snapshot.documents[docIdx],
      privacyScope,
      allowCloudUpload: nextAllow,
      updatedAt: nowIso,
    };
    this.snapshot.chunks = this.snapshot.chunks.map((c) =>
      c.documentId === documentId
        ? { ...c, privacyScope, allowCloudUpload: nextAllow }
        : c
    );
    await this.persist();
    return { ...this.snapshot.documents[docIdx], tags: [...this.snapshot.documents[docIdx].tags] };
  }

  async retrieveForQuery(
    request: RagRetrievalRequest,
    signal?: AbortSignal
  ): Promise<RagRetrievalResult> {
    await this.ensureInit();
    return retrieveRagContext({
      snapshot: this.snapshot,
      request,
      embeddingProvider: this.embeddingProvider,
      signal,
    });
  }

  async clearAll(): Promise<void> {
    this.snapshot = createEmptyRagSnapshot();
    this.recoveredFromCorruption = false;
    this.initialized = true;
    await this.driver.clear();
  }
}
