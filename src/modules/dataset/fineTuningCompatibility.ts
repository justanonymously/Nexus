/**
 * NEXUS Phase 5.6 — Honest Gemma 4 E2B & LiteRT-LM Fine-Tuning Compatibility Audit
 *
 * Grounded directly in the existing project configuration:
 *   - `android/app/build.gradle.kts` (`litertlm-android:0.21.0`, `arm64-v8a`)
 *   - `NexusLocalGemmaManager.kt` (inference-only `Engine`/`Conversation`/`MessageCallback`)
 *   - `localGemmaTypes.ts` (`gemma-4-e2b-it`, `gemma-4-E2B-it.litertlm`, ~2.59 GB, 4096 ctx)
 *
 * Clearly distinguishes:
 *   1. Dataset preparation (implemented locally in Phase 5.6)
 *   2. Model fine-tuning (external GPU infrastructure required; NOT supported on-device)
 *   3. Model conversion (external LiteRT-LM / AI Edge Torch converter required)
 *   4. On-device inference (already implemented in Phase 5.2 via LiteRT-LM 0.21.0)
 */

import {
  LOCAL_GEMMA_CONTEXT_WINDOW_TOKENS,
  LOCAL_GEMMA_EXPECTED_SIZE_BYTES,
  LOCAL_GEMMA_MODEL_FILE_NAME,
  LOCAL_GEMMA_MODEL_ID,
  LOCAL_GEMMA_RUNTIME_VERSION,
} from '../ai/providers/localGemmaTypes.ts';

export type PipelineStageId =
  | 'dataset_preparation'
  | 'model_fine_tuning'
  | 'model_conversion'
  | 'on_device_inference';

export interface PipelineStageCapability {
  stage: PipelineStageId;
  title: string;
  supportedOnDevice: boolean;
  implementedInPhase: string;
  requiresExternalInfrastructure: boolean;
  summary: string;
}

export interface FineTuningCompatibilityReport {
  baseModelId: string;
  baseModelFileName: string;
  baseModelSizeBytes: number;
  contextWindowTokens: number;
  androidRuntime: string;
  androidRuntimeVersion: string;
  androidAbi: string;
  onDeviceFineTuningSupported: false;
  litertLmSupportsTraining: false;
  trainingExecutedInPhase56: false;
  baseWeightsModified: false;
  stages: PipelineStageCapability[];
  supportedTrainingFormats: string[];
  supportedOnDeviceFormat: string;
  externalInfrastructureRequirements: {
    hardware: string;
    frameworks: string[];
    conversionToolchain: string;
    costImplications: string;
    privacyImplications: string;
  };
  limitations: string[];
}

export function getGemmaFineTuningCompatibilityReport(): FineTuningCompatibilityReport {
  return {
    baseModelId: LOCAL_GEMMA_MODEL_ID,
    baseModelFileName: LOCAL_GEMMA_MODEL_FILE_NAME,
    baseModelSizeBytes: LOCAL_GEMMA_EXPECTED_SIZE_BYTES,
    contextWindowTokens: LOCAL_GEMMA_CONTEXT_WINDOW_TOKENS,
    androidRuntime: 'com.google.ai.edge.litertlm:litertlm-android',
    androidRuntimeVersion: LOCAL_GEMMA_RUNTIME_VERSION,
    androidAbi: 'arm64-v8a',
    onDeviceFineTuningSupported: false,
    litertLmSupportsTraining: false,
    trainingExecutedInPhase56: false,
    baseWeightsModified: false,
    stages: [
      {
        stage: 'dataset_preparation',
        title: 'Dataset Preparation & Validation',
        supportedOnDevice: true,
        implementedInPhase: 'Phase 5.6 (current)',
        requiresExternalInfrastructure: false,
        summary:
          'Local extraction from approved feedback, secret/PII redaction, deduplication, reproducible grouped train/val/test splitting, held-out evaluation extraction, and JSONL/JSON export.',
      },
      {
        stage: 'model_fine_tuning',
        title: 'Model Fine-Tuning (LoRA / QLoRA / Full)',
        supportedOnDevice: false,
        implementedInPhase: 'Not executed in Phase 5.6',
        requiresExternalInfrastructure: true,
        summary:
          'Requires external GPU infrastructure (PyTorch/JAX/Keras/PEFT or managed cloud training). Operating on quantized `.litertlm` files directly is unsupported; full-precision/base checkpoints are required.',
      },
      {
        stage: 'model_conversion',
        title: 'Model Conversion to LiteRT-LM',
        supportedOnDevice: false,
        implementedInPhase: 'Not executed in Phase 5.6',
        requiresExternalInfrastructure: true,
        summary:
          'Merged fine-tuned weights must be quantized and packaged externally into a `.litertlm` artifact with a verified SHA-256 checksum compatible with litertlm-android:0.21.0.',
      },
      {
        stage: 'on_device_inference',
        title: 'On-Device Inference',
        supportedOnDevice: true,
        implementedInPhase: 'Phase 5.2 (existing)',
        requiresExternalInfrastructure: false,
        summary:
          'Runs frozen `.litertlm` artifacts locally via Engine/Conversation/MessageCallback in NexusLocalGemmaManager.kt with CPU default and optional GPU fallback.',
      },
    ],
    supportedTrainingFormats: [
      'JSONL SFT (`{"prompt","completion"}`)',
      'JSONL Chat (`{"messages":[{"role","content"}]}`)',
      'JSONL DPO/Preference (`{"prompt","chosen","rejected"}`)',
      'JSON Archive (versioned NEXUS archive with provenance & checksum)',
    ],
    supportedOnDeviceFormat: '.litertlm (quantized LiteRT-LM runtime bundle, SHA-256 verified)',
    externalInfrastructureRequirements: {
      hardware:
        'Desktop or cloud GPU environment (e.g., 16–24 GB+ VRAM for QLoRA/LoRA fine-tuning of a ~2B-class multimodal/instruct checkpoint; higher VRAM for full fine-tuning). Mobile 8 GB RAM (OPPO Reno 16C 5G) is insufficient for stable training.',
      frameworks: [
        'Python with PyTorch / Hugging Face Transformers + PEFT (LoRA/QLoRA)',
        'JAX / Flax or Keras 3 (official Gemma ecosystem)',
        'Google Vertex AI / Colab GPU (optional managed external options)',
      ],
      conversionToolchain:
        'External AI Edge Torch / LiteRT-LM converter to merge LoRA adapters, quantize, and emit a `.litertlm` bundle with a new SHA-256 hash.',
      costImplications:
        'External GPU compute, storage, and egress incur usage-based cloud charges or dedicated workstation hardware costs. Phase 5.6 incurs zero compute/cloud cost.',
      privacyImplications:
        'Uploading exported datasets to any external GPU host or managed service exposes those examples to that environment. Datasets remain strictly local-only by default and require explicit user authorization before export/upload.',
    },
    limitations: [
      'litertlm-android:0.21.0 exposes inference APIs only (no gradient/backprop/LoRA training APIs).',
      'The installed gemma-4-E2B-it.litertlm binary cannot be directly fine-tuned on Android.',
      'Phase 5.6 prepares datasets and model-version metadata only; it does not run training, convert models, or replace installed weights.',
      'Automated evaluation execution, promotion, and rollback belong to Phase 5.7.',
    ],
  };
}
