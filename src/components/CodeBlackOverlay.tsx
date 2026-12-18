import React, { useRef, useState } from 'react';
import { AlertTriangle, KeyRound, ShieldAlert, Unlock } from 'lucide-react';
import { vibrateNativeDevice } from '../core/nativeBridge';

interface CodeBlackOverlayProps {
  open: boolean;
  onUnlock: () => void;
  onLogEvent: (level: 'info' | 'warn' | 'error', source: string, msg: string) => void;
}

export const CodeBlackOverlay: React.FC<CodeBlackOverlayProps> = ({
  open,
  onUnlock,
  onLogEvent,
}) => {
  const [tamperCount, setTamperCount] = useState(0);
  const [cornerTaps, setCornerTaps] = useState(0);
  const [passphrase, setPassphrase] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const [holdProgress, setHoldProgress] = useState(false);

  if (!open) return null;

  const registerTamper = () => {
    setTamperCount((prev) => prev + 1);
    if (!vibrateNativeDevice(90)) {
      navigator.vibrate?.(70);
    }
  };

  const handleCornerTap = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = cornerTaps + 1;
    if (next >= 4) {
      setCornerTaps(0);
      setTamperCount(0);
      setPassphrase('');
      setErrorMsg(null);
      onLogEvent('info', 'CodeBlack', 'Operator unlocked Code Black via 4-tap override.');
      onUnlock();
      return;
    }
    setCornerTaps(next);
  };

  const handlePassphraseSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const cleaned = passphrase.trim().toLowerCase();
    if (cleaned === 'override alpha' || cleaned === 'nexus unlock' || cleaned === 'alpha') {
      setCornerTaps(0);
      setTamperCount(0);
      setPassphrase('');
      setErrorMsg(null);
      onLogEvent('info', 'CodeBlack', 'Operator unlocked Code Black via passphrase.');
      onUnlock();
    } else {
      setErrorMsg('Invalid override code. Access denied.');
      registerTamper();
    }
  };

  const startHoldUnlock = (e: React.PointerEvent) => {
    e.stopPropagation();
    setHoldProgress(true);
    holdTimerRef.current = window.setTimeout(() => {
      setHoldProgress(false);
      setCornerTaps(0);
      setTamperCount(0);
      setPassphrase('');
      setErrorMsg(null);
      onLogEvent('info', 'CodeBlack', 'Operator unlocked Code Black via emergency hold.');
      onUnlock();
    }, 1800);
  };

  const cancelHoldUnlock = () => {
    setHoldProgress(false);
    if (holdTimerRef.current) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  return (
    <div
      onClick={registerTamper}
      role="dialog"
      aria-modal="true"
      aria-label="NEXUS Kernel Integrity Lockdown"
      className="fixed inset-0 z-[100] flex flex-col justify-between bg-[#020408] p-5 text-red-100 select-none overflow-y-auto"
    >
      {/* Hidden 4-tap top-right emergency bypass */}
      <button
        type="button"
        onClick={handleCornerTap}
        aria-label="Hidden emergency corner override"
        className="fixed top-3 right-3 z-[110] h-14 w-14 rounded-xl border border-red-500/15 bg-transparent text-[10px] font-mono text-red-500/40"
      >
        {cornerTaps > 0 ? `${cornerTaps}/4` : '•'}
      </button>

      <div className="mx-auto w-full max-w-lg space-y-5 pt-6">
        <div className="flex items-center gap-3 border-b border-red-500/35 pb-4">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-red-500/50 bg-red-500/15">
            <ShieldAlert className="h-6 w-6 text-red-400" aria-hidden="true" />
          </div>
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-red-400">
              Code Black · Security Protocol
            </p>
            <h2 className="font-display text-lg font-bold tracking-wide text-red-100">
              NEXUS KERNEL INTEGRITY LOCKDOWN
            </h2>
          </div>
        </div>

        <div className="rounded-2xl border border-red-500/30 bg-red-950/20 p-4 font-mono text-xs space-y-2 leading-relaxed">
          <p className="text-red-300">
            [SYS_GUARD] Subsystem execution suspended pending operator verification.
          </p>
          <p className="text-red-200/80">
            [PERIMETER] Telemetry &amp; sensor watchdog monitoring active.
          </p>
          <p className="text-red-200/80">
            [TAMPER_LOG] Unauthorized surface touches detected:{' '}
            <span className="font-bold text-red-300">{tamperCount}</span>
          </p>
          {errorMsg && (
            <div className="flex items-center gap-2 rounded-lg border border-red-400/50 bg-red-500/20 px-3 py-2 text-red-100">
              <AlertTriangle className="h-4 w-4 shrink-0 text-red-300" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        <form
          onSubmit={handlePassphraseSubmit}
          onClick={(e) => e.stopPropagation()}
          className="rounded-2xl border border-red-500/30 bg-[#050811] p-4 space-y-3"
        >
          <label className="flex items-center gap-2 text-xs font-medium text-red-200">
            <KeyRound className="h-4 w-4 text-red-400" aria-hidden="true" />
            <span>Operator Override Passphrase</span>
          </label>
          <div className="flex gap-2">
            <input
              type="password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder='Enter "override alpha"...'
              className="h-11 flex-1 rounded-xl border border-red-500/35 bg-black px-3 text-sm text-red-100 placeholder:text-red-400/45 focus:border-red-400 focus:outline-none"
            />
            <button
              type="submit"
              className="min-h-[44px] rounded-xl bg-red-500 px-4 text-xs font-semibold text-white hover:bg-red-400"
            >
              Verify
            </button>
          </div>
          <p className="text-[11px] text-red-300/70">
            Hint: Type &quot;override alpha&quot;, tap the top-right corner 4 times, or hold Emergency Unlock below.
          </p>
        </form>
      </div>

      <div className="mx-auto w-full max-w-lg pb-6 pt-4">
        <button
          type="button"
          onPointerDown={startHoldUnlock}
          onPointerUp={cancelHoldUnlock}
          onPointerLeave={cancelHoldUnlock}
          onClick={(e) => e.stopPropagation()}
          className={`flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border px-4 text-xs font-semibold transition-colors ${
            holdProgress
              ? 'border-amber-400 bg-amber-500/25 text-amber-100'
              : 'border-red-500/40 bg-red-950/35 text-red-200 hover:bg-red-900/40'
          }`}
        >
          <Unlock className="h-4 w-4" aria-hidden="true" />
          <span>
            {holdProgress ? 'Keep holding to disengage...' : 'Hold 2s for Emergency Operator Unlock'}
          </span>
        </button>
      </div>
    </div>
  );
};
