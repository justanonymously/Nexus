/**
 * NEXUS Phase 4.7 — Adaptive Optimizer Role
 *
 * Analyzes completed/failed autonomous tasks, Phase 4.2 execution snapshots,
 * and Skill Memory metrics to detect:
 *   - Unnecessary/redundant workflow steps
 *   - Repeated tool failures
 *   - Slow operations
 *   - Opportunities for parallel wave reordering
 *   - High-reliability candidates for Skill Memory reuse
 *
 * Safety invariant: Strictly advisory over workflow structure & ordering.
 * NEVER modifies source code, trust levels, permissions, or approval gates.
 */

import type { ExecutionRunSnapshot } from '../planner/executionTypes';
import type { TaskToolId } from '../planner/taskPlannerTypes';
import type {
  OptimizationInsight,
  OptimizerRole,
  PersistentAutonomousTask,
  ReusableSkillRecord,
  WorkflowDefinition,
} from './autonomousTypes';

const SLOW_NODE_THRESHOLD_MS = 2500;

export function createOptimizerRole(): OptimizerRole {
  return {
    roleId: 'optimizer',

    analyzeHistory({ tasks, runs, skills }): OptimizationInsight[] {
      const insights: OptimizationInsight[] = [];
      const now = new Date().toISOString();

      // 1. Track failure counts and latencies per tool across both autonomous tasks & Phase 4.2 runs
      const failureCounts = new Map<TaskToolId, number>();
      const durationSamples = new Map<TaskToolId, number[]>();

      for (const task of tasks) {
        for (const rec of Object.values(task.nodeRecords)) {
          if (!rec.requiredTool) continue;
          if (rec.status === 'FAILED') {
            failureCounts.set(rec.requiredTool, (failureCounts.get(rec.requiredTool) ?? 0) + 1);
          }
          if (typeof rec.durationMs === 'number' && rec.durationMs > 0) {
            const arr = durationSamples.get(rec.requiredTool) ?? [];
            arr.push(rec.durationMs);
            durationSamples.set(rec.requiredTool, arr);
          }
        }

        // Detect redundant duplicate tools in the same workflow without distinct outcomes
        const toolCounts = new Map<string, number>();
        for (const node of task.workflow.nodes) {
          if (node.kind === 'tool' && node.requiredTool) {
            toolCounts.set(node.requiredTool, (toolCounts.get(node.requiredTool) ?? 0) + 1);
          }
        }
        for (const [toolId, count] of toolCounts.entries()) {
          if (count > 1 && toolId !== 'verify.outcome') {
            insights.push({
              id: `opt-dup-${task.id}-${toolId}`,
              kind: 'redundant-step',
              severity: 'advisory',
              title: `Redundant "${toolId}" steps detected`,
              detail: `Workflow "${task.goal.slice(0, 50)}" invoked ${toolId} ${count} times.`,
              targetTool: toolId as TaskToolId,
              suggestion: `Consolidate repeated ${toolId} steps when preconditions are unchanged.`,
              advisoryOnly: true,
              createdAt: now,
            });
          }
        }
      }

      for (const run of runs) {
        for (const rec of Object.values(run.stepStates)) {
          if (rec.state === 'FAILED') {
            failureCounts.set(rec.requiredTool, (failureCounts.get(rec.requiredTool) ?? 0) + 1);
          }
          if (typeof rec.durationMs === 'number' && rec.durationMs > 0) {
            const arr = durationSamples.get(rec.requiredTool) ?? [];
            arr.push(rec.durationMs);
            durationSamples.set(rec.requiredTool, arr);
          }
        }
      }

      // 2. Flag repeated failures (>= 2)
      for (const [toolId, count] of failureCounts.entries()) {
        if (count >= 2) {
          insights.push({
            id: `opt-fail-${toolId}`,
            kind: 'repeated-failure',
            severity: 'advisory',
            title: `Repeated failures on "${toolId}"`,
            detail: `Tool "${toolId}" failed ${count} time(s) across recent executions.`,
            targetTool: toolId,
            suggestion: `Attach a recovery branch or precondition check before "${toolId}".`,
            advisoryOnly: true,
            createdAt: now,
          });
        }
      }

      // 3. Flag slow operations
      for (const [toolId, samples] of durationSamples.entries()) {
        const avg = Math.round(samples.reduce((a, b) => a + b, 0) / samples.length);
        if (avg >= SLOW_NODE_THRESHOLD_MS) {
          insights.push({
            id: `opt-slow-${toolId}`,
            kind: 'slow-operation',
            severity: 'info',
            title: `Slow operation: ${toolId} (~${avg}ms)`,
            detail: `Average observed duration across ${samples.length} run(s) is ${avg}ms.`,
            targetTool: toolId,
            suggestion: `Schedule independent steps in parallel alongside "${toolId}" to minimize total runtime.`,
            advisoryOnly: true,
            createdAt: now,
          });
        }
      }

      // 4. Recommend parallel wave reordering for serialized independent tasks
      for (const task of tasks.slice(0, 8)) {
        const chainNodes = task.workflow.nodes.filter(
          (n) => n.kind === 'tool' && n.dependencies.length === 1
        );
        if (chainNodes.length >= 2) {
          insights.push({
            id: `opt-par-${task.id}`,
            kind: 'parallel-reordering',
            severity: 'info',
            title: 'Potential parallel optimization available',
            detail: `Workflow "${task.goal.slice(0, 48)}" has linear dependencies that may be independent.`,
            suggestion: 'Run read-only diagnostic/memory nodes concurrently when data dependencies do not overlap.',
            advisoryOnly: true,
            createdAt: now,
          });
          break;
        }
      }

      // 5. Highlight high-success skills
      for (const skill of skills.slice(0, 4)) {
        if (skill.metrics.successCount >= 2 && skill.metrics.failureCount === 0) {
          insights.push({
            id: `opt-skill-${skill.id}`,
            kind: 'skill-candidate',
            severity: 'info',
            title: `Verified reusable procedure: "${skill.name}"`,
            detail: `${skill.metrics.successCount} verified run(s), avg ${skill.metrics.avgDurationMs}ms.`,
            suggestion: 'Reuse this verified workflow directly to save planning latency & model calls.',
            advisoryOnly: true,
            createdAt: now,
          });
        }
      }

      return insights.slice(0, 12);
    },

    optimizeWorkflow(workflow: WorkflowDefinition, insights: OptimizationInsight[]) {
      const appliedNotes: string[] = [];
      const seenTools = new Set<string>();
      const removedIds = new Set<string>();

      const failingTools = new Set(
        insights
          .filter((i) => i.kind === 'repeated-failure' && i.targetTool)
          .map((i) => i.targetTool!)
      );

      const optimizedNodes = workflow.nodes
        .filter((node) => {
          // Deduplicate consecutive identical read-only tool steps without approval requirements
          if (
            node.kind === 'tool' &&
            node.requiredTool &&
            node.requiredTool !== 'verify.outcome' &&
            !node.requiresApproval &&
            (node.requiredTool === 'memory.search' || node.requiredTool === 'device.diagnostics')
          ) {
            if (seenTools.has(node.requiredTool)) {
              removedIds.add(node.id);
              appliedNotes.push(`Deduplicated redundant "${node.requiredTool}" node (${node.id}).`);
              return false;
            }
            seenTools.add(node.requiredTool);
          }
          return true;
        })
        .map((node) => {
          const cleanDeps = node.dependencies.filter((d) => !removedIds.has(d));
          const updatedNote =
            node.requiredTool && failingTools.has(node.requiredTool)
              ? `${node.note ? `${node.note} · ` : ''}Optimizer note: prior failures observed on ${node.requiredTool}; bounded recovery active.`
              : node.note;
          return {
            ...node,
            dependencies: cleanDeps,
            note: updatedNote,
          };
        });

      return {
        workflow: {
          ...workflow,
          nodes: optimizedNodes,
        },
        appliedNotes,
      };
    },
  };
}
