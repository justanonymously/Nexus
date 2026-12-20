/**
 * NEXUS Phase 5.7 — Model Version Registry, Controlled Promotion & Rollback Service
 *
 * Guarantees:
 *   - Never auto-promotes candidates or silently replaces the active stable model.
 *   - Enforces evaluation gates, compatibility checks, and explicit user approval.
 *   - Preserves the last known stable model and full audit trail.
 *   - Rollback validates compatibility & usability BEFORE switching and restores
 *     model selection/configuration ONLY (never modifies weights or deletes data).
 *   - Integrates cleanly alongside the existing `ModelRegistry` without replacing it.
 */

import type { ModelRegistry } from '../ai/providers/modelRegistry.ts';
import type { ProviderId } from '../ai/providers/providerTypes.ts';
import type { FineTuningModelVersionMetadata } from '../dataset/datasetTypes.ts';
import { compareModelVersions } from './evaluationEngine.ts';
import {
  EVAL_SCHEMA_VERSION,
  type EvaluationRunResult,
  type ModelAuditAction,
  type ModelAuditEvent,
  type ModelComparisonReport,
  type ModelCompatibilityInfo,
  type ModelConfigSnapshot,
  type ModelVersionEntry,
  type PerformanceSummary,
  type VersionRegistryErrorCode,
  type VersionRegistrySnapshot,
  type VersionRegistryStatus,
} from './evaluationTypes.ts';
import {
  createDefaultVersionDriver,
  createEmptyVersionSnapshot,
  parseAndRecoverVersionSnapshot,
  type VersionStorageDriver,
} from './versionRegistryStore.ts';

export interface VersionMutationFailure {
  ok: false;
  errorCode: VersionRegistryErrorCode;
  message: string;
}

export interface RegisterVersionInput {
  id: string;
  providerId: ProviderId;
  modelId: string;
  displayName: string;
  baseModelRef: string;
  modelArtifactRef?: string | null;
  datasetVersion?: string | null;
  datasetChecksum?: string | null;
  trainingConfig?: FineTuningModelVersionMetadata['trainingConfig'] | null;
  compatibility: ModelCompatibilityInfo;
  configSnapshot?: Partial<ModelConfigSnapshot>;
  /** Explicit flag strictly for registering an already-deployed baseline stable model. */
  registerAsExistingActiveStable?: boolean;
  reason?: string;
}

export interface ModelRollbackResult {
  ok: true;
  restoredVersion: ModelVersionEntry;
  previousActiveVersionId: string | null;
  /** Rollback strictly restores model selection and configuration, never model weights. */
  weightsModified: false;
  note: string;
}

export interface ModelVersionServiceOptions {
  driver?: VersionStorageDriver;
  /** Optional reference to existing ModelRegistry for read-only compatibility validation. */
  modelRegistry?: ModelRegistry;
}

export class ModelVersionService {
  private readonly driver: VersionStorageDriver;
  private readonly modelRegistry?: ModelRegistry;
  private snapshot: VersionRegistrySnapshot = createEmptyVersionSnapshot();
  private initialized = false;
  private recoveredFromCorruption = false;

  constructor(options: ModelVersionServiceOptions = {}) {
    this.driver = options.driver ?? createDefaultVersionDriver();
    this.modelRegistry = options.modelRegistry;
  }

  async init(): Promise<VersionRegistryStatus> {
    if (this.initialized) return this.getStatus();
    const raw = await this.driver.load().catch(() => null);
    const recovered = parseAndRecoverVersionSnapshot(raw);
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

  private appendAudit(params: {
    action: ModelAuditAction;
    modelVersionId: string;
    previousActiveVersionId?: string | null;
    actor: 'user' | 'system_gate';
    reason: string;
    success: boolean;
  }): void {
    this.snapshot.auditTrail.push({
      id: `audit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      action: params.action,
      modelVersionId: params.modelVersionId,
      previousActiveVersionId: params.previousActiveVersionId,
      actor: params.actor,
      reason: params.reason.slice(0, 320),
      success: params.success,
    });
  }

  async getStatus(): Promise<VersionRegistryStatus> {
    await this.ensureInit();
    return {
      schemaVersion: EVAL_SCHEMA_VERSION,
      backend: this.driver.backend,
      versionCount: this.snapshot.versions.length,
      evaluationRunCount: this.snapshot.evaluationRuns.length,
      auditEventCount: this.snapshot.auditTrail.length,
      activeVersionId: this.snapshot.activeVersionId,
      lastStableVersionId: this.snapshot.lastStableVersionId,
      recoveredFromCorruption: this.recoveredFromCorruption,
    };
  }

  async registerVersion(
    input: RegisterVersionInput
  ): Promise<{ ok: true; version: ModelVersionEntry } | VersionMutationFailure> {
    await this.ensureInit();
    const id = input.id?.trim();
    const modelId = input.modelId?.trim();
    const baseModelRef = input.baseModelRef?.trim();
    if (!id || !input.providerId || !modelId || !baseModelRef) {
      return {
        ok: false,
        errorCode: 'INVALID_METADATA',
        message: 'Model version requires non-empty id, providerId, modelId, and baseModelRef.',
      };
    }
    if (!input.compatibility || typeof input.compatibility.compatible !== 'boolean') {
      return {
        ok: false,
        errorCode: 'INVALID_METADATA',
        message: 'Compatibility metadata is required.',
      };
    }
    if (this.snapshot.versions.some((v) => v.id === id)) {
      return {
        ok: false,
        errorCode: 'DUPLICATE_VERSION',
        message: `Model version "${id}" is already registered.`,
      };
    }

    const nowIso = new Date().toISOString();
    const isBaseline = Boolean(input.registerAsExistingActiveStable);
    if (isBaseline && !input.compatibility.compatible) {
      return {
        ok: false,
        errorCode: 'INCOMPATIBLE_MODEL',
        message: 'Cannot register an incompatible model as active stable baseline.',
      };
    }

    const entry: ModelVersionEntry = {
      id,
      schemaVersion: EVAL_SCHEMA_VERSION,
      providerId: input.providerId,
      modelId,
      displayName: (input.displayName || modelId).trim().slice(0, 120),
      baseModelRef,
      modelArtifactRef: input.modelArtifactRef ?? null,
      datasetVersion: input.datasetVersion ?? null,
      datasetChecksum: input.datasetChecksum ?? null,
      trainingConfig: input.trainingConfig ? { ...input.trainingConfig } : null,
      evaluationRunIds: [],
      latestGatePassed: isBaseline ? true : null,
      compatibility: {
        ...input.compatibility,
        issues: [...(input.compatibility.issues ?? [])],
      },
      deploymentStatus: isBaseline ? 'active' : 'candidate',
      approvalStatus: isBaseline ? 'approved' : 'pending',
      configSnapshot: {
        providerId: input.providerId,
        modelId,
        routingMode: input.configSnapshot?.routingMode,
        backend: input.configSnapshot?.backend,
        contextWindowTokens: input.configSnapshot?.contextWindowTokens ?? null,
      },
      auditReason: input.reason ?? (isBaseline ? 'Baseline stable model registered.' : 'Candidate registered.'),
      createdAt: nowIso,
      updatedAt: nowIso,
      approvedAt: isBaseline ? nowIso : undefined,
      promotedAt: isBaseline ? nowIso : undefined,
    };

    this.snapshot.versions.push(entry);
    if (isBaseline) {
      if (this.snapshot.activeVersionId) {
        this.snapshot.lastStableVersionId = this.snapshot.activeVersionId;
      } else {
        this.snapshot.lastStableVersionId = entry.id;
      }
      this.snapshot.activeVersionId = entry.id;
    }
    this.appendAudit({
      action: 'register',
      modelVersionId: entry.id,
      actor: 'user',
      reason: entry.auditReason ?? 'Registered model version.',
      success: true,
    });
    await this.persist();
    return { ok: true, version: structuredClone(entry) };
  }

  /**
   * Registers a Phase 5.6 FineTuningModelVersionMetadata stub as a candidate
   * without executing training or promoting it.
   */
  async registerFromPhase56Metadata(params: {
    metadata: FineTuningModelVersionMetadata;
    displayName: string;
    compatibility: ModelCompatibilityInfo;
  }): Promise<{ ok: true; version: ModelVersionEntry } | VersionMutationFailure> {
    const m = params.metadata;
    return this.registerVersion({
      id: m.id,
      providerId: 'local-gemma',
      modelId: m.baseModelId,
      displayName: params.displayName,
      baseModelRef: m.baseModelId,
      modelArtifactRef: m.modelArtifactRef,
      datasetVersion: m.datasetVersion,
      datasetChecksum: m.datasetChecksum,
      trainingConfig: m.trainingConfig,
      compatibility: params.compatibility,
      reason: `Imported Phase 5.6 metadata stub (dataset ${m.datasetVersion}, trainingExecuted=false).`,
    });
  }

  async recordEvaluationRun(
    run: EvaluationRunResult
  ): Promise<{ ok: true; version: ModelVersionEntry } | VersionMutationFailure> {
    await this.ensureInit();
    const version = this.snapshot.versions.find((v) => v.id === run.modelVersionId);
    if (!version) {
      return {
        ok: false,
        errorCode: 'NOT_FOUND',
        message: `Model version "${run.modelVersionId}" not found.`,
      };
    }

    this.snapshot.evaluationRuns.push(structuredClone(run));
    version.evaluationRunIds.push(run.id);
    version.latestGatePassed = run.gateResult.passed;
    if (version.deploymentStatus === 'candidate') {
      version.deploymentStatus = 'evaluating';
    }
    version.updatedAt = new Date().toISOString();
    this.appendAudit({
      action: 'evaluate',
      modelVersionId: version.id,
      actor: 'system_gate',
      reason: `Evaluation ${run.id} (${run.isHeldOutTestSet ? 'held-out test' : 'fixed'}): gate ${run.gateResult.passed ? 'PASSED' : 'FAILED'}.`,
      success: run.gateResult.passed,
    });
    await this.persist();
    return { ok: true, version: structuredClone(version) };
  }

  async approveCandidate(
    versionId: string,
    reason: string
  ): Promise<{ ok: true; version: ModelVersionEntry } | VersionMutationFailure> {
    await this.ensureInit();
    const version = this.snapshot.versions.find((v) => v.id === versionId);
    if (!version) {
      return { ok: false, errorCode: 'NOT_FOUND', message: `Version "${versionId}" not found.` };
    }
    if (!version.compatibility.compatible) {
      this.appendAudit({
        action: 'approve',
        modelVersionId: version.id,
        actor: 'system_gate',
        reason: `Blocked approval: incompatible (${version.compatibility.issues.join('; ') || 'compatibility check failed'}).`,
        success: false,
      });
      await this.persist();
      return {
        ok: false,
        errorCode: 'INCOMPATIBLE_MODEL',
        message: 'Cannot approve an incompatible model version.',
      };
    }
    if (version.evaluationRunIds.length === 0) {
      return {
        ok: false,
        errorCode: 'EVALUATION_REQUIRED',
        message: 'Candidate must complete at least one evaluation run before approval.',
      };
    }
    if (version.latestGatePassed !== true) {
      return {
        ok: false,
        errorCode: 'EVALUATION_GATE_FAILED',
        message: 'Candidate failed required evaluation gates and cannot be approved.',
      };
    }

    const nowIso = new Date().toISOString();
    version.approvalStatus = 'approved';
    if (version.deploymentStatus !== 'active') {
      version.deploymentStatus = 'approved';
    }
    version.approvedAt = nowIso;
    version.updatedAt = nowIso;
    version.auditReason = reason.trim() || 'User approved candidate after passing evaluation gates.';
    this.appendAudit({
      action: 'approve',
      modelVersionId: version.id,
      actor: 'user',
      reason: version.auditReason,
      success: true,
    });
    await this.persist();
    return { ok: true, version: structuredClone(version) };
  }

  async rejectCandidate(
    versionId: string,
    reason: string
  ): Promise<{ ok: true; version: ModelVersionEntry } | VersionMutationFailure> {
    await this.ensureInit();
    const version = this.snapshot.versions.find((v) => v.id === versionId);
    if (!version) {
      return { ok: false, errorCode: 'NOT_FOUND', message: `Version "${versionId}" not found.` };
    }
    const cleanReason = reason.trim() || 'Rejected by user review.';
    version.approvalStatus = 'rejected';
    version.deploymentStatus = 'rejected';
    version.auditReason = cleanReason;
    version.updatedAt = new Date().toISOString();
    this.appendAudit({
      action: 'reject',
      modelVersionId: version.id,
      actor: 'user',
      reason: cleanReason,
      success: true,
    });
    await this.persist();
    return { ok: true, version: structuredClone(version) };
  }

  /**
   * Controlled promotion workflow. NEVER promotes automatically or without
   * explicit user authorization, compatibility, and passing evaluation gates.
   */
  async promoteVersion(
    versionId: string,
    options: {
      userApproved: boolean;
      reason: string;
      applyConfig?: (snapshot: ModelConfigSnapshot) => void | Promise<void>;
    }
  ): Promise<{ ok: true; version: ModelVersionEntry; previousActiveVersionId: string | null } | VersionMutationFailure> {
    await this.ensureInit();
    if (!options.userApproved) {
      return {
        ok: false,
        errorCode: 'APPROVAL_REQUIRED',
        message: 'Explicit user approval is required to promote any model version.',
      };
    }

    const target = this.snapshot.versions.find((v) => v.id === versionId);
    if (!target) {
      return { ok: false, errorCode: 'NOT_FOUND', message: `Version "${versionId}" not found.` };
    }
    if (!target.compatibility.compatible) {
      return {
        ok: false,
        errorCode: 'INCOMPATIBLE_MODEL',
        message: 'Cannot promote an incompatible model version.',
      };
    }
    if (target.approvalStatus !== 'approved' || target.latestGatePassed !== true) {
      return {
        ok: false,
        errorCode: target.approvalStatus !== 'approved' ? 'APPROVAL_REQUIRED' : 'EVALUATION_GATE_FAILED',
        message: 'Version must be approved and pass evaluation gates before promotion.',
      };
    }

    // Apply configuration safely before mutating active pointer
    if (options.applyConfig) {
      try {
        await options.applyConfig(structuredClone(target.configSnapshot));
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to apply promoted model config.';
        this.appendAudit({
          action: 'promote',
          modelVersionId: target.id,
          previousActiveVersionId: this.snapshot.activeVersionId,
          actor: 'user',
          reason: `Promotion aborted: ${msg}`,
          success: false,
        });
        await this.persist();
        return { ok: false, errorCode: 'PROMOTION_FAILED', message: msg };
      }
    }

    const previousActiveVersionId = this.snapshot.activeVersionId;
    const nowIso = new Date().toISOString();
    if (previousActiveVersionId && previousActiveVersionId !== target.id) {
      const prev = this.snapshot.versions.find((v) => v.id === previousActiveVersionId);
      if (prev) {
        prev.deploymentStatus = 'retired';
        prev.retiredAt = nowIso;
        prev.updatedAt = nowIso;
      }
      this.snapshot.lastStableVersionId = previousActiveVersionId;
    }

    target.deploymentStatus = 'active';
    target.promotedAt = nowIso;
    target.updatedAt = nowIso;
    target.auditReason = options.reason.trim() || 'Promoted after explicit user approval.';
    this.snapshot.activeVersionId = target.id;
    this.appendAudit({
      action: 'promote',
      modelVersionId: target.id,
      previousActiveVersionId,
      actor: 'user',
      reason: target.auditReason,
      success: true,
    });
    await this.persist();
    return {
      ok: true,
      version: structuredClone(target),
      previousActiveVersionId,
    };
  }

  /**
   * Rolls back model selection & configuration to a previously approved stable
   * version. Validates compatibility and usability first. Never deletes weights,
   * evaluation runs, or dataset records.
   */
  async rollbackToVersion(
    targetVersionId: string,
    options: {
      reason: string;
      verifyUsable?: (snapshot: ModelConfigSnapshot) => boolean | Promise<boolean>;
      applyConfig?: (snapshot: ModelConfigSnapshot) => void | Promise<void>;
    }
  ): Promise<ModelRollbackResult | VersionMutationFailure> {
    await this.ensureInit();
    const target = this.snapshot.versions.find((v) => v.id === targetVersionId);
    if (!target) {
      return {
        ok: false,
        errorCode: 'NOT_FOUND',
        message: `Rollback target version "${targetVersionId}" not found.`,
      };
    }

    if (
      target.approvalStatus !== 'approved' ||
      target.deploymentStatus === 'rejected' ||
      target.deploymentStatus === 'candidate' ||
      target.deploymentStatus === 'evaluating'
    ) {
      return {
        ok: false,
        errorCode: 'ROLLBACK_NOT_ALLOWED',
        message: `Version "${target.id}" is not a previously approved stable model.`,
      };
    }

    if (!target.compatibility.compatible) {
      this.appendAudit({
        action: 'rollback_failed',
        modelVersionId: target.id,
        previousActiveVersionId: this.snapshot.activeVersionId,
        actor: 'system_gate',
        reason: 'Rollback blocked: target model configuration is incompatible.',
        success: false,
      });
      await this.persist();
      return {
        ok: false,
        errorCode: 'INCOMPATIBLE_MODEL',
        message: 'Target rollback version failed compatibility validation.',
      };
    }

    // Optional read-only check against existing ModelRegistry if supplied
    if (this.modelRegistry && !this.modelRegistry.has(target.modelId)) {
      this.appendAudit({
        action: 'rollback_failed',
        modelVersionId: target.id,
        previousActiveVersionId: this.snapshot.activeVersionId,
        actor: 'system_gate',
        reason: `Rollback blocked: model "${target.modelId}" is not registered in ModelRegistry.`,
        success: false,
      });
      await this.persist();
      return {
        ok: false,
        errorCode: 'ROLLBACK_FAILED',
        message: `Model "${target.modelId}" is not available in ModelRegistry.`,
      };
    }

    // Verify target configuration is usable BEFORE changing active pointer
    if (options.verifyUsable) {
      let usable = false;
      try {
        usable = await options.verifyUsable(structuredClone(target.configSnapshot));
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Rollback usability check threw an error.';
        this.appendAudit({
          action: 'rollback_failed',
          modelVersionId: target.id,
          previousActiveVersionId: this.snapshot.activeVersionId,
          actor: 'system_gate',
          reason: `Rollback usability check failed: ${msg}`,
          success: false,
        });
        await this.persist();
        return { ok: false, errorCode: 'ROLLBACK_FAILED', message: msg };
      }
      if (!usable) {
        this.appendAudit({
          action: 'rollback_failed',
          modelVersionId: target.id,
          previousActiveVersionId: this.snapshot.activeVersionId,
          actor: 'system_gate',
          reason: 'Rollback aborted: restored configuration reported unusable.',
          success: false,
        });
        await this.persist();
        return {
          ok: false,
          errorCode: 'ROLLBACK_FAILED',
          message: 'Restored configuration failed usability verification.',
        };
      }
    }

    if (options.applyConfig) {
      try {
        await options.applyConfig(structuredClone(target.configSnapshot));
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to apply rollback configuration.';
        this.appendAudit({
          action: 'rollback_failed',
          modelVersionId: target.id,
          previousActiveVersionId: this.snapshot.activeVersionId,
          actor: 'system_gate',
          reason: `Rollback apply failed: ${msg}`,
          success: false,
        });
        await this.persist();
        return { ok: false, errorCode: 'ROLLBACK_FAILED', message: msg };
      }
    }

    const previousActiveVersionId = this.snapshot.activeVersionId;
    const nowIso = new Date().toISOString();
    if (previousActiveVersionId && previousActiveVersionId !== target.id) {
      const prev = this.snapshot.versions.find((v) => v.id === previousActiveVersionId);
      if (prev) {
        prev.deploymentStatus = 'rollback';
        prev.updatedAt = nowIso;
      }
    }

    target.deploymentStatus = 'active';
    target.updatedAt = nowIso;
    const cleanReason = options.reason.trim() || 'Rolled back to previous stable configuration.';
    target.auditReason = cleanReason;
    this.snapshot.activeVersionId = target.id;
    this.snapshot.lastStableVersionId = target.id;

    this.appendAudit({
      action: 'rollback',
      modelVersionId: target.id,
      previousActiveVersionId,
      actor: 'user',
      reason: cleanReason,
      success: true,
    });
    await this.persist();

    return {
      ok: true,
      restoredVersion: structuredClone(target),
      previousActiveVersionId,
      weightsModified: false,
      note: 'Rollback restored model selection and configuration only; model weights and dataset records were untouched.',
    };
  }

  async compareVersions(
    versionIds: readonly string[],
    perfByVersionId?: ReadonlyMap<string, PerformanceSummary | undefined>
  ): Promise<ModelComparisonReport> {
    await this.ensureInit();
    const versions = versionIds
      .map((id) => this.snapshot.versions.find((v) => v.id === id))
      .filter((v): v is ModelVersionEntry => Boolean(v));
    const runsByVersionId = new Map<string, EvaluationRunResult | undefined>();
    for (const v of versions) {
      const latestRunId = v.evaluationRunIds[v.evaluationRunIds.length - 1];
      runsByVersionId.set(
        v.id,
        latestRunId
          ? this.snapshot.evaluationRuns.find((r) => r.id === latestRunId)
          : undefined
      );
    }
    return compareModelVersions({ versions, runsByVersionId, perfByVersionId });
  }

  async listVersions(): Promise<ModelVersionEntry[]> {
    await this.ensureInit();
    return this.snapshot.versions.map((v) => structuredClone(v));
  }

  async getVersion(versionId: string): Promise<ModelVersionEntry | null> {
    await this.ensureInit();
    const found = this.snapshot.versions.find((v) => v.id === versionId);
    return found ? structuredClone(found) : null;
  }

  async getActiveVersion(): Promise<ModelVersionEntry | null> {
    await this.ensureInit();
    if (!this.snapshot.activeVersionId) return null;
    return this.getVersion(this.snapshot.activeVersionId);
  }

  async getLastStableVersion(): Promise<ModelVersionEntry | null> {
    await this.ensureInit();
    if (!this.snapshot.lastStableVersionId) return null;
    return this.getVersion(this.snapshot.lastStableVersionId);
  }

  async listEvaluationRuns(modelVersionId?: string): Promise<EvaluationRunResult[]> {
    await this.ensureInit();
    return this.snapshot.evaluationRuns
      .filter((r) => !modelVersionId || r.modelVersionId === modelVersionId)
      .map((r) => structuredClone(r));
  }

  async getAuditTrail(): Promise<ModelAuditEvent[]> {
    await this.ensureInit();
    return this.snapshot.auditTrail.map((a) => ({ ...a }));
  }

  async clearAll(): Promise<void> {
    this.snapshot = createEmptyVersionSnapshot();
    this.recoveredFromCorruption = false;
    this.initialized = true;
    await this.driver.clear();
  }
}
