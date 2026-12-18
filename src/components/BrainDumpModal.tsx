import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Loader2,
  Mic,
  MicOff,
  Sparkles,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  adjustNativeVolume,
  dialOrCallNative,
  isNativeAndroidApk,
  launchNativeAppByName,
  manageStorageFileNative,
  openNativeSms,
  playNativeYouTube,
  searchNativeWeb,
  sendNativeWhatsApp,
  setNativeMute,
  setNativeTorch,
  startAirGesturesNative,
  startSentryModeNative,
  stopAirGesturesNative,
  stopSentryModeNative,
} from '../core/nativeBridge';
import type {
  DecoupledTask,
  GeminiModelId,
  MemoryCategory,
  RepeatRule,
} from '../core/types';
import { decoupleBrainDump } from '../modules/ai/nexusAdvancedService';
import {
  isSpeechRecognitionSupported,
  startPushToTalk,
  type PushToTalkSession,
} from '../modules/voice/voiceService';

interface BrainDumpModalProps {
  open: boolean;
  initialText?: string;
  selectedModel: GeminiModelId;
  speechLanguage: string;
  onClose: () => void;
  onSaveMemory: (title: string, content: string, category: MemoryCategory) => void;
  onAddQuickReminder: (title: string, dueAt: string, repeat: RepeatRule) => void;
  onReportSummary: (summaryText: string) => void;
  onLogEvent: (level: 'info' | 'warn' | 'error', source: string, msg: string) => void;
}

interface ExecutedTaskResult {
  task: DecoupledTask;
  ok: boolean;
  statusText: string;
}

export const BrainDumpModal: React.FC<BrainDumpModalProps> = ({
  open,
  initialText = '',
  selectedModel,
  speechLanguage,
  onClose,
  onSaveMemory,
  onAddQuickReminder,
  onReportSummary,
  onLogEvent,
}) => {
  const [text, setText] = useState(initialText);
  const [isListening, setIsListening] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [briefing, setBriefing] = useState<string | null>(null);
  const [results, setResults] = useState<ExecutedTaskResult[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pttSession, setPttSession] = useState<PushToTalkSession | null>(null);

  useEffect(() => {
    if (open && initialText) {
      setText(initialText);
    }
  }, [open, initialText]);

  useEffect(() => {
    return () => {
      pttSession?.abort();
    };
  }, [pttSession]);

  if (!open) return null;

  const speechAvailable = isSpeechRecognitionSupported();
  const nativeMode = isNativeAndroidApk();

  const executeTaskItem = (task: DecoupledTask): ExecutedTaskResult => {
    switch (task.kind) {
      case 'reminder': {
        const mins = Math.max(1, Number(task.minutesFromNow || 10));
        const dueAt = new Date(Date.now() + mins * 60_000).toISOString();
        onAddQuickReminder(task.title, dueAt, 'once');
        return {
          task,
          ok: true,
          statusText: `Scheduled reminder "${task.title}" in ${mins} min.`,
        };
      }
      case 'memory': {
        const body = task.content?.trim() || task.title;
        onSaveMemory(task.title || 'Brain Dump Note', body, 'note');
        return {
          task,
          ok: true,
          statusText: `Saved memory: "${body}"`,
        };
      }
      case 'whatsapp': {
        const msg = task.content?.trim() || task.title;
        if (!nativeMode) {
          return { task, ok: false, statusText: 'WhatsApp launch requires native APK.' };
        }
        const ok = sendNativeWhatsApp(msg);
        return {
          task,
          ok,
          statusText: ok ? `Opened WhatsApp draft: "${msg}"` : 'Could not launch WhatsApp.',
        };
      }
      case 'sms': {
        const num = task.phoneNumber?.trim() || '';
        const body = task.content?.trim() || task.title;
        if (!nativeMode) {
          return { task, ok: false, statusText: 'SMS composer requires native APK.' };
        }
        const ok = openNativeSms(num, body);
        return {
          task,
          ok,
          statusText: ok ? `Opened SMS composer (${num || 'select contact'}).` : 'Failed to open SMS.',
        };
      }
      case 'call': {
        const num = task.phoneNumber?.trim() || '';
        if (!nativeMode) {
          return { task, ok: false, statusText: 'Direct calling requires native APK.' };
        }
        const ok = dialOrCallNative(num, false);
        return {
          task,
          ok,
          statusText: ok ? `Opened dialer for ${num || task.title}.` : 'Failed to open dialer.',
        };
      }
      case 'youtube': {
        const q = task.query?.trim() || task.title;
        if (!nativeMode) {
          return { task, ok: false, statusText: 'YouTube auto-play requires native APK.' };
        }
        const ok = playNativeYouTube(q, true);
        return {
          task,
          ok,
          statusText: ok ? `Launched YouTube for "${q}".` : 'Failed to launch YouTube.',
        };
      }
      case 'web_search': {
        const q = task.query?.trim() || task.title;
        if (!nativeMode) {
          return { task, ok: false, statusText: 'Browser search requires native APK.' };
        }
        const ok = searchNativeWeb(q);
        return {
          task,
          ok,
          statusText: ok ? `Searched Google for "${q}".` : 'Failed to launch browser.',
        };
      }
      case 'open_app': {
        const appName = task.query?.trim() || task.title;
        if (!nativeMode) {
          return { task, ok: false, statusText: 'App launch requires native APK.' };
        }
        const hit = launchNativeAppByName(appName);
        return {
          task,
          ok: Boolean(hit),
          statusText: hit ? `Opened ${hit}.` : `Could not locate installed app "${appName}".`,
        };
      }
      case 'save_file': {
        const fileName = task.fileName?.trim() || `nexus-note-${Date.now()}.txt`;
        const folder = task.folder?.trim() || 'downloads';
        const content = task.content?.trim() || task.title;
        if (!nativeMode) {
          return { task, ok: false, statusText: 'Phone storage write requires native APK.' };
        }
        const res = manageStorageFileNative('create', folder, fileName, content, false);
        return {
          task,
          ok: res.success,
          statusText: res.message || (res.success ? `Saved ${fileName}` : 'Storage write failed.'),
        };
      }
      case 'device': {
        if (!nativeMode) {
          return { task, ok: false, statusText: 'Hardware controls require native APK.' };
        }
        const act = task.deviceAction ?? 'none';
        let ok = false;
        if (act === 'torch_on') ok = setNativeTorch(true);
        else if (act === 'torch_off') ok = setNativeTorch(false);
        else if (act === 'air_gestures_on') ok = startAirGesturesNative();
        else if (act === 'air_gestures_off') ok = stopAirGesturesNative();
        else if (act === 'sentry_on') ok = startSentryModeNative();
        else if (act === 'sentry_off') ok = stopSentryModeNative();
        else if (act === 'volume_up') ok = adjustNativeVolume('media', 1) >= 0;
        else if (act === 'volume_down') ok = adjustNativeVolume('media', -1) >= 0;
        else if (act === 'mute') ok = setNativeMute(true);
        else if (act === 'unmute') ok = setNativeMute(false);
        return {
          task,
          ok,
          statusText: ok ? `Executed hardware action: ${act}` : `Could not execute ${act}`,
        };
      }
      case 'answer':
      default: {
        return {
          task,
          ok: true,
          statusText: task.answer?.trim() || task.content?.trim() || task.title,
        };
      }
    }
  };

  const handleToggleMic = () => {
    if (isListening) {
      pttSession?.stop();
      setIsListening(false);
      return;
    }
    if (!speechAvailable) {
      setErrorMsg('Speech recognition is not available in this browser.');
      return;
    }
    setErrorMsg(null);
    const session = startPushToTalk({
      language: speechLanguage,
      onStart: () => setIsListening(true),
      onInterim: (interim) => setText(interim),
      onFinal: (finalText) => {
        setIsListening(false);
        setText((prev) => (prev && !finalText.startsWith(prev) ? `${prev} ${finalText}` : finalText));
      },
      onError: (err) => {
        setIsListening(false);
        if (err.code !== 'aborted') setErrorMsg(err.message);
      },
      onEnd: () => {
        setIsListening(false);
        setPttSession(null);
      },
    });
    setPttSession(session);
  };

  const handleRunBrainDump = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = text.trim();
    if (!cleaned || isProcessing) return;

    setErrorMsg(null);
    setBriefing(null);
    setResults([]);
    setIsProcessing(true);

    try {
      const parsed = await decoupleBrainDump(cleaned, selectedModel);
      setBriefing(parsed.briefing);
      const executed = parsed.tasks.map((t) => executeTaskItem(t));
      setResults(executed);

      const summaryLines = executed.map(
        (r) => `${r.ok ? '✓' : '!'} [${r.task.kind}] ${r.statusText}`
      );
      const fullSummary = `Brain Dump completed (${executed.length} tasks):\n${summaryLines.join('\n')}`;
      onReportSummary(fullSummary);
      onLogEvent('info', 'BrainDump', `Executed ${executed.length} decoupled tasks.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to parse Brain Dump.';
      setErrorMsg(msg);
      onLogEvent('error', 'BrainDump', msg);
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="brain-dump-title"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <div className="nexus-panel w-full max-w-xl rounded-2xl p-5 sm:p-6 space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Zap className="h-5 w-5 text-sky-400" aria-hidden="true" />
            <div>
              <h3
                id="brain-dump-title"
                className="font-display text-base font-semibold text-slate-100"
              >
                NEXUS Brain Dump Multi-Tasker
              </h3>
              <p className="text-[11px] text-slate-400">
                Speak or type several unrelated requests at once — NEXUS decouples and runs them together.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Brain Dump"
            className="text-slate-400 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={(e) => void handleRunBrainDump(e)} className="space-y-3">
          <textarea
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder='Example: "Remind me in 15 mins to call Mom, remember that my locker code is 4820, turn on torch, calculate 18% of 2400, and play lo-fi beats on YouTube."'
            className="w-full rounded-xl border border-slate-700/80 bg-[#060B16] p-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={handleToggleMic}
              className={`flex min-h-[42px] items-center gap-2 rounded-xl border px-3.5 text-xs font-medium ${
                isListening
                  ? 'border-cyan-300 bg-cyan-500 text-slate-950'
                  : 'border-sky-400/35 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'
              }`}
            >
              {isListening ? (
                <>
                  <MicOff className="h-4 w-4" aria-hidden="true" />
                  <span>Stop Dictation</span>
                </>
              ) : (
                <>
                  <Mic className="h-4 w-4" aria-hidden="true" />
                  <span>Dictate Brain Dump</span>
                </>
              )}
            </button>

            <button
              type="submit"
              disabled={!text.trim() || isProcessing}
              className="flex min-h-[42px] items-center gap-2 rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
            >
              {isProcessing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Decoupling...</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                  <span>Decouple &amp; Execute All</span>
                </>
              )}
            </button>
          </div>
        </form>

        {errorMsg && (
          <div className="rounded-xl border border-red-400/40 bg-red-500/10 p-3 text-xs text-red-200">
            {errorMsg}
          </div>
        )}

        {briefing && (
          <div className="rounded-xl border border-sky-400/35 bg-sky-500/10 p-3 text-xs text-sky-100">
            <p className="font-semibold text-sky-200">NEXUS Dispatch Briefing</p>
            <p className="mt-1">{briefing}</p>
          </div>
        )}

        {results.length > 0 && (
          <div className="space-y-2">
            {results.map((r, idx) => (
              <div
                key={`${r.task.kind}-${idx}`}
                className="flex items-start gap-2.5 rounded-xl border border-slate-800 bg-[#060B16]/85 p-3 text-xs"
              >
                {r.ok ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-sky-400 mt-0.5" />
                ) : (
                  <XCircle className="h-4 w-4 shrink-0 text-amber-300 mt-0.5" />
                )}
                <div className="min-w-0">
                  <p className="font-medium text-slate-100">
                    <span className="uppercase text-[10px] text-sky-300 mr-1.5">
                      [{r.task.kind}]
                    </span>
                    {r.task.title}
                  </p>
                  <p className="mt-0.5 text-slate-400">{r.statusText}</p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
