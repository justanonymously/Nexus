import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookmarkPlus,
  Camera,
  CheckCircle2,
  Eye,
  ImagePlus,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import type {
  GeminiMaleVoice,
  GeminiModelId,
  MemoryCategory,
  ThinkingLevelPreset,
  TtsEngineMode,
  VoiceProfilePreset,
} from '../core/types';
import { AiServiceError } from '../modules/ai/aiService';
import {
  analyzeImageWithGemini,
  captureVideoFrameForVision,
  prepareImageFileForVision,
  type EncodedVisionImage,
} from '../modules/vision/visionService';
import { speakText, unlockAudioPlayback } from '../modules/voice/voiceService';

interface VisionViewProps {
  selectedModel: GeminiModelId;
  thinkingLevel: ThinkingLevelPreset;
  allowVisionUploads: boolean;
  ttsEngine: TtsEngineMode;
  geminiVoice: GeminiMaleVoice;
  voiceProfile: VoiceProfilePreset;
  selectedVoiceURI: string;
  speechLanguage: string;
  ttsRate: number;
  ttsPitch: number;
  onEnableVisionUploads: (enabled: boolean) => void;
  onSaveToMemory: (title: string, content: string, category: MemoryCategory) => void;
  onLogEvent: (level: 'info' | 'warn' | 'error', source: string, msg: string) => void;
}

const QUICK_PROMPTS = [
  {
    id: 'describe',
    label: 'Describe Scene',
    prompt: 'Describe what is visible in this image clearly and concisely.',
  },
  {
    id: 'ocr',
    label: 'Read Text (OCR)',
    prompt: 'Extract and transcribe all readable text shown in this image accurately.',
  },
  {
    id: 'explain',
    label: 'Explain Details',
    prompt: 'Identify the main subject in this image and explain any useful details.',
  },
];

export const VisionView: React.FC<VisionViewProps> = ({
  selectedModel,
  thinkingLevel,
  allowVisionUploads,
  ttsEngine,
  geminiVoice,
  voiceProfile,
  selectedVoiceURI,
  speechLanguage,
  ttsRate,
  ttsPitch,
  onEnableVisionUploads,
  onSaveToMemory,
  onLogEvent,
}) => {
  const [image, setImage] = useState<EncodedVisionImage | null>(null);
  const [prompt, setPrompt] = useState(QUICK_PROMPTS[0].prompt);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);

  const [showConsentModal, setShowConsentModal] = useState(false);
  const [rememberConsent, setRememberConsent] = useState(false);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisText, setAnalysisText] = useState<string | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraOpen(false);
  };

  useEffect(() => {
    return () => {
      stopCamera();
      abortRef.current?.abort();
    };
  }, []);

  const startCamera = async (mode: 'environment' | 'user' = facingMode) => {
    setCameraError(null);
    stopCamera();

    if (!navigator.mediaDevices?.getUserMedia) {
      const msg = 'Live camera capture is unavailable in this browser. Use Upload from Gallery instead.';
      setCameraError(msg);
      onLogEvent('warn', 'Vision', msg);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: mode } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOpen(true);
      setFacingMode(mode);
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => {});
        }
      });
      onLogEvent('info', 'Vision', `Opened live camera (${mode}).`);
    } catch (err) {
      const msg =
        err instanceof Error
          ? `Camera permission or hardware error: ${err.message}`
          : 'Could not open camera.';
      setCameraError(msg);
      onLogEvent('error', 'Vision', msg);
    }
  };

  const handleSnapFrame = () => {
    if (!videoRef.current) return;
    try {
      const captured = captureVideoFrameForVision(videoRef.current);
      setImage(captured);
      setAnalysisText(null);
      setAnalysisError(null);
      stopCamera();
      onLogEvent(
        'info',
        'Vision',
        `Captured camera frame (${captured.width}×${captured.height}, ${captured.sizeKb} KB).`
      );
    } catch (err) {
      setCameraError(err instanceof Error ? err.message : 'Failed to capture frame.');
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setAnalysisError(null);
    setAnalysisText(null);
    try {
      const prepared = await prepareImageFileForVision(file);
      setImage(prepared);
      onLogEvent(
        'info',
        'Vision',
        `Loaded gallery image "${prepared.sourceLabel}" (${prepared.width}×${prepared.height}, ${prepared.sizeKb} KB).`
      );
    } catch (err) {
      setAnalysisError(err instanceof Error ? err.message : 'Could not load selected image.');
    }
  };

  const runAnalysis = async () => {
    if (!image || isAnalyzing) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsAnalyzing(true);
    setAnalysisError(null);
    setSavedToast(false);

    try {
      const res = await analyzeImageWithGemini({
        image,
        prompt: prompt.trim() || QUICK_PROMPTS[0].prompt,
        model: selectedModel,
        thinkingLevel,
        signal: controller.signal,
      });
      setAnalysisText(res.text);
      onLogEvent('info', 'VisionAI', `Analyzed image with ${res.model}.`);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const msg =
        err instanceof AiServiceError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Vision analysis failed.';
      setAnalysisError(msg);
      onLogEvent('error', 'VisionAI', msg);
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleRequestAnalyze = () => {
    if (!image) return;
    if (allowVisionUploads) {
      void runAnalysis();
    } else {
      setShowConsentModal(true);
    }
  };

  const handleApproveAndAnalyze = () => {
    if (rememberConsent) {
      onEnableVisionUploads(true);
    }
    setShowConsentModal(false);
    void runAnalysis();
  };

  const handleSpeakResult = () => {
    if (!analysisText) return;
    unlockAudioPlayback();
    speakText({
      text: analysisText,
      language: speechLanguage,
      rate: ttsRate,
      pitch: ttsPitch,
      ttsEngine,
      geminiVoice,
      voiceProfile,
      selectedVoiceURI,
      preferMale: voiceProfile !== 'custom',
    });
  };

  const handleSaveVisionNote = () => {
    if (!analysisText || !image) return;
    onSaveToMemory(`Vision: ${image.sourceLabel}`, analysisText, 'vision');
    setSavedToast(true);
    onLogEvent('info', 'Memory', 'Saved Vision analysis result to Local Memory Vault.');
  };

  return (
    <section aria-label="Camera & Gallery Vision" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-100">
            Camera & Gallery Vision
          </h2>
          <p className="text-xs text-slate-400">
            Stage 5 · Explicit-consent scene analysis, OCR text reading, and visual Q&A
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={(e) => void handleFileChange(e)}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-700/80 bg-slate-900/80 px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-sky-400/50 hover:text-sky-200 transition-colors"
          >
            <ImagePlus className="h-4 w-4 text-sky-400" aria-hidden="true" />
            <span>Choose from Gallery</span>
          </button>

          <button
            type="button"
            onClick={() => (cameraOpen ? stopCamera() : void startCamera())}
            className="flex min-h-[44px] items-center gap-2 rounded-xl border border-sky-400/40 bg-sky-500/15 px-3.5 py-2 text-xs font-medium text-sky-100 hover:bg-sky-500/25 transition-colors"
          >
            <Camera className="h-4 w-4" aria-hidden="true" />
            <span>{cameraOpen ? 'Close Camera' : 'Open Camera'}</span>
          </button>
        </div>
      </div>

      {cameraError && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-red-400/35 bg-red-500/10 px-4 py-3 text-xs text-red-200">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{cameraError}</span>
        </div>
      )}

      {cameraOpen && (
        <div className="nexus-panel rounded-2xl p-4 space-y-3">
          <div className="overflow-hidden rounded-xl border border-slate-800 bg-black">
            <video
              ref={videoRef}
              playsInline
              muted
              className="max-h-80 w-full object-contain mx-auto"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() =>
                void startCamera(facingMode === 'environment' ? 'user' : 'environment')
              }
              className="flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-700 px-3.5 text-xs font-medium text-slate-200 hover:border-sky-400/50"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                Switch to {facingMode === 'environment' ? 'Front' : 'Back'} Camera
              </span>
            </button>

            <button
              type="button"
              onClick={handleSnapFrame}
              className="flex min-h-[44px] items-center gap-2 rounded-xl bg-sky-500 px-5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
            >
              <Camera className="h-4 w-4" aria-hidden="true" />
              <span>Capture Frame</span>
            </button>
          </div>
        </div>
      )}

      {/* Selected Image & Prompt Studio */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 items-start">
        <div className="nexus-panel rounded-2xl p-4 lg:col-span-5 space-y-3">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="font-medium text-slate-200">Image Preview</span>
            {image && (
              <span className="font-mono-tabular">
                {image.width}×{image.height} · {image.sizeKb} KB
              </span>
            )}
          </div>

          {image ? (
            <div className="relative overflow-hidden rounded-xl border border-slate-800 bg-[#060B16]">
              <img
                src={image.dataUrl}
                alt="Selected for NEXUS Vision analysis"
                className="max-h-72 w-full object-contain mx-auto"
              />
              <button
                type="button"
                onClick={() => {
                  setImage(null);
                  setAnalysisText(null);
                  setAnalysisError(null);
                }}
                aria-label="Clear selected image"
                className="absolute right-2 top-2 flex h-9 w-9 items-center justify-center rounded-lg bg-slate-950/80 text-slate-200 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <div className="flex min-h-[210px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-700/80 bg-[#060B16]/60 p-6 text-center">
              <Eye className="h-8 w-8 text-sky-400/70" aria-hidden="true" />
              <p className="mt-2 text-sm font-medium text-slate-200">
                No image selected yet
              </p>
              <p className="mt-1 text-xs text-slate-400">
                Pick a photo from your OPPO gallery or snap a live camera frame. Nothing leaves your device until you approve.
              </p>
            </div>
          )}
        </div>

        <div className="nexus-panel rounded-2xl p-4 sm:p-5 lg:col-span-7 space-y-4">
          <div>
            <p className="text-xs text-slate-400 mb-2">Analysis Presets</p>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_PROMPTS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setPrompt(preset.prompt)}
                  className={`min-h-[38px] rounded-xl border px-3 text-xs font-medium transition-colors ${
                    prompt === preset.prompt
                      ? 'border-sky-400/50 bg-sky-500/20 text-sky-100'
                      : 'border-slate-800 bg-[#060B16]/70 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label
              htmlFor="vision-prompt"
              className="block text-xs text-slate-400 mb-1.5"
            >
              What should NEXUS inspect?
            </label>
            <textarea
              id="vision-prompt"
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Ask about text, objects, receipts, signs, or anything in the photo..."
              className="w-full rounded-xl border border-slate-700/80 bg-[#060B16]/90 p-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-slate-400">
              Consent mode:{' '}
              <strong className="text-slate-200">
                {allowVisionUploads ? 'Auto-approved on tap' : 'Prompt before every upload'}
              </strong>
            </span>

            <button
              type="button"
              disabled={!image || isAnalyzing}
              onClick={handleRequestAnalyze}
              className="flex min-h-[44px] items-center gap-2 rounded-xl bg-sky-500 px-5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
            >
              {isAnalyzing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Analyzing...</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                  <span>Analyze Image</span>
                </>
              )}
            </button>
          </div>

          {analysisError && (
            <div className="flex items-start gap-2 rounded-xl border border-red-400/35 bg-red-500/10 p-3 text-xs text-red-200">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{analysisError}</span>
            </div>
          )}

          {analysisText && (
            <div className="rounded-xl border border-slate-800 bg-[#060B16]/85 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-sky-300">
                  NEXUS Vision Analysis
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSpeakResult}
                    className="flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-700 px-2.5 text-xs text-slate-200 hover:border-sky-400/50"
                  >
                    <Volume2 className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                    <span>Speak</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveVisionNote}
                    className="flex min-h-[36px] items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-500/15 px-2.5 text-xs text-sky-200 hover:bg-sky-500/25"
                  >
                    <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{savedToast ? 'Saved!' : 'Save to Memory'}</span>
                  </button>
                </div>
              </div>
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-200">
                {analysisText}
              </p>
              {savedToast && (
                <p className="flex items-center gap-1.5 text-xs text-sky-300">
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Stored locally in your Memory Vault.</span>
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Explicit Vision Upload Consent Dialog */}
      {showConsentModal && image && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="vision-consent-title"
        >
          <div className="nexus-panel w-full max-w-md rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="h-5 w-5 text-sky-400" aria-hidden="true" />
              <h3
                id="vision-consent-title"
                className="font-display text-base font-semibold text-slate-100"
              >
                Approve Image Upload to Gemini Vision
              </h3>
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#060B16]/85 p-3.5 text-xs space-y-1.5 text-slate-300">
              <p>
                NEXUS will send your compressed image ({image.width}×{image.height},{' '}
                {image.sizeKb} KB JPEG) to the server-proxied{' '}
                <code className="text-sky-300">/api/ai/vision</code> endpoint using{' '}
                <strong>{selectedModel}</strong>.
              </p>
              <p className="text-slate-400">
                Images are sent statelessly (`store: false`) and never retained on the Gemini server.
              </p>
            </div>

            <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={rememberConsent}
                onChange={(e) => setRememberConsent(e.target.checked)}
                className="h-4 w-4 accent-sky-400"
              />
              <span>Remember my approval for future Vision analyses</span>
            </label>

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setShowConsentModal(false)}
                className="min-h-[44px] rounded-xl border border-slate-700 px-4 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleApproveAndAnalyze}
                className="min-h-[44px] rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950 hover:bg-sky-400"
              >
                Approve & Analyze
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
