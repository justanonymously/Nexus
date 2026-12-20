/**
 * NEXUS Phase 5.6 — Dataset Creation, Management & Export Service
 *
 * Strictly local-only by default. Zero network calls. Zero training execution.
 * Never modifies or deletes source feedback records.
 */

import type { FeedbackRecord } from '../feedback/feedbackTypes.ts';
import {
  LOCAL_GEMMA_MODEL_FILE_NAME,
  LOCAL_GEMMA_MODEL_ID,
  LOCAL_GEMMA_RUNTIME_VERSION,
} from '../ai/providers/localGemmaTypes.ts';
import {
  cleanAndValidateExampleText,
  computeExampleHash,
  evaluateDatasetCloudSharePolicy,
} from './datasetPrivacy.ts';
import {
  assignGroupedSplits,
  buildEvaluationSetFromTestSplit,
  deriveExampleGroupKey,
  verifySplitLeakage,
} from './datasetSplitter.ts';
import {
  computeDatasetChecksum,
  createDefaultDatasetDriver,
  createEmptyDatasetSnapshot,
  parseAndRecoverDatasetSnapshot,
  type DatasetStorageDriver,
} from './datasetStore.ts';
import {
  DATASET_SCHEMA_VERSION,
  DEFAULT_DATASET_SPLIT_CONFIG,
  DEFAULT_DATASET_STORAGE_LIMITS,
  type DatasetErrorCode,
  type DatasetExampleKind,
  type DatasetExampleRecord,
  type DatasetExportFormat,
  type DatasetIntegrityReport,
  type DatasetPrivacyScope,
  type DatasetSplitConfig,
  type DatasetSplitName,
  type DatasetStats,
  type DatasetStatusSnapshot,
  type DatasetStorageLimits,
  type DatasetStoreSnapshot,
  type DatasetVersionRecord,
  type EvaluationBenchmarkRecord,
  type EvaluationCategory,
  type FineTuningModelVersionMetadata,
} from './datasetTypes.ts';
import {
  getGemmaFineTuningCompatibilityReport,
  type FineTuningCompatibilityReport,
} from './fineTuningCompatibility.ts';

export interface DatasetMutationFailure {
  ok: false;
  errorCode: DatasetErrorCode;
  message: string;
}

export interface FeedbackIngestionCandidate {
  feedback: FeedbackRecord;
  /** Original prompt/context supplied explicitly by caller (never auto-copied from raw transcripts). */
  inputPrompt: string;
  /** Explicit target completion if not already carried by feedback.correction / preferredAnswer. */
  targetOutput?: string;
  /** Optional rejected baseline output (for DPO/correction pairs). */
  rejectedOutput?: string;
  evaluationCategories?: EvaluationCategory[];
}

export interface FeedbackIngestionSummary {
  ok: true;
  dataset: DatasetVersionRecord;
  addedCount: number;
  skipped: Array<{
    sourceFeedbackId: string;
    reasonCode: DatasetErrorCode;
    reason: string;
  }>;
}

export interface DatasetExportResult {
  ok: true;
  format: DatasetExportFormat;
  datasetId: string;
  version: string;
  recordCount: number;
  checksum: string;
  content: string;
  privacyScope: DatasetPrivacyScope;
  externalUploadAuthorized: boolean;
}

const DEFAULT_EVAL_CATEGORIES_BY_KIND: Record<DatasetExampleKind, EvaluationCategory[]> = {
  positive: ['response_accuracy', 'context_relevance'],
  correction: ['response_accuracy', 'instruction_following', 'regression'],
  preferred_answer: ['instruction_following', 'context_relevance'],
  task_success: ['task_completion', 'regression'],
};

const ELIGIBLE_FEEDBACK_MAP: Record<string, DatasetExampleKind | null> = {
  positive: 'positive',
  correction: 'correction',
  preferred_answer: 'preferred_answer',
  task_success: 'task_success',
  negative: null,
  task_failure: null,
};

function sanitizeCategories(
  input: EvaluationCategory[] | undefined,
  kind: DatasetExampleKind
): EvaluationCategory[] {
  const valid = new Set<EvaluationCategory>([
    'response_accuracy',
    'instruction_following',
    'context_relevance',
    'task_completion',
    'privacy_compliance',
    'regression',
  ]);
  const base = input && input.length > 0 ? input.filter((c) => valid.has(c)) : [];
  if (base.length > 0) return Array.from(new Set(base));
  return [...DEFAULT_EVAL_CATEGORIES_BY_KIND[kind]];
}

export interface DatasetManagerOptions {
  driver?: DatasetStorageDriver;
  limits?: DatasetStorageLimits;
}

export class DatasetManagerService {
  private readonly driver: DatasetStorageDriver;
  private readonly limits: DatasetStorageLimits;
  private snapshot: DatasetStoreSnapshot = createEmptyDatasetSnapshot();
  private initialized = false;
  private recoveredFromCorruption = false;

  constructor(options: DatasetManagerOptions = {}) {
    this.driver = options.driver ?? createDefaultDatasetDriver();
    this.limits = options.limits ?? DEFAULT_DATASET_STORAGE_LIMITS;
  }

  async init(): Promise<DatasetStatusSnapshot> {
    if (this.initialized) return this.getStatus();
    const raw = await this.driver.load().catch(() => null);
    const recovered = parseAndRecoverDatasetSnapshot(raw);
    this.snapshot = recovered.snapshot;
    this.recoveredFromCorruption = recovered.recoveredFromCorruption;
    this.initialized = true;
    if (recovered.recoveredFromCorruption || recovered.droppedEntries > 0) {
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

  private refreshChecksum(ds: DatasetVersionRecord): void {
    ds.checksum = computeDatasetChecksum(ds.examples);
    ds.updatedAt = new Date().toISOString();
  }

  async getStatus(): Promise<DatasetStatusSnapshot> {
    await this.ensureInit();
    let totalExamples = 0;
    let approvedExamples = 0;
    for (const ds of this.snapshot.datasets) {
      totalExamples += ds.examples.length;
      approvedExamples += ds.examples.filter((e) => e.approvalStatus === 'approved').length;
    }
    return {
      schemaVersion: DATASET_SCHEMA_VERSION,
      knowledgeLayer: 'training_dataset',
      backend: this.driver.backend,
      datasetCount: this.snapshot.datasets.length,
      totalExamples,
      approvedExamples,
      modelVersionMetadataCount: this.snapshot.modelVersions.length,
      trainingExecuted: false,
      recoveredFromCorruption: this.recoveredFromCorruption,
    };
  }

  getCompatibilityReport(): FineTuningCompatibilityReport {
    return getGemmaFineTuningCompatibilityReport();
  }

  async createDataset(params: {
    name: string;
    version: string;
    description?: string;
    privacyScope?: DatasetPrivacyScope;
    allowCloudUpload?: boolean;
    splitConfig?: Partial<DatasetSplitConfig>;
  }): Promise<{ ok: true; dataset: DatasetVersionRecord } | DatasetMutationFailure> {
    await this.ensureInit();
    if (this.snapshot.datasets.length >= this.limits.maxDatasets) {
      return {
        ok: false,
        errorCode: 'MAX_LIMIT_REACHED',
        message: `Dataset limit reached (${this.limits.maxDatasets}).`,
      };
    }

    const name = params.name.trim();
    const version = params.version.trim();
    if (!name || !version) {
      return {
        ok: false,
        errorCode: 'MALFORMED_EXAMPLE',
        message: 'Dataset name and version are required.',
      };
    }
    const dup = this.snapshot.datasets.find(
      (d) => d.name.toLowerCase() === name.toLowerCase() && d.version === version
    );
    if (dup) {
      return {
        ok: false,
        errorCode: 'DUPLICATE_DATASET',
        message: `Dataset "${name}" version "${version}" already exists.`,
      };
    }

    const privacyScope: DatasetPrivacyScope = params.privacyScope ?? 'local-only';
    const allowCloudUpload =
      privacyScope === 'cloud-authorized' ? Boolean(params.allowCloudUpload) : false;
    const nowIso = new Date().toISOString();
    const id = `ds-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

    const ds: DatasetVersionRecord = {
      id,
      schemaVersion: DATASET_SCHEMA_VERSION,
      knowledgeLayer: 'training_dataset',
      version,
      name: name.slice(0, 120),
      description: (params.description ?? '').trim().slice(0, 400),
      privacyScope,
      allowCloudUpload,
      examples: [],
      splitConfig: {
        trainRatio: params.splitConfig?.trainRatio ?? DEFAULT_DATASET_SPLIT_CONFIG.trainRatio,
        validationRatio:
          params.splitConfig?.validationRatio ?? DEFAULT_DATASET_SPLIT_CONFIG.validationRatio,
        testRatio: params.splitConfig?.testRatio ?? DEFAULT_DATASET_SPLIT_CONFIG.testRatio,
        seed: params.splitConfig?.seed ?? DEFAULT_DATASET_SPLIT_CONFIG.seed,
      },
      checksum: computeDatasetChecksum([]),
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.snapshot.datasets.push(ds);
    await this.persist();
    return { ok: true, dataset: structuredClone(ds) };
  }

  async listDatasets(): Promise<DatasetVersionRecord[]> {
    await this.ensureInit();
    return this.snapshot.datasets.map((d) => structuredClone(d));
  }

  async getDataset(datasetId: string): Promise<DatasetVersionRecord | null> {
    await this.ensureInit();
    const found = this.snapshot.datasets.find((d) => d.id === datasetId);
    return found ? structuredClone(found) : null;
  }

  /**
   * Ingests dataset examples ONLY from explicitly approved, eligible feedback
   * records. Never mutates or deletes the source feedback records.
   */
  async ingestFromFeedback(
    datasetId: string,
    candidates: readonly FeedbackIngestionCandidate[],
    options: {
      userApprovedFeedbackIds: readonly string[];
      autoApproveExamples?: boolean;
    }
  ): Promise<FeedbackIngestionSummary | DatasetMutationFailure> {
    await this.ensureInit();
    const ds = this.snapshot.datasets.find((d) => d.id === datasetId);
    if (!ds) {
      return { ok: false, errorCode: 'NOT_FOUND', message: `Dataset "${datasetId}" not found.` };
    }

    const approvedSet = new Set(options.userApprovedFeedbackIds);
    const existingHashes = new Set(ds.examples.map((e) => e.contentHash));
    const skipped: FeedbackIngestionSummary['skipped'] = [];
    let addedCount = 0;

    for (const cand of candidates) {
      const fb = cand.feedback;
      if (!fb || !fb.id) {
        skipped.push({
          sourceFeedbackId: 'unknown',
          reasonCode: 'MISSING_PROVENANCE',
          reason: 'Candidate is missing a valid source feedback record ID.',
        });
        continue;
      }

      if (ds.examples.length >= this.limits.maxExamplesPerDataset) {
        skipped.push({
          sourceFeedbackId: fb.id,
          reasonCode: 'MAX_LIMIT_REACHED',
          reason: `Dataset example cap (${this.limits.maxExamplesPerDataset}) reached.`,
        });
        continue;
      }

      // Strict explicit approval requirement
      if (!approvedSet.has(fb.id)) {
        skipped.push({
          sourceFeedbackId: fb.id,
          reasonCode: 'APPROVAL_REQUIRED',
          reason: 'Feedback record was not explicitly approved for dataset inclusion.',
        });
        continue;
      }

      const kind = ELIGIBLE_FEEDBACK_MAP[fb.category] ?? null;
      if (!kind) {
        skipped.push({
          sourceFeedbackId: fb.id,
          reasonCode: 'INELIGIBLE_CATEGORY',
          reason: `Feedback category "${fb.category}" cannot be added directly without a correction or preferred answer.`,
        });
        continue;
      }

      const rawTarget =
        cand.targetOutput ??
        (kind === 'correction'
          ? fb.correction
          : kind === 'preferred_answer'
            ? fb.preferredAnswer
            : undefined);

      const promptClean = cleanAndValidateExampleText(
        cand.inputPrompt,
        'inputPrompt',
        this.limits.maxTextLength
      );
      if (!promptClean.ok) {
        skipped.push({
          sourceFeedbackId: fb.id,
          reasonCode: promptClean.errorCode,
          reason: promptClean.message,
        });
        continue;
      }

      const targetClean = cleanAndValidateExampleText(
        rawTarget,
        'targetOutput',
        this.limits.maxTextLength
      );
      if (!targetClean.ok) {
        skipped.push({
          sourceFeedbackId: fb.id,
          reasonCode: targetClean.errorCode,
          reason: targetClean.message,
        });
        continue;
      }

      let rejectedCleanText: string | undefined;
      const redactedFields: string[] = [];
      if (promptClean.redacted) redactedFields.push('inputPrompt');
      if (targetClean.redacted) redactedFields.push('targetOutput');

      if (cand.rejectedOutput && cand.rejectedOutput.trim().length > 0) {
        const rejClean = cleanAndValidateExampleText(
          cand.rejectedOutput,
          'rejectedOutput',
          this.limits.maxTextLength
        );
        if (!rejClean.ok) {
          skipped.push({
            sourceFeedbackId: fb.id,
            reasonCode: rejClean.errorCode,
            reason: rejClean.message,
          });
          continue;
        }
        rejectedCleanText = rejClean.text;
        if (rejClean.redacted) redactedFields.push('rejectedOutput');
      }

      const contentHash = computeExampleHash(promptClean.text, targetClean.text);
      if (existingHashes.has(contentHash)) {
        skipped.push({
          sourceFeedbackId: fb.id,
          reasonCode: 'DUPLICATE_EXAMPLE',
          reason: 'Duplicate example content already exists in this dataset.',
        });
        continue;
      }

      const nowIso = new Date().toISOString();
      const groupKey = deriveExampleGroupKey({
        sourceConversationId: fb.conversationId,
        taskType: fb.taskType,
        inputPrompt: promptClean.text,
      });

      const example: DatasetExampleRecord = {
        id: `ex-${Date.now().toString(36)}-${contentHash}`,
        schemaVersion: DATASET_SCHEMA_VERSION,
        knowledgeLayer: 'training_dataset',
        sourceLayer: 'feedback_learning',
        sourceFeedbackId: fb.id,
        sourceConversationId: fb.conversationId,
        sourceResponseId: fb.responseId,
        groupKey,
        kind,
        taskType: fb.taskType,
        providerId: fb.providerId,
        modelId: fb.modelId,
        inputPrompt: promptClean.text,
        targetOutput: targetClean.text,
        rejectedOutput: rejectedCleanText,
        qualityNote: fb.explanation ? fb.explanation.slice(0, 240) : undefined,
        redactedFields,
        contentHash,
        approvalStatus: options.autoApproveExamples ? 'approved' : 'pending',
        evaluationCategories: sanitizeCategories(cand.evaluationCategories, kind),
        privacyScope: 'local-only',
        allowCloudUpload: false,
        createdAt: nowIso,
        updatedAt: nowIso,
        decidedAt: options.autoApproveExamples ? nowIso : undefined,
      };

      ds.examples.push(example);
      existingHashes.add(contentHash);
      addedCount += 1;
    }

    if (addedCount > 0) {
      ds.splitReport = undefined; // force fresh split after membership change
      this.refreshChecksum(ds);
      await this.persist();
    }

    return {
      ok: true,
      dataset: structuredClone(ds),
      addedCount,
      skipped,
    };
  }

  async approveExample(
    datasetId: string,
    exampleId: string
  ): Promise<{ ok: true; example: DatasetExampleRecord } | DatasetMutationFailure> {
    await this.ensureInit();
    const ds = this.snapshot.datasets.find((d) => d.id === datasetId);
    if (!ds) return { ok: false, errorCode: 'NOT_FOUND', message: 'Dataset not found.' };
    const ex = ds.examples.find((e) => e.id === exampleId);
    if (!ex) return { ok: false, errorCode: 'NOT_FOUND', message: 'Example not found.' };

    ex.approvalStatus = 'approved';
    ex.decidedAt = new Date().toISOString();
    ex.updatedAt = ex.decidedAt;
    this.refreshChecksum(ds);
    await this.persist();
    return { ok: true, example: structuredClone(ex) };
  }

  async rejectExample(
    datasetId: string,
    exampleId: string
  ): Promise<{ ok: true; example: DatasetExampleRecord } | DatasetMutationFailure> {
    await this.ensureInit();
    const ds = this.snapshot.datasets.find((d) => d.id === datasetId);
    if (!ds) return { ok: false, errorCode: 'NOT_FOUND', message: 'Dataset not found.' };
    const ex = ds.examples.find((e) => e.id === exampleId);
    if (!ex) return { ok: false, errorCode: 'NOT_FOUND', message: 'Example not found.' };

    ex.approvalStatus = 'rejected';
    ex.split = undefined;
    ex.decidedAt = new Date().toISOString();
    ex.updatedAt = ex.decidedAt;
    this.refreshChecksum(ds);
    await this.persist();
    return { ok: true, example: structuredClone(ex) };
  }

  async removeExample(
    datasetId: string,
    exampleId: string
  ): Promise<{ removed: boolean }> {
    await this.ensureInit();
    const ds = this.snapshot.datasets.find((d) => d.id === datasetId);
    if (!ds) return { removed: false };
    const before = ds.examples.length;
    ds.examples = ds.examples.filter((e) => e.id !== exampleId);
    const removed = ds.examples.length !== before;
    if (removed) {
      ds.splitReport = undefined;
      this.refreshChecksum(ds);
      await this.persist();
    }
    return { removed };
  }

  async splitDataset(
    datasetId: string,
    config?: Partial<DatasetSplitConfig>
  ): Promise<{ ok: true; dataset: DatasetVersionRecord } | DatasetMutationFailure> {
    await this.ensureInit();
    const ds = this.snapshot.datasets.find((d) => d.id === datasetId);
    if (!ds) return { ok: false, errorCode: 'NOT_FOUND', message: 'Dataset not found.' };

    const mergedConfig: DatasetSplitConfig = {
      trainRatio: config?.trainRatio ?? ds.splitConfig.trainRatio,
      validationRatio: config?.validationRatio ?? ds.splitConfig.validationRatio,
      testRatio: config?.testRatio ?? ds.splitConfig.testRatio,
      seed: config?.seed ?? ds.splitConfig.seed,
    };

    const result = assignGroupedSplits(ds.examples, mergedConfig);
    if (!result.ok) {
      return {
        ok: false,
        errorCode:
          ds.examples.filter((e) => e.approvalStatus === 'approved').length === 0
            ? 'NO_APPROVED_EXAMPLES'
            : 'INVALID_SPLIT_CONFIG',
        message: result.message,
      };
    }

    ds.examples = result.examples;
    ds.splitConfig = mergedConfig;
    ds.splitReport = result.report;
    this.refreshChecksum(ds);
    await this.persist();
    return { ok: true, dataset: structuredClone(ds) };
  }

  async getEvaluationSet(datasetId: string): Promise<EvaluationBenchmarkRecord[]> {
    await this.ensureInit();
    const ds = this.snapshot.datasets.find((d) => d.id === datasetId);
    if (!ds) return [];
    return buildEvaluationSetFromTestSplit(ds.examples, ds.id, ds.version);
  }

  async getDatasetStats(datasetId: string): Promise<DatasetStats | null> {
    await this.ensureInit();
    const ds = this.snapshot.datasets.find((d) => d.id === datasetId);
    if (!ds) return null;

    const byKind: Record<string, number> = {};
    const bySplit: DatasetStats['bySplit'] = {
      train: 0,
      validation: 0,
      test: 0,
      unassigned: 0,
    };
    const groups = new Set<string>();
    let approved = 0;
    let pending = 0;
    let rejected = 0;
    let redacted = 0;

    for (const ex of ds.examples) {
      byKind[ex.kind] = (byKind[ex.kind] ?? 0) + 1;
      groups.add(ex.groupKey);
      if (ex.redactedFields.length > 0) redacted += 1;
      if (ex.approvalStatus === 'approved') approved += 1;
      else if (ex.approvalStatus === 'pending') pending += 1;
      else rejected += 1;

      if (ex.split) bySplit[ex.split] += 1;
      else bySplit.unassigned += 1;
    }

    return {
      datasetId: ds.id,
      version: ds.version,
      totalExamples: ds.examples.length,
      approvedExamples: approved,
      pendingExamples: pending,
      rejectedExamples: rejected,
      byKind,
      bySplit,
      redactedExampleCount: redacted,
      uniqueGroups: groups.size,
      checksum: ds.checksum,
    };
  }

  async validateDatasetIntegrity(datasetId: string): Promise<DatasetIntegrityReport | null> {
    await this.ensureInit();
    const ds = this.snapshot.datasets.find((d) => d.id === datasetId);
    if (!ds) return null;

    const issues: string[] = [];
    const expectedChecksum = computeDatasetChecksum(ds.examples);
    const checksumMatch = ds.checksum === expectedChecksum;
    if (!checksumMatch) {
      issues.push(`Checksum mismatch (stored ${ds.checksum}, computed ${expectedChecksum}).`);
    }

    const missingProvenanceIds: string[] = [];
    const malformedExampleIds: string[] = [];
    const hashCounts = new Map<string, number>();

    for (const ex of ds.examples) {
      if (!ex.sourceFeedbackId || !ex.sourceFeedbackId.trim()) {
        missingProvenanceIds.push(ex.id);
      }
      if (!ex.inputPrompt.trim() || !ex.targetOutput.trim()) {
        malformedExampleIds.push(ex.id);
      }
      hashCounts.set(ex.contentHash, (hashCounts.get(ex.contentHash) ?? 0) + 1);
    }

    const duplicateHashes = Array.from(hashCounts.entries())
      .filter(([, count]) => count > 1)
      .map(([hash]) => hash);

    if (missingProvenanceIds.length > 0) {
      issues.push(`${missingProvenanceIds.length} example(s) missing sourceFeedbackId provenance.`);
    }
    if (malformedExampleIds.length > 0) {
      issues.push(`${malformedExampleIds.length} malformed example(s) detected.`);
    }
    if (duplicateHashes.length > 0) {
      issues.push(`${duplicateHashes.length} duplicate content hash(es) detected.`);
    }

    const leakage = verifySplitLeakage(ds.examples);
    if (leakage.leakageDetected) {
      issues.push(`Split data leakage detected across groups: ${leakage.leakageGroupKeys.join(', ')}.`);
    }

    return {
      valid: issues.length === 0,
      datasetId: ds.id,
      version: ds.version,
      totalExamples: ds.examples.length,
      approvedCount: ds.examples.filter((e) => e.approvalStatus === 'approved').length,
      checksumMatch,
      missingProvenanceIds,
      duplicateHashes,
      malformedExampleIds,
      leakageGroupKeys: leakage.leakageGroupKeys,
      issues,
    };
  }

  /**
   * Exports ONLY approved examples as a local string. Never uploads anywhere.
   */
  async exportDataset(
    datasetId: string,
    format: DatasetExportFormat,
    options?: {
      splitFilter?: DatasetSplitName;
      userApprovedExternalUpload?: boolean;
    }
  ): Promise<DatasetExportResult | DatasetMutationFailure> {
    await this.ensureInit();
    const ds = this.snapshot.datasets.find((d) => d.id === datasetId);
    if (!ds) return { ok: false, errorCode: 'NOT_FOUND', message: 'Dataset not found.' };

    const approved = ds.examples.filter(
      (e) =>
        e.approvalStatus === 'approved' &&
        (!options?.splitFilter || e.split === options.splitFilter)
    );
    if (approved.length === 0) {
      return {
        ok: false,
        errorCode: 'NO_APPROVED_EXAMPLES',
        message: 'No approved examples available for export.',
      };
    }

    const policy = evaluateDatasetCloudSharePolicy({
      privacyScope: ds.privacyScope,
      allowCloudUpload: ds.allowCloudUpload,
      userApprovedUpload: options?.userApprovedExternalUpload,
    });

    let content: string;
    if (format === 'jsonl_sft') {
      content = approved
        .map((e) =>
          JSON.stringify({
            prompt: e.inputPrompt,
            completion: e.targetOutput,
            split: e.split ?? 'unassigned',
            provenance: {
              datasetId: ds.id,
              datasetVersion: ds.version,
              exampleId: e.id,
              sourceFeedbackId: e.sourceFeedbackId,
            },
          })
        )
        .join('\n');
    } else if (format === 'jsonl_chat') {
      content = approved
        .map((e) =>
          JSON.stringify({
            messages: [
              { role: 'user', content: e.inputPrompt },
              { role: 'assistant', content: e.targetOutput },
            ],
            split: e.split ?? 'unassigned',
            provenance: {
              datasetId: ds.id,
              datasetVersion: ds.version,
              exampleId: e.id,
              sourceFeedbackId: e.sourceFeedbackId,
            },
          })
        )
        .join('\n');
    } else if (format === 'jsonl_dpo') {
      const pairs = approved.filter((e) => Boolean(e.rejectedOutput));
      if (pairs.length === 0) {
        return {
          ok: false,
          errorCode: 'NO_APPROVED_EXAMPLES',
          message: 'No approved examples contain rejectedOutput for DPO export.',
        };
      }
      content = pairs
        .map((e) =>
          JSON.stringify({
            prompt: e.inputPrompt,
            chosen: e.targetOutput,
            rejected: e.rejectedOutput,
            split: e.split ?? 'unassigned',
            provenance: {
              datasetId: ds.id,
              datasetVersion: ds.version,
              exampleId: e.id,
              sourceFeedbackId: e.sourceFeedbackId,
            },
          })
        )
        .join('\n');
    } else {
      content = JSON.stringify(
        {
          format: 'nexus_dataset_archive_v1',
          schemaVersion: DATASET_SCHEMA_VERSION,
          knowledgeLayer: 'training_dataset',
          checksum: computeDatasetChecksum(approved),
          dataset: {
            id: ds.id,
            name: ds.name,
            version: ds.version,
            description: ds.description,
            privacyScope: ds.privacyScope,
            splitConfig: ds.splitConfig,
            splitReport: ds.splitReport,
            examples: approved,
          },
        },
        null,
        2
      );
    }

    return {
      ok: true,
      format,
      datasetId: ds.id,
      version: ds.version,
      recordCount:
        format === 'jsonl_dpo'
          ? approved.filter((e) => Boolean(e.rejectedOutput)).length
          : approved.length,
      checksum: computeDatasetChecksum(approved),
      content,
      privacyScope: ds.privacyScope,
      externalUploadAuthorized: policy.allowed,
    };
  }

  /**
   * Validates and imports a local JSON archive, enforcing checksum verification,
   * provenance, secret/PII cleaning, duplicate rejection, and local-only default.
   */
  async importDatasetArchive(
    serializedJson: string
  ): Promise<{ ok: true; dataset: DatasetVersionRecord } | DatasetMutationFailure> {
    await this.ensureInit();
    let parsed: unknown;
    try {
      parsed = JSON.parse(serializedJson);
    } catch {
      return {
        ok: false,
        errorCode: 'INVALID_ARCHIVE',
        message: 'Malformed JSON archive cannot be imported.',
      };
    }

    if (!parsed || typeof parsed !== 'object') {
      return { ok: false, errorCode: 'INVALID_ARCHIVE', message: 'Invalid archive payload.' };
    }

    const archive = parsed as {
      format?: string;
      checksum?: string;
      dataset?: Partial<DatasetVersionRecord>;
    };
    if (
      archive.format !== 'nexus_dataset_archive_v1' ||
      !archive.dataset ||
      typeof archive.dataset.name !== 'string' ||
      typeof archive.dataset.version !== 'string' ||
      !Array.isArray(archive.dataset.examples)
    ) {
      return {
        ok: false,
        errorCode: 'INVALID_ARCHIVE',
        message: 'Archive does not match nexus_dataset_archive_v1 format.',
      };
    }

    const computed = computeDatasetChecksum(archive.dataset.examples as DatasetExampleRecord[]);
    if (archive.checksum && archive.checksum !== computed) {
      return {
        ok: false,
        errorCode: 'CHECKSUM_MISMATCH',
        message: `Archive checksum mismatch (expected ${archive.checksum}, got ${computed}).`,
      };
    }

    const cleanedExamples: DatasetExampleRecord[] = [];
    const seenHashes = new Set<string>();
    for (const ex of archive.dataset.examples) {
      if (!ex || typeof ex.sourceFeedbackId !== 'string' || !ex.sourceFeedbackId.trim()) {
        return {
          ok: false,
          errorCode: 'MISSING_PROVENANCE',
          message: 'Imported archive contains an example missing sourceFeedbackId provenance.',
        };
      }
      const pClean = cleanAndValidateExampleText(ex.inputPrompt, 'inputPrompt', this.limits.maxTextLength);
      if (!pClean.ok) return pClean;
      const tClean = cleanAndValidateExampleText(ex.targetOutput, 'targetOutput', this.limits.maxTextLength);
      if (!tClean.ok) return tClean;

      const hash = computeExampleHash(pClean.text, tClean.text);
      if (seenHashes.has(hash)) {
        return {
          ok: false,
          errorCode: 'DUPLICATE_EXAMPLE',
          message: 'Imported archive contains duplicate examples.',
        };
      }
      seenHashes.add(hash);

      cleanedExamples.push({
        ...ex,
        schemaVersion: DATASET_SCHEMA_VERSION,
        knowledgeLayer: 'training_dataset',
        sourceLayer: 'feedback_learning',
        inputPrompt: pClean.text,
        targetOutput: tClean.text,
        contentHash: hash,
        privacyScope: 'local-only', // Always re-lock imported archives to local-only
        allowCloudUpload: false,
      });
    }

    const nowIso = new Date().toISOString();
    const id = `ds-imp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const ds: DatasetVersionRecord = {
      id,
      schemaVersion: DATASET_SCHEMA_VERSION,
      knowledgeLayer: 'training_dataset',
      version: archive.dataset.version,
      name: archive.dataset.name,
      description: archive.dataset.description ?? '',
      privacyScope: 'local-only',
      allowCloudUpload: false,
      examples: cleanedExamples,
      splitConfig: archive.dataset.splitConfig ?? { ...DEFAULT_DATASET_SPLIT_CONFIG },
      splitReport: archive.dataset.splitReport,
      checksum: computeDatasetChecksum(cleanedExamples),
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.snapshot.datasets.push(ds);
    await this.persist();
    return { ok: true, dataset: structuredClone(ds) };
  }

  /**
   * Creates Phase 5.6 metadata stub for future external fine-tuning.
   * Does NOT execute training, evaluate models, or modify installed Gemma weights.
   */
  async createModelVersionMetadata(
    datasetId: string,
    params: {
      method: 'lora' | 'qlora' | 'full';
      epochs?: number;
      learningRate?: number;
      batchSize?: number;
      loraRank?: number;
    }
  ): Promise<{ ok: true; metadata: FineTuningModelVersionMetadata } | DatasetMutationFailure> {
    await this.ensureInit();
    const ds = this.snapshot.datasets.find((d) => d.id === datasetId);
    if (!ds) return { ok: false, errorCode: 'NOT_FOUND', message: 'Dataset not found.' };

    const heldOutTestCount = ds.examples.filter(
      (e) => e.approvalStatus === 'approved' && e.split === 'test'
    ).length;

    const metadata: FineTuningModelVersionMetadata = {
      id: `mv-${Date.now().toString(36)}-${ds.checksum.slice(0, 6)}`,
      schemaVersion: DATASET_SCHEMA_VERSION,
      baseModelId: LOCAL_GEMMA_MODEL_ID,
      baseModelRuntime: `litertlm-android:${LOCAL_GEMMA_RUNTIME_VERSION}`,
      baseModelFormat: LOCAL_GEMMA_MODEL_FILE_NAME,
      datasetId: ds.id,
      datasetVersion: ds.version,
      datasetChecksum: ds.checksum,
      trainingConfig: {
        method: params.method,
        epochs: params.epochs,
        learningRate: params.learningRate,
        batchSize: params.batchSize,
        loraRank: params.loraRank,
      },
      fineTuningStatus: 'external_required',
      modelArtifactRef: null,
      evaluationResults: {
        status: 'not_run',
        heldOutTestCount,
        note: 'Evaluation execution, promotion, and rollback are deferred to Phase 5.7. No training was executed.',
      },
      trainingExecuted: false,
      autoReplacedBaseModel: false,
      createdAt: new Date().toISOString(),
    };

    this.snapshot.modelVersions.push(metadata);
    await this.persist();
    return { ok: true, metadata: structuredClone(metadata) };
  }

  async listModelVersionMetadata(): Promise<FineTuningModelVersionMetadata[]> {
    await this.ensureInit();
    return this.snapshot.modelVersions.map((m) => structuredClone(m));
  }

  async deleteDataset(datasetId: string): Promise<{ removed: boolean }> {
    await this.ensureInit();
    const before = this.snapshot.datasets.length;
    this.snapshot.datasets = this.snapshot.datasets.filter((d) => d.id !== datasetId);
    const removed = this.snapshot.datasets.length !== before;
    if (removed) {
      await this.persist();
    }
    return { removed };
  }

  async clearAll(): Promise<void> {
    this.snapshot = createEmptyDatasetSnapshot();
    this.recoveredFromCorruption = false;
    this.initialized = true;
    await this.driver.clear();
  }
}
