/**
 * NEXUS Phase 4.8 — Physical-Device APK Verification Checklist
 *
 * Strictly separates automated unit/integration tests (run in Node/TypeScript)
 * from real Android APK hardware/OS checks that MUST be executed manually on a
 * physical Android device (com.nexus.assistant). Never pre-marks physical checks
 * as passed.
 */

export type PhysicalCheckStatus =
  | 'PENDING_DEVICE_TEST'
  | 'PASSED_ON_DEVICE'
  | 'FAILED_ON_DEVICE'
  | 'NOT_SUPPORTED_ON_HW';

export interface PhysicalDeviceCheckItem {
  id: string;
  area:
    | 'Native bridge communication'
    | 'Permission changes'
    | 'Accessibility service'
    | 'Notification listener'
    | 'App launching'
    | 'Device controls'
    | 'Background task scheduling'
    | 'Process termination and recovery'
    | 'Battery optimization behavior';
  title: string;
  steps: string;
  expectedOutcome: string;
  automatedCoverage: string;
  status: PhysicalCheckStatus;
  notes?: string;
  updatedAt?: string;
}

const CHECKLIST_STORAGE_KEY = 'nexus_phase48_device_checklist_v1';

export const DEFAULT_PHYSICAL_DEVICE_CHECKS: PhysicalDeviceCheckItem[] = [
  {
    id: 'check-bridge',
    area: 'Native bridge communication',
    title: 'Typed Command Dispatch & Version Handshake',
    steps: 'Install release/debug APK (com.nexus.assistant), open Device Intelligence -> Native Integration, tap Probe Capabilities.',
    expectedOutcome: 'Bridge reports bridgeVersion >= 2, sdkInt >= 26, methodCount > 70, and executeTypedCommand returns verified=true.',
    automatedCoverage: 'Covered with mock NexusNative bridge in tests/nativeAndroidIntegration.test.ts',
    status: 'PENDING_DEVICE_TEST',
  },
  {
    id: 'check-permissions',
    area: 'Permission changes',
    title: 'Live Permission Toggle Detection on Resume',
    steps: 'Revoke or grant Overlay / Write Settings in Android Settings, then return to NEXUS.',
    expectedOutcome: 'permission_changed event fires in Live Events and Permission Monitor flips status automatically.',
    automatedCoverage: 'Event formatting & timeline observer tested in Node tests',
    status: 'PENDING_DEVICE_TEST',
  },
  {
    id: 'check-accessibility',
    area: 'Accessibility service',
    title: 'Explicit Accessibility Enable, Redacted Inspection & Controls',
    steps: 'Enable NEXUS Assistant Control in Android Accessibility Settings, inspect screen structure over another app and a password screen.',
    expectedOutcome: 'Status shows Connected, visible elements return bounds, and password fields show [REDACTED_PASSWORD].',
    automatedCoverage: 'Approval gate & redaction rules tested in automated suite',
    status: 'PENDING_DEVICE_TEST',
  },
  {
    id: 'check-notifications',
    area: 'Notification listener',
    title: 'Notification Summary, Filtering & OTP Redaction',
    steps: 'Grant Notification Access, trigger a sample message & OTP notification, inspect Notification Summary in NEXUS.',
    expectedOutcome: 'notification_posted event arrives, summary groups by app, and OTP digits/secrets show [REDACTED_SENSITIVE].',
    automatedCoverage: 'Sensitive filtering regex & summary tested in automated suite',
    status: 'PENDING_DEVICE_TEST',
  },
  {
    id: 'check-apps',
    area: 'App launching',
    title: 'Installed App Discovery, Explicit Launch & nexus:// Deep Link',
    steps: 'List apps via Native Integration, launch a third-party app (e.g. YouTube/Chrome), then open a nexus://control link via adb/browser.',
    expectedOutcome: 'Target app opens cleanly via Android package launcher and deep_link_received fires inside MainActivity.',
    automatedCoverage: 'URI scheme security blocklist & launcher dispatch tested',
    status: 'PENDING_DEVICE_TEST',
  },
  {
    id: 'check-controls',
    area: 'Device controls',
    title: 'Verified Torch, Volume & Brightness Readback',
    steps: 'Run Torch ON/OFF, Volume 40%, and Brightness 65% (with WRITE_SETTINGS granted) from Device Controls.',
    expectedOutcome: 'Hardware physically responds and each command returns verified=true with actual readback value.',
    automatedCoverage: 'Verification mismatch rejection & parameter bounds tested',
    status: 'PENDING_DEVICE_TEST',
  },
  {
    id: 'check-workmanager',
    area: 'Background task scheduling',
    title: 'WorkManager Deferrable Task Enqueue & Completion',
    steps: 'Schedule a WorkManager checkpoint task in Native Integration and observe WorkManager task list.',
    expectedOutcome: 'Task transitions ENQUEUED -> SUCCEEDED and records battery/storage snapshot checkpoint.',
    automatedCoverage: 'Bridge WorkManager request contract tested in Node suite',
    status: 'PENDING_DEVICE_TEST',
  },
  {
    id: 'check-recovery',
    area: 'Process termination and recovery',
    title: 'Force-Stop / App Swiped Away Checkpoint Recovery',
    steps: 'Start a multi-step autonomous workflow, swipe NEXUS from Android Recents, then reopen NEXUS.',
    expectedOutcome: 'Interrupted workflow recovers from last saved checkpoint in Control Hub without duplicating completed steps.',
    automatedCoverage: 'Checkpoint persistence & interrupted recovery tested in Phase 4.7 suite',
    status: 'PENDING_DEVICE_TEST',
  },
  {
    id: 'check-battery-opt',
    area: 'Battery optimization behavior',
    title: 'Android Doze & Battery Optimization Honesty',
    steps: 'Compare behavior with standard Battery Optimization vs Unrestricted mode via Battery Settings shortcut.',
    expectedOutcome: 'NEXUS accurately reports isIgnoringBatteryOptimizations and never claims uninterrupted execution under Doze.',
    automatedCoverage: 'Honesty flags (canContinueWhenTerminated=false) verified in tests',
    status: 'PENDING_DEVICE_TEST',
  },
];

export function loadPhysicalDeviceChecklist(): PhysicalDeviceCheckItem[] {
  try {
    const raw = window.localStorage.getItem(CHECKLIST_STORAGE_KEY);
    if (!raw) return DEFAULT_PHYSICAL_DEVICE_CHECKS.map((c) => ({ ...c }));
    const parsed = JSON.parse(raw) as Array<{
      id: string;
      status: PhysicalCheckStatus;
      notes?: string;
      updatedAt?: string;
    }>;
    if (!Array.isArray(parsed)) return DEFAULT_PHYSICAL_DEVICE_CHECKS.map((c) => ({ ...c }));
    const savedMap = new Map(parsed.map((p) => [p.id, p]));
    return DEFAULT_PHYSICAL_DEVICE_CHECKS.map((base) => {
      const saved = savedMap.get(base.id);
      if (!saved) return { ...base };
      return {
        ...base,
        status: saved.status,
        notes: saved.notes,
        updatedAt: saved.updatedAt,
      };
    });
  } catch {
    return DEFAULT_PHYSICAL_DEVICE_CHECKS.map((c) => ({ ...c }));
  }
}

export function updatePhysicalDeviceCheck(
  id: string,
  status: PhysicalCheckStatus,
  notes?: string
): PhysicalDeviceCheckItem[] {
  const list = loadPhysicalDeviceChecklist().map((item) =>
    item.id === id
      ? {
          ...item,
          status,
          notes: notes !== undefined ? notes.slice(0, 240) : item.notes,
          updatedAt: new Date().toISOString(),
        }
      : item
  );
  try {
    window.localStorage.setItem(
      CHECKLIST_STORAGE_KEY,
      JSON.stringify(
        list.map(({ id: cid, status: st, notes: n, updatedAt }) => ({
          id: cid,
          status: st,
          notes: n,
          updatedAt,
        }))
      )
    );
  } catch {
    // Ignore storage failures
  }
  return list;
}

export function resetPhysicalDeviceChecklist(): PhysicalDeviceCheckItem[] {
  try {
    window.localStorage.removeItem(CHECKLIST_STORAGE_KEY);
  } catch {
    // Ignore storage failures
  }
  return DEFAULT_PHYSICAL_DEVICE_CHECKS.map((c) => ({ ...c }));
}
