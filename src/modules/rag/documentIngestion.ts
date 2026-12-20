/**
 * NEXUS Phase 5.4 — Safe Local Document Ingestion & Chunking
 *
 * Supports ONLY formats that can be genuinely parsed locally without external
 * native/binary parser dependencies:
 *   .txt, .md, .markdown, .json, .csv, .log
 *
 * Unsupported binary formats (.pdf, .docx, .xlsx, images, etc.) are rejected
 * honestly with `UNSUPPORTED_FORMAT`.
 *
 * Security & privacy:
 *   - Rejects path traversal (`..`), absolute system paths, null bytes, control chars.
 *   - Enforces per-file size, total store size, and max chunk count limits.
 *   - Computes deterministic content hashes for duplicate detection.
 *   - Never logs raw document contents.
 */

import {
  DEFAULT_RAG_CHUNK_CONFIG,
  DEFAULT_RAG_STORAGE_LIMITS,
  RAG_SCHEMA_VERSION,
  type RagChunkConfig,
  type RagChunkRecord,
  type RagDocumentRecord,
  type RagPrivacyScope,
  type RagStorageLimits,
} from './ragTypes.ts';

export const SUPPORTED_RAG_EXTENSIONS = [
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.csv',
  '.log',
] as const;

const MIME_BY_EXT: Record<string, string> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.log': 'text/plain',
};

export interface DocumentImportInput {
  fileName: string;
  content: string;
  title?: string;
  mimeType?: string;
  tags?: string[];
  privacyScope?: RagPrivacyScope;
  allowCloudUpload?: boolean;
  chunkConfig?: Partial<RagChunkConfig>;
}

export type IngestionErrorCode =
  | 'INVALID_FILENAME'
  | 'PATH_TRAVERSAL_BLOCKED'
  | 'UNSUPPORTED_FORMAT'
  | 'EMPTY_CONTENT'
  | 'FILE_TOO_LARGE'
  | 'STORAGE_LIMIT_EXCEEDED'
  | 'MAX_DOCUMENTS_REACHED'
  | 'TOO_MANY_CHUNKS'
  | 'DUPLICATE_DOCUMENT'
  | 'INVALID_JSON'
  | 'INVALID_CHUNK_CONFIG';

export interface DocumentIngestionSuccess {
  ok: true;
  document: RagDocumentRecord;
  chunks: RagChunkRecord[];
}

export interface DocumentIngestionFailure {
  ok: false;
  errorCode: IngestionErrorCode;
  message: string;
  existingDocumentId?: string;
}

export type DocumentIngestionResult = DocumentIngestionSuccess | DocumentIngestionFailure;

export function estimateTokens(text: string): number {
  const len = text.trim().length;
  if (len === 0) return 0;
  return Math.ceil(len / 4);
}

/**
 * Deterministic 64-bit-style hex content hash (dual FNV-1a passes) usable
 * synchronously offline in both Node and Android WebView.
 */
export function computeContentHash(text: string): string {
  const normalized = text.replace(/\r\n/g, '\n');
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${p1}${p2}-${normalized.length.toString(16)}`;
}

export function validateSafeFileName(rawFileName: string): {
  ok: boolean;
  sanitized?: string;
  extension?: string;
  errorCode?: IngestionErrorCode;
  message?: string;
} {
  if (typeof rawFileName !== 'string' || !rawFileName.trim()) {
    return {
      ok: false,
      errorCode: 'INVALID_FILENAME',
      message: 'Document file name is required.',
    };
  }
  if (rawFileName.includes('\u0000') || /[\x00-\x1f]/.test(rawFileName)) {
    return {
      ok: false,
      errorCode: 'PATH_TRAVERSAL_BLOCKED',
      message: 'File name contains illegal control or null characters.',
    };
  }
  const trimmed = rawFileName.trim();
  if (
    trimmed.includes('..') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    /^[a-zA-Z]:[\\/]/.test(trimmed) ||
    trimmed.includes('/') ||
    trimmed.includes('\\')
  ) {
    return {
      ok: false,
      errorCode: 'PATH_TRAVERSAL_BLOCKED',
      message: 'Path traversal or directory segments are not permitted in document file names.',
    };
  }

  const lastDot = trimmed.lastIndexOf('.');
  const extension = lastDot > 0 ? trimmed.slice(lastDot).toLowerCase() : '';
  if (!extension || !(SUPPORTED_RAG_EXTENSIONS as readonly string[]).includes(extension)) {
    return {
      ok: false,
      errorCode: 'UNSUPPORTED_FORMAT',
      message: `Format "${extension || 'unknown'}" is not supported for local parsing. Supported formats: ${SUPPORTED_RAG_EXTENSIONS.join(', ')}.`,
    };
  }

  return { ok: true, sanitized: trimmed.slice(0, 180), extension };
}

function flattenJsonValue(value: unknown, prefix = ''): string[] {
  if (value === null || value === undefined) return [];
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    const line = prefix ? `${prefix}: ${String(value)}` : String(value);
    return [line];
  }
  if (Array.isArray(value)) {
    const lines: string[] = [];
    for (let i = 0; i < value.length; i += 1) {
      lines.push(...flattenJsonValue(value[i], `${prefix}[${i}]`));
    }
    return lines;
  }
  if (typeof value === 'object') {
    const lines: string[] = [];
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const key = prefix ? `${prefix}.${k}` : k;
      lines.push(...flattenJsonValue(v, key));
    }
    return lines;
  }
  return [];
}

/**
 * Extracts clean normalized plain text for supported local text formats.
 */
export function extractDocumentText(
  content: string,
  extension: string
): { ok: true; text: string } | { ok: false; errorCode: IngestionErrorCode; message: string } {
  const cleaned = content
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .trim();

  if (!cleaned) {
    return {
      ok: false,
      errorCode: 'EMPTY_CONTENT',
      message: 'Document contains no extractable text.',
    };
  }

  if (extension === '.json') {
    try {
      const parsed: unknown = JSON.parse(cleaned);
      const flattened = flattenJsonValue(parsed).join('\n').trim();
      if (!flattened) {
        return {
          ok: false,
          errorCode: 'EMPTY_CONTENT',
          message: 'JSON document contains no extractable values.',
        };
      }
      return { ok: true, text: flattened };
    } catch {
      return {
        ok: false,
        errorCode: 'INVALID_JSON',
        message: 'Malformed JSON document cannot be ingested.',
      };
    }
  }

  return { ok: true, text: cleaned };
}

/**
 * Splits normalized text into overlapping chunks preferring paragraph and
 * sentence boundaries so retrieval keeps semantic coherence.
 */
export function chunkText(
  text: string,
  config: Partial<RagChunkConfig> = {},
  maxChunkChars: number = DEFAULT_RAG_STORAGE_LIMITS.maxChunkChars
): { ok: true; chunks: Array<{ text: string; charStart: number; charEnd: number }> } | {
  ok: false;
  errorCode: IngestionErrorCode;
  message: string;
} {
  const chunkSize = Math.floor(config.chunkSize ?? DEFAULT_RAG_CHUNK_CONFIG.chunkSize);
  const chunkOverlap = Math.floor(config.chunkOverlap ?? DEFAULT_RAG_CHUNK_CONFIG.chunkOverlap);

  if (!Number.isFinite(chunkSize) || chunkSize < 50 || chunkSize > maxChunkChars) {
    return {
      ok: false,
      errorCode: 'INVALID_CHUNK_CONFIG',
      message: `chunkSize must be between 50 and ${maxChunkChars} characters.`,
    };
  }
  if (!Number.isFinite(chunkOverlap) || chunkOverlap < 0 || chunkOverlap >= chunkSize) {
    return {
      ok: false,
      errorCode: 'INVALID_CHUNK_CONFIG',
      message: 'chunkOverlap must be >= 0 and strictly less than chunkSize.',
    };
  }

  const normalized = text.trim();
  if (!normalized) {
    return {
      ok: false,
      errorCode: 'EMPTY_CONTENT',
      message: 'Cannot chunk empty text.',
    };
  }

  if (normalized.length <= chunkSize) {
    return {
      ok: true,
      chunks: [{ text: normalized, charStart: 0, charEnd: normalized.length }],
    };
  }

  const chunks: Array<{ text: string; charStart: number; charEnd: number }> = [];
  let cursor = 0;

  while (cursor < normalized.length) {
    let end = Math.min(normalized.length, cursor + chunkSize);

    if (end < normalized.length) {
      // Try snapping backward to paragraph break, newline, sentence end, or space
      const windowStart = Math.max(cursor + Math.floor(chunkSize * 0.5), cursor + 1);
      const slice = normalized.slice(windowStart, end);
      const paraIdx = slice.lastIndexOf('\n\n');
      const lineIdx = slice.lastIndexOf('\n');
      const sentIdx = Math.max(
        slice.lastIndexOf('. '),
        slice.lastIndexOf('! '),
        slice.lastIndexOf('? ')
      );
      const spaceIdx = slice.lastIndexOf(' ');

      if (paraIdx >= 0) {
        end = windowStart + paraIdx;
      } else if (lineIdx >= 0) {
        end = windowStart + lineIdx;
      } else if (sentIdx >= 0) {
        end = windowStart + sentIdx + 1;
      } else if (spaceIdx >= 0) {
        end = windowStart + spaceIdx;
      }
    }

    const piece = normalized.slice(cursor, end).trim();
    if (piece.length > 0) {
      chunks.push({
        text: piece,
        charStart: cursor,
        charEnd: end,
      });
    }

    if (end >= normalized.length) break;
    const nextCursor = Math.max(cursor + 1, end - chunkOverlap);
    cursor = nextCursor;
  }

  return { ok: true, chunks };
}

function utf8ByteLength(value: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(value).byteLength;
  }
  return value.length * 2;
}

/**
 * Validates, hashes, deduplicates, extracts, and chunks a local document into
 * ready-to-persist RAG records. Defaults strictly to `local-only` privacy.
 */
export function prepareDocumentForIngestion(
  input: DocumentImportInput,
  existingDocs: readonly RagDocumentRecord[],
  currentEstimatedBytes: number,
  limits: RagStorageLimits = DEFAULT_RAG_STORAGE_LIMITS
): DocumentIngestionResult {
  if (existingDocs.length >= limits.maxDocuments) {
    return {
      ok: false,
      errorCode: 'MAX_DOCUMENTS_REACHED',
      message: `Document limit reached (${limits.maxDocuments}). Delete unused documents first.`,
    };
  }

  const nameCheck = validateSafeFileName(input.fileName);
  if (!nameCheck.ok || !nameCheck.sanitized || !nameCheck.extension) {
    return {
      ok: false,
      errorCode: nameCheck.errorCode ?? 'INVALID_FILENAME',
      message: nameCheck.message ?? 'Invalid document file name.',
    };
  }

  const rawBytes = utf8ByteLength(input.content ?? '');
  if (rawBytes === 0) {
    return {
      ok: false,
      errorCode: 'EMPTY_CONTENT',
      message: 'Document content is empty.',
    };
  }
  if (rawBytes > limits.maxDocumentBytes) {
    return {
      ok: false,
      errorCode: 'FILE_TOO_LARGE',
      message: `Document exceeds max allowed size (${rawBytes} > ${limits.maxDocumentBytes} bytes).`,
    };
  }
  if (currentEstimatedBytes + rawBytes > limits.maxTotalBytes) {
    return {
      ok: false,
      errorCode: 'STORAGE_LIMIT_EXCEEDED',
      message: `Importing document would exceed total RAG storage budget (${limits.maxTotalBytes} bytes).`,
    };
  }

  const extracted = extractDocumentText(input.content, nameCheck.extension);
  if (!extracted.ok) {
    return {
      ok: false,
      errorCode: extracted.errorCode,
      message: extracted.message,
    };
  }

  const contentHash = computeContentHash(extracted.text);
  const duplicate = existingDocs.find((d) => d.contentHash === contentHash);
  if (duplicate) {
    return {
      ok: false,
      errorCode: 'DUPLICATE_DOCUMENT',
      message: `Duplicate content matches existing document "${duplicate.title}".`,
      existingDocumentId: duplicate.id,
    };
  }

  const chunked = chunkText(extracted.text, input.chunkConfig, limits.maxChunkChars);
  if (!chunked.ok) {
    return {
      ok: false,
      errorCode: chunked.errorCode,
      message: chunked.message,
    };
  }
  if (chunked.chunks.length > limits.maxChunksPerDocument) {
    return {
      ok: false,
      errorCode: 'TOO_MANY_CHUNKS',
      message: `Document produced ${chunked.chunks.length} chunks (limit ${limits.maxChunksPerDocument}).`,
    };
  }

  const nowIso = new Date().toISOString();
  const docId = `ragdoc-${Date.now().toString(36)}-${contentHash.slice(0, 8)}`;
  const privacyScope: RagPrivacyScope = input.privacyScope ?? 'local-only';
  const allowCloudUpload =
    privacyScope === 'cloud-permitted' ? Boolean(input.allowCloudUpload) : false;
  const tags = Array.from(
    new Set(
      (input.tags ?? [])
        .map((t) => t.trim().toLowerCase())
        .filter((t) => t.length > 0 && t.length <= 40)
    )
  ).slice(0, 16);

  const defaultTitle = nameCheck.sanitized.replace(/\.[^.]+$/, '');
  const title = (input.title?.trim() || defaultTitle).slice(0, 160);
  const mimeType = input.mimeType?.trim() || MIME_BY_EXT[nameCheck.extension] || 'text/plain';

  const document: RagDocumentRecord = {
    id: docId,
    schemaVersion: RAG_SCHEMA_VERSION,
    knowledgeLayer: 'rag_document',
    isModelTraining: false,
    title,
    fileName: nameCheck.sanitized,
    mimeType,
    extension: nameCheck.extension,
    sizeBytes: rawBytes,
    contentHash,
    tags,
    privacyScope,
    allowCloudUpload,
    indexingStatus: 'pending',
    chunkCount: chunked.chunks.length,
    vectorCount: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const chunks: RagChunkRecord[] = chunked.chunks.map((c, idx) => ({
    id: `${docId}-c${idx}`,
    documentId: docId,
    chunkIndex: idx,
    text: c.text,
    charStart: c.charStart,
    charEnd: c.charEnd,
    tokenEstimate: estimateTokens(c.text),
    contentHash: computeContentHash(c.text),
    tags: [...tags],
    privacyScope,
    allowCloudUpload,
  }));

  return {
    ok: true,
    document,
    chunks,
  };
}
