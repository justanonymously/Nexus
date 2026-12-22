import React, { Component, Suspense, useCallback, useEffect, useState } from 'react';
import {
  normalizeCoreAppearance,
  normalizeCoreQuality,
  type CoreAppearanceId,
  type CoreRenderQuality,
} from './coreAppearanceSettings';
import { DefaultCore, type CoreComponentProps } from './DefaultCore';

const LazyReactive3DCore = React.lazy(() => import('./Reactive3DCore'));

export interface WebGLSupportInfo {
  available: boolean;
  isSoftwareGl: boolean;
}

let cachedWebGLSupport: WebGLSupportInfo | null = null;

export function probeWebGLSupport(): WebGLSupportInfo {
  if (cachedWebGLSupport) return cachedWebGLSupport;
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { available: false, isSoftwareGl: false };
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const gl =
      (canvas.getContext('webgl2', {
        failIfMajorPerformanceCaveat: false,
        powerPreference: 'default',
      }) as WebGL2RenderingContext | null) ||
      (canvas.getContext('webgl', {
        failIfMajorPerformanceCaveat: false,
        powerPreference: 'default',
      }) as WebGLRenderingContext | null);

    if (!gl) {
      cachedWebGLSupport = { available: false, isSoftwareGl: false };
      return cachedWebGLSupport;
    }

    let isSoftwareGl = false;
    try {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (ext) {
        const rendererName = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '');
        if (/SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(rendererName)) {
          isSoftwareGl = true;
        }
      }
      if (!isSoftwareGl) {
        const baseName = String(gl.getParameter(gl.RENDERER) ?? '');
        isSoftwareGl = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(baseName);
      }
    } catch {
      isSoftwareGl = false;
    }

    // Immediately return the temporary probe context to the browser GPU pool
    try {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      // Ignore if extension unavailable
    }

    cachedWebGLSupport = { available: true, isSoftwareGl };
    return cachedWebGLSupport;
  } catch {
    cachedWebGLSupport = { available: false, isSoftwareGl: false };
    return cachedWebGLSupport;
  }
}

export function isWebGLAvailable(): boolean {
  return probeWebGLSupport().available;
}

interface BoundaryProps {
  fallback: React.ReactNode;
  onError?: (err: Error) => void;
  resetKey: string;
  children: React.ReactNode;
}

interface BoundaryState {
  hasError: boolean;
}

class CoreErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { hasError: false };

  static getDerivedStateFromError(): BoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error): void {
    this.props.onError?.(error);
  }

  componentDidUpdate(prevProps: BoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

export interface CoreRendererProps extends CoreComponentProps {
  appearance?: CoreAppearanceId | string;
  quality?: CoreRenderQuality | string;
}

export const CoreRenderer: React.FC<CoreRendererProps> = ({
  appearance,
  quality,
  ...coreProps
}) => {
  const resolvedAppearance = normalizeCoreAppearance(appearance);
  const resolvedQuality = normalizeCoreQuality(quality);
  const [fallbackReason, setFallbackReason] = useState<string | null>(null);

  // Clear any prior fallback notice when the user toggles designs or quality
  useEffect(() => {
    setFallbackReason(null);
  }, [resolvedAppearance, resolvedQuality]);

  const handleRenderError = useCallback((reason: string) => {
    setFallbackReason(reason);
  }, []);

  const defaultElement = <DefaultCore {...coreProps} />;

  if (resolvedAppearance !== 'reactive-3d') {
    return defaultElement;
  }

  if (fallbackReason || !isWebGLAvailable()) {
    return (
      <div className="space-y-2">
        {defaultElement}
        <div className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-center font-mono text-[10px] text-amber-200">
          <span>
            3D Core unavailable ({fallbackReason || 'WebGL not supported'}) — showing Default Core.
          </span>
          {isWebGLAvailable() && (
            <button
              type="button"
              onClick={() => setFallbackReason(null)}
              className="rounded-lg border border-amber-300/40 bg-amber-400/15 px-2 py-0.5 text-[10px] font-semibold text-amber-100 hover:bg-amber-400/25"
            >
              Retry 3D
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <CoreErrorBoundary
      resetKey={`${resolvedAppearance}-${resolvedQuality}`}
      fallback={defaultElement}
      onError={(err) => handleRenderError(err.message || '3D Core crashed')}
    >
      <Suspense fallback={defaultElement}>
        <LazyReactive3DCore
          {...coreProps}
          quality={resolvedQuality}
          onRenderError={handleRenderError}
        />
      </Suspense>
    </CoreErrorBoundary>
  );
};
