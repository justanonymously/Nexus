/**
 * NEXUS Phase 4.6 — Unified Intelligence & Reasoning Core Types
 *
 * Contracts for the 10-stage orchestration pipeline, 6 specialized modular roles,
 * structured intermediate task state, verification, bounded recovery, and privacy-safe
 * Timeline observability.
 */

import type { GeminiModelId, MemoryEntry } from '../../core/types';
import type { AiTurnContext } from '../ai/aiService';
import type {
  RoutingCategory,
  RoutingClassification,
  RoutedChatMeta,
  UserRoutingPreferences,
} from '../ai/router/routingTypes';

export type RoutingComplexity = RoutingClassification['complexity'];
import type {
  ContextualResolution,
  ResolvedApprovalAction,
} from './contextResolverTypesAlias';
import type {
  ConversationMessage,
  PendingInteractionState,
} from '../conversation/conversationTypes';
import type { MemoryRetrievalResult } from '../memory/memoryTypes';
import type {
  MultimodalDocumentInput,
  MultimodalImageInput,
  OcrLanguagePreference,
  StructuredMultimodalResult,
  VisualAnalysisMode,
} from '../vision/multimodalValidation';
import type { ExecutionRunSnapshot } from '../planner/executionTypes';
import type {
  ClarificationItem,
  PlannerContext,
  TaskPlan,
  TaskToolId,
  ToolAvailability,
} from '../planner/taskPlannerTypes';

export type OrchestrationStage =
  | 'intent'
  | 'context'
  | 'memory'
  | 'complexity'
  | 'model-selection'
  | 'reasoning-planning'
  | 'tool-eligibility'
  | 'execution'
  | 'verification'
  | 'response-synthesis';

export type ReasoningRoleId =
  | 'planner'
  | 'researcher'
  | 'executor'
  | 'verifier'
  | 'recovery'
  | 'summarizer';

export type AdaptiveWorkflow =
  | 'direct-response'
  | 'memory-augmented-chat'
  | 'research-synthesis'
  | 'multi-step-plan'
  | 'controlled-execution';

export type VerificationStatus =
  | 'verified'
  | 'partial'
  | 'unverified'
  | 'failed'
  | 'skipped'
  | 'cancelled';

export interface IntelligenceAssumption {
  id: string;
  statement: string;
  confidence: number; // 0..1
  verified: boolean;
}

export interface RecoveryEventRecord {
  id: string;
  stage: OrchestrationStage;
  reasonCode: string;
  actionTaken: 'fallback-provider' | 'retry-bounded' | 'revise-plan' | 'abort-cleanly';
  attempt: number;
  maxAttempts: number;
  succeeded: boolean;
  summary: string;
  timestamp: string;
}

export interface ToolEligibilitySummary {
  toolId: TaskToolId;
  available: boolean;
  requiresApproval: boolean;
  sensitiveBlocked: boolean;
  reason: string;
}

export interface VerificationReport {
  status: VerificationStatus;
  confidence: number; // 0..1
  checkedItems: number;
  passedItems: number;
  issues: string[];
  evidence: string[];
}

export interface IntelligenceDecisionSummary {
  decisionId: string;
  intentCategory: RoutingCategory;
  complexity: RoutingComplexity;
  workflow: AdaptiveWorkflow;
  activeRoles: ReasoningRoleId[];
  provider?: string;
  modelId?: string;
  routingMode?: string;
  fallbackUsed: boolean;
  summary: string;
}

/**
 * Structured intermediate task state — records concise decision summaries,
 * assumptions, missing info, dependencies, and evidence WITHOUT exposing raw
 * private chain-of-thought reasoning traces.
 */
export interface IntelligenceTaskState {
  orchestrationId: string;
  currentStage: OrchestrationStage;
  completedStages: OrchestrationStage[];
  intentCategory: RoutingCategory;
  complexity: RoutingComplexity;
  workflow: AdaptiveWorkflow;
  activeRoles: ReasoningRoleId[];
  assumptions: IntelligenceAssumption[];
  missingInformation: ClarificationItem[];
  dependencies: { stepId: string; dependsOn: string[] }[];
  toolEligibility: ToolEligibilitySummary[];
  retrievalSummary: {
    matchCount: number;
    estimatedTokens: number;
    projectMatched: boolean;
    hasConflicts: boolean;
    authorizationLevel: 'informational-only';
  };
  verification: VerificationReport;
  recoveryEvents: RecoveryEventRecord[];
  maxRecoveryAttempts: number;
  cancelled: boolean;
  requiresUserApproval: boolean;
  decisionSummary: string;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Modular Specialized Role Interfaces (reuse existing NEXUS subsystems)
// ---------------------------------------------------------------------------

export interface PlannerRole {
  readonly roleId: 'planner';
  decompose(params: {
    objective: string;
    model: GeminiModelId;
    context: PlannerContext;
  }): Promise<TaskPlan>;
}

export interface ResearcherRole {
  readonly roleId: 'researcher';
  gatherContext(params: {
    query: string;
    memories: MemoryEntry[];
    projectId?: string;
    conversationId?: string;
    limit?: number;
  }): {
    retrieval: MemoryRetrievalResult;
    graphFacts: string[];
    evidence: string[];
  };
}

export interface ExecutorRole {
  readonly roleId: 'executor';
  checkEligibility(plan: TaskPlan, context: PlannerContext): ToolEligibilitySummary[];
  executeApprovedPlan(params: {
    plan: TaskPlan;
    memories: MemoryEntry[];
    model: GeminiModelId;
    context: PlannerContext;
    preApprovedStepIds?: string[];
    onUpdate?: (snapshot: ExecutionRunSnapshot) => void;
    signal?: AbortSignal;
  }): Promise<ExecutionRunSnapshot>;
}

export interface VerifierRole {
  readonly roleId: 'verifier';
  verify(params: {
    workflow: AdaptiveWorkflow;
    replyText?: string;
    plan?: TaskPlan | null;
    executionRun?: ExecutionRunSnapshot | null;
    retrieval?: MemoryRetrievalResult | null;
    cancelled?: boolean;
  }): VerificationReport;
}

export interface RecoveryRole {
  readonly roleId: 'recovery';
  diagnoseAndRecover(params: {
    stage: OrchestrationStage;
    error: unknown;
    attempt: number;
    maxAttempts: number;
    plan?: TaskPlan | null;
    fallbackFn?: () => Promise<void>;
  }): Promise<{
    recovered: boolean;
    event: RecoveryEventRecord;
    revisedPlan?: TaskPlan;
  }>;
}

export interface SummarizerRole {
  readonly roleId: 'summarizer';
  synthesize(params: {
    workflow: AdaptiveWorkflow;
    replyText?: string;
    plan?: TaskPlan | null;
    executionRun?: ExecutionRunSnapshot | null;
    verification: VerificationReport;
    contextResolution?: ContextualResolution | null;
  }): {
    finalText: string;
    decisionSummary: string;
    workingMemoryNote?: string;
  };
}

export interface ReasoningRoleBundle {
  planner: PlannerRole;
  researcher: ResearcherRole;
  executor: ExecutorRole;
  verifier: VerifierRole;
  recovery: RecoveryRole;
  summarizer: SummarizerRole;
}

// ---------------------------------------------------------------------------
// Orchestration Request & Result
// ---------------------------------------------------------------------------

export interface ModelExecutionPort {
  /** Preview Phase 4.4 routing decision without upstream call (optional). */
  previewRoute?(params: {
    message: string;
    history?: AiTurnContext[];
    stream?: boolean;
    hasImage?: boolean;
    hasDocument?: boolean;
    categoryHint?: RoutingCategory;
    extraContextTokens?: number;
    preferences?: Partial<UserRoutingPreferences>;
  }): Promise<{
    category: RoutingCategory;
    complexity: RoutingComplexity;
    provider: string;
    modelId: string;
    mode: string;
    reason: string;
  }>;
  /** Execute routed chat via Phase 4.4 ModelRouter (streaming or JSON). */
  runChat(params: {
    message: string;
    model: GeminiModelId;
    history: AiTurnContext[];
    memoryContext: string[];
    memorySignal?: { matchCount: number; estimatedTokens: number; projectMatched?: boolean };
    previousInteractionId?: string;
    categoryHint?: RoutingCategory;
    routingPreferences?: Partial<UserRoutingPreferences>;
    clientRequestId?: string;
    signal: AbortSignal;
    onDelta?: (chunk: string) => void;
    onMeta?: (meta: { interactionId: string; model: string; provider?: string }) => void;
    onRouting?: (routing: RoutedChatMeta) => void;
  }): Promise<{
    interactionId: string;
    fullText: string;
    provider?: string;
    model?: string;
    routing?: RoutedChatMeta;
  }>;
  /** Execute Phase 5.0 multimodal vision/OCR/document reasoning via ModelRouter. */
  runMultimodal?(params: {
    message: string;
    images?: MultimodalImageInput[];
    documents?: MultimodalDocumentInput[];
    mode?: VisualAnalysisMode;
    ocrLanguage?: OcrLanguagePreference;
    model: GeminiModelId;
    history: AiTurnContext[];
    memoryContext: string[];
    routingPreferences?: Partial<UserRoutingPreferences>;
    clientRequestId?: string;
    signal: AbortSignal;
  }): Promise<{
    interactionId?: string;
    fullText: string;
    provider?: string;
    model?: string;
    routing?: RoutedChatMeta;
    structured?: StructuredMultimodalResult | null;
    sensitiveDataRedacted?: boolean;
    sensitiveWarnings?: string[];
    untrustedInstructionNotice?: string;
  }>;
}

export interface OrchestrationRequest {
  userInput: string;
  conversationId: string;
  messages: ConversationMessage[];
  pendingState?: PendingInteractionState | null;
  pendingExecutionApproval?: { runId: string; stepId: string; objective: string } | null;
  pendingSafetyAction?: { id: string; title: string } | null;
  previousInteractionId?: string;
  memories: MemoryEntry[];
  shareMemoryWithAI: boolean;
  projectId?: string;
  selectedModel: GeminiModelId;
  routingPreferences?: Partial<UserRoutingPreferences>;
  plannerContext: PlannerContext;
  /** True only when user explicitly asks to execute tools/plans rather than chat or plan-only. */
  allowExecution?: boolean;
  /** Optional explicit workflow hint (e.g., from Task Planner view). */
  workflowOverride?: AdaptiveWorkflow;
  /** Explicit step IDs already approved by the user in UI. */
  preApprovedStepIds?: string[];
  /** Phase 5.0 optional multimodal attachments (images / documents). */
  multimodal?: {
    images?: MultimodalImageInput[];
    documents?: MultimodalDocumentInput[];
    mode?: VisualAnalysisMode;
    ocrLanguage?: OcrLanguagePreference;
  };
  maxRecoveryAttempts?: number;
  clientRequestId?: string;
  signal?: AbortSignal;
  modelPort: ModelExecutionPort;
  onStageChange?: (stage: OrchestrationStage, state: IntelligenceTaskState) => void;
  onDelta?: (chunk: string) => void;
  onExecutionUpdate?: (snapshot: ExecutionRunSnapshot) => void;
}

export interface OrchestrationResult {
  orchestrationId: string;
  state: IntelligenceTaskState;
  decision: IntelligenceDecisionSummary;
  contextResolution: ContextualResolution;
  resolvedControlAction?: ResolvedApprovalAction;
  finalText: string;
  interactionId?: string;
  structuredMultimodal?: StructuredMultimodalResult | null;
  sensitiveDataRedacted?: boolean;
  sensitiveWarnings?: string[];
  untrustedInstructionNotice?: string;
  plan?: TaskPlan | null;
  executionRun?: ExecutionRunSnapshot | null;
  memoryCandidatesForReview?: {
    workingMemoryNote?: string;
    isExecutionOutcome: boolean;
  };
  durationMs: number;
}

export type ToolAvailabilityChecker = (
  toolId: TaskToolId,
  context: PlannerContext
) => ToolAvailability;
