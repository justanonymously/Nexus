/**
 * NEXUS 2.1 — Phase 4.2.1: Persistent Conversation Context & Transcript Types
 *
 * Defines unique session/message records, pending clarification/approval state,
 * short-reply intent classification, and storage backend reporting.
 */

export type ConversationRole = 'user' | 'assistant' | 'system';

export type ConversationMessageKind =
  | 'chat'
  | 'voice'
  | 'vision'
  | 'tool'
  | 'approval'
  | 'clarification'
  | 'plan'
  | 'error'
  | 'status';

export type ConversationMessageStatus =
  | 'sending'
  | 'streaming'
  | 'complete'
  | 'interrupted'
  | 'error'
  | 'cancelled';

export type ConversationStorageBackend = 'IndexedDB' | 'localStorage' | 'memory';

export type ShortReplyIntent = 'affirm' | 'deny' | 'continue' | 'cancel' | 'none';

export interface PendingInteractionState {
  id: string;
  type: 'approval' | 'clarification' | 'question' | 'continuation';
  prompt: string;
  relatedRunId?: string;
  relatedStepId?: string;
  relatedPlanId?: string;
  relatedActionId?: string;
  createdAt: string;
}

export interface ConversationMessage {
  id: string;
  conversationId: string;
  role: ConversationRole;
  kind: ConversationMessageKind;
  text: string;
  timestamp: string; // ISO-8601 UTC
  status: ConversationMessageStatus;
  clientRequestId?: string;
  source?: 'text' | 'voice' | 'vision' | 'tool' | 'system' | 'ai';
  model?: string;
  errorCode?: string;
  errorMessage?: string;
  retryPrompt?: string;
  metadata?: Record<string, string | number | boolean | null>;
  redacted?: boolean;
}

export interface ConversationSession {
  id: string;
  schemaVersion: 1;
  title: string;
  createdAt: string;
  updatedAt: string;
  interactionId?: string;
  pendingState?: PendingInteractionState | null;
  messageCount: number;
  lastMessagePreview: string;
  /** When true, prompts in this conversation stay on Local Gemma unless the user explicitly approves cloud usage. */
  isPrivate?: boolean;
}
