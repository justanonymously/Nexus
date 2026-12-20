/**
 * NEXUS Phase 4.9 — Hindi, English & Hinglish Language Detection & Normalization
 *
 * Pure utility module (zero DOM coupling) for:
 *  - Script detection (Devanagari Hindi vs Latin)
 *  - Romanized Hindi / Hinglish keyword detection
 *  - Resolving ASR & TTS BCP-47 locales ('hi-IN', 'en-IN', 'en-US')
 *  - Normalizing Hinglish / Hindi short replies ('haan', 'nahi', 'ruko', 'aage badho')
 */

import type { VoiceLanguageMode } from '../../core/types';
import type { ShortReplyIntent } from '../conversation/conversationTypes';

export type DetectedSpokenLanguage = 'hindi' | 'hinglish' | 'english';

export interface LanguageDetectionResult {
  detected: DetectedSpokenLanguage;
  bcp47: 'hi-IN' | 'en-IN' | 'en-US';
  confidence: number;
  label: string;
}

const DEVANAGARI_RE = /[\u0900-\u097F]/;

const HINGLISH_LEXEMES = new Set([
  'karo',
  'karna',
  'kardo',
  'band',
  'chalu',
  'kholo',
  'banao',
  'batao',
  'samjhao',
  'sunao',
  'dikhao',
  'ruko',
  'aage',
  'badho',
  'haan',
  'hanji',
  'nahi',
  'nahin',
  'mat',
  'theek',
  'thik',
  'hai',
  'hain',
  'kya',
  'kaise',
  'kyun',
  'kab',
  'kahan',
  'mera',
  'meri',
  'mere',
  'tum',
  'aap',
  'mujhe',
  'aawaaz',
  'awaaz',
  'kam',
  'zyada',
  'tez',
  'dheere',
  'chhodo',
  'roko',
  'bhejo',
  'lagao',
  'bajao',
  'yaad',
  'dilao',
  'abhi',
  'kal',
  'aaj',
  'subah',
  'shaam',
  'acha',
  'accha',
  'bhai',
  'yaar',
  'jaldi',
  'hindi',
  'hinglish',
]);

export function detectSpokenLanguage(text: string): LanguageDetectionResult {
  const cleaned = text.trim();
  if (!cleaned) {
    return {
      detected: 'english',
      bcp47: 'en-US',
      confidence: 0.5,
      label: 'English',
    };
  }

  if (DEVANAGARI_RE.test(cleaned)) {
    return {
      detected: 'hindi',
      bcp47: 'hi-IN',
      confidence: 0.96,
      label: 'Hindi (Devanagari)',
    };
  }

  const tokens = cleaned
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  if (tokens.length === 0) {
    return {
      detected: 'english',
      bcp47: 'en-US',
      confidence: 0.5,
      label: 'English',
    };
  }

  let hinglishHits = 0;
  for (const t of tokens) {
    if (HINGLISH_LEXEMES.has(t)) hinglishHits++;
  }

  const ratio = hinglishHits / tokens.length;
  if (hinglishHits >= 2 || (tokens.length <= 3 && hinglishHits >= 1) || ratio >= 0.25) {
    return {
      detected: 'hinglish',
      bcp47: 'en-IN',
      confidence: Math.min(0.95, 0.65 + ratio * 0.3),
      label: 'Hinglish',
    };
  }

  return {
    detected: 'english',
    bcp47: 'en-US',
    confidence: 0.82,
    label: 'English',
  };
}

export function resolveSpeechLocale(
  mode: VoiceLanguageMode,
  fallbackLanguage = 'en-US'
): 'hi-IN' | 'en-IN' | 'en-US' {
  switch (mode) {
    case 'hi-IN':
      return 'hi-IN';
    case 'en-IN':
      return 'en-IN';
    case 'en-US':
      return 'en-US';
    case 'auto':
    default:
      if (fallbackLanguage === 'hi-IN') return 'hi-IN';
      if (fallbackLanguage === 'en-IN') return 'en-IN';
      // en-IN recognizes mixed English + Hinglish gracefully on Google/Android SpeechRecognizer
      return 'en-IN';
  }
}

export function resolveResponseVoiceLocale(
  mode: VoiceLanguageMode,
  replyText: string,
  detectedInput?: DetectedSpokenLanguage
): 'hi-IN' | 'en-IN' | 'en-US' {
  if (mode !== 'auto') return resolveSpeechLocale(mode);
  const replyDet = detectSpokenLanguage(replyText);
  if (replyDet.detected === 'hindi') return 'hi-IN';
  if (replyDet.detected === 'hinglish' || detectedInput === 'hinglish' || detectedInput === 'hindi') {
    return 'en-IN';
  }
  return 'en-US';
}

const MULTILINGUAL_AFFIRM_RE =
  /^(?:haan|han|hanji|haan\s*ji|ji|theek\s*hai|thik\s*hai|bilkul|kar\s*do|kardo|chalo|accha|acha|sahi\s*hai|हाँ|ठीक\s*है|कर\s*दो)[.!]*$/i;
const MULTILINGUAL_DENY_RE =
  /^(?:nahi|nahin|mat\s*karo|rehne\s*do|rehndo|na|naa|नहीं|मत\s*करो|रहने\s*दो)[.!]*$/i;
const MULTILINGUAL_CANCEL_RE =
  /^(?:ruko|band\s*karo|roko|chhodo|cancel\s*karo|ruk\s*jao|रुको|बंद\s*करो|छोड़ो)[.!]*$/i;
const MULTILINGUAL_CONTINUE_RE =
  /^(?:aage\s*badho|chalu\s*rakho|bolte\s*raho|phir\s*se|aage|आगे\s*बढ़ो|चालू\s*रखो)[.!]*$/i;

export function classifyMultilingualShortReply(input: string): ShortReplyIntent {
  const cleaned = input.trim();
  if (!cleaned || cleaned.split(/\s+/).length > 5) return 'none';
  if (MULTILINGUAL_CANCEL_RE.test(cleaned)) return 'cancel';
  if (MULTILINGUAL_CONTINUE_RE.test(cleaned)) return 'continue';
  if (MULTILINGUAL_AFFIRM_RE.test(cleaned)) return 'affirm';
  if (MULTILINGUAL_DENY_RE.test(cleaned)) return 'deny';
  return 'none';
}
