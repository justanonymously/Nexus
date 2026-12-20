/**
 * NEXUS 2.1 — Phase 2: Architecture Preparation Contracts
 *
 * Zero-dependency TypeScript interfaces and adapter descriptors preparing clean
 * extension seams for:
 *   1. Device Intelligence Center
 *   2. Knowledge Graph
 *   3. Visual Automation Studio
 *   4. Multi-Model Intelligence
 *
 * None of these four modules perform fake runtime execution yet. Adapters are
 * explicitly registered with status 'planned' until implemented in Phase 2+.
 */

import type { GeminiModelId, MemoryCategory } from '../../core/types';
import type { TimelineCategory, TimelineStatus } from '../timeline/timelineStore';

export type ModuleReadinessState = 'ready' | 'planned' | 'partial' | 'blocked';

export interface NexusModuleDescriptor {
  id: 'device-intelligence' | 'knowledge-graph' | 'visual-automation' | 'multi-model' | 'task-planner';
  name: string;
  phase: string;
  readiness: ModuleReadinessState;
  description: string;
  dependsOn: string[];
}

// ---------------------------------------------------------------------------
// 1. Device Intelligence Center
// ---------------------------------------------------------------------------

export interface DeviceCapabilityStatus {
  id: 'accessibility' | 'notification-listener' | 'overlay' | 'camera' | 'microphone' | 'battery' | 'connectivity';
  available: boolean;
  granted: boolean;
  source: 'android-native' | 'web-api' | 'unavailable';
  detail?: string;
}

export interface DeviceContextSignal {
  key: string;
  value: string | number | boolean;
  confidence: number; // 0..1
  observedAt: string;
}

export interface DeviceIntelligenceSnapshot {
  capturedAt: string;
  platform: 'android-apk' | 'web-pwa';
  batteryLevel: number | null;
  batteryCharging: boolean | null;
  online: boolean;
  foregroundApp?: string;
  capabilities: DeviceCapabilityStatus[];
  signals: DeviceContextSignal[];
}

export interface DeviceIntelligenceProvider {
  readonly descriptor: NexusModuleDescriptor;
  captureSnapshot(): Promise<DeviceIntelligenceSnapshot>;
  getCapabilities(): Promise<DeviceCapabilityStatus[]>;
  subscribeSignals?(listener: (signal: DeviceContextSignal) => void): () => void;
}

// ---------------------------------------------------------------------------
// 2. Knowledge Graph
// ---------------------------------------------------------------------------

export type KnowledgeNodeType =
  | 'person'
  | 'app'
  | 'project'
  | 'goal'
  | 'preference'
  | 'fact'
  | 'device'
  | 'event'
  | 'concept';

export type KnowledgeRelationType =
  | 'prefers'
  | 'works-on'
  | 'uses'
  | 'depends-on'
  | 'related-to'
  | 'contradicts'
  | 'supersedes'
  | 'triggers';

export interface KnowledgeNode {
  id: string;
  type: KnowledgeNodeType;
  label: string;
  sourceMemoryIds: string[];
  category?: MemoryCategory;
  confidence: number; // 0..1
  updatedAt: string;
}

export interface KnowledgeEdge {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  relation: KnowledgeRelationType;
  weight: number; // 0..1
  evidence?: string;
  updatedAt: string;
}

export interface KnowledgeQuery {
  seedText?: string;
  nodeTypes?: KnowledgeNodeType[];
  relations?: KnowledgeRelationType[];
  maxDepth?: number;
  limit?: number;
}

export interface KnowledgeSubgraph {
  nodes: KnowledgeNode[];
  edges: KnowledgeEdge[];
  generatedAt: string;
}

export interface KnowledgeGraphProvider {
  readonly descriptor: NexusModuleDescriptor;
  rebuildFromMemories(memoryIds?: string[]): Promise<{ nodeCount: number; edgeCount: number }>;
  querySubgraph(query: KnowledgeQuery): Promise<KnowledgeSubgraph>;
  findContradictions(): Promise<KnowledgeEdge[]>;
}

// ---------------------------------------------------------------------------
// 3. Visual Automation Studio
// ---------------------------------------------------------------------------

export type AutomationNodeKind =
  | 'trigger'
  | 'condition'
  | 'action'
  | 'ai-decision'
  | 'approval-gate'
  | 'delay'
  | 'output';

export interface AutomationGraphNode {
  id: string;
  kind: AutomationNodeKind;
  label: string;
  position: { x: number; y: number };
  config: Record<string, string | number | boolean | null>;
}

export interface AutomationGraphEdge {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  branchLabel?: string;
}

export interface AutomationGraph {
  id: string;
  schemaVersion: 1;
  name: string;
  enabled: boolean;
  nodes: AutomationGraphNode[];
  edges: AutomationGraphEdge[];
  updatedAt: string;
}

export interface AutomationRunReport {
  runId: string;
  graphId: string;
  status: TimelineStatus;
  executedNodeIds: string[];
  skippedNodeIds: string[];
  startedAt: string;
  durationMs: number;
  errorMessage?: string;
}

export interface AutomationStudioProvider {
  readonly descriptor: NexusModuleDescriptor;
  validateGraph(graph: AutomationGraph): { valid: boolean; errors: string[] };
  executeGraph(graphId: string, context?: Record<string, unknown>): Promise<AutomationRunReport>;
  listGraphs(): Promise<AutomationGraph[]>;
}

// ---------------------------------------------------------------------------
// 4. Multi-Model Intelligence
// ---------------------------------------------------------------------------

export type IntelligenceTaskKind =
  | 'chat'
  | 'planning'
  | 'memory-extract'
  | 'vision'
  | 'evolution'
  | 'summarization'
  | 'classification';

export interface ModelProfile {
  id: GeminiModelId | string;
  provider: 'gemini' | 'local' | 'custom';
  displayName: string;
  strengths: IntelligenceTaskKind[];
  supportsVision: boolean;
  supportsStreaming: boolean;
  estimatedLatencyMs?: number;
}

export interface ModelRouteDecision {
  taskKind: IntelligenceTaskKind;
  selectedModel: string;
  fallbackModels: string[];
  reason: string;
  decidedAt: string;
}

export interface ModelComparisonResult {
  taskKind: IntelligenceTaskKind;
  candidates: {
    modelId: string;
    durationMs: number;
    ok: boolean;
    errorMessage?: string;
  }[];
  winnerModelId?: string;
}

export interface MultiModelProvider {
  readonly descriptor: NexusModuleDescriptor;
  listProfiles(): ModelProfile[];
  routeTask(taskKind: IntelligenceTaskKind, preferredModel?: string): ModelRouteDecision;
  compareModels?(taskKind: IntelligenceTaskKind, prompt: string, candidateIds: string[]): Promise<ModelComparisonResult>;
}

// ---------------------------------------------------------------------------
// Unified Timeline Telemetry Hook (shared across future Phase 2 adapters)
// ---------------------------------------------------------------------------

export interface TimelineEventSink {
  emit(event: {
    category: TimelineCategory;
    status: TimelineStatus;
    title: string;
    summary?: string;
    source: string;
    durationMs?: number;
    metadata?: Record<string, unknown>;
  }): void;
}

// ---------------------------------------------------------------------------
// 5. Intelligent Task Planner (Phase 4.1)
// ---------------------------------------------------------------------------

export interface TaskPlannerProvider {
  readonly descriptor: NexusModuleDescriptor;
  planGoal(request: string, options?: { model?: GeminiModelId; memoryHints?: string[] }): Promise<{
    id: string;
    summary: string;
    priority: 'critical' | 'high' | 'normal' | 'low';
    stepCount: number;
    valid: boolean;
    executionMode: 'plan-only';
  }>;
}

// ---------------------------------------------------------------------------
// Phase 2+ Registry
// ---------------------------------------------------------------------------

export const NEXUS_21_MODULE_REGISTRY: NexusModuleDescriptor[] = [
  {
    id: 'device-intelligence',
    name: 'Device Intelligence Center',
    phase: 'NEXUS 2.1 · Phase 3',
    readiness: 'partial',
    description: 'Live provider implemented (deviceIntelligenceService.ts + Kotlin getDeviceIntelligenceReport); physical Android APK device check pending.',
    dependsOn: ['src/core/nativeBridge.ts', 'src/core/diagnostics.ts', 'src/modules/timeline/timelineStore.ts'],
  },
  {
    id: 'task-planner',
    name: 'Intelligent Task Planner & Autonomous Workflow Engine',
    phase: 'NEXUS 2.1 · Phases 4.1, 4.2, 4.6 & 4.7',
    readiness: 'ready',
    description: 'Plan-only analyzer, DAG parallel execution, Unified Intelligence Core, 7-role persistent workflow engine, Skill Memory, Adaptive Optimizer, and checkpoint recovery.',
    dependsOn: [
      'src/modules/planner/taskPlannerService.ts',
      'src/modules/planner/agentExecutionService.ts',
      'src/modules/intelligence/intelligenceCore.ts',
      'src/modules/autonomous/autonomousAgentManager.ts',
      'src/modules/autonomous/workflowEngine.ts',
      'src/modules/autonomous/skillMemoryStore.ts',
      'src/modules/autonomous/adaptiveOptimizer.ts',
      'src/modules/timeline/timelineStore.ts',
    ],
  },
  {
    id: 'knowledge-graph',
    name: 'Knowledge Graph & Memory Intelligence',
    phase: 'NEXUS 2.1 · Phase 4.5',
    readiness: 'ready',
    description: '8-layer v2 memory engine, local typed KnowledgeGraphProvider with contradiction/supersede edges, semantic/graph-boosted retrieval, privacy filtering, and integrity validation.',
    dependsOn: [
      'src/modules/memory/memoryService.ts',
      'src/modules/memory/memoryEngine.ts',
      'src/modules/memory/memoryRetrieval.ts',
      'src/modules/memory/knowledgeGraph.ts',
      'src/modules/memory/memorySchema.ts',
      'src/modules/memory/memoryPrivacy.ts',
    ],
  },
  {
    id: 'visual-automation',
    name: 'Visual Automation Studio',
    phase: 'NEXUS 2.1 · Phase 2',
    readiness: 'planned',
    description: 'Interface prepared for validated node-graph automations with approval gates and execution reports.',
    dependsOn: ['src/modules/safety/safetyGuardrails.ts', 'src/modules/agents/orchestrator.ts'],
  },
  {
    id: 'multi-model',
    name: 'Multi-Model Intelligence',
    phase: 'NEXUS 2.1 · Phase 4.4',
    readiness: 'ready',
    description: 'Automatic deterministic 9-category ModelRouter with capability matching, fallback, circuit breakers, rate-limit cooldown, duplicate protection, telemetry, and manual override.',
    dependsOn: [
      'src/modules/ai/modelManager.ts',
      'src/modules/ai/providers/modelRegistry.ts',
      'src/modules/ai/providers/providerManager.ts',
      'src/modules/ai/providers/geminiProvider.ts',
      'src/modules/ai/providers/openAICompatibleProvider.ts',
      'src/modules/ai/providers/providerHealthService.ts',
      'src/modules/ai/router/modelRouter.ts',
      'src/modules/ai/router/requestClassifier.ts',
      'src/modules/ai/router/circuitBreaker.ts',
      'src/modules/ai/router/routingTelemetry.ts',
    ],
  },
];

export function getNexus21ModuleRegistry(): NexusModuleDescriptor[] {
  return NEXUS_21_MODULE_REGISTRY.map((m) => ({ ...m, dependsOn: [...m.dependsOn] }));
}
