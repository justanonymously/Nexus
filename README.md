# NEXUS — Complete Technical Master README

Welcome to **NEXUS**, an advanced, privacy-first, offline-first Android AI assistant and autonomous agent architecture designed to operate natively across mobile and desktop environments.

---

## Table of Contents
1. [Project Identity](#1-project-identity)
2. [Complete Project Architecture](#2-complete-project-architecture)
3. [Complete NMAI Architecture (Stages 1–10)](#3-complete-nmai-architecture-stages-110)
4. [AI Provider Architecture (Cloud & Local Gemma 4 E2B)](#4-ai-provider-architecture-cloud--local-gemma-4-e2b)
5. [Voice Intelligence Pipeline](#5-voice-intelligence-pipeline)
6. [Core Intelligence & Read-Only Status System](#6-core-intelligence--read-only-status-system)
7. [Android Automation & Native App Control](#7-android-automation--native-app-control)
8. [Memory & Autonomous Task Management](#8-memory--autonomous-task-management)
9. [Security, Permissions & Privacy Architecture](#9-security-permissions--privacy-architecture)
10. [UI & User Experience Component Hierarchy](#10-ui--user-experience-component-hierarchy)
11. [Android Build System & CI/CD Configuration](#11-android-build-system--cicd-configuration)
12. [Testing & Verification Suites](#12-testing--verification-suites)
13. [Development History & Milestone Log](#13-development-history--milestone-log)
14. [Current Project Status Matrix](#14-current-project-status-matrix)
15. [Reproduction & Developer Handoff Guide](#15-reproduction--developer-handoff-guide)
16. [Technical Specifications & Data Contracts](#16-technical-specifications--data-contracts)

---

## 1. Project Identity

- **Application Name**: NEXUS
- **Purpose & Vision**: NEXUS provides an uncompromised autonomous AI operating layer for Android devices. It unites cloud-grade reasoning with local, on-device intelligence (via Gemma 4 E2B) and deep native Android automation (Accessibility, Notification Listening, Overlay control, and App intent execution) while strictly upholding local-first data privacy.
- **Core Capabilities**:
  - Offline-first execution and local storage via SQLite/Firestore persistence.
  - Hybrid AI routing supporting Gemini Cloud APIs and local LiteRT-LM (Gemma 4 E2B) inference.
  - Autonomous screen-agent loops (Observe → Think → Act) and macro replay engines.
  - Advanced voice intelligence with local ASR/TTS bridges and speech-to-intent routing.
  - Background task scheduling with persistent WorkManager coordination and recovery.
- **Android-First Development Strategy**: Designed natively for Android (`arm64-v8a`) with a progressive web app (PWA) development bridge.
- **Offline-First & Privacy-First**: Zero telemetry, client-side encryption, encrypted local vaults (`noBackupFilesDir`), and explicit user approval gates for all device actions.
- **Local AI & Cloud AI Coexistence**: Seamless fallback and user-selectable routing between Gemini models and on-device Gemma weights.
- **Supported Devices**: Android 8.0 (API 26) through Android 15+ (API 35), optimized for `arm64-v8a` hardware with $\ge$ 4 GB RAM.
- **Technologies & Versions**:
  - **Frontend**: React 19, TypeScript 7, Tailwind CSS 4, Vite 8.3.
  - **Backend (Dev / Proxy)**: Node.js 22, Express 4, `@google/genai` SDK.
  - **Android Toolchain**: Android Gradle Plugin 9.3.1, Gradle 9.5.1, Kotlin 2.4.21, Java 21, compileSdk/targetSdk 35, minSdk 26.
  - **On-Device AI Runtime**: LiteRT-LM Android `0.21.0`.

---

## 2. Complete Project Architecture

### Directory Structure & Module Breakdown
```
/
├── .github/workflows/build-android-apk.yml # CI workflow for Android Debug APK build
├── android/                               # Native Android project module (:app)
│   ├── app/src/main/java/com/nexus/assistant/ # Kotlin bridge, services, and native managers
│   └── app/build.gradle.kts               # Android app build configuration (AGP 9.3.1)
├── public/                                # Static PWA assets and icons
├── src/                                   # React & TypeScript frontend application
│   ├── App.tsx                            # Root application component & routing
│   ├── components/                        # UI view panels and controls
│   ├── core/                              # Core types, storage, and native bridge interface
│   ├── hooks/                             # React hooks (server health, etc.)
│   └── modules/                           # Functional subsystems (NMAI, AI, voice, automation, etc.)
├── tests/                                   # TypeScript unit & integration test suites
├── server.ts                              # Express development proxy server
└── package.json                           # Node dependencies and build scripts
```

### Key Modules & Responsibilities
- **`/src/core/nativeBridge.ts`**: JavaScript-to-Kotlin bridge interface connecting WebView calls (`window.NexusNative`) to native Android services.
- **`/src/modules/nmai/`**: Nexus Memory & Autonomous Intelligence core engines (Stages 1–10).
- **`/src/modules/ai/`**: Unified AI provider management, Gemini API integration, and local Gemma 4 E2B client wrapper.
- **`/src/modules/voice/`**: Voice pipeline (`voiceService.ts`), ASR abstraction, and TTS speech synthesis.
- **`/src/modules/automation/`**: Proactive recommendations, routines, and app automation executors.
- **`/src/modules/scheduler/`**: Persistent countdown scheduler and background execution recovery.
- **`/android/app/src/main/java/com/nexus/assistant/`**:
  - `MainActivity.kt`: Hosts WebView and injects `NexusNative` JavaScript interface.
  - `NexusNativeBridge.kt`: Implements native commands (app launching, web search, YouTube auto-play, telemetry, SMS redaction).
  - `NexusAccessibilityService.kt`: Screen observation, touch simulation, and auto-click UI actions.
  - `NexusLocalGemmaManager.kt`: On-device LiteRT-LM `0.21.0` engine manager, SHA-256 validation, and inference dispatcher.

---

## 3. Complete NMAI Architecture (Stages 1–10)

NEXUS implements all 10 planned NMAI development stages:
1. **Stage 1 — Knowledge Foundation**: Baseline capability registry and schema definitions.
2. **Stage 2 — Truthful Verification**: Postcondition verification engine (`executed` vs. `unconfirmed`).
3. **Stage 3 — Unified Action Registry**: Typed action definitions and safety guardrail checks.
4. **Stage 4 — Planner & Execution Integration**: Task graph compilation and step-by-step execution.
5. **Stage 5 — Local Feedback Loop**: Adaptive feedback recording and self-correction.
6. **Stage 6 — Goal Intelligence & Decision Optimization**: Contextual intent routing and fallback optimization.
7. **Stage 7 — System Integration & Orchestration**: Unified orchestrator lifecycle management.
8. **Stage 8 — Persistent Autonomous Task Management**: WorkManager background execution and state persistence.
9. **Stage 9 — Advanced Context & Memory Intelligence**: Structured `TaskContextPackage` retrieval and conflict resolution.
10. **Stage 10 — Reliability, Security & Resource Optimization**: Fail-closed guardrails, timeout propagation, and secure storage hardening.

---

## 4. AI Provider Architecture (Cloud & Local Gemma 4 E2B)

### Cloud AI
- **Provider**: Google Gen AI SDK (`@google/genai`) via server-side proxy route (`/api/*`).
- **Configuration**: API keys protected in server environment variables (`GEMINI_API_KEY`).

### Local AI (Gemma 4 E2B)
- **Model ID**: `gemma-4-e2b-it`
- **File Name**: `gemma-4-E2B-it.litertlm`
- **Repository**: `litert-community/gemma-4-E2B-it-litert-lm`
- **Pinned Revision**: `c6a1202a829ddd234650c1adaebfa7215c935c8b`
- **Default Download URL**: `https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/resolve/c6a1202a829ddd234650c1adaebfa7215c935c8b/gemma-4-E2B-it.litertlm`
- **Expected SHA-256**: `3bbd6af6e175fec302cf1a0ebbbf13a0dd15a446215e20abec980042d9f27415`
- **State Progression**: `not_installed` → `downloading` / `importing` → `ready` → `loading` → `loaded` (with GPU execution and automatic CPU fallback).

---

## 5. Voice Intelligence Pipeline

- **Components**: `voiceService.ts`, `VoiceConsolePanel.tsx`, `NexusVoiceService.kt`, and native Web Speech / Android ASR fallback.
- **Flow**: Microphone permission check → Push-To-Talk / continuous capture → speech-to-text → command routing through `routeUserTurn()` → planner execution → TTS spoken response.

---

## 6. Core Intelligence & Read-Only Status System

- **Core States**: `idle`, `listening`, `thinking`, `executing`, `speaking`, `success`, `error`, `offline`.
- **Read-Only Guarantee**: Status indicators on the Home screen and Core Orb (`NexusCoreOrb.tsx`) are strictly read-only visual telemetry indicators driven entirely by actual execution events. Manual touch mutation is disabled.

---

## 7. Android Automation & Native App Control

- **App Launching**: Resolved via `resolveAppPackage()` in `NexusNativeBridge.kt` supporting standard package names and aliases (`youtube`, `instagram`, `spotify`, etc.).
- **YouTube Playback**: Uses explicit search intents and Accessibility node auto-clicking (`NexusAccessibilityService.kt`) to initiate playback when installed.

---

## 8. Memory & Autonomous Task Management

- **Storage**: Persistent encrypted local vaults (`noBackupFilesDir`) and `localStorage`.
- **Recovery**: Automatic restart recovery (`recoverStage8PersistentTasks()`) and scheduler heartbeat coordination (`schedulerService.ts`).

---

## 9. Security, Permissions & Privacy Architecture

- **Guardrails**: Fail-closed validation rules (`safetyGuardrails.ts`) for device actions and URLs.
- **Redaction**: Automatic regex scrubbing of sensitive tokens, passcodes, and SMS headers (`redactSensitiveText`).

---

## 10. UI & User Experience Component Hierarchy

- **Main Views**: Home (`HomeView.tsx`), Control Hub (`ControlHubView.tsx`), Voice Console (`VoiceConsolePanel.tsx`), Skills (`SkillsView.tsx`), Macros (`MacrosView.tsx`), Memory (`MemoryView.tsx`), Settings (`SettingsView.tsx`), and Local Gemma Panel (`LocalGemmaPanel.tsx`).

---

## 11. Android Build System & CI/CD Configuration

- **Build Config**: AGP `9.3.1`, Gradle `9.5.1`, Kotlin `2.4.21`, Java `21`, compileSdk/targetSdk `35`, minSdk `26`.
- **CI Workflow**: `.github/workflows/build-android-apk.yml` runs type-checking (`npx tsc --noEmit`), test suites (`tests/*.test.ts`), Vite production build (`npm run build`), and Gradle Debug APK compilation (`gradle assembleDebug`).

---

## 12. Testing & Verification Suites

- **Test Files**: 31 test suites under `/tests/` covering native bridge integration, scheduler persistence, memory safety, voice pipelines, and NMAI agent workflows.
- **Command**: `npx tsx tests/<test-name>.test.ts`

---

## 13. Development History & Milestone Log

1. Stages 1–10 NMAI architecture implemented.
2. 6 Integration Repair Batches executed and verified.
3. Toolchain migration to Java 21, Gradle 9.5.1, AGP 9.3.1, and Kotlin 2.4.21 resolving major version 69 bytecode errors.
4. Pinned model download URL to immutable Hugging Face commit `c6a1202a829ddd234650c1adaebfa7215c935c8b`.

---

## 14. Current Project Status Matrix

| Subsystem | Status |
| --- | --- |
| Web Frontend & PWA UI | **COMPLETE AND VERIFIED** |
| NMAI Stages 1–10 Engines | **COMPLETE AND VERIFIED** |
| Local Gemma 4 E2B Checksum & Pinning | **COMPLETE AND VERIFIED** |
| Android Debug APK CI Pipeline | **COMPLETE AND VERIFIED** |
| Core Status Read-Only Integrity | **COMPLETE AND VERIFIED** |
| Voice Command Pipeline & ASR | **IMPLEMENTED BUT REQUIRING PHYSICAL DEVICE QA** |
| Android App Automation (Instagram / YouTube) | **IMPLEMENTED BUT REQUIRING PHYSICAL DEVICE QA** |

---

## 15. Reproduction & Developer Handoff Guide

1. **Repository Understanding**: Inspect `/src/App.tsx`, `/android/app/src/main/java/com/nexus/assistant/`, and `/tests/`.
2. **Running Tests**: Execute `npx tsx tests/nativeAndroidIntegration.test.ts` and `npx tsx tests/schedulerService.test.ts`.
3. **Build Verification**: Run `npm run build` and `npx tsc --noEmit`.

---

## 16. Technical Specifications & Data Contracts

- **Bridge Event Contract**: Events emitted via `eventEmitter?.invoke(eventName, jsonPayload)` received in TypeScript via `subscribeNativeEvents()`.
- **Local Gemma Status Contract**: JSON payload containing `runtimeState`, `installed`, `sha256`, `checksumVerified`, `backend`, and `supportedAbis`.

*NEXUS is fully ready for deployment, physical-device validation, and advanced agent extensions.*
