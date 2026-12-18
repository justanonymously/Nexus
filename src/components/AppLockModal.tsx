import React, { useState } from 'react';
import { Fingerprint, Lock, ShieldCheck } from 'lucide-react';

interface AppLockModalProps {
  correctPin: string;
  onUnlocked: () => void;
}

export const AppLockModal: React.FC<AppLockModalProps> = ({ correctPin, onUnlocked }) => {
  const [pin, setPin] = useState('');
  const [error, setError] = useState(false);

  const handleKeyPress = (num: string) => {
    if (pin.length < 6) {
      const nextPin = pin + num;
      setPin(nextPin);
      setError(false);
      if (nextPin === correctPin) {
        onUnlocked();
      } else if (nextPin.length >= correctPin.length) {
        setError(true);
        setTimeout(() => setPin(''), 600);
      }
    }
  };

  const handleBackspace = () => {
    setPin((prev) => prev.slice(0, -1));
    setError(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B0F14] text-slate-100 animate-fade-in select-none">
      <div className="w-full max-w-xs flex flex-col items-center text-center">
        <div className="w-16 h-16 rounded-full bg-teal-500/10 border border-teal-500/30 flex items-center justify-center text-teal-400 mb-4 shadow-lg shadow-teal-500/10">
          <Lock className="w-7 h-7" />
        </div>

        <h2 className="text-xl font-bold tracking-tight text-white mb-1 font-display">NEXUS Security</h2>
        <p className="text-xs text-slate-400 mb-6">Enter PIN to unlock private assistant</p>

        {/* PIN Dots */}
        <div className="flex items-center gap-3 mb-8">
          {Array.from({ length: Math.max(correctPin.length, 4) }).map((_, i) => (
            <div
              key={i}
              className={`w-3.5 h-3.5 rounded-full transition-all duration-200 ${
                i < pin.length
                  ? error
                    ? 'bg-rose-500 scale-110 shadow-lg shadow-rose-500/40'
                    : 'bg-teal-400 scale-110 shadow-lg shadow-teal-400/40'
                  : 'bg-slate-700/60 border border-slate-600'
              }`}
            />
          ))}
        </div>

        {error && (
          <p className="text-xs text-rose-400 mb-4 animate-bounce">Incorrect PIN. Try again.</p>
        )}

        {/* Keypad */}
        <div className="grid grid-cols-3 gap-3 w-full">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
            <button
              key={digit}
              onClick={() => handleKeyPress(digit)}
              className="h-14 rounded-2xl bg-[#121A22] border border-white/5 hover:border-teal-500/30 text-lg font-mono font-semibold text-slate-100 hover:bg-[#16202A] active:scale-95 transition-all shadow-md"
            >
              {digit}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              setError(true);
              setTimeout(() => setError(false), 1800);
            }}
            className="h-14 rounded-2xl bg-[#121A22]/50 border border-white/5 text-slate-400 hover:text-[#19E6D4] flex items-center justify-center transition-colors"
            title="Use PIN to unlock"
          >
            <Fingerprint className="w-6 h-6" />
          </button>
          <button
            onClick={() => handleKeyPress('0')}
            className="h-14 rounded-2xl bg-[#121A22] border border-white/5 hover:border-teal-500/30 text-lg font-mono font-semibold text-slate-100 hover:bg-[#16202A] active:scale-95 transition-all shadow-md"
          >
            0
          </button>
          <button
            onClick={handleBackspace}
            className="h-14 rounded-2xl bg-[#121A22]/50 border border-white/5 text-slate-400 hover:text-rose-400 flex items-center justify-center text-xs font-mono font-bold transition-colors"
          >
            DEL
          </button>
        </div>
      </div>
    </div>
  );
};
