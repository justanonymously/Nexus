/**
 * NEXUS 2.1 — Phase 4.2.1: Short-Reply & Contextual Turn Resolver
 *
 * Ensures brief replies ("yes", "ok", "no", "proceed", "continue", "cancel")
 * are NEVER interpreted as standalone new conversations:
 *   1. Active Phase 4.2 execution step approval gate
 *   2. Active SafetyGuardrails critical action modal
 *   3. Stored pending clarification / question / continuation state
 *   4. Preceding assistant turn in the active conversation transcript
 */

import { classifyMultilingualShortReply } from '../voice/voiceLanguage';
import type {
  ConversationMessage,
  PendingInteractionState,
  ShortReplyIntent,
} from './conversationTypes';

const AFFIRM_RE =
  /^(?:yes|yeah|yep|yup|sure|ok|okay|k|alright|confirm|confirmed|approve|approved|accept|do\s+it|go\s+ahead|sounds\s+good|please\s+do|yes\s+please)[.!]*$/i;
const DENY_RE =
  /^(?:no|nope|nah|deny|denied|reject|rejected|decline|skip|don'?t|do\s+not|stop\s+that|no\s+thanks)[.!]*$/i;
const CONTINUE_RE =
  /^(?:continue|proceed|keep\s+going|go\s+on|next|carry\s+on|resume|move\s+on|finish\s+it)[.!]*$/i;
const CANCEL_RE =
  /^(?:cancel|abort|never\s*mind|nevermind|forget\s+it|stop|exit)[.!]*$/i;

export function classifyShortReply(input: string): ShortReplyIntent {
  const cleaned = input.trim();
  if (!cleaned || cleaned.split(/\s+/).length > 5) return 'none';
  if (CANCEL_RE.test(cleaned)) return 'cancel';
  if (CONTINUE_RE.test(cleaned)) return 'continue';
  if (AFFIRM_RE.test(cleaned)) return 'affirm';
  if (DENY_RE.test(cleaned)) return 'deny';
  return classifyMultilingualShortReply(cleaned);
}

/**
 * Detect whether an assistant reply leaves an open question, clarification,
 * or confirmation prompt that the user may answer with "yes"/"ok"/"no"/"continue".
 */
export function detectAssistantPendingQuestion(
  assistantText: string
): PendingInteractionState | null {
  const text = assistantText.trim();
  if (!text) return null;

  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  const tail = sentences.slice(-2).join(' ').trim();
  const endsWithQuestion = /\?\s*["']?$/.test(text);
  const hasPromptPhrase =
    /\b(would\s+you\s+like|should\s+i|shall\s+i|do\s+you\s+want|want\s+me\s+to|confirm\s+if|let\s+me\s+know\s+if|ready\s+for\s+me\s+to|proceed\s+with|clarify|which\s+one)\b/i.test(
      tail
    );

  if (!endsWithQuestion && !hasPromptPhrase) return null;

  const isClarification = /\b(clarify|which\s+one|what\s+time|who\s+is|specify|missing|mean\s+by)\b/i.test(tail);
  return {
    id: `pending-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    type: isClarification ? 'clarification' : 'question',
    prompt: tail.slice(0, 260),
    createdAt: new Date().toISOString(),
  };
}

export type ContextualResolution =
  | {
      handled: true;
      action: 'approve_execution_step' | 'reject_execution_step' | 'cancel_execution' | 'confirm_safety' | 'cancel_safety';
      intent: ShortReplyIntent;
      runId?: string;
      stepId?: string;
      summary: string;
    }
  | {
      handled: false;
      intent: ShortReplyIntent;
      contextualMessage: string;
      matchedPending?: PendingInteractionState | null;
      usedPreviousTurn: boolean;
    };

export function resolveContextualReply(params: {
  rawInput: string;
  messages: ConversationMessage[];
  pendingState?: PendingInteractionState | null;
  pendingExecutionApproval?: { runId: string; stepId: string; objective: string } | null;
  pendingSafetyAction?: { id: string; title: string } | null;
}): ContextualResolution {
  const { rawInput, messages, pendingState, pendingExecutionApproval, pendingSafetyAction } = params;
  const cleaned = rawInput.trim();
  const intent = classifyShortReply(cleaned);

  // 1. Active Phase 4.2 execution step approval gate has highest priority
  if (pendingExecutionApproval && intent !== 'none') {
    if (intent === 'affirm' || intent === 'continue') {
      return {
        handled: true,
        action: 'approve_execution_step',
        intent,
        runId: pendingExecutionApproval.runId,
        stepId: pendingExecutionApproval.stepId,
        summary: `Approved step: "${pendingExecutionApproval.objective}".`,
      };
    }
    if (intent === 'deny') {
      return {
        handled: true,
        action: 'reject_execution_step',
        intent,
        runId: pendingExecutionApproval.runId,
        stepId: pendingExecutionApproval.stepId,
        summary: `Rejected & skipped step: "${pendingExecutionApproval.objective}".`,
      };
    }
    if (intent === 'cancel') {
      return {
        handled: true,
        action: 'cancel_execution',
        intent,
        runId: pendingExecutionApproval.runId,
        summary: 'Cancelled active plan execution.',
      };
    }
  }

  // 2. Active SafetyGuardrails confirmation modal
  if (pendingSafetyAction && intent !== 'none') {
    if (intent === 'affirm' || intent === 'continue') {
      return {
        handled: true,
        action: 'confirm_safety',
        intent,
        summary: `Confirmed action: "${pendingSafetyAction.title}".`,
      };
    }
    if (intent === 'deny' || intent === 'cancel') {
      return {
        handled: true,
        action: 'cancel_safety',
        intent,
        summary: `Cancelled action: "${pendingSafetyAction.title}".`,
      };
    }
  }

  // 3. Explicit stored pending clarification/question/continuation
  if (pendingState && (intent !== 'none' || pendingState.type === 'clarification')) {
    return {
      handled: false,
      intent,
      matchedPending: pendingState,
      usedPreviousTurn: true,
      contextualMessage:
        `The user replied "${cleaned}" directly in response to your previous ${pendingState.type}: "${pendingState.prompt}". Continue that exact thread without starting over.`,
    };
  }

  // 4. Short reply with preceding assistant turn (never send bare "yes"/"ok"/"continue" without context)
  if (intent !== 'none') {
    const lastAssistant = [...messages]
      .reverse()
      .find(
        (m) =>
          m.role === 'assistant' &&
          m.status !== 'error' &&
          m.text.trim().length > 0 &&
          m.kind !== 'error'
      );
    if (lastAssistant) {
      return {
        handled: false,
        intent,
        matchedPending: null,
        usedPreviousTurn: true,
        contextualMessage:
          `The user replied "${cleaned}" in response to your previous message: "${lastAssistant.text.slice(0, 260)}". Interpret and continue in that exact context.`,
      };
    }
  }

  return {
    handled: false,
    intent,
    matchedPending: null,
    usedPreviousTurn: false,
    contextualMessage: cleaned,
  };
}
