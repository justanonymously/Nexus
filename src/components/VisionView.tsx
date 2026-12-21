import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookmarkPlus,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  FileSearch,
  FileSpreadsheet,
  FileText,
  Flashlight,
  FolderOpen,
  HelpCircle,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Layout,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Table,
  Volume2,
  X,
  Zap,
} from 'lucide-react';
import {
  getNativeProtectedScreenContext,
  getNativeVisionCapabilities,
  hasNativeRuntimePermission,
  isNativeAndroid,
  isNativeTorchOn,
  pickNativeDocument,
  pickNativeImage,
  requestNativeRuntimePermission,
  setNativeTorch,
  subscribeNativeEvents,
  type NativeVisionCapabilityReport,
} from '../core/nativeBridge';
import type {
  GeminiMaleVoice,
  GeminiModelId,
  MemoryCategory,
  MemoryEntry,
  ThinkingLevelPreset,
  TtsEngineMode,
  VoiceProfilePreset,
} from '../core/types';
import { AiServiceError, type AiTurnContext } from '../modules/ai/aiService';
import {
  saveConfirmedVisualMemory,
  searchVisualMemories,
} from '../modules/vision/visualMemoryHelper';
import {
  analyzeMultimodalWithNexus,
  captureVideoFrameForVision,
  encodeNativePickedImage,
  getCameraHardwareCapabilities,
  prepareDocumentFileForVision,
  prepareImageFileForVision,
  setStreamTorchEnabled,
  stopMediaStreamSafely,
  streamSupportsTorch,
  type CameraHardwareCapabilities,
  type EncodedVisionImage,
  type MultimodalAnalysisResponse,
  type PreparedVisionDocument,
} from '../modules/vision/visionService';
import type {
  OcrLanguagePreference,
  StructuredMultimodalResult,
  VisualAnalysisMode,
} from '../modules/vision/multimodalValidation';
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
  memories?: MemoryEntry[];
  activeConversationId?: string;
  onEnableVisionUploads: (enabled: boolean) => void;
  onSaveToMemory: (title: string, content: string, category: MemoryCategory) => void;
  onLogEvent: (level: 'info' | 'warn' | 'error', source: string, msg: string) => void;
  onNavigateToChat?: (initialMessage?: string) => void;
}

const MODE_PRESETS: {
  id: VisualAnalysisMode;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  prompt: string;
}[] = [
  {
    id: 'describe',
    label: 'Scene & Objects',
    icon: ImageIcon,
    prompt: 'Describe what you see in this image clearly, stating confirmed objects, setting, and notable details.',
  },
  {
    id: 'ocr',
    label: 'OCR & Documents',
    icon: FileText,
    prompt: 'Extract all readable text accurately, preserving headings, lists, tables, and Hindi/English phrasing.',
  },
  {
    id: 'screenshot',
    label: 'Screenshot & UI',
    icon: Layout,
    prompt: 'Analyze this app/system screen: list visible UI elements, extract text, identify visible error messages or warnings, and explain what the screen shows.',
  },
  {
    id: 'compare',
    label: 'Compare (up to 4)',
    icon: Layers,
    prompt: 'Compare these images side by side: identify similarities, exact visual differences, changes in state, and textual discrepancies.',
  },
  {
    id: 'qa',
    label: 'Visual Q&A',
    icon: Search,
    prompt: 'Answer the question strictly from visible visual/document evidence, distinguishing facts from uncertain inferences.',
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
  memories = [],
  activeConversationId,
  onEnableVisionUploads,
  onSaveToMemory,
  onLogEvent,
  onNavigateToChat,
}) => {
  const [activeMode, setActiveMode] = useState<VisualAnalysisMode>('describe');
  const [ocrLanguage, setOcrLanguage] = useState<OcrLanguagePreference>('auto');

  // Media attachments
  const [images, setImages] = useState<EncodedVisionImage[]>([]);
  const [selectedImageIdx, setSelectedImageIdx] = useState(0);
  const [documents, setDocuments] = useState<PreparedVisionDocument[]>([]);

  // Camera state
  const [cameraOpen, setCameraOpen] = useState(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [torchActive, setTorchActive] = useState(false);
  const [cameraHardware, setCameraHardware] = useState<CameraHardwareCapabilities | null>(null);
  const [nativeVisionCaps, setNativeVisionCaps] = useState<NativeVisionCapabilityReport | null>(null);

  // Prompt & Analysis state
  const [prompt, setPrompt] = useState(MODE_PRESETS[0].prompt);
  const [followUpQuestion, setFollowUpQuestion] = useState('');
  const [historyTurns, setHistoryTurns] = useState<AiTurnContext[]>([]);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisResult, setAnalysisResult] = useState<MultimodalAnalysisResponse | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  // Consent & Memory persistence
  const [showConsentModal, setShowConsentModal] = useState(false);
  const [rememberConsent, setRememberConsent] = useState(false);
  const [showSaveMemoryModal, setShowSaveMemoryModal] = useState(false);
  const [memoryTitle, setMemoryTitle] = useState('');
  const [memoryTags, setMemoryTags] = useState('visual, ocr');
  const [savedMemoryToast, setSavedMemoryToast] = useState<string | null>(null);
  const [copiedText, setCopiedText] = useState(false);

  // Visual Memory Vault Drawer
  const [showMemoryDrawer, setShowMemoryDrawer] = useState(false);
  const [vaultSearchQuery, setVaultSearchQuery] = useState('');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const docInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const isApk = isNativeAndroid();

  // -------------------------------------------------------------------------
  // Lifecycle & Hardware Discovery
  // -------------------------------------------------------------------------

  const stopCamera = () => {
    stopMediaStreamSafely(streamRef.current);
    streamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraOpen(false);
    setTorchActive(false);
  };

  useEffect(() => {
    void (async () => {
      const caps = await getCameraHardwareCapabilities();
      setCameraHardware(caps);
      if (isApk) {
        setNativeVisionCaps(getNativeVisionCapabilities());
      }
    })();

    // Listen to native Android visual events if running inside APK
    const unsub = subscribeNativeEvents((eventType, data) => {
      if (eventType === 'vision_media_picked') {
        const base64 = typeof data.base64 === 'string' ? data.base64 : '';
        const mimeType = typeof data.mimeType === 'string' ? data.mimeType : 'image/jpeg';
        const fileName = typeof data.fileName === 'string' ? data.fileName : 'Android Media';
        const isDoc = Boolean(data.isDocument);

        if (isDoc) {
          const doc: PreparedVisionDocument = {
            id: `doc-${Date.now()}`,
            fileName,
            mimeType: mimeType as PreparedVisionDocument['mimeType'],
            base64: mimeType === 'application/pdf' ? base64 : undefined,
            textContent: typeof data.textContent === 'string' ? data.textContent : undefined,
            sizeKb: Math.max(1, Math.round(((typeof data.sizeBytes === 'number' ? data.sizeBytes : base64.length) / 1024))),
            fingerprint: typeof data.fingerprint === 'string' ? data.fingerprint : fileName,
            previewSnippet: typeof data.textContent === 'string' ? data.textContent.slice(0, 200) : `Document: ${fileName}`,
          };
          setDocuments((prev) => [...prev, doc].slice(0, 2));
          onLogEvent('info', 'VisionNative', `Picked Android document "${fileName}".`);
        } else if (base64) {
          const encoded = encodeNativePickedImage({
            base64,
            mimeType,
            fileName,
            width: typeof data.width === 'number' ? data.width : undefined,
            height: typeof data.height === 'number' ? data.height : undefined,
          });
          setImages((prev) => [...prev, encoded].slice(0, 4));
          setSelectedImageIdx((prev) => prev);
          onLogEvent('info', 'VisionNative', `Picked Android photo "${fileName}" (${encoded.sizeKb} KB).`);
        }
      } else if (eventType === 'vision_error') {
        const msg = typeof data.message === 'string' ? data.message : 'Media pick failed.';
        setAnalysisError(msg);
        onLogEvent('error', 'VisionNative', msg);
      } else if (eventType === 'vision_media_cancelled') {
        onLogEvent('info', 'VisionNative', 'Media picker cancelled by user.');
      }
    });

    return () => {
      stopCamera();
      abortRef.current?.abort();
      unsub();
    };
  }, [isApk]);

  // -------------------------------------------------------------------------
  // Camera Capture & Torch Controls
  // -------------------------------------------------------------------------

  const startCamera = async (mode: 'environment' | 'user' = facingMode) => {
    setCameraError(null);
    stopCamera();

    if (isApk && !hasNativeRuntimePermission('camera')) {
      const alreadyGranted = requestNativeRuntimePermission('camera');
      if (!alreadyGranted) {
        const msg =
          'Camera permission requested. Allow access in the Android prompt and tap Open Camera again.';
        setCameraError(msg);
        onLogEvent('info', 'Vision', msg);
        return;
      }
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      const msg = 'Camera capture is unavailable in this browser. Use Photo Picker instead.';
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
      setTorchActive(false);

      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => {});
        }
      });
      const caps = await getCameraHardwareCapabilities(stream);
      setCameraHardware(caps);
      onLogEvent('info', 'Vision', `Opened camera preview (${mode}).`);
    } catch (err) {
      const msg =
        err instanceof Error
          ? `Camera permission or hardware error: ${err.message}`
          : 'Could not open camera.';
      setCameraError(msg);
      onLogEvent('error', 'Vision', msg);
    }
  };

  const handleToggleTorch = async () => {
    if (isApk && !streamRef.current) {
      // Toggle native hardware flashlight via bridge
      const next = !isNativeTorchOn();
      setNativeTorch(next);
      setTorchActive(next);
      onLogEvent('info', 'Vision', `Toggled native hardware flash: ${next ? 'ON' : 'OFF'}`);
      return;
    }

    if (streamRef.current) {
      const next = !torchActive;
      const res = await setStreamTorchEnabled(streamRef.current, next);
      if (res.ok) {
        setTorchActive(next);
        onLogEvent('info', 'Vision', `Toggled preview torch: ${next ? 'ON' : 'OFF'}`);
      } else {
        onLogEvent('warn', 'Vision', res.message ?? 'Torch control failed.');
      }
    }
  };

  const handleSnapFrame = () => {
    if (!videoRef.current) return;
    try {
      const captured = captureVideoFrameForVision(videoRef.current);
      setImages((prev) => (activeMode === 'compare' ? [...prev, captured].slice(0, 4) : [captured]));
      setSelectedImageIdx(0);
      setAnalysisResult(null);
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

  // -------------------------------------------------------------------------
  // File & Document Intake
  // -------------------------------------------------------------------------

  const handlePickImages = () => {
    if (isApk) {
      const launched = pickNativeImage();
      if (launched) return;
    }
    fileInputRef.current?.click();
  };

  const handlePickDocuments = () => {
    if (isApk) {
      const launched = pickNativeDocument();
      if (launched) return;
    }
    docInputRef.current?.click();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;

    setAnalysisError(null);
    setAnalysisResult(null);

    const loaded: EncodedVisionImage[] = [];
    for (const f of files.slice(0, 4)) {
      try {
        const prepared = await prepareImageFileForVision(f);
        loaded.push(prepared);
      } catch (err) {
        setAnalysisError(err instanceof Error ? err.message : 'Could not prepare image.');
      }
    }

    if (loaded.length > 0) {
      setImages((prev) => (activeMode === 'compare' ? [...prev, ...loaded].slice(0, 4) : loaded));
      setSelectedImageIdx(0);
      onLogEvent('info', 'Vision', `Loaded ${loaded.length} image(s).`);
    }
  };

  const handleDocChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;

    setAnalysisError(null);
    setAnalysisResult(null);

    const loaded: PreparedVisionDocument[] = [];
    for (const f of files.slice(0, 2)) {
      try {
        const prepared = await prepareDocumentFileForVision(f);
        loaded.push(prepared);
      } catch (err) {
        setAnalysisError(err instanceof Error ? err.message : 'Could not prepare document.');
      }
    }

    if (loaded.length > 0) {
      setDocuments((prev) => [...prev, ...loaded].slice(0, 2));
      setActiveMode('ocr');
      onLogEvent('info', 'Vision', `Loaded ${loaded.length} document(s).`);
    }
  };

  const handleImportLiveScreenContext = () => {
    if (!isApk) {
      setAnalysisError('Live screen inspection requires native APK with Accessibility enabled.');
      return;
    }
    const screenCtx = getNativeProtectedScreenContext();
    if (!screenCtx || screenCtx.ok === false) {
      setAnalysisError(
        typeof screenCtx?.error === 'string'
          ? `Screen inspection failed: ${screenCtx.error}`
          : 'Could not access Android screen context. Ensure Accessibility is enabled.'
      );
      return;
    }
    const pkg = String(screenCtx.packageName || 'Active App');
    const nodes = Array.isArray(screenCtx.nodes) ? screenCtx.nodes : [];
    const textLines = nodes
      .map((n: Record<string, unknown>) => String(n.text || n.contentDescription || '').trim())
      .filter(Boolean)
      .slice(0, 150);

    const doc: PreparedVisionDocument = {
      id: `screen-${Date.now()}`,
      fileName: `ScreenContext-${pkg.replace(/[^a-zA-Z0-9.-]/g, '_')}.txt`,
      mimeType: 'text/plain',
      textContent: `Foreground App: ${pkg}\nScreen Dump Nodes:\n${textLines.join('\n')}`,
      sizeKb: Math.max(1, Math.round(textLines.join('\n').length / 1024)),
      fingerprint: `scr-${pkg}-${Date.now()}`,
      previewSnippet: `Foreground Screen (${pkg}, ${nodes.length} nodes inspected with FLAG_SECURE & password protection)`,
    };
    setDocuments([doc]);
    setActiveMode('screenshot');
    onLogEvent('info', 'VisionNative', `Imported screen context from ${pkg} (${nodes.length} nodes).`);
  };

  const handleRemoveImage = (index: number) => {
    setImages((prev) => prev.filter((_, i) => i !== index));
    setSelectedImageIdx(0);
    setAnalysisResult(null);
  };

  const handleRemoveDoc = (index: number) => {
    setDocuments((prev) => prev.filter((_, i) => i !== index));
    setAnalysisResult(null);
  };

  // -------------------------------------------------------------------------
  // Multimodal Analysis Execution
  // -------------------------------------------------------------------------

  const runAnalysis = async (customPrompt?: string) => {
    if ((images.length === 0 && documents.length === 0) || isAnalyzing) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsAnalyzing(true);
    setAnalysisError(null);
    setSavedMemoryToast(null);

    const activePrompt = (customPrompt || prompt).trim() || MODE_PRESETS[0].prompt;

    try {
      const res = await analyzeMultimodalWithNexus({
        images,
        documents,
        prompt: activePrompt,
        mode: activeMode,
        ocrLanguage,
        recentHistory: historyTurns,
        model: selectedModel,
        thinkingLevel,
        structured: true,
        signal: controller.signal,
      });

      setAnalysisResult(res);
      // Append turn to continuity history
      setHistoryTurns((prev) => [
        ...prev,
        { role: 'user' as const, text: activePrompt },
        { role: 'nexus' as const, text: res.text },
      ].slice(-6));

      onLogEvent('info', 'MultimodalAI', `Analyzed ${images.length} image(s) and ${documents.length} doc(s) with ${res.model}.`);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const msg =
        err instanceof AiServiceError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Multimodal analysis failed.';
      setAnalysisError(msg);
      onLogEvent('error', 'MultimodalAI', msg);
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleRequestAnalyze = () => {
    if (images.length === 0 && documents.length === 0) return;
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

  const handleFollowUpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!followUpQuestion.trim() || isAnalyzing) return;
    const q = followUpQuestion.trim();
    setFollowUpQuestion('');
    void runAnalysis(q);
  };

  // -------------------------------------------------------------------------
  // Speech & Copy Helpers
  // -------------------------------------------------------------------------

  const handleSpeakResult = () => {
    const textToSpeak = analysisResult?.structured?.summary || analysisResult?.text;
    if (!textToSpeak) return;
    unlockAudioPlayback();
    speakText({
      text: textToSpeak,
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

  const handleCopyText = (text: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text);
      setCopiedText(true);
      setTimeout(() => setCopiedText(false), 2000);
    }
  };

  // -------------------------------------------------------------------------
  // Visual Memory Persistence
  // -------------------------------------------------------------------------

  const handleOpenSaveMemoryModal = () => {
    const primaryLabel = images[0]?.sourceLabel || documents[0]?.fileName || 'Visual Snapshot';
    setMemoryTitle(`Vision: ${primaryLabel}`);
    setShowSaveMemoryModal(true);
  };

  const handleConfirmSaveMemory = () => {
    if (!analysisResult) return;
    const primaryImg = images[0];
    const primaryDoc = documents[0];
    const fingerprint = primaryImg?.fingerprint || primaryDoc?.fingerprint || `vis-${Date.now()}`;

    const res = saveConfirmedVisualMemory({
      existingEntries: memories,
      title: memoryTitle.trim() || 'Visual Memory Note',
      summary: analysisResult.structured?.summary || analysisResult.text,
      extractedText: analysisResult.structured?.extractedText,
      sourceKind: primaryImg ? primaryImg.sourceKind : 'document',
      mimeType: primaryImg?.mimeType || primaryDoc?.mimeType || 'image/jpeg',
      width: primaryImg?.width,
      height: primaryImg?.height,
      fingerprint,
      documentName: primaryDoc?.fileName,
      conversationId: activeConversationId,
      tags: memoryTags.split(',').map((t) => t.trim()).filter(Boolean),
      userConfirmed: true,
    });

    if (res.ok) {
      onSaveToMemory(
        memoryTitle.trim() || 'Visual Memory Note',
        analysisResult.structured?.summary || analysisResult.text,
        'vision'
      );
      setSavedMemoryToast(`Saved confirmed visual memory (FP: ${fingerprint.slice(0, 8)})`);
      setShowSaveMemoryModal(false);
      onLogEvent('info', 'Memory', `Persisted visual memory ${fingerprint.slice(0, 8)} in Memory Vault.`);
    } else {
      setAnalysisError(res.reason ?? 'Failed to save visual memory.');
    }
  };

  const filteredVaultMemories = searchVisualMemories(memories, vaultSearchQuery, activeConversationId);

  return (
    <section aria-label="Visual & Multimodal Intelligence" className="space-y-4">
      {/* Header & Mode Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="font-display text-lg font-semibold text-slate-100">
              Visual & Multimodal Studio
            </h2>
            <span className="rounded-md border border-teal-400/30 bg-teal-500/10 px-2 py-0.5 text-[10px] font-mono text-teal-300">
              PHASE 5.0
            </span>
            <span className="rounded-md border border-white/10 bg-black/40 px-2 py-0.5 text-[10px] font-mono text-slate-400">
              {isApk ? 'NATIVE ANDROID APK' : 'BROWSER PWA'}
            </span>
          </div>
          <p className="text-xs text-slate-400">
            Vision models, Scoped Photo Picker, Hindi/English OCR, PDF documents & secure Visual Memory
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple={activeMode === 'compare'}
            onChange={(e) => void handleFileChange(e)}
            className="hidden"
          />
          <input
            ref={docInputRef}
            type="file"
            accept="application/pdf,text/plain,text/csv,text/markdown,.pdf,.txt,.csv,.md"
            onChange={(e) => void handleDocChange(e)}
            className="hidden"
          />

          <button
            type="button"
            onClick={handlePickImages}
            className="flex min-h-[44px] items-center gap-2 rounded-xl border border-white/12 bg-slate-900/80 px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-teal-400/50 hover:text-teal-200 transition-colors"
          >
            <ImagePlus className="h-4 w-4 text-teal-400" aria-hidden="true" />
            <span>{isApk ? 'Photo Picker' : 'Upload Images'}</span>
          </button>

          <button
            type="button"
            onClick={handlePickDocuments}
            className="flex min-h-[44px] items-center gap-2 rounded-xl border border-white/12 bg-slate-900/80 px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-teal-400/50 hover:text-teal-200 transition-colors"
          >
            <FolderOpen className="h-4 w-4 text-sky-400" aria-hidden="true" />
            <span>Pick Document / PDF</span>
          </button>

          {isApk && (
            <button
              type="button"
              onClick={handleImportLiveScreenContext}
              className="flex min-h-[44px] items-center gap-2 rounded-xl border border-purple-400/30 bg-purple-500/10 px-3 py-2 text-xs font-medium text-purple-200 hover:bg-purple-500/20 transition-colors"
              title="Inspect current Android foreground screen nodes safely via Accessibility"
            >
              <Layout className="h-4 w-4 text-purple-300" aria-hidden="true" />
              <span>Inspect Screen</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => (cameraOpen ? stopCamera() : void startCamera())}
            className="flex min-h-[44px] items-center gap-2 rounded-xl border border-teal-400/40 bg-teal-500/15 px-3.5 py-2 text-xs font-medium text-teal-100 hover:bg-teal-500/25 transition-colors"
          >
            <Camera className="h-4 w-4" aria-hidden="true" />
            <span>{cameraOpen ? 'Close Camera' : 'Live Camera'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowMemoryDrawer(!showMemoryDrawer)}
            className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs font-medium text-slate-300 hover:border-slate-700"
          >
            <BookmarkPlus className="h-4 w-4 text-amber-400" aria-hidden="true" />
            <span>Visual Vault</span>
          </button>
        </div>
      </div>

      {/* Mode Presets Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-white/[0.08] pb-3">
        {MODE_PRESETS.map((m) => {
          const Icon = m.icon;
          const isActive = activeMode === m.id;
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => {
                setActiveMode(m.id);
                setPrompt(m.prompt);
              }}
              className={`flex min-h-[38px] items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors ${
                isActive
                  ? 'border-teal-400/50 bg-teal-500/20 text-teal-100'
                  : 'border-white/[0.08] bg-black/30 text-slate-300 hover:border-slate-700'
              }`}
            >
              <Icon className={`h-3.5 w-3.5 ${isActive ? 'text-teal-300' : 'text-slate-400'}`} />
              <span>{m.label}</span>
            </button>
          );
        })}

        {activeMode === 'ocr' && (
          <div className="ml-auto flex items-center gap-1.5 text-xs text-slate-400">
            <span>OCR Lang:</span>
            <select
              value={ocrLanguage}
              onChange={(e) => setOcrLanguage(e.target.value as OcrLanguagePreference)}
              className="rounded-lg border border-white/12 bg-slate-900 px-2 py-1 text-xs text-slate-200 focus:outline-none"
            >
              <option value="auto">Auto Detect</option>
              <option value="hi-en">Hindi + English (Bilingual)</option>
              <option value="hi">Hindi (Devanagari)</option>
              <option value="en">English Only</option>
            </select>
          </div>
        )}
      </div>

      {/* Camera Live Preview & Active Hardware Indicator */}
      {cameraOpen && (
        <div className="nexus-panel rounded-2xl p-4 space-y-3 border-teal-400/30">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="flex h-2.5 w-2.5 rounded-full bg-red-500 animate-pulse" />
              <span className="font-mono text-xs font-semibold uppercase text-red-300 tracking-wider">
                Active Camera Preview
              </span>
            </div>
            <div className="flex items-center gap-2">
              {(cameraHardware?.torchSupportedInStream || isApk) && (
                <button
                  type="button"
                  onClick={() => void handleToggleTorch()}
                  className={`flex min-h-[36px] items-center gap-1.5 rounded-xl border px-3 text-xs font-medium ${
                    torchActive
                      ? 'border-amber-400/50 bg-amber-500/20 text-amber-200'
                      : 'border-slate-700 bg-slate-900/60 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  <Flashlight className="h-3.5 w-3.5" />
                  <span>{torchActive ? 'Flash ON' : 'Flash OFF'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() =>
                  void startCamera(facingMode === 'environment' ? 'user' : 'environment')
                }
                className="flex min-h-[36px] items-center gap-1.5 rounded-xl border border-slate-700 px-3 text-xs font-medium text-slate-200 hover:border-teal-400/50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>{facingMode === 'environment' ? 'Front Cam' : 'Rear Cam'}</span>
              </button>
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-black">
            <video
              ref={videoRef}
              playsInline
              muted
              className="max-h-80 w-full object-contain mx-auto"
            />
          </div>

          <div className="flex items-center justify-between">
            <span className="text-xs text-slate-400">
              Click Capture Frame to grab a sharp snapshot for AI analysis.
            </span>
            <button
              type="button"
              onClick={handleSnapFrame}
              className="flex min-h-[44px] items-center gap-2 rounded-xl bg-teal-400 px-5 text-xs font-semibold text-slate-950 hover:bg-teal-300"
            >
              <Camera className="h-4 w-4" />
              <span>Capture Frame</span>
            </button>
          </div>
        </div>
      )}

      {cameraError && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-red-400/35 bg-red-500/10 px-4 py-3 text-xs text-red-200">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{cameraError}</span>
        </div>
      )}

      {/* Main Studio Grid: Attached Media Preview & Prompts */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 items-start">
        {/* Left Column: Attached Visuals & Documents */}
        <div className="nexus-panel rounded-2xl p-4 lg:col-span-5 space-y-3">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="font-medium text-slate-200">
              Attached Media ({images.length} Image{images.length !== 1 ? 's' : ''},{' '}
              {documents.length} Doc{documents.length !== 1 ? 's' : ''})
            </span>
            {images.length > 0 && (
              <span className="font-mono text-[11px] text-teal-300">
                {images[selectedImageIdx]?.width}×{images[selectedImageIdx]?.height} ·{' '}
                {images[selectedImageIdx]?.sizeKb} KB
              </span>
            )}
          </div>

          {images.length > 0 ? (
            <div className="space-y-2">
              <div className="relative overflow-hidden rounded-xl border border-white/[0.08] bg-[#141A22]">
                <img
                  src={images[selectedImageIdx]?.dataUrl}
                  alt={images[selectedImageIdx]?.sourceLabel || 'Attached for analysis'}
                  className="max-h-72 w-full object-contain mx-auto"
                />
                <button
                  type="button"
                  onClick={() => handleRemoveImage(selectedImageIdx)}
                  aria-label="Remove image"
                  className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-lg bg-slate-950/80 text-slate-200 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
                <div className="absolute left-2 bottom-2 rounded-md bg-black/75 px-2 py-0.5 text-[10px] font-mono text-slate-300">
                  {images[selectedImageIdx]?.sourceLabel}
                </div>
              </div>

              {/* Thumbnails row if multiple images (comparison mode) */}
              {images.length > 1 && (
                <div className="flex items-center gap-2 overflow-x-auto pb-1">
                  {images.map((img, idx) => (
                    <button
                      key={img.id}
                      type="button"
                      onClick={() => setSelectedImageIdx(idx)}
                      className={`relative h-14 w-14 shrink-0 overflow-hidden rounded-lg border transition-all ${
                        selectedImageIdx === idx
                          ? 'border-teal-400 ring-2 ring-teal-400/40'
                          : 'border-white/10 opacity-70 hover:opacity-100'
                      }`}
                    >
                      <img src={img.dataUrl} alt={`Thumbnail ${idx + 1}`} className="h-full w-full object-cover" />
                      <span className="absolute left-1 bottom-1 rounded bg-black/80 px-1 text-[9px] font-mono text-white">
                        #{idx + 1}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : documents.length > 0 ? (
            <div className="space-y-2">
              {documents.map((doc, idx) => (
                <div
                  key={doc.id}
                  className="flex items-start justify-between rounded-xl border border-white/10 bg-black/30 p-3"
                >
                  <div className="flex items-start gap-2.5">
                    {doc.mimeType === 'application/pdf' ? (
                      <FileSearch className="h-5 w-5 text-rose-400 shrink-0 mt-0.5" />
                    ) : (
                      <FileText className="h-5 w-5 text-sky-400 shrink-0 mt-0.5" />
                    )}
                    <div>
                      <p className="text-xs font-semibold text-slate-100">{doc.fileName}</p>
                      <p className="text-[11px] text-slate-400 font-mono">
                        {doc.mimeType} · {doc.sizeKb} KB
                      </p>
                      <p className="text-[11px] text-slate-500 mt-1 line-clamp-2">
                        {doc.previewSnippet}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveDoc(idx)}
                    className="text-slate-400 hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex min-h-[220px] flex-col items-center justify-center rounded-xl border border-dashed border-white/12 bg-black/25 p-6 text-center">
              <Camera className="h-8 w-8 text-teal-400/70" />
              <p className="mt-2 text-sm font-medium text-slate-200">
                No images or documents attached
              </p>
              <p className="mt-1 text-xs text-slate-400 max-w-xs">
                Pick a photo from your gallery, snap a live frame, attach a PDF, or inspect your live Android screen.
              </p>
            </div>
          )}

          {/* Attached documents list below image */}
          {images.length > 0 && documents.length > 0 && (
            <div className="space-y-1.5 pt-2 border-t border-white/[0.08]">
              <span className="text-[11px] font-medium text-slate-400">Attached Documents</span>
              {documents.map((doc, idx) => (
                <div
                  key={doc.id}
                  className="flex items-center justify-between rounded-lg border border-white/[0.08] bg-black/20 px-2.5 py-1.5 text-xs text-slate-300"
                >
                  <span className="truncate max-w-[200px]">{doc.fileName}</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveDoc(idx)}
                    className="text-slate-400 hover:text-white ml-2"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right Column: Prompt & Execution & Structured Display */}
        <div className="nexus-panel rounded-2xl p-4 sm:p-5 lg:col-span-7 space-y-4">
          <div>
            <label htmlFor="vision-prompt" className="block text-xs text-slate-400 mb-1.5">
              Multimodal Prompt & Objectives
            </label>
            <textarea
              id="vision-prompt"
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="What should NEXUS inspect? Ask about text, tables, errors, differences, or specific questions..."
              className="w-full rounded-xl border border-white/12 bg-black/25 p-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-teal-300/60 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-slate-400">
              Active model: <strong className="text-slate-200">{selectedModel}</strong> ({thinkingLevel} thinking)
            </span>

            <button
              type="button"
              disabled={(images.length === 0 && documents.length === 0) || isAnalyzing}
              onClick={handleRequestAnalyze}
              className="flex min-h-[44px] items-center gap-2 rounded-xl bg-teal-400 px-5 text-xs font-semibold text-slate-950 hover:bg-teal-300 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
            >
              {isAnalyzing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Analyzing Multimodal Input...</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  <span>Analyze Visual Inputs</span>
                </>
              )}
            </button>
          </div>

          {analysisError && (
            <div className="flex items-start gap-2 rounded-xl border border-red-400/35 bg-red-500/10 p-3 text-xs text-red-200">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{analysisError}</span>
            </div>
          )}

          {/* Results Presentation with Structured Separation */}
          {analysisResult && (
            <div className="rounded-xl border border-white/[0.08] bg-black/35 p-4 space-y-4">
              {/* Header with routing info, speak, save to memory & chat */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-teal-300">
                      NEXUS Multimodal Analysis
                    </span>
                    {analysisResult.routing && (
                      <span className="rounded bg-teal-500/15 px-1.5 py-0.5 text-[10px] font-mono text-teal-200">
                        {analysisResult.routing.provider}:{analysisResult.routing.modelId} ({analysisResult.routing.latencyMs}ms)
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSpeakResult}
                    className="flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-700 px-2.5 text-xs text-slate-200 hover:border-teal-400/50"
                  >
                    <Volume2 className="h-3.5 w-3.5 text-teal-400" />
                    <span>Speak</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleOpenSaveMemoryModal}
                    className="flex min-h-[36px] items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-500/15 px-2.5 text-xs text-amber-200 hover:bg-amber-500/25"
                  >
                    <BookmarkPlus className="h-3.5 w-3.5" />
                    <span>Save to Memory</span>
                  </button>

                  {onNavigateToChat && (
                    <button
                      type="button"
                      onClick={() =>
                        onNavigateToChat(
                          `Regarding the visual analysis of ${images[0]?.sourceLabel || documents[0]?.fileName || 'image'}: ${analysisResult.structured?.summary || analysisResult.text}`
                        )
                      }
                      className="flex min-h-[36px] items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-500/15 px-2.5 text-xs text-sky-200 hover:bg-sky-500/25"
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      <span>Discuss in Chat</span>
                    </button>
                  )}
                </div>
              </div>

              {savedMemoryToast && (
                <div className="flex items-center gap-2 rounded-lg border border-teal-400/30 bg-teal-500/15 px-3 py-2 text-xs text-teal-200">
                  <CheckCircle2 className="h-4 w-4 text-teal-300 shrink-0" />
                  <span>{savedMemoryToast}</span>
                </div>
              )}

              {/* Security & Untrusted Prompt-Injection notices */}
              {analysisResult.untrustedInstructionNotice && (
                <div className="flex items-start gap-2.5 rounded-xl border border-amber-400/35 bg-amber-500/10 p-3 text-xs text-amber-200">
                  <ShieldAlert className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
                  <span>{analysisResult.untrustedInstructionNotice}</span>
                </div>
              )}

              {analysisResult.sensitiveDataRedacted && (
                <div className="flex items-start gap-2 rounded-xl border border-sky-400/35 bg-sky-500/10 p-2.5 text-xs text-sky-200">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-sky-400 mt-0.5" />
                  <span>
                    Sensitive credential/token/card patterns were detected and redacted for privacy (
                    {analysisResult.sensitiveWarnings.join(', ')}).
                  </span>
                </div>
              )}

              {/* Summary */}
              <div className="space-y-1">
                <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                  Executive Brief / Summary
                </span>
                <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-100 font-medium">
                  {analysisResult.structured?.summary || analysisResult.text}
                </p>
              </div>

              {/* Extracted OCR Text Container */}
              {analysisResult.structured?.extractedText && (
                <div className="space-y-1.5 rounded-xl border border-teal-400/20 bg-slate-950/60 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-mono uppercase tracking-wider text-teal-300 flex items-center gap-1.5">
                      <FileText className="h-3.5 w-3.5" />
                      Extracted Text / OCR ({analysisResult.structured.ocrLanguageDetected || 'Detected'})
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyText(analysisResult.structured!.extractedText)}
                      className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-white"
                    >
                      {copiedText ? (
                        <>
                          <Check className="h-3 w-3 text-teal-400" />
                          <span className="text-teal-300">Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>Copy OCR</span>
                        </>
                      )}
                    </button>
                  </div>
                  <pre className="whitespace-pre-wrap text-xs font-mono text-slate-200 max-h-56 overflow-y-auto leading-relaxed bg-black/40 p-2.5 rounded-lg border border-white/5">
                    {analysisResult.structured.extractedText}
                  </pre>
                </div>
              )}

              {/* Observations & Facts */}
              {analysisResult.structured?.observations && analysisResult.structured.observations.length > 0 && (
                <div className="space-y-1.5">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400 flex items-center gap-1">
                    <CheckCircle2 className="h-3.5 w-3.5 text-teal-400" />
                    Verified Visible Facts
                  </span>
                  <ul className="space-y-1 text-xs text-slate-200">
                    {analysisResult.structured.observations.map((obs, i) => (
                      <li key={i} className="flex items-start gap-2">
                        <span className="text-teal-400">•</span>
                        <span>{obs}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Uncertain Inferences */}
              {analysisResult.structured?.uncertainInferences &&
                analysisResult.structured.uncertainInferences.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-mono uppercase tracking-wider text-amber-400 flex items-center gap-1">
                      <HelpCircle className="h-3.5 w-3.5 text-amber-400" />
                      Uncertain Inferences / Contextual Estimates
                    </span>
                    <ul className="space-y-1 text-xs text-slate-300">
                      {analysisResult.structured.uncertainInferences.map((inf, i) => (
                        <li key={i} className="flex items-start gap-2">
                          <span className="text-amber-400">•</span>
                          <span>{inf}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

              {/* Comparison Findings */}
              {analysisResult.structured?.comparisonFindings &&
                analysisResult.structured.comparisonFindings.length > 0 && (
                  <div className="space-y-1.5 rounded-xl border border-sky-400/20 bg-sky-950/20 p-3">
                    <span className="text-[11px] font-mono uppercase tracking-wider text-sky-300 flex items-center gap-1">
                      <Layers className="h-3.5 w-3.5 text-sky-400" />
                      Image Comparison Findings
                    </span>
                    <ul className="space-y-1 text-xs text-slate-200">
                      {analysisResult.structured.comparisonFindings.map((finding, i) => (
                        <li key={i} className="flex items-start gap-2">
                          <span className="text-sky-400">•</span>
                          <span>{finding}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

              {/* Tables */}
              {analysisResult.structured?.tables && analysisResult.structured.tables.length > 0 && (
                <div className="space-y-2">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400 flex items-center gap-1">
                    <Table className="h-3.5 w-3.5 text-teal-400" />
                    Structured Tables
                  </span>
                  {analysisResult.structured.tables.map((t, tidx) => (
                    <div key={tidx} className="overflow-x-auto rounded-lg border border-white/10 bg-black/40">
                      {t.title && (
                        <div className="bg-white/5 px-3 py-1 text-xs font-semibold text-slate-200">
                          {t.title}
                        </div>
                      )}
                      <table className="w-full text-left text-xs text-slate-300">
                        <thead className="bg-white/5 text-[11px] text-slate-400">
                          <tr>
                            {t.headers.map((h, hidx) => (
                              <th key={hidx} className="px-3 py-1.5 font-medium border-b border-white/10">
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {t.rows.map((row, ridx) => (
                            <tr key={ridx} className="border-b border-white/5 hover:bg-white/[0.02]">
                              {row.map((cell, cidx) => (
                                <td key={cidx} className="px-3 py-1.5 font-mono text-[11px]">
                                  {cell}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}
                </div>
              )}

              {/* Screenshot Errors / UI Elements */}
              {analysisResult.structured?.errorsDetected && analysisResult.structured.errorsDetected.length > 0 && (
                <div className="space-y-1.5 rounded-xl border border-rose-400/25 bg-rose-950/20 p-3">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-rose-300 flex items-center gap-1">
                    <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />
                    Visible Errors & Warnings
                  </span>
                  <ul className="space-y-1 text-xs text-rose-100">
                    {analysisResult.structured.errorsDetected.map((errItem, i) => (
                      <li key={i}>• {errItem}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Follow-up Q&A Form */}
              <form onSubmit={handleFollowUpSubmit} className="pt-2 border-t border-white/[0.08] flex items-center gap-2">
                <input
                  type="text"
                  value={followUpQuestion}
                  onChange={(e) => setFollowUpQuestion(e.target.value)}
                  placeholder="Ask a follow-up question about this image/document..."
                  className="flex-1 rounded-xl border border-white/12 bg-black/30 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-teal-300/60 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!followUpQuestion.trim() || isAnalyzing}
                  className="rounded-xl bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400 disabled:opacity-50"
                >
                  Ask
                </button>
              </form>
            </div>
          )}
        </div>
      </div>

      {/* Visual Memory Vault Drawer / Search */}
      {showMemoryDrawer && (
        <div className="nexus-panel rounded-2xl p-4 sm:p-5 space-y-3 border-amber-400/30">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <BookmarkPlus className="h-5 w-5 text-amber-400" />
              <h3 className="font-display text-sm font-semibold text-slate-100">
                Visual Memory Vault ({filteredVaultMemories.length} entries)
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setShowMemoryDrawer(false)}
              className="text-slate-400 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="relative">
            <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={vaultSearchQuery}
              onChange={(e) => setVaultSearchQuery(e.target.value)}
              placeholder="Search visual memories by OCR text, objects, document name, or tags..."
              className="w-full rounded-xl border border-white/12 bg-black/30 pl-9 pr-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-400/60 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-72 overflow-y-auto pt-1">
            {filteredVaultMemories.length > 0 ? (
              filteredVaultMemories.map((entry) => (
                <div
                  key={entry.id}
                  className="rounded-xl border border-white/[0.08] bg-black/40 p-3 space-y-1.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-amber-200 truncate max-w-[200px]">
                      {entry.title}
                    </span>
                    <span className="text-[10px] font-mono text-slate-400">
                      {new Date(entry.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                  <p className="text-xs text-slate-300 line-clamp-3">{entry.content}</p>
                  {entry.visualMetadata && (
                    <div className="flex flex-wrap items-center gap-1 text-[10px] font-mono text-teal-300 pt-1">
                      <span className="rounded bg-teal-500/10 px-1.5 py-0.5">
                        {entry.visualMetadata.sourceKind}
                      </span>
                      <span className="rounded bg-white/5 px-1.5 py-0.5 text-slate-400">
                        FP: {entry.visualMetadata.fingerprint.slice(0, 8)}
                      </span>
                      {entry.visualMetadata.documentName && (
                        <span className="rounded bg-sky-500/10 px-1.5 py-0.5 text-sky-300 truncate max-w-[120px]">
                          {entry.visualMetadata.documentName}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ))
            ) : (
              <p className="col-span-2 text-center text-xs text-slate-400 py-6">
                No visual memories found matching your search.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Explicit Save to Visual Memory Modal */}
      {showSaveMemoryModal && analysisResult && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="nexus-panel w-full max-w-md rounded-2xl p-5 sm:p-6 space-y-4 border-amber-400/40">
            <div className="flex items-center gap-2">
              <BookmarkPlus className="h-5 w-5 text-amber-400" />
              <h3 className="font-display text-base font-semibold text-slate-100">
                Confirm Visual Memory Persistence
              </h3>
            </div>

            <p className="text-xs text-slate-300">
              NEXUS will store a durable visual memory reference in your local Memory Vault. No raw image
              bytes are stored; only the verified summary, sanitized OCR snippet, and content fingerprint
              are kept.
            </p>

            <div className="space-y-2">
              <label className="block text-xs text-slate-400">Memory Title</label>
              <input
                type="text"
                value={memoryTitle}
                onChange={(e) => setMemoryTitle(e.target.value)}
                className="w-full rounded-xl border border-white/12 bg-black/30 p-2.5 text-xs text-slate-100 focus:outline-none focus:border-amber-400"
              />
            </div>

            <div className="space-y-2">
              <label className="block text-xs text-slate-400">Searchable Tags (comma separated)</label>
              <input
                type="text"
                value={memoryTags}
                onChange={(e) => setMemoryTags(e.target.value)}
                className="w-full rounded-xl border border-white/12 bg-black/30 p-2.5 text-xs text-slate-100 focus:outline-none focus:border-amber-400"
              />
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowSaveMemoryModal(false)}
                className="rounded-xl border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmSaveMemory}
                className="rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-300"
              >
                Confirm Save to Memory
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Vision Upload Consent Dialog */}
      {showConsentModal && (images.length > 0 || documents.length > 0) && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="nexus-panel w-full max-w-md rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="h-5 w-5 text-teal-400" />
              <h3 className="font-display text-base font-semibold text-slate-100">
                Approve Multimodal Upload
              </h3>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-black/25 p-3.5 text-xs space-y-1.5 text-slate-300">
              <p>
                NEXUS will send your {images.length} compressed image(s) and {documents.length} document(s) to
                the server-proxied <code className="text-teal-300">/api/ai/multimodal</code> endpoint using{' '}
                <strong>{selectedModel}</strong>.
              </p>
              <p className="text-slate-400">
                Attachments are processed statelessly (`store: false`) and never permanently retained by the AI provider.
              </p>
            </div>

            <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={rememberConsent}
                onChange={(e) => setRememberConsent(e.target.checked)}
                className="h-4 w-4 accent-teal-400"
              />
              <span>Remember my approval for future Multimodal analyses</span>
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
                className="min-h-[44px] rounded-xl bg-teal-400 px-4 text-xs font-semibold text-slate-950 hover:bg-teal-300"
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
