/**
 * NEXUS Phase 5.4 — Embedding Provider Abstraction & Vector Math
 *
 * STRICT HONESTY POLICY:
 *   - NEVER generate fake hash vectors, random numbers, or pretend bag-of-words
 *     counts are dense neural embeddings.
 *   - `litertlm-android:0.21.0` exposes generative chat APIs only (Engine,
 *     Conversation, MessageCallback) and does NOT expose text embeddings for
 *     Gemma 4 E2B Instruct.
 *   - When no real local embedding runtime/model is installed,
 *     `UnavailableLocalEmbeddingProvider` honestly reports the blocker so RAG
 *     retrieval degrades cleanly to real offline BM25 keyword search.
 */

export interface EmbeddingProviderStatus {
  available: boolean;
  providerId: string;
  modelId: string;
  dimension: number | null;
  isLocal: boolean;
  blockerReason: string | null;
}

export interface EmbeddingResult {
  providerId: string;
  modelId: string;
  dimension: number;
  vectors: number[][];
}

export interface EmbeddingProvider {
  readonly providerId: string;
  readonly modelId: string;
  readonly dimension: number | null;
  readonly isLocal: boolean;
  getStatus(): EmbeddingProviderStatus;
  embed(texts: string[], signal?: AbortSignal): Promise<EmbeddingResult>;
}

export const LOCAL_EMBEDDING_BLOCKER_REASON =
  'No genuine local embedding runtime is installed. litertlm-android:0.21.0 provides generative LLM inference only (no Gemma 4 E2B embedding API), and no separate local embedding runtime/model (e.g. MediaPipe Text Embedder or ONNX Runtime) is approved or bundled. Using real offline BM25 keyword retrieval instead of fake embeddings.';

/**
 * Default honest placeholder when no real local embedding model is present.
 * Throws explicitly if `embed()` is called rather than returning fake vectors.
 */
export class UnavailableLocalEmbeddingProvider implements EmbeddingProvider {
  readonly providerId = 'local-embedding-unavailable';
  readonly modelId = 'none';
  readonly dimension = null;
  readonly isLocal = true;
  private readonly reason: string;

  constructor(reason: string = LOCAL_EMBEDDING_BLOCKER_REASON) {
    this.reason = reason;
  }

  getStatus(): EmbeddingProviderStatus {
    return {
      available: false,
      providerId: this.providerId,
      modelId: this.modelId,
      dimension: null,
      isLocal: true,
      blockerReason: this.reason,
    };
  }

  async embed(_texts: string[], _signal?: AbortSignal): Promise<EmbeddingResult> {
    throw new Error(this.reason);
  }
}

export function validateVector(vec: unknown, expectedDimension?: number): vec is number[] {
  if (!Array.isArray(vec) || vec.length === 0) return false;
  if (expectedDimension !== undefined && vec.length !== expectedDimension) return false;
  for (let i = 0; i < vec.length; i += 1) {
    if (typeof vec[i] !== 'number' || !Number.isFinite(vec[i])) return false;
  }
  return true;
}

export function l2Normalize(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0 || !Number.isFinite(norm)) return vec.map(() => 0);
  return vec.map((v) => v / norm);
}

/**
 * Exact cosine similarity between two equal-length finite numeric vectors.
 * Returns null if dimensions mismatch or either vector is invalid/zero-length.
 */
export function cosineSimilarity(a: number[], b: number[]): number | null {
  if (a.length === 0 || a.length !== b.length) return null;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const va = a[i];
    const vb = b[i];
    if (!Number.isFinite(va) || !Number.isFinite(vb)) return null;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
