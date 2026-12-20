/**
 * NEXUS 2.1 — Phase 4.1: Intelligent Task Planner Types
 *
 * Modular TypeScript definitions for structured task analysis, dependency-aware
 * multi-step execution plans, tool availability, priority/deadline detection,
 * validation reports, and revised-plan suggestions.
 */

import type { TaskStatus } from '../agents/orchestrator';
import type { AgentId } from '../agents/orchestrator';

export type TaskPriority = 'critical' | 'high' | 'normal' | 'low';

export type PlanStepStatus = TaskStatus;

export type PlanValidationSeverity = 'error' | 'warning' | 'info';

export type PlanValidationIssueCode =
  | 'EMPTY_PLAN'
  | 'MISSING_OBJECTIVE'
  | 'MISSING_EXPECTED_RESULT'
  | 'MISSING_VERIFICATION_STEP'
  | 'DUPLICATE_STEP'
  | 'UNKNOWN_DEPENDENCY'
  | 'SELF_DEPENDENCY'
  | 'CIRCULAR_DEPENDENCY'
  | 'CONTRADICTORY_STEPS'
  | 'IMPOSSIBLE_ACTION'
  | 'UNAVAILABLE_TOOL'
  | 'NEEDS_PERMISSION'
  | 'NEEDS_CLARIFICATION'
  | 'REQUIRES_USER_APPROVAL'
  | 'CONFLICTING_DEADLINE';

export type TaskToolId =
  | 'memory.search'
  | 'ai.chat'
  | 'ai.vision'
  | 'device.diagnostics'
  | 'device.torch'
  | 'device.volume'
  | 'device.brightness'
  | 'device.settings'
  | 'app.launch'
  | 'app.youtube'
  | 'app.spotify'
  | 'app.maps'
  | 'app.roblox'
  | 'screen.agent'
  | 'schedule.reminder'
  | 'evolution.proposal'
  | 'verify.outcome'
  | 'user.clarify';

export type ToolAvailabilityState =
  | 'available'
  | 'native-only'
  | 'requires-online'
  | 'requires-permission'
  | 'unavailable';

export interface ToolDescriptor {
  id: TaskToolId;
  label: string;
  description: string;
  agent: AgentId;
  requiresNativeAndroid: boolean;
  requiresNetwork: boolean;
  requiredPermission?: 'accessibility' | 'microphone' | 'camera' | 'notifications' | 'overlay';
  requiresUserApproval: boolean;
  reversible: boolean;
}

export interface ToolAvailability {
  toolId: TaskToolId;
  state: ToolAvailabilityState;
  reason: string;
}

export interface PlanValidationIssue {
  id: string;
  code: PlanValidationIssueCode;
  severity: PlanValidationSeverity;
  message: string;
  stepIds?: string[];
  suggestion?: string;
}

export interface PlanStep {
  id: string;
  order: number;
  objective: string;
  agent: AgentId;
  requiredTool: TaskToolId;
  dependencies: string[];
  expectedResult: string;
  canRunIndependently: boolean;
  parallelGroup: number; // 0-based execution wave computed from DAG dependencies
  requiresApproval: boolean;
  status: PlanStepStatus;
  canonicalActionId?: string;
  toolAvailability?: ToolAvailability;
  note?: string;
}

export interface ClarificationItem {
  id: string;
  question: string;
  reason: string;
  field: 'target' | 'time' | 'app' | 'scope' | 'confirmation' | 'detail';
  required: boolean;
}

export interface TaskAnalysis {
  rawRequest: string;
  objective: string;
  requiredActions: string[];
  dependenciesSummary: string[];
  constraints: string[];
  priority: TaskPriority;
  priorityReason: string;
  deadlineText?: string;
  deadlineIso?: string;
  clarificationsNeeded: ClarificationItem[];
  hasContradiction: boolean;
  detectedImpossibleActions: string[];
}

export interface PlanValidationResult {
  valid: boolean;
  status: 'valid' | 'warnings' | 'invalid';
  issues: PlanValidationIssue[];
  unavailableTools: ToolAvailability[];
  checkedAt: string;
}

export interface TaskPlan {
  id: string;
  schemaVersion: 1;
  executionMode: 'plan-only'; // Phase 4.1 strictly generates plans — never auto-executes
  source: 'ai' | 'local-deterministic' | 'revised';
  createdAt: string;
  updatedAt: string;
  summary: string;
  analysis: TaskAnalysis;
  priority: TaskPriority;
  deadlineText?: string;
  deadlineIso?: string;
  steps: PlanStep[];
  validation: PlanValidationResult;
  revisedPlan?: Omit<TaskPlan, 'revisedPlan'>;
  totalWaves: number;
  status: PlanStepStatus;
  disclaimer: string;
}

export interface PlannerContext {
  isNativeAndroid: boolean;
  isOnline: boolean;
  serverOnline: boolean;
  permissions?: Partial<
    Record<'accessibility' | 'microphone' | 'camera' | 'notifications' | 'overlay', boolean>
  >;
  memoryHints?: string[];
}
