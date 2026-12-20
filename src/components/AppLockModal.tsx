import React, { useCallback, useEffect, useState } from 'react';
import { Fingerprint, Lock } from 'lucide-react';
import {
  getAppLockCooldownRemainingMs,
  verifyAppLockPin,
} from '../modules/safety/safetyGuardrails';

interface AppLockModalProps {
  pinLength?: number;
  onUnlocked: () => void;
}

export const AppLockModal: React.FC<AppLockModalProps> = ({
  pinLength = 4,
  onUnlocked,
}) => {
  const [pin, setPin] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [cooldownMs, setCooldownMs] = useState(() => getAppLockCooldownRemainingMs());
  const targetLength = Math.min(8, Math.max(4, pinLength));

  useEffect(() => {
    if (cooldownMs <= 0) return;
    const timer = window.setInterval(() => {
      const remaining = getAppLockCooldownRemainingMs();
      setCooldownMs(remaining);
      if (remaining <= 0) {
        setErrorMsg(null);
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [cooldownMs]);

  const submitCandidate = useCallback(
    async (candidate: string) => {
      if (verifying || getAppLockCooldownRemainingMs() > 0) return;
      setVerifying(true);
      try {
        const result = await verifyAppLockPin(candidate);
        if (result.ok) {
          setPin('');
          setErrorMsg(null);
          onUnlocked();
          return;
        }
        setCooldownMs(result.retryAfterMs);
        setErrorMsg(result.message ?? 'Incorrect PIN. Try again.');
        window.setTimeout(() => setPin(''), 450);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to verify PIN.');
        setPin('');
      } finally {
        setVerifying(false);
      }
    },
    [onUnlocked, verifying]
  );

  const handleKeyPress = (num: string) => {
    if (verifying || cooldownMs > 0) return;
    if (pin.length < 8) {
      const nextPin = pin + num;
      setPin(nextPin);
      setErrorMsg(null);
      if (nextPin.length >= targetLength) {
        void submitCandidate(nextPin);
      }
    }
  };

  const handleBackspace = () => {
    if (verifying) return;
    setPin((prev) => prev.slice(0, -1));
    setErrorMsg(null);
  };

  const lockedOut = cooldownMs > 0;
  const cooldownSeconds = Math.ceil(cooldownMs / 1000);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="NEXUS Security Lock"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B0F14] text-slate-100 animate-fade-in select-none"
    >
      <div className="w-full max-w-xs flex flex-col items-center text-center">
        <div className="w-16 h-16 rounded-full bg-teal-500/10 border border-teal-500/30 flex items-center justify-center text-teal-400 mb-4 shadow-lg shadow-teal-500/10">
          <Lock className="w-7 h-7" />
        </div>

        <h2 className="text-xl font-bold tracking-tight text-white mb-1 font-display">NEXUS Security</h2>
        <p className="text-xs text-slate-400 mb-6">
          {lockedOut
            ? `Unlock temporarily paused (${cooldownSeconds}s remaining)`
            : 'Enter PIN to unlock private assistant'}
        </p>

        {/* PIN Dots */}
        <div className="flex items-center gap-3 mb-6">
          {Array.from({ length: targetLength }).map((_, i) => (
            <div
              key={i}
              className={`w-3.5 h-3.5 rounded-full transition-all duration-200 ${
                i < pin.length
                  ? errorMsg
                    ? 'bg-rose-500 scale-110 shadow-lg shadow-rose-500/40'
                    : 'bg-teal-400 scale-110 shadow-lg shadow-teal-400/40'
                  : 'bg-slate-700/60 border border-slate-600'
              }`}
            />
          ))}
        </div>

        {(errorMsg || verifying) && (
          <p className={`text-xs mb-4 ${verifying ? 'text-teal-300' : 'text-rose-400'}`}>
            {verifying ? 'Verifying PIN...' : errorMsg}
          </p>
        )}

        {/* Keypad */}
        <div className="grid grid-cols-3 gap-3 w-full">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
            <button
              key={digit}
              type="button"
              disabled={lockedOut || verifying}
              onClick={() => handleKeyPress(digit)}
              className="h-14 rounded-2xl bg-[#121A22] border border-white/5 hover:border-teal-500/30 text-lg font-mono font-semibold text-slate-100 hover:bg-[#16202A] active:scale-95 transition-all shadow-md disabled:opacity-40"
            >
              {digit}
            </button>
          ))}
          <button
            type="button"
            disabled
            aria-label="Biometric unlock unavailable"
            title="Device biometric prompt is not enabled in this build. Use PIN to unlock."
            className="h-14 rounded-2xl bg-[#121A22]/30 border border-white/5 text-slate-600 flex items-center justify-center cursor-not-allowed"
          >
            <Fingerprint className="w-5 h-5" />
          </button>
          <button
            type="button"
            disabled={lockedOut || verifying}
            onClick={() => handleKeyPress('0')}
            className="h-14 rounded-2xl bg-[#121A22] border border-white/5 hover:border-teal-500/30 text-lg font-mono font-semibold text-slate-100 hover:bg-[#16202A] active:scale-95 transition-all shadow-md disabled:opacity-40"
          >
            0
          </button>
          <button
            type="button"
            disabled={verifying}
            onClick={handleBackspace}
            className="h-14 rounded-2xl bg-[#121A22]/50 border border-white/5 text-slate-400 hover:text-rose-400 flex items-center justify-center text-xs font-mono font-bold transition-colors disabled:opacity-40"
          >
            DEL
          </button>
        </div>

        <p className="mt-4 text-[10px] text-slate-500">
          Hardware biometric unlock is disabled until native BiometricPrompt is added.
        </p>
      </div>
    </div>
  );
};
