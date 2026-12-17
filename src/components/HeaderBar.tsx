import React, { useEffect, useState } from 'react';
import { Download, Settings, Wifi, WifiOff } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface HeaderBarProps {
  isOnline: boolean;
  onOpenSettings: () => void;
  onLogoClick: () => void;
  onLogEvent: (level: 'info' | 'warn' | 'error', source: string, msg: string) => void;
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  isOnline,
  onOpenSettings,
  onLogoClick,
  onLogEvent,
}) => {
  const [timeText, setTimeText] = useState<string>(() =>
    new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    })
  );
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSHint, setShowIOSHint] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setTimeText(
        new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false,
        })
      );
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const handleInstallClick = async () => {
    if (isInstallable) {
      const accepted = await install();
      onLogEvent(
        'info',
        'PWA',
        accepted ? 'NEXUS installed to home screen.' : 'Install prompt dismissed.'
      );
    } else if (isIOS) {
      setShowIOSHint(true);
    }
  };

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#060B16]/88 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
          <button
            type="button"
            onClick={onLogoClick}
            className="flex min-h-[44px] items-center gap-2.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
            aria-label="NEXUS Dashboard Home"
          >
            <svg
              viewBox="0 0 36 36"
              className="h-7 w-7 shrink-0"
              aria-hidden="true"
            >
              <circle
                cx="18"
                cy="18"
                r="15"
                fill="none"
                stroke="var(--nexus-accent)"
                strokeOpacity="0.35"
                strokeWidth="1.5"
              />
              <circle
                cx="18"
                cy="18"
                r="11"
                fill="none"
                stroke="var(--nexus-accent)"
                strokeWidth="2.2"
                strokeDasharray="24 10"
                strokeLinecap="round"
              />
              <circle
                cx="18"
                cy="18"
                r="4"
                fill="var(--nexus-accent)"
              />
            </svg>
            <span className="font-display text-lg font-semibold tracking-wider text-slate-50 whitespace-nowrap shrink-0">
              NEXUS
            </span>
          </button>

          <div className="flex items-center gap-3 sm:gap-5 shrink-0">
            <div
              className="flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0"
              aria-label={isOnline ? 'Network online' : 'Network offline'}
            >
              {isOnline ? (
                <Wifi className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
              ) : (
                <WifiOff className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
              )}
              <span className={isOnline ? 'text-slate-200' : 'text-amber-300'}>
                {isOnline ? 'Online' : 'Offline'}
              </span>
            </div>

            <span
              className="font-mono-tabular text-[11px] sm:text-xs text-slate-400 whitespace-nowrap shrink-0"
              aria-label="Current local time"
            >
              {timeText}
            </span>

            {!isInstalled && (isInstallable || isIOS) && (
              <button
                type="button"
                onClick={handleInstallClick}
                className="flex min-h-[40px] items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-500/25 whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Install</span>
              </button>
            )}

            <button
              type="button"
              onClick={onOpenSettings}
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-slate-300 transition-colors hover:bg-slate-800/70 hover:text-sky-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
              aria-label="Open Settings"
            >
              <Settings className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      {showIOSHint && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="nexus-panel w-full max-w-sm rounded-2xl p-6">
            <h3 className="font-display text-lg font-semibold text-slate-100">
              Install NEXUS on Home Screen
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-300">
              Tap the browser Share button, then choose Add to Home Screen to launch NEXUS in standalone mode.
            </p>
            <button
              type="button"
              onClick={() => setShowIOSHint(false)}
              className="mt-5 w-full min-h-[44px] rounded-xl bg-sky-500/20 border border-sky-400/40 text-sm font-medium text-sky-100 hover:bg-sky-500/30 transition-colors"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </>
  );
};
