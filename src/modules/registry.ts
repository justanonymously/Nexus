import type { NexusModuleDescriptor } from '../core/types';

export const NEXUS_MODULES: NexusModuleDescriptor[] = [
  {
    id: 'ai-chat',
    title: 'AI CHAT',
    stage: 2,
    stageLabel: 'Stage 2 · Active',
    status: 'active',
    summary:
      'Multi-turn conversational reasoning via server-proxied Google Gemini Interactions API with request cancellation and model switching.',
    pwaCapabilities: [
      'Full streaming SSE chat through /api/ai/* backend proxy',
      'Context-aware multi-turn memory & abort controller cancellation',
      'Error classification for offline, quota, and invalid keys',
    ],
    nativeAndroidRequirements: [
      'Optional Kotlin Ktor/OkHttp client talking to the same backend proxy',
      'Android Keystore only needed if storing user session tokens locally',
    ],
    permissionsNeeded: ['Network access (HTTPS)'],
  },
  {
    id: 'app-control',
    title: 'APP CONTROL',
    stage: 4,
    stageLabel: 'Stage 4 · PWA Deep Links Active',
    status: 'active',
    summary:
      'Searchable Android App Link launcher, custom shortcuts, 4-step action confirmations, Web Share, haptics, and live battery/network telemetry.',
    pwaCapabilities: [
      'Verified Android App Link & deep-link launcher + custom user shortcuts',
      '4-step user confirmation before launching external apps or share sheets',
      'Real Battery API, Network Information API, Web Share, and Vibration API',
    ],
    nativeAndroidRequirements: [
      'Android PackageManager API + QUERY_ALL_PACKAGES for full installed app scanning',
      'Native Intent.ACTION_MAIN & Settings.ACTION_* intents for ColorOS system settings',
    ],
    permissionsNeeded: ['Explicit user confirmation (PWA) · QUERY_ALL_PACKAGES (Native APK)'],
  },
  {
    id: 'vision',
    title: 'VISION',
    stage: 5,
    stageLabel: 'Stage 5 · Camera & Gallery Active',
    status: 'active',
    summary:
      'Explicit-consent gallery selection and live camera capture for scene analysis, visible text reading (OCR), and image Q&A via Gemini.',
    pwaCapabilities: [
      'HTML5 photo picker & live MediaDevices front/back camera capture',
      'Explicit consent gate before uploading any image to /api/ai/vision',
      'Save visual analysis directly to Local Memory or speak aloud',
    ],
    nativeAndroidRequirements: [
      'CameraX + ML Kit on-device OCR for 100% offline text recognition',
    ],
    permissionsNeeded: ['CAMERA (requested only when you tap Open Camera)'],
  },
  {
    id: 'memory',
    title: 'MEMORY',
    stage: 5,
    stageLabel: 'Stage 5 · Local Vault Active',
    status: 'active',
    summary:
      'On-device IndexedDB + localStorage vault for notes, preferences, and vision saves with search, pin, JSON export/import, and consented AI context.',
    pwaCapabilities: [
      'IndexedDB + localStorage persistence strictly on-device by default',
      'Create, search, edit, pin, delete, export, and import JSON backups',
      'Only shared with Gemini prompts when you toggle consent on',
    ],
    nativeAndroidRequirements: [
      'Room SQLite database + Android Keystore hardware encryption in Kotlin APK',
    ],
    permissionsNeeded: ['Local on-device storage (No cloud sync without consent)'],
  },
  {
    id: 'automation',
    title: 'AUTOMATION',
    stage: 6,
    stageLabel: 'Stage 6 · Routine Runner Active',
    status: 'active',
    summary:
      'User-approved multi-step routines (telemetry, Gemini AI briefing, Male Voice readout, haptic cue, App Links) with explicit confirmation and logs.',
    pwaCapabilities: [
      'Interactive routine builder, step preview, and 4-step approval runner',
      'Executes real telemetry, AI summaries, voice briefings, and haptics',
    ],
    nativeAndroidRequirements: [
      'WorkManager periodic tasks & ColorOS 17 battery optimization exemption',
      'Foreground service & system Settings/Wi-Fi/Bluetooth Intents in Kotlin APK',
    ],
    permissionsNeeded: ['Explicit confirmation per run · Background APK permissions'],
  },
  {
    id: 'schedules',
    title: 'SCHEDULES',
    stage: 6,
    stageLabel: 'Stage 6 · Reminders Active',
    status: 'active',
    summary:
      'Persistent reminders with date/time pickers, repeating rules (daily, weekdays, weekly), notification alerts while active, snooze, and history.',
    pwaCapabilities: [
      'Local reminder persistence + live due checker & browser Notification API',
      'In-app alert banner with Complete, Snooze 10m, and spoken readout',
    ],
    nativeAndroidRequirements: [
      'AlarmManager / WorkManager for guaranteed firing even when app is closed',
    ],
    permissionsNeeded: ['POST_NOTIFICATIONS (Browser Notification permission)'],
  },
];
