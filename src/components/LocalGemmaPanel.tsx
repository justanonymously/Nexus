import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Download,
  FolderOpen,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  defaultLocalGemmaBridge,
  validateHttpsDownloadUrl,
} from '../modules/ai/providers/localGemmaBridge';
import {
  LOCAL_GEMMA_DEFAULT_DOWNLOAD_URL,
  LOCAL_GEMMA_MODEL_FILE_NAME,
  LOCAL_GEMMA_MODEL_ID,
  type LocalGemmaDownloadProgressEvent,
  type LocalGemmaStatus,
} from '../modules/ai/providers/localGemmaTypes';

function formatGb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.00 GB';
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatMb(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return '—';
  return `${(mb / 1024).toFixed(1)} GB`;
}

export function LocalGemmaPanel() {
  const [status, setStatus] = useState<LocalGemmaStatus>(() =>
    defaultLocalGemmaBridge.getStatus()
  );
  const [progress, setProgress] = useState<LocalGemmaDownloadProgressEvent | null>(null);
  const [customUrl, setCustomUrl] = useState('');
  const [preferGpu, setPreferGpu] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [feedbackIsError, setFeedbackIsError] = useState(false);

  const refreshStatus = () => {
    setStatus(defaultLocalGemmaBridge.getStatus());
  };

  useEffect(() => {
    refreshStatus();
    const unsubState = defaultLocalGemmaBridge.subscribeState((next) => {
      setStatus(next);
    });
    const unsubProgress = defaultLocalGemmaBridge.subscribeDownloadProgress((ev) => {
      setProgress(ev);
      if (ev.phase === 'error') {
        setFeedback(ev.error || ev.message || 'Operation failed.');
        setFeedbackIsError(true);
      } else if (ev.phase === 'completed') {
        setFeedback(ev.message || 'Model ready.');
        setFeedbackIsError(false);
      } else if (ev.phase === 'cancelled') {
        setFeedback(ev.message || 'Operation cancelled.');
        setFeedbackIsError(false);
      }
    });
    return () => {
      unsubState();
      unsubProgress();
    };
  }, []);

  const showResult = (ok: boolean, message?: string) => {
    setFeedback(message || (ok ? 'Action started.' : 'Action failed.'));
    setFeedbackIsError(!ok);
    refreshStatus();
  };

  const handleDownload = () => {
    const trimmed = customUrl.trim();
    if (trimmed) {
      const check = validateHttpsDownloadUrl(trimmed);
      if (!check.valid) {
        showResult(false, check.error);
        return;
      }
    }
    const res = defaultLocalGemmaBridge.startDownload(LOCAL_GEMMA_MODEL_ID, trimmed);
    showResult(res.ok, res.message);
  };

  const handleCancelDownload = () => {
    const res = defaultLocalGemmaBridge.cancelDownload();
    showResult(res.ok, res.message);
  };

  const handleImport = () => {
    const res = defaultLocalGemmaBridge.pickModelFile();
    showResult(res.ok, res.message);
  };

  const handleLoad = () => {
    const res = defaultLocalGemmaBridge.loadModel(LOCAL_GEMMA_MODEL_ID, preferGpu);
    showResult(res.ok, res.message);
  };

  const handleUnload = () => {
    const res = defaultLocalGemmaBridge.unloadModel();
    showResult(res.ok, res.message);
  };

  const handleDelete = () => {
    const res = defaultLocalGemmaBridge.deleteModel(LOCAL_GEMMA_MODEL_ID);
    if (res.ok) setProgress(null);
    showResult(res.ok, res.message);
  };

  const isBusyTransfer =
    status.state === 'downloading' ||
    status.state === 'importing' ||
    progress?.phase === 'connecting' ||
    progress?.phase === 'downloading' ||
    progress?.phase === 'importing' ||
    progress?.phase === 'verifying';

  const isBusyLoading = status.state === 'loading';
  const hasEnoughStorage =
    status.availableStorageBytes <= 0 ||
    status.availableStorageBytes >= status.requiredFreeSpaceBytes;

  return (
    <div className="space-y-3 rounded-2xl border border-white/[0.08] bg-[#0B0F14] p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Cpu className="h-4 w-4 text-[#19E6D4]" aria-hidden="true" />
          <div>
            <p className="text-xs font-semibold text-white">
              On-Device Gemma 4 E2B (LiteRT-LM {status.runtimeVersion})
            </p>
            <p className="text-[11px] text-[#8995A3]">
              Offline local inference · weights stored outside APK ({LOCAL_GEMMA_MODEL_FILE_NAME})
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={refreshStatus}
          className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] text-[#8995A3] hover:text-white"
        >
          <RefreshCw className="h-3 w-3" aria-hidden="true" />
          Refresh
        </button>
      </div>

      {!status.supported && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-400/25 bg-amber-400/10 p-2.5 text-[11px] text-amber-200">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            {status.lastError ||
              'On-device Gemma 4 E2B runs only inside the native Android APK on arm64-v8a devices.'}
          </span>
        </div>
      )}

      {/* Telemetry & Verification Snapshot */}
      <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
        <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-2">
          <p className="text-[#8995A3]">Runtime State</p>
          <p className="mt-0.5 font-mono font-semibold text-white uppercase">{status.state}</p>
        </div>
        <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-2">
          <p className="text-[#8995A3]">Backend</p>
          <p className="mt-0.5 font-mono font-semibold text-[#19E6D4] uppercase">
            {status.backend === 'none'
              ? 'Unloaded'
              : status.gpuFallbackUsed
                ? 'CPU (GPU fallback)'
                : status.backend}
          </p>
        </div>
        <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-2">
          <p className="text-[#8995A3]">RAM (Avail / Total)</p>
          <p className="mt-0.5 font-mono text-white">
            {formatMb(status.availableRamMb)} / {formatMb(status.totalRamMb)}
          </p>
        </div>
        <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-2">
          <p className="flex items-center gap-1 text-[#8995A3]">
            <HardDrive className="h-3 w-3" aria-hidden="true" /> Free Storage
          </p>
          <p
            className={`mt-0.5 font-mono ${
              hasEnoughStorage ? 'text-white' : 'text-rose-300'
            }`}
          >
            {status.availableStorageBytes > 0 ? formatGb(status.availableStorageBytes) : '—'}
          </p>
        </div>
      </div>

      {/* Installed File & SHA-256 Status */}
      {status.installed && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2 text-[11px]">
          <div className="flex items-center gap-2">
            {status.checksumStatus === 'verified_official' ? (
              <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-300" aria-hidden="true" />
            ) : (
              <ShieldAlert className="h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
            )}
            <div>
              <p className="text-white">
                Installed · {formatGb(status.installedSizeBytes)} ·{' '}
                {status.checksumStatus === 'verified_official'
                  ? 'SHA-256 verified (official release)'
                  : status.checksumStatus === 'custom_unverified'
                    ? 'Custom .litertlm (SHA-256 differs from official)'
                    : 'Checksum status unknown'}
              </p>
              {status.sha256 && (
                <p className="font-mono text-[10px] text-[#8995A3] break-all">
                  SHA-256: {status.sha256}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {status.gpuFallbackReason && (
        <p className="rounded-xl border border-amber-400/20 bg-amber-400/10 px-3 py-2 text-[11px] text-amber-200">
          {status.gpuFallbackReason}
        </p>
      )}

      {/* Download / Import Progress */}
      {progress && (isBusyTransfer || progress.phase === 'completed') && (
        <div className="space-y-1.5 rounded-xl border border-white/[0.08] bg-white/[0.03] p-2.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="flex items-center gap-1.5 text-slate-200">
              {isBusyTransfer ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#19E6D4]" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-300" aria-hidden="true" />
              )}
              {progress.message}
            </span>
            <span className="font-mono text-[#19E6D4]">{Math.round(progress.percent)}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full bg-[#19E6D4] transition-all"
              style={{ width: `${Math.min(100, Math.max(0, progress.percent))}%` }}
            />
          </div>
          <p className="font-mono text-[10px] text-[#8995A3]">
            {formatGb(progress.downloadedBytes)} / {formatGb(progress.totalBytes)}
          </p>
        </div>
      )}

      {/* Optional HTTPS Source Override */}
      {status.supported && !status.installed && (
        <div>
          <label htmlFor="nexus-local-gemma-url" className="mb-1 block text-[11px] text-[#8995A3]">
            Optional HTTPS Model URL (leave blank for official Hugging Face release)
          </label>
          <input
            id="nexus-local-gemma-url"
            type="url"
            value={customUrl}
            onChange={(e) => setCustomUrl(e.target.value)}
            placeholder={LOCAL_GEMMA_DEFAULT_DOWNLOAD_URL}
            className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 font-mono text-[11px] text-white placeholder:text-slate-500"
          />
          <p className="mt-1 text-[10px] text-[#8995A3]">
            Requires ~{formatGb(status.requiredFreeSpaceBytes)} free (2.41 GB weights + 512 MB safety buffer).
          </p>
        </div>
      )}

      {/* Action Controls */}
      <div className="flex flex-wrap items-center gap-2">
        {!status.installed && !isBusyTransfer && (
          <>
            <button
              type="button"
              disabled={!status.supported}
              onClick={handleDownload}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#19E6D4] px-3.5 py-2 text-xs font-bold text-[#0B0F14] disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Download (.litertlm)
            </button>
            <button
              type="button"
              disabled={!status.supported}
              onClick={handleImport}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-medium text-white disabled:opacity-40"
            >
              <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
              Import File
            </button>
          </>
        )}

        {isBusyTransfer && (
          <button
            type="button"
            onClick={handleCancelDownload}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/40 bg-rose-500/15 px-3.5 py-2 text-xs font-medium text-rose-200"
          >
            <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
            Cancel
          </button>
        )}

        {status.installed && !isBusyTransfer && (
          <>
            {!status.loaded ? (
              <>
                <button
                  type="button"
                  disabled={!status.supported || isBusyLoading}
                  onClick={handleLoad}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#19E6D4] px-3.5 py-2 text-xs font-bold text-[#0B0F14] disabled:opacity-40"
                >
                  {isBusyLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {isBusyLoading ? 'Loading…' : 'Load Model'}
                </button>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.03] px-2.5 py-2 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={preferGpu}
                    onChange={(e) => setPreferGpu(e.target.checked)}
                    className="accent-[#19E6D4]"
                  />
                  Try GPU (CPU fallback)
                </label>
              </>
            ) : (
              <button
                type="button"
                onClick={handleUnload}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/40 bg-amber-500/15 px-3.5 py-2 text-xs font-medium text-amber-200"
              >
                <Square className="h-3.5 w-3.5" aria-hidden="true" />
                Unload Model
              </button>
            )}

            <button
              type="button"
              onClick={handleDelete}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-200 hover:bg-rose-500/20"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Delete Weights
            </button>
          </>
        )}
      </div>

      {(feedback || status.lastError) && status.supported && (
        <p
          className={`rounded-xl border px-3 py-2 text-[11px] ${
            feedbackIsError || (!feedback && status.lastError)
              ? 'border-rose-400/30 bg-rose-500/10 text-rose-200'
              : 'border-white/10 bg-white/[0.03] text-slate-200'
          }`}
        >
          {feedback || status.lastError}
        </p>
      )}
    </div>
  );
}
