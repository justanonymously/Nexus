import React, { useState } from 'react';
import { KeyRound, ShieldCheck, X } from 'lucide-react';
import {
  claimBackendOwnerPassphrase,
  closeBackendAuthPrompt,
  loginBackendSession,
  type BackendAuthSnapshot,
} from '../core/apiAuth';

interface BackendAuthModalProps {
  authState: BackendAuthSnapshot;
  onAuthenticated?: () => void;
}

export const BackendAuthModal: React.FC<BackendAuthModalProps> = ({
  authState,
  onAuthenticated,
}) => {
  const [passphrase, setPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!authState.promptOpen) return null;

  const isClaimMode = authState.needsClaim;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmed = passphrase.trim();
    if (!trimmed) {
      setError('Enter a passphrase or access key.');
      return;
    }
    if (isClaimMode) {
      if (trimmed.length < 8) {
        setError('Owner passphrase must be at least 8 characters.');
        return;
      }
      if (trimmed !== confirmPassphrase.trim()) {
        setError('Passphrases do not match.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const result = isClaimMode
        ? await claimBackendOwnerPassphrase(trimmed)
        : await loginBackendSession(trimmed);
      if (!result.ok) {
        setError(result.error ?? 'Authentication failed.');
        return;
      }
      setPassphrase('');
      setConfirmPassphrase('');
      onAuthenticated?.();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Backend Session Authentication"
      className="fixed inset-0 z-[65] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <div className="nexus-panel w-full max-w-sm rounded-[24px] border border-[#19E6D4]/30 bg-[#0B0F14] p-5 text-white shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#19E6D4]/15 text-[#19E6D4]">
              {isClaimMode ? <ShieldCheck className="h-5 w-5" /> : <KeyRound className="h-5 w-5" />}
            </div>
            <div>
              <h3 className="font-display text-sm font-bold text-white">
                {isClaimMode ? 'Setup Backend Owner Access' : 'Unlock Backend Session'}
              </h3>
              <p className="text-[11px] text-[#8995A3]">
                {isClaimMode
                  ? 'First-run single-user backend protection'
                  : 'Single-user Bearer session (stored in memory only)'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => closeBackendAuthPrompt()}
            aria-label="Dismiss backend authentication"
            className="rounded-xl border border-white/10 p-1.5 text-[#8995A3] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {authState.promptReason && (
          <p className="mt-3 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-slate-300">
            {authState.promptReason}
          </p>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3">
          <div>
            <label htmlFor="nexus-backend-passphrase" className="mb-1 block text-[11px] text-[#8995A3]">
              {isClaimMode ? 'Create Owner Passphrase (8+ chars)' : 'Backend Access Key / Passphrase'}
            </label>
            <input
              id="nexus-backend-passphrase"
              type="password"
              autoComplete="current-password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder={isClaimMode ? 'Minimum 8 characters' : 'Enter NEXUS_ACCESS_KEY or owner passphrase'}
              className="w-full rounded-2xl border border-white/10 bg-[#121A22] px-3.5 py-2.5 font-mono text-xs text-white focus:border-[#19E6D4]/50 focus:outline-none"
            />
          </div>

          {isClaimMode && (
            <div>
              <label htmlFor="nexus-backend-passphrase-confirm" className="mb-1 block text-[11px] text-[#8995A3]">
                Confirm Owner Passphrase
              </label>
              <input
                id="nexus-backend-passphrase-confirm"
                type="password"
                autoComplete="new-password"
                value={confirmPassphrase}
                onChange={(e) => setConfirmPassphrase(e.target.value)}
                placeholder="Re-enter passphrase"
                className="w-full rounded-2xl border border-white/10 bg-[#121A22] px-3.5 py-2.5 font-mono text-xs text-white focus:border-[#19E6D4]/50 focus:outline-none"
              />
            </div>
          )}

          {error && (
            <p className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => closeBackendAuthPrompt()}
              className="rounded-xl border border-white/10 px-3.5 py-2 text-xs text-[#8995A3] hover:text-white"
            >
              Local Only
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-xl bg-[#19E6D4] px-4 py-2 text-xs font-bold text-[#0B0F14] disabled:opacity-50"
            >
              {submitting ? 'Authorizing...' : isClaimMode ? 'Claim & Unlock' : 'Unlock APIs'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
