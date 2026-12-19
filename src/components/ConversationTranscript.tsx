import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  History,
  Loader2,
  MessageSquarePlus,
  Mic,
  RefreshCw,
  ShieldCheck,
  Square,
  Trash2,
  User,
  Wrench,
  X,
} from 'lucide-react';
import type {
  ConversationMessage,
  ConversationSession,
  ConversationStorageBackend,
} from '../modules/conversation/conversationTypes';

interface ConversationTranscriptProps {
  session: ConversationSession | null;
  sessions: ConversationSession[];
  messages: ConversationMessage[];
  backend: ConversationStorageBackend;
  isStreaming: boolean;
  assistantName?: string;
  onNewConversation: () => void;
  onSwitchConversation: (conversationId: string) => void;
  onDeleteConversation: (conversationId: string) => void;
  onClearAllConversations: () => void;
  onCancelStream: () => void;
  onRetryMessage: (message: ConversationMessage) => void;
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  } catch {
    return '';
  }
}

export const ConversationTranscript: React.FC<ConversationTranscriptProps> = ({
  session,
  sessions,
  messages,
  backend,
  isStreaming,
  assistantName = 'NEXUS',
  onNewConversation,
  onSwitchConversation,
  onDeleteConversation,
  onClearAllConversations,
  onCancelStream,
  onRetryMessage,
}) => {
  const [showHistory, setShowHistory] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [stickToBottom, setStickToBottom] = useState(true);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const prevCountRef = useRef(0);

  const handleScroll = () => {
    const el = scrollerRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setStickToBottom(distance < 80);
  };

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const addedUserMsg =
      messages.length > prevCountRef.current &&
      messages[messages.length - 1]?.role === 'user';
    prevCountRef.current = messages.length;
    if (stickToBottom || addedUserMsg) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, stickToBottom]);

  const pending = session?.pendingState;

  return (
    <div className="nexus-panel flex flex-col gap-2.5 rounded-[24px] p-3.5">
      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Bot className="h-4 w-4 shrink-0 text-[#19E6D4]" />
          <div className="min-w-0">
            <h3 className="truncate font-display text-xs font-semibold text-white">
              {session?.title || 'Conversation'}
            </h3>
            <p className="font-mono text-[9px] text-[#8995A3]">
              {messages.length} msg{messages.length === 1 ? '' : 's'} · {backend}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {isStreaming && (
            <button
              type="button"
              onClick={onCancelStream}
              className="inline-flex items-center gap-1 rounded-xl border border-rose-400/45 bg-rose-500/15 px-2 py-1 text-[10px] font-semibold text-rose-300"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
              Stop
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowHistory((v) => !v)}
            title="Conversation history"
            className={`inline-flex items-center gap-1 rounded-xl border px-2 py-1 text-[10px] font-semibold ${
              showHistory
                ? 'border-[#19E6D4]/45 bg-[#19E6D4]/15 text-[#19E6D4]'
                : 'border-white/10 bg-white/5 text-[#8995A3] hover:text-white'
            }`}
          >
            <History className="h-3 w-3" />
            {sessions.length}
          </button>
          <button
            type="button"
            onClick={() => {
              setConfirmClear(false);
              onNewConversation();
            }}
            title="New conversation"
            className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2 py-1 text-[10px] font-semibold text-[#19E6D4] hover:bg-white/10"
          >
            <MessageSquarePlus className="h-3 w-3" />
            New
          </button>
          <button
            type="button"
            onClick={() => setConfirmClear((v) => !v)}
            title="Clear all conversations"
            aria-label="Clear conversations"
            className="inline-flex items-center justify-center rounded-xl border border-white/10 bg-white/5 p-1.5 text-[#8995A3] hover:text-rose-300"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Inline Clear Confirmation (no window.confirm) */}
      {confirmClear && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-400/40 bg-rose-500/15 px-3 py-2 text-[10px] text-rose-100">
          <span>Permanently clear all saved conversations? (Plans & Memory stay safe.)</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setConfirmClear(false);
                onClearAllConversations();
              }}
              className="rounded-lg bg-rose-500 px-2.5 py-1 font-bold text-white"
            >
              Confirm Clear
            </button>
            <button
              type="button"
              onClick={() => setConfirmClear(false)}
              className="rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-slate-200"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* History Switcher Drawer */}
      {showHistory && (
        <div className="max-h-44 space-y-1.5 overflow-y-auto rounded-2xl border border-white/[0.08] bg-[#0B0F14]/90 p-2">
          <div className="flex items-center justify-between px-1">
            <span className="font-mono text-[9px] uppercase tracking-wider text-[#8995A3]">
              Saved Conversations ({sessions.length})
            </span>
            <button
              type="button"
              onClick={() => setShowHistory(false)}
              className="text-[#8995A3] hover:text-white"
              aria-label="Close history"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
          {sessions.length === 0 ? (
            <p className="px-1 text-[10px] text-[#8995A3]">No saved sessions yet.</p>
          ) : (
            sessions.map((s) => {
              const isActive = s.id === session?.id;
              return (
                <div
                  key={s.id}
                  className={`flex items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-[10px] ${
                    isActive
                      ? 'border-[#19E6D4]/45 bg-[#19E6D4]/10 text-white'
                      : 'border-white/[0.06] bg-white/[0.02] text-slate-300'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSwitchConversation(s.id);
                      setShowHistory(false);
                    }}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p className="truncate font-semibold">{s.title}</p>
                    <p className="truncate font-mono text-[8px] text-[#8995A3]">
                      {s.messageCount} msgs · {formatTime(s.updatedAt)}
                      {s.lastMessagePreview ? ` · ${s.lastMessagePreview}` : ''}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteConversation(s.id)}
                    aria-label={`Delete ${s.title}`}
                    className="shrink-0 text-[#8995A3] hover:text-rose-300"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Pending Question / Clarification Indicator */}
      {pending && (
        <div className="flex items-start gap-2 rounded-xl border border-[#FF9F1C]/35 bg-[#FF9F1C]/10 px-2.5 py-1.5 text-[10px] text-[#FFE2B3]">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#FF9F1C]" />
          <div className="min-w-0">
            <span className="font-mono text-[8px] font-bold uppercase text-[#FF9F1C]">
              Awaiting reply ({pending.type})
            </span>
            <p className="line-clamp-2">{pending.prompt}</p>
          </div>
        </div>
      )}

      {/* Scrollable Transcript Feed */}
      <div
        ref={scrollerRef}
        onScroll={handleScroll}
        className="max-h-72 space-y-2 overflow-y-auto rounded-2xl border border-white/[0.06] bg-[#0B0F14]/75 p-2.5"
      >
        {messages.length === 0 ? (
          <p className="py-6 text-center text-[11px] text-[#8995A3]">
            Your persistent conversation transcript appears here. Say or type a command to begin.
          </p>
        ) : (
          messages.map((msg) => {
            if (msg.role === 'system') {
              const Icon =
                msg.kind === 'approval'
                  ? ShieldCheck
                  : msg.kind === 'error'
                    ? AlertTriangle
                    : msg.kind === 'tool'
                      ? Wrench
                      : CheckCircle2;
              const tone =
                msg.kind === 'error' || msg.status === 'error'
                  ? 'border-rose-400/35 bg-rose-500/10 text-rose-200'
                  : msg.kind === 'approval'
                    ? 'border-[#FF9F1C]/35 bg-[#FF9F1C]/10 text-[#FFD294]'
                    : 'border-white/10 bg-white/[0.04] text-slate-300';
              return (
                <div
                  key={msg.id}
                  className={`flex items-start justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-[10px] ${tone}`}
                >
                  <div className="flex min-w-0 items-start gap-1.5">
                    <Icon className="mt-0.5 h-3 w-3 shrink-0" />
                    <span className="break-words leading-relaxed">{msg.text}</span>
                  </div>
                  <span className="shrink-0 font-mono text-[8px] opacity-70">
                    {formatTime(msg.timestamp)}
                  </span>
                </div>
              );
            }

            const isUser = msg.role === 'user';
            return (
              <div
                key={msg.id}
                className={`flex flex-col gap-1 ${isUser ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[90%] rounded-2xl border px-3 py-2 text-xs leading-relaxed ${
                    isUser
                      ? 'border-[#19E6D4]/35 bg-[#19E6D4]/15 text-white'
                      : msg.status === 'error'
                        ? 'border-rose-400/40 bg-rose-500/15 text-rose-100'
                        : msg.status === 'interrupted'
                          ? 'border-amber-400/40 bg-amber-500/10 text-amber-100'
                          : 'border-white/[0.08] bg-[#121A22] text-slate-100'
                  }`}
                >
                  <div className="mb-1 flex items-center gap-1.5 font-mono text-[8px] uppercase tracking-wider opacity-75">
                    {isUser ? (
                      <>
                        {msg.kind === 'voice' || msg.source === 'voice' ? (
                          <Mic className="h-2.5 w-2.5 text-[#19E6D4]" />
                        ) : (
                          <User className="h-2.5 w-2.5 text-[#19E6D4]" />
                        )}
                        <span>You{msg.source === 'voice' ? ' · voice' : ''}</span>
                      </>
                    ) : (
                      <>
                        <Bot className="h-2.5 w-2.5 text-[#19E6D4]" />
                        <span>{assistantName}</span>
                        {msg.model && <span className="opacity-65">· {msg.model}</span>}
                        {msg.status === 'streaming' && (
                          <Loader2 className="h-2.5 w-2.5 animate-spin text-[#19E6D4]" />
                        )}
                      </>
                    )}
                    <span className="ml-auto">{formatTime(msg.timestamp)}</span>
                  </div>

                  <p className="whitespace-pre-wrap break-words">
                    {msg.text || (msg.status === 'streaming' ? 'Thinking…' : '')}
                    {msg.status === 'streaming' && msg.text && (
                      <span className="ml-0.5 inline-block h-3 w-1.5 animate-pulse bg-[#19E6D4] align-middle" />
                    )}
                  </p>

                  {(msg.status === 'error' || msg.status === 'interrupted' || msg.status === 'cancelled') && (
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-1.5 font-mono text-[9px]">
                      <span className="opacity-80">
                        {msg.status === 'interrupted'
                          ? 'Interrupted stream — partial reply kept'
                          : msg.status === 'cancelled'
                            ? 'Cancelled'
                            : msg.errorMessage || 'Stream error'}
                      </span>
                      {msg.retryPrompt && (
                        <button
                          type="button"
                          onClick={() => onRetryMessage(msg)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#19E6D4]/40 bg-[#19E6D4]/15 px-2 py-0.5 font-semibold text-[#19E6D4]"
                        >
                          <RefreshCw className="h-2.5 w-2.5" />
                          Retry
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
