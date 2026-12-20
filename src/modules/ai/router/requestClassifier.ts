/**
 * NEXUS Phase 4.4 — Deterministic Request Classifier
 *
 * Classifies incoming requests across 9 supported routing categories using
 * transparent, zero-overhead deterministic rules. Never executes tools, never
 * modifies permissions, and never sends private text to external classifiers.
 */

import type { ProviderCapability } from '../providers/providerTypes.ts';
import type {
  LatencyTarget,
  RoutingCategory,
  RoutingClassification,
} from './routingTypes.ts';

export interface ClassifierInput {
  message: string;
  historyTextLength?: number;
  hasImage?: boolean;
  hasDocument?: boolean;
  isVoiceTranscription?: boolean;
  requiresJson?: boolean;
  requiresStreaming?: boolean;
  /** Non-sensitive estimated token count of retrieved memory context (never stores content). */
  extraContextTokens?: number;
  /** Optional explicit hint from trusted internal callers (e.g. Task Planner). */
  categoryHint?: RoutingCategory;
}

const IMAGE_RE =
  /\b(image|photo|picture|screenshot|camera|ocr|what(?:'s| is)\s+in\s+this|describe\s+this|read\s+this\s+screen|diagram|scan)\b/i;

const VOICE_TRANSCRIPTION_RE =
  /\b(transcribe|transcription|voice\s+memo|audio\s+clip|speech\s+to\s+text|dictat(?:e|ion)|convert\s+to\s+speech|read\s+aloud|speak\s+this|tts)\b/i;

const CODING_RE =
  /(```|\b(code|bug|debug|stack\s*trace|typescript|javascript|kotlin|python|java|sql|regex|refactor|compile|build\s+error|syntax\s+error|typeerror|nullpointer|function|component|endpoint|api\s+route|unit\s+test|git\s+diff|patch|algorithm|docker|gradle)\b)/i;

const PLANNING_AGENT_RE =
  /\b(plan\s+(?:a|my|the|out)|step[- ]by[- ]step\s+plan|multi[- ]step|workflow|automate|schedule\s+and|execute\s+plan|orchestrate|task\s+graph|dag|dependencies|break\s+down\s+this\s+goal|create\s+an?\s+action\s+plan|agent\s+run)\b/i;

const DOCUMENT_RE =
  /\b(document|pdf|contract|policy|report|manuscript|transcript|article|paper|chapter|spreadsheet|csv|extract\s+from|summarize\s+(?:this|the)\s+(?:file|doc|document|report|article|notes))\b/i;

const REASONING_RE =
  /\b(prove|trade[- ]?offs?|architect(?:ure|ural)|evaluate|critique|root\s+cause|derive|theorem|paradox|multi[- ]factor|pros\s+and\s+cons|compare\s+.+\s+(?:vs|versus|and)\s+.+|why\s+does|deep\s+analysis|step[- ]by[- ]step\s+reasoning|logic\s+puzzle|strategy)\b/i;

const RESEARCH_RE =
  /\b(research|investigate|overview\s+of|latest|compare\s+options|market|benchmark|history\s+of|explain\s+in\s+detail|deep\s+dive|sources|literature|survey)\b/i;

const SIMPLE_FACTUAL_RE =
  /^(?:what(?:'s| is)|who(?:'s| is)|when(?:'s| is| was| did)|where(?:'s| is)|how\s+(?:many|much|tall|far|old)|define|convert|calculate|\d+\s*[\+\-\*\/\%]\s*\d+)\b/i;

const SHORT_CONTINUATION_RE =
  /^(?:yes|yeah|yep|ok|okay|sure|no|nope|continue|proceed|go\s+ahead|cancel|next|resume)[.!]*$/i;

function estimateTokens(message: string, historyTextLength = 0, extraContextTokens = 0): number {
  const totalChars = Math.max(0, message.length + historyTextLength);
  const extra = Number.isFinite(extraContextTokens) && extraContextTokens > 0 ? Math.round(extraContextTokens) : 0;
  return Math.max(1, Math.ceil(totalChars / 4) + extra);
}

function dedupeCaps(caps: ProviderCapability[]): ProviderCapability[] {
  return Array.from(new Set(caps));
}

export function classifyRoutingRequest(input: ClassifierInput): RoutingClassification {
  const text = (input.message ?? '').trim();
  const lower = text.toLowerCase();
  const words = text ? text.split(/\s+/).length : 0;
  const contextEstimateTokens = estimateTokens(text, input.historyTextLength, input.extraContextTokens);
  const streaming = input.requiresStreaming !== false;

  const baseCaps = (extras: ProviderCapability[] = []): ProviderCapability[] => {
    const list: ProviderCapability[] = ['chat', ...extras];
    if (streaming) list.push('streaming');
    if (input.requiresJson) list.push('json');
    return dedupeCaps(list);
  };

  // Explicit trusted category hint (e.g. from Task Planner or Vision service)
  if (input.categoryHint) {
    return buildHintedClassification(input.categoryHint, contextEstimateTokens, input);
  }

  // 1. Image understanding (hard requirement: vision)
  if (input.hasImage || IMAGE_RE.test(text)) {
    const reqCaps: ProviderCapability[] = ['vision'];
    if (input.hasDocument) reqCaps.push('document');
    return {
      category: 'image-understanding',
      complexity: words > 30 || input.hasDocument ? 3 : 2,
      requiredCapabilities: baseCaps(reqCaps),
      contextEstimateTokens,
      latencyTarget: 'balanced',
      classifierMode: 'deterministic',
      reason: input.hasImage
        ? 'Request includes image attachment(s) requiring verified vision capability.'
        : 'Request references visual/image inspection or OCR.',
    };
  }

  // 1b. Binary document / PDF analysis (hard requirement: document when PDF attached)
  if (input.hasDocument) {
    return {
      category: 'document-analysis',
      complexity: 3,
      requiredCapabilities: baseCaps(['document']),
      contextEstimateTokens,
      latencyTarget: 'balanced',
      classifierMode: 'deterministic',
      reason: 'Request includes document/PDF attachment requiring verified document capability.',
    };
  }

  // 2. Voice & transcription
  if (input.isVoiceTranscription || VOICE_TRANSCRIPTION_RE.test(text)) {
    const wantsTts = /\b(convert\s+to\s+speech|tts)\b/i.test(text);
    return {
      category: 'voice-transcription',
      complexity: 1,
      requiredCapabilities: wantsTts ? ['audio-tts'] : baseCaps(),
      contextEstimateTokens,
      latencyTarget: 'low',
      classifierMode: 'deterministic',
      reason: wantsTts
        ? 'Request explicitly asks for text-to-speech synthesis.'
        : 'Voice/transcription request prioritized for low latency.',
    };
  }

  // 3. Coding and debugging
  if (CODING_RE.test(text)) {
    const complex =
      text.includes('```') ||
      words > 45 ||
      /\b(architect|refactor|race\s+condition|deadlock|memory\s+leak|security|root\s+cause)\b/i.test(text);
    return {
      category: 'coding-debugging',
      complexity: complex ? 4 : 3,
      requiredCapabilities: baseCaps(complex ? ['reasoning'] : []),
      contextEstimateTokens,
      latencyTarget: complex ? 'thorough' : 'balanced',
      classifierMode: 'deterministic',
      reason: complex
        ? 'Complex coding/debugging request detected; prioritizing strong reasoning.'
        : 'Coding or debugging request detected.',
    };
  }

  // 4. Planning and agent tasks
  if (PLANNING_AGENT_RE.test(text)) {
    return {
      category: 'planning-agent',
      complexity: words > 35 ? 4 : 3,
      requiredCapabilities: baseCaps(['tool-planning']),
      contextEstimateTokens,
      latencyTarget: 'balanced',
      classifierMode: 'deterministic',
      reason: 'Multi-step planning or agent orchestration request detected.',
    };
  }

  // 5. Document analysis (explicit keyword or very long pasted content)
  if (DOCUMENT_RE.test(text) || text.length >= 1600) {
    return {
      category: 'document-analysis',
      complexity: text.length >= 3000 ? 4 : 3,
      requiredCapabilities: baseCaps(),
      contextEstimateTokens,
      latencyTarget: 'balanced',
      classifierMode: 'deterministic',
      reason:
        text.length >= 1600
          ? 'Long document/content payload detected (~' + contextEstimateTokens + ' tokens).'
          : 'Document analysis or summarization request detected.',
    };
  }

  // 6. Complex reasoning
  if (REASONING_RE.test(text) || (words >= 60 && /\?/.test(text))) {
    return {
      category: 'complex-reasoning',
      complexity: words > 50 ? 5 : 4,
      requiredCapabilities: baseCaps(['reasoning']),
      contextEstimateTokens,
      latencyTarget: 'thorough',
      classifierMode: 'deterministic',
      reason: 'Analytical, comparative, or deep reasoning request detected.',
    };
  }

  // 7. Research
  if (RESEARCH_RE.test(text)) {
    return {
      category: 'research',
      complexity: 3,
      requiredCapabilities: baseCaps(),
      contextEstimateTokens,
      latencyTarget: 'balanced',
      classifierMode: 'deterministic',
      reason: 'Research or detailed topic-exploration request detected.',
    };
  }

  // 8. Simple factual questions
  if (words <= 14 && (SIMPLE_FACTUAL_RE.test(lower) || /^\d[\d\s+\-*/().%=]+$/.test(lower))) {
    return {
      category: 'simple-factual',
      complexity: 1,
      requiredCapabilities: baseCaps(),
      contextEstimateTokens,
      latencyTarget: 'low',
      classifierMode: 'deterministic',
      reason: 'Short direct factual/calculation query suited for lowest latency.',
    };
  }

  // 9. General conversation (default, including short contextual replies)
  const isContinuation = SHORT_CONTINUATION_RE.test(text);
  return {
    category: 'general-conversation',
    complexity: isContinuation ? 1 : words > 35 ? 2 : 1,
    requiredCapabilities: baseCaps(),
    contextEstimateTokens,
    latencyTarget: 'low',
    classifierMode: 'deterministic',
    reason: isContinuation
      ? 'Contextual short reply routed for fast conversational continuity.'
      : 'General conversational turn routed with balanced speed and quality.',
  };
}

function buildHintedClassification(
  category: RoutingCategory,
  contextEstimateTokens: number,
  input: ClassifierInput
): RoutingClassification {
  const streaming = input.requiresStreaming !== false;
  const extras: ProviderCapability[] = [];
  let complexity: 1 | 2 | 3 | 4 | 5 = 2;
  let latencyTarget: LatencyTarget = 'balanced';

  switch (category) {
    case 'image-understanding':
      extras.push('vision');
      if (input.hasDocument) extras.push('document');
      complexity = 3;
      break;
    case 'voice-transcription':
      complexity = 1;
      latencyTarget = 'low';
      break;
    case 'planning-agent':
      extras.push('tool-planning');
      complexity = 3;
      break;
    case 'complex-reasoning':
      extras.push('reasoning');
      complexity = 4;
      latencyTarget = 'thorough';
      break;
    case 'coding-debugging':
      extras.push('reasoning');
      complexity = 3;
      latencyTarget = 'balanced';
      break;
    case 'document-analysis':
      if (input.hasDocument) extras.push('document');
      if (input.hasImage) extras.push('vision');
      complexity = 3;
      break;
    case 'research':
      complexity = 3;
      break;
    case 'simple-factual':
      complexity = 1;
      latencyTarget = 'low';
      break;
    default:
      complexity = 1;
      latencyTarget = 'low';
      break;
  }

  const caps: ProviderCapability[] = ['chat', ...extras];
  if (streaming) caps.push('streaming');
  if (input.requiresJson) caps.push('json');

  return {
    category,
    complexity,
    requiredCapabilities: dedupeCaps(caps),
    contextEstimateTokens,
    latencyTarget,
    classifierMode: 'deterministic',
    reason: `Explicit category hint "${category}".`,
  };
}
