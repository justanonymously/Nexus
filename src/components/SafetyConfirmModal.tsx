import React from 'react';
import { CheckCircle, Shield, X } from 'lucide-react';
import type { PendingCriticalAction } from '../modules/safety/safetyGuardrails';

interface SafetyConfirmModalProps {
  action: PendingCriticalAction | null;
  onConfirm: () => void;
  onCancel: () => void;
}

export const SafetyConfirmModal: React.FC<SafetyConfirmModalProps> = ({
  action,
  onConfirm,
  onCancel,
}) => {
  if (!action) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-fade-in">
      <div className="relative w-full max-w-md p-6 rounded-3xl bg-[#121A22] border border-amber-500/30 shadow-2xl shadow-amber-500/10 text-slate-100">
        <button
          onClick={onCancel}
          className="absolute top-4 right-4 p-2 text-slate-400 hover:text-slate-200 rounded-full hover:bg-white/5 transition-colors"
          aria-label="Close confirmation dialog"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 mb-4">
          <div className="p-3 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-400">
            <Shield className="w-6 h-6" />
          </div>
          <div>
            <span className="text-xs font-mono uppercase tracking-widest text-amber-400 font-semibold">
              Safety Guardrail · Confirmation Required
            </span>
            <h3 className="text-lg font-bold text-white">{action.title}</h3>
          </div>
        </div>

        <p className="text-sm text-slate-300 mb-3 leading-relaxed">
          {action.description}
        </p>

        <div className="p-3 rounded-2xl bg-[#0B0F14] border border-white/5 font-mono text-xs text-teal-300 break-all mb-6">
          <span className="text-slate-500 select-none block mb-1">TARGET / RECIPIENT:</span>
          {action.target}
        </div>

        <div className="flex items-center justify-end gap-3">
          <button
            onClick={onCancel}
            className="px-4 py-2.5 rounded-2xl border border-white/10 hover:bg-white/5 text-sm font-medium text-slate-300 transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={onConfirm}
            className="px-5 py-2.5 rounded-2xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm flex items-center gap-2 shadow-lg shadow-amber-500/20 transition-colors"
          >
            <CheckCircle className="w-4 h-4" />
            Confirm & Execute
          </button>
        </div>
      </div>
    </div>
  );
};
