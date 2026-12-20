/**
 * NEXUS Phase 5.1 — Proactive Intelligence & Automation Subsystem Types
 *
 * Implements:
 *   1. Proactive Intelligence & Contextual Recommendations
 *   2. Intelligent Scheduler & WorkManager Constraints
 *   3. Event-Triggered Automations & Condition Guards
 *   4. Autonomous Workflow Execution & Checkpointing
 *   5. Personal Routine Intelligence
 *   6. Proactive Notifications & Quiet Hours Suppression
 */

import type { MemoryEntry } from '../../core/types.ts';
import type { TaskPlan } from '../planner/taskPlannerTypes.ts';

export type AutomationTriggerType =
  | 'schedule'
  | 'battery-level'
  | 'charging-state'
  | 'connectivity'
  | 'app-event'
  | 'user-command'
  | 'workflow-complete'
  | 'device-state';

export type AutomationConditionType =
  | 'battery-above'
  | 'battery-below'
  | 'is-charging'
  | 'is-online'
  | 'time-window'
  | 'quiet-hours-inactive'
  | 'memory-match';

export interface AutomationCondition {
  id: string;
  type: AutomationConditionType;
  thresholdValue?: number | string | boolean;
  negate?: boolean;
}

export interface AutomationAction {
  id: string;
  kind: 'run-workflow' | 'send-notification' | 'trigger-reminder' | 'execute-tool' | 'log-event';
  targetObjective: string;
  toolPayload?: Record<string, unknown>;
  requiresApproval?: boolean;
}

export interface AutomationRule {
  id: string;
  title: string;
  description: string;
  enabled: boolean;
  triggerType: AutomationTriggerType;
  triggerCronOrInterval?: string; // e.g. "0 8 * * *" or interval ms
  conditions: AutomationCondition[];
  actions: AutomationAction[];
  executionLimitCount?: number;
  executionCount: number;
  lastExecutedAt?: string;
  timeoutMs: number;
  cooldownMs: number;
  requiresUserApproval: boolean;
  auditLog: {
    timestamp: string;
    status: 'success' | 'failed' | 'skipped' | 'approval-pending';
    reason: string;
  }[];
}

export type RoutineKind = 'morning' | 'study' | 'work' | 'evening' | 'custom';

export interface PersonalRoutine {
  id: string;
  kind: RoutineKind;
  title: string;
  description: string;
  enabled: boolean;
  scheduledTime: string; // e.g. "07:30"
  daysOfWeek: number[]; // 0 = Sunday, 1 = Monday...
  steps: {
    id: string;
    title: string;
    objective: string;
    completed: boolean;
  }[];
  streakCount: number;
  lastCompletedDate?: string;
  missedCount: number;
}

export interface ProactiveSuggestion {
  id: string;
  category: 'unfinished-task' | 'approaching-deadline' | 'routine-opportunity' | 'stalled-workflow' | 'memory-insight';
  title: string;
  explanation: string;
  actionLabel: string;
  actionObjective: string;
  confidence: number;
  dismissed: boolean;
  createdAt: string;
  expiresAt: string;
}

export interface ProactiveNotificationConfig {
  quietHoursStart: string; // e.g. "22:00"
  quietHoursEnd: string; // e.g. "07:00"
  hidePrivateContentOnLockScreen: boolean;
  groupByCategory: boolean;
  suppressDuplicates: boolean;
}

export interface AutomationStateSnapshot {
  rules: AutomationRule[];
  routines: PersonalRoutine[];
  suggestions: ProactiveSuggestion[];
  notificationConfig: ProactiveNotificationConfig;
  activeWorkflows: {
    runId: string;
    objective: string;
    status: 'running' | 'paused' | 'checkpointed' | 'completed' | 'failed';
    stepIndex: number;
    totalSteps: number;
    updatedAt: string;
  }[];
}
