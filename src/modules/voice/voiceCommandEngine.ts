/**
 * NEXUS Phase 4.9 — Voice Command Intent Classifier & Multilingual Turn Normalizer
 *
 * Classifies spoken transcripts into:
 *   - 'voice-control': playback stop/pause/resume, language switch
 *   - 'short-reply': yes/no/continue/cancel (English + Hindi + Hinglish)
 *   - 'correction': mid-conversation adjustments ("wait I meant...", "nahi mera matlab...")
 *   - 'command': actionable device/app/planner instruction (normalizes Hinglish/Hindi phrasing to canonical commands)
 *   - 'question': informational query
 *   - 'conversation': ordinary conversational turn
 *
 * Security rule: Microphone speech NEVER elevates trust or bypasses sensitive approval gates.
 */

import { classifyShortReply } from '../conversation/contextResolver';
import type { ShortReplyIntent } from '../conversation/conversationTypes';
import type { VoiceLanguageMode } from '../../core/types';
import {
  detectSpokenLanguage,
  type DetectedSpokenLanguage,
} from './voiceLanguage';

export type VoiceTurnKind =
  | 'voice-control'
  | 'short-reply'
  | 'correction'
  | 'command'
  | 'question'
  | 'conversation';

export type VoiceControlAction =
  | 'stop-speaking'
  | 'pause-speaking'
  | 'resume-speaking'
  | 'stop-listening'
  | 'switch-language';

export interface AnalyzedVoiceTurn {
  rawTranscript: string;
  normalizedCommandText: string;
  kind: VoiceTurnKind;
  detectedLanguage: DetectedSpokenLanguage;
  preferredReplyLocale: 'en-US' | 'en-IN' | 'hi-IN';
  shortReplyIntent: ShortReplyIntent;
  voiceControlAction?: VoiceControlAction;
  targetLanguageMode?: VoiceLanguageMode;
  correctionTarget?: string;
  shouldInterruptPlayback: boolean;
  /** Commands still route through normal TaskPlanner / SafetyGuardrails approval checks */
  requiresPlannerApprovalCheck: boolean;
}

const STOP_SPEAKING_RE =
  /^(?:stop\s+(?:talking|speaking|tts|audio)|be\s+quiet|shut\s+up|chup\s+(?:ho\s*jao|karo|raho)|bolna\s+band\s+karo|awaaz\s+band\s+karo|चुप\s+हो\s+जाओ)[.!]*$/i;
const PAUSE_SPEAKING_RE =
  /^(?:pause\s+(?:speaking|audio|voice|tts)|pause\s+it|ruk\s+jao\s+thoda|थोड़ा\s+रुको)[.!]*$/i;
const RESUME_SPEAKING_RE =
  /^(?:resume\s+(?:speaking|audio|voice|tts)|keep\s+reading|read\s+again|aage\s+sunao|फिर\s+से\s+बोलो)[.!]*$/i;
const STOP_LISTENING_RE =
  /^(?:stop\s+listening|mic\s+off|turn\s+off\s+(?:the\s+)?mic|mike\s+band\s+karo|सुनना\s+बंद\s+करो)[.!]*$/i;

const SWITCH_LANG_RE =
  /^(?:(?:switch|change)\s+(?:voice\s+)?language\s+to\s+(hindi|hinglish|english|auto)|(?:speak|talk)\s+in\s+(hindi|hinglish|english)|(hindi|hinglish|english)\s+(?:mein|me)\s+baat\s+karo)[.!]*$/i;

const CORRECTION_RE =
  /^(?:(?:no|nahi|nahin|wait|sorry|actually|ruko)[,\s]+(?:i\s+meant|mera\s+matlab|make\s+that|instead|matlab)\s+|correction:\s*)(.+)$/i;

const QUESTION_START_RE =
  /^(?:what|who|where|when|why|how|which|whose|whom|is|are|was|were|can|could|would|should|do|does|did|tell\s+me|explain|summarize|define|kya|kaise|kyun|kab|kahan|kaun|kitna|batao|samjhao|क्या|कैसे|क्यों|कब)\b/i;

const ACTION_VERBS_RE =
  /^(?:turn|switch|set|open|launch|start|play|search|navigate|directions|route|call|dial|send|message|text|email|remind|schedule|create|plan|run|execute|check|enable|disable|delete|remove|clear|mute|unmute|toggle|increase|decrease|raise|lower|flash|flashlight|torch|volume|wifi|wi-fi|bluetooth|roblox|youtube|spotify|agent:)\b/i;

const SENSITIVE_SPOKEN_RE =
  /\b(?:call|dial|sms|message|whatsapp|send|delete|remove|clear|unlock|pin|password|settings|accessibility|notification)\b/i;

function normalizeMultilingualHardwarePhrasing(raw: string): string {
  const lower = raw.toLowerCase().trim();

  if (/\b(?:flashlight|torch|light|रोशनी|टॉर्च)\b/.test(lower)) {
    if (/\b(?:band|off|disable|hatao|बंद)\b/.test(lower)) return 'turn off flashlight';
    if (/\b(?:chalu|on|enable|jalao|चालू)\b/.test(lower)) return 'turn on flashlight';
    return 'toggle flashlight';
  }

  if (/\b(?:aawaaz|awaaz|sound|volume|आवाज)\b/.test(lower)) {
    if (/\b(?:kam|down|slow|dheeme|reduce|lower|कम)\b/.test(lower)) return 'volume down';
    if (/\b(?:badhao|zyada|tez|up|louder|increase|बढ़ाओ)\b/.test(lower)) return 'volume up';
    if (/\b(?:band|mute|chup|म्यूट)\b/.test(lower)) return 'mute';
  }

  const hindiPlanMatch = raw.match(/^(?:plan\s+banao|yojana\s+banao|प्लान\s+बनाओ)\s+(.+)$/i);
  if (hindiPlanMatch) {
    return `plan ${hindiPlanMatch[1].trim()}`;
  }

  const openHindiMatch = raw.match(/^(.+?)\s+(?:kholo|khol\s+do|chalu\s+karo|खोलो)$/i);
  if (openHindiMatch) {
    return `open ${openHindiMatch[1].trim()}`;
  }

  return raw.trim();
}

export function analyzeVoiceTurn(
  rawTranscript: string,
  opts?: { currentLanguageMode?: VoiceLanguageMode }
): AnalyzedVoiceTurn {
  const cleaned = rawTranscript.trim();
  const langInfo = detectSpokenLanguage(cleaned);
  const mode = opts?.currentLanguageMode ?? 'auto';
  const preferredReplyLocale =
    mode !== 'auto'
      ? mode
      : langInfo.bcp47;

  if (!cleaned) {
    return {
      rawTranscript: '',
      normalizedCommandText: '',
      kind: 'conversation',
      detectedLanguage: langInfo.detected,
      preferredReplyLocale,
      shortReplyIntent: 'none',
      shouldInterruptPlayback: false,
      requiresPlannerApprovalCheck: false,
    };
  }

  if (STOP_SPEAKING_RE.test(cleaned)) {
    return {
      rawTranscript: cleaned,
      normalizedCommandText: cleaned,
      kind: 'voice-control',
      detectedLanguage: langInfo.detected,
      preferredReplyLocale,
      shortReplyIntent: 'none',
      voiceControlAction: 'stop-speaking',
      shouldInterruptPlayback: true,
      requiresPlannerApprovalCheck: false,
    };
  }

  if (PAUSE_SPEAKING_RE.test(cleaned)) {
    return {
      rawTranscript: cleaned,
      normalizedCommandText: cleaned,
      kind: 'voice-control',
      detectedLanguage: langInfo.detected,
      preferredReplyLocale,
      shortReplyIntent: 'none',
      voiceControlAction: 'pause-speaking',
      shouldInterruptPlayback: false,
      requiresPlannerApprovalCheck: false,
    };
  }

  if (RESUME_SPEAKING_RE.test(cleaned)) {
    return {
      rawTranscript: cleaned,
      normalizedCommandText: cleaned,
      kind: 'voice-control',
      detectedLanguage: langInfo.detected,
      preferredReplyLocale,
      shortReplyIntent: 'none',
      voiceControlAction: 'resume-speaking',
      shouldInterruptPlayback: false,
      requiresPlannerApprovalCheck: false,
    };
  }

  if (STOP_LISTENING_RE.test(cleaned)) {
    return {
      rawTranscript: cleaned,
      normalizedCommandText: cleaned,
      kind: 'voice-control',
      detectedLanguage: langInfo.detected,
      preferredReplyLocale,
      shortReplyIntent: 'none',
      voiceControlAction: 'stop-listening',
      shouldInterruptPlayback: true,
      requiresPlannerApprovalCheck: false,
    };
  }

  const langSwitch = SWITCH_LANG_RE.exec(cleaned);
  if (langSwitch) {
    const picked = (langSwitch[1] || langSwitch[2] || langSwitch[3] || 'auto').toLowerCase();
    const targetMode: VoiceLanguageMode =
      picked === 'hindi'
        ? 'hi-IN'
        : picked === 'hinglish'
          ? 'en-IN'
          : picked === 'english'
            ? 'en-US'
            : 'auto';
    return {
      rawTranscript: cleaned,
      normalizedCommandText: cleaned,
      kind: 'voice-control',
      detectedLanguage: langInfo.detected,
      preferredReplyLocale: targetMode === 'auto' ? 'en-IN' : targetMode,
      shortReplyIntent: 'none',
      voiceControlAction: 'switch-language',
      targetLanguageMode: targetMode,
      shouldInterruptPlayback: true,
      requiresPlannerApprovalCheck: false,
    };
  }

  // Check multilingual short replies ("yes", "no", "continue", "cancel", "haan", "nahi", "ruko")
  const shortReplyIntent = classifyShortReply(cleaned);
  if (shortReplyIntent !== 'none') {
    return {
      rawTranscript: cleaned,
      normalizedCommandText: cleaned,
      kind: 'short-reply',
      detectedLanguage: langInfo.detected,
      preferredReplyLocale,
      shortReplyIntent,
      shouldInterruptPlayback: shortReplyIntent === 'cancel',
      requiresPlannerApprovalCheck: false,
    };
  }

  // Mid-dialogue voice correction ("actually, I meant...", "nahi mera matlab...")
  const corrMatch = CORRECTION_RE.exec(cleaned);
  if (corrMatch?.[1]?.trim()) {
    const corrected = normalizeMultilingualHardwarePhrasing(corrMatch[1].trim());
    return {
      rawTranscript: cleaned,
      normalizedCommandText: corrected,
      kind: 'correction',
      detectedLanguage: langInfo.detected,
      preferredReplyLocale,
      shortReplyIntent: 'none',
      correctionTarget: corrected,
      shouldInterruptPlayback: true,
      requiresPlannerApprovalCheck: SENSITIVE_SPOKEN_RE.test(corrected),
    };
  }

  const normalized = normalizeMultilingualHardwarePhrasing(cleaned);
  const normalizedChanged = normalized.toLowerCase() !== cleaned.toLowerCase();
  const isCommand = normalizedChanged || ACTION_VERBS_RE.test(normalized);

  if (isCommand) {
    return {
      rawTranscript: cleaned,
      normalizedCommandText: normalized,
      kind: 'command',
      detectedLanguage: langInfo.detected,
      preferredReplyLocale,
      shortReplyIntent: 'none',
      shouldInterruptPlayback: true,
      requiresPlannerApprovalCheck: SENSITIVE_SPOKEN_RE.test(normalized),
    };
  }

  if (cleaned.endsWith('?') || QUESTION_START_RE.test(cleaned)) {
    return {
      rawTranscript: cleaned,
      normalizedCommandText: cleaned,
      kind: 'question',
      detectedLanguage: langInfo.detected,
      preferredReplyLocale,
      shortReplyIntent: 'none',
      shouldInterruptPlayback: true,
      requiresPlannerApprovalCheck: false,
    };
  }

  return {
    rawTranscript: cleaned,
    normalizedCommandText: cleaned,
    kind: 'conversation',
    detectedLanguage: langInfo.detected,
    preferredReplyLocale,
    shortReplyIntent: 'none',
    shouldInterruptPlayback: true,
    requiresPlannerApprovalCheck: SENSITIVE_SPOKEN_RE.test(cleaned),
  };
}
