/**
 * NEXUS Phase 5.0 — Visual & Multimodal Memory Integration Helper
 *
 * Extends the existing Phase 4.5 Memory Intelligence Engine (`memoryEngine.ts`)
 * rather than creating a second database.
 *
 * Guarantees:
 *   - Explicit user confirmation required before saving visual memories
 *   - Never stores raw base64 image payloads inside localStorage/Memory Vault
 *   - Scrubs credentials/tokens/OTPs/cards from OCR text before saving
 *   - Detects duplicate image/document fingerprints and updates existing records cleanly
 *   - Links visual entries to conversationId + searchable OCR snippets & tags
 */

import type { MemoryEntry, VisualMemoryMetadata } from '../../core/types.ts';
import { ingestMemoryCandidates, retrieveMemoriesForTask } from '../memory/memoryEngine.ts';
import type { MemoryCandidate, MemoryIngestionReport } from '../memory/memoryTypes.ts';
import { scrubSensitiveVisualText } from './multimodalValidation.ts';

export interface SaveVisualMemoryParams {
  existingEntries: MemoryEntry[];
  title: string;
  summary: string;
  extractedText?: string;
  sourceKind: VisualMemoryMetadata['sourceKind'];
  mimeType: string;
  width?: number;
  height?: number;
  fingerprint: string;
  documentName?: string;
  conversationId?: string;
  tags?: string[];
  pinned?: boolean;
  /** Must be true — never silently auto-save visual memories without user confirmation. */
  userConfirmed: boolean;
}

export function findDuplicateVisualMemory(
  entries: MemoryEntry[],
  fingerprint: string
): MemoryEntry | undefined {
  if (!fingerprint.trim()) return undefined;
  return entries.find(
    (e) => !e.supersededById && e.visualMetadata?.fingerprint === fingerprint.trim()
  );
}

export function saveConfirmedVisualMemory(params: SaveVisualMemoryParams): {
  ok: boolean;
  reason?: string;
  redacted?: boolean;
  redactedWarnings?: string[];
  report?: MemoryIngestionReport;
} {
  if (!params.userConfirmed) {
    return {
      ok: false,
      reason: 'Explicit user confirmation is required before saving visual or screenshot memory.',
    };
  }

  const summaryClean = scrubSensitiveVisualText(params.summary.trim());
  const ocrClean = scrubSensitiveVisualText((params.extractedText ?? '').trim());
  const warnings = Array.from(new Set([...summaryClean.warnings, ...ocrClean.warnings]));
  const redacted = summaryClean.redacted || ocrClean.redacted;

  if (!summaryClean.text && !ocrClean.text) {
    return {
      ok: false,
      reason: 'Visual memory content was empty or completely blocked by privacy filter.',
      redacted,
      redactedWarnings: warnings,
    };
  }

  const ocrSnippet = ocrClean.text ? ocrClean.text.slice(0, 900) : '';
  const combinedContent = [
    summaryClean.text,
    ocrSnippet ? `Extracted OCR Text:\n${ocrSnippet}` : '',
    params.documentName ? `Document: ${params.documentName}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 2200);

  const candidate: MemoryCandidate = {
    title: params.title.trim().slice(0, 120) || 'Visual Note',
    content: combinedContent,
    category: 'vision',
    memoryLayer: 'episodic',
    factStatus: 'confirmed-fact',
    expirationPolicy: 'never',
    importance: params.pinned ? 9 : 7,
    confidence: 0.9,
    source: 'user',
    pinned: Boolean(params.pinned),
    conversationId: params.conversationId,
    tags: Array.from(
      new Set([
        'visual',
        params.sourceKind,
        ...(params.documentName ? ['document'] : []),
        ...(ocrSnippet ? ['ocr'] : []),
        ...(params.tags ?? []),
      ])
    ).slice(0, 12),
    visualMetadata: {
      sourceKind: params.sourceKind,
      mimeType: params.mimeType,
      width: params.width,
      height: params.height,
      fingerprint: params.fingerprint,
      ocrText: ocrSnippet || undefined,
      documentName: params.documentName,
      conversationId: params.conversationId,
      userConfirmed: true,
    },
  };

  const report = ingestMemoryCandidates(params.existingEntries, [candidate], {
    allowLowValue: true,
  });

  if (report.blockedSensitive.length > 0 && report.accepted.length === 0 && report.mergedDuplicates.length === 0) {
    return {
      ok: false,
      reason: report.blockedSensitive[0].reason,
      redacted: true,
      redactedWarnings: warnings,
      report,
    };
  }

  return {
    ok: true,
    redacted,
    redactedWarnings: warnings,
    report,
  };
}

export function searchVisualMemories(
  entries: MemoryEntry[],
  query: string,
  conversationId?: string
): MemoryEntry[] {
  const visualOnly = entries.filter((e) => e.category === 'vision' || Boolean(e.visualMetadata));
  if (!query.trim()) {
    return [...visualOnly].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  const retrieved = retrieveMemoriesForTask(visualOnly, {
    query,
    conversationId,
    limit: 20,
    minScore: 0.05,
    includeWorkingMemory: false,
  });
  return retrieved.items.map((item) => item.entry);
}
