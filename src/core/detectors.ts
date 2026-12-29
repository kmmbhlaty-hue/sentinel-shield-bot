import type { DetectionResult, NormalizedMessage, ProtectionSettings } from "./types.js";

// Zero-width, bidi override, invisible formatting, and private-use chars used in crash/virtext bugs
const ZERO_WIDTH_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u034F\u061C\u180E\uE000-\uF8FF]/g;
// Combining diacritical marks used in Zalgo/lag text
const COMBINING_REGEX = /[\u0300-\u036F\u0483-\u0489\u064B-\u065F\u0670\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF\uFE20-\uFE2F]/g;
// Braille / block drawing crash art sequences
const CRASH_ART_REGEX = /[\u2800-\u28FF\u2580-\u259F\u2500-\u257F]{35,}/u;
// Unpaired UTF-16 surrogates (can freeze or corrupt clients)
const UNPAIRED_SURROGATE_REGEX = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
// Excessive repetition of the same character (100+ identical chars/symbols)
const REPEATED_CHAR_REGEX = /(.)\1{99,}/u;
// Emoji burst detection
const EMOJI_REGEX = /\p{Extended_Pictographic}/gu;

// Suspicious URLs, invite links, and obfuscated links
const URL_REGEX =
  /(?:https?:\/\/|hxxps?:\/\/|www\.)[^\s]+|(?:chat\.whatsapp\.com|wa\.me|t\.me|telegram\.me|discord\.gg|bit\.ly|tinyurl\.com|is\.gd|rb\.gy|cutt\.ly|ow\.ly)\/[^\s]*/gi;
const OBFUSCATED_INVITE_REGEX =
  /(?:chat\s*\.\s*whatsapp\s*\.\s*com|t\s*\.\s*me|wa\s*\.\s*me|discord\s*\.\s*gg)\s*\//i;
// High-risk phishing / IP-grabber / raw IP domains
const PHISHING_PATTERNS = [
  /grabify\.link/i,
  /iplogger\.(?:org|ru|com)/i,
  /blasze\.tk/i,
  /2no\.co/i,
  /bmwforum\.co/i,
  /https?:\/\/(?:\d{1,3}\.){3}\d{1,3}(?:[:/]|$)/i,
  /free[-_]?nitro/i,
  /whatsapp[-_]?gold/i,
  /telegram[-_]?premium[-_]?free/i,
];

export interface SpamUserState {
  timestamps: number[];
  mediaTimestamps: number[];
  lastText: string;
  duplicateCount: number;
}

export function detectCrash(
  msg: Pick<
    NormalizedMessage,
    "text" | "rawLength" | "vcardCount" | "mentionCount" | "hasStructuralAnomaly"
  >,
  settings: ProtectionSettings,
): DetectionResult {
  const text = msg.text ?? "";
  const effectiveLen = Math.max(text.length, msg.rawLength ?? 0);

  if (msg.hasStructuralAnomaly) {
    return {
      violated: true,
      type: "crash",
      reason: "Malformed/anomalous message structure (anti-bug)",
      severe: true,
    };
  }

  if (effectiveLen > settings.crashMaxChars) {
    return {
      violated: true,
      type: "crash",
      reason: `Oversized message (${effectiveLen} chars > ${settings.crashMaxChars})`,
      severe: true,
    };
  }

  if ((msg.vcardCount ?? 0) >= 6) {
    return {
      violated: true,
      type: "crash",
      reason: `vCard bomb detected (${msg.vcardCount} contacts)`,
      severe: true,
    };
  }

  if ((msg.mentionCount ?? 0) >= 35) {
    return {
      violated: true,
      type: "crash",
      reason: `Mass mention bomb (${msg.mentionCount} mentions)`,
      severe: true,
    };
  }

  if (UNPAIRED_SURROGATE_REGEX.test(text)) {
    return {
      violated: true,
      type: "crash",
      reason: "Corrupted Unicode surrogate payload",
      severe: true,
    };
  }

  const zeroWidthMatches = text.match(ZERO_WIDTH_REGEX);
  if (zeroWidthMatches && zeroWidthMatches.length > settings.crashMaxZeroWidth) {
    return {
      violated: true,
      type: "crash",
      reason: `Invisible/Bidi/PUA crash payload (${zeroWidthMatches.length} chars)`,
      severe: true,
    };
  }

  const combiningMatches = text.match(COMBINING_REGEX);
  if (combiningMatches && combiningMatches.length > settings.crashMaxCombining) {
    return {
      violated: true,
      type: "crash",
      reason: `Zalgo/Combining lag text (${combiningMatches.length} marks)`,
      severe: true,
    };
  }

  if (CRASH_ART_REGEX.test(text)) {
    return {
      violated: true,
      type: "crash",
      reason: "Braille/Block lag-art payload detected",
      severe: true,
    };
  }

  const newlineCount = (text.match(/\n/g) ?? []).length;
  if (newlineCount > settings.crashMaxNewlines) {
    return {
      violated: true,
      type: "crash",
      reason: `Newline flood (${newlineCount} line breaks)`,
      severe: true,
    };
  }

  const emojiMatches = text.match(EMOJI_REGEX);
  if (emojiMatches && emojiMatches.length > settings.crashMaxEmojis) {
    return {
      violated: true,
      type: "crash",
      reason: `Emoji bomb (${emojiMatches.length} emojis)`,
      severe: true,
    };
  }

  if (REPEATED_CHAR_REGEX.test(text)) {
    return {
      violated: true,
      type: "crash",
      reason: "Excessive character flood (100+ repeated chars)",
      severe: true,
    };
  }

  return { violated: false };
}

export function detectSpam(
  text: string,
  now: number,
  settings: ProtectionSettings,
  state: SpamUserState,
): DetectionResult {
  const windowStart = now - settings.spamWindowMs;
  state.timestamps = state.timestamps.filter((ts) => ts >= windowStart);
  state.timestamps.push(now);

  if (state.timestamps.length > settings.spamMaxMessages) {
    return {
      violated: true,
      type: "spam",
      reason: `Message flood (${state.timestamps.length} msgs in ${Math.round(settings.spamWindowMs / 1000)}s)`,
      severe: false,
    };
  }

  const normalized = text.trim().toLowerCase();
  if (normalized.length >= 3) {
    if (normalized === state.lastText) {
      state.duplicateCount += 1;
    } else {
      state.lastText = normalized;
      state.duplicateCount = 1;
    }

    if (state.duplicateCount >= 3) {
      return {
        violated: true,
        type: "spam",
        reason: `Repeated message spam (${state.duplicateCount}x identical)`,
        severe: false,
      };
    }
  }

  return { violated: false };
}

export function detectMediaFlood(
  now: number,
  settings: ProtectionSettings,
  state: SpamUserState,
): DetectionResult {
  const windowStart = now - settings.mediaFloodWindowMs;
  state.mediaTimestamps = state.mediaTimestamps.filter((ts) => ts >= windowStart);
  state.mediaTimestamps.push(now);

  if (state.mediaTimestamps.length > settings.mediaFloodMaxCount) {
    return {
      violated: true,
      type: "media_flood",
      reason: `Media/Sticker flood (${state.mediaTimestamps.length} items in ${Math.round(settings.mediaFloodWindowMs / 1000)}s)`,
      severe: false,
    };
  }

  return { violated: false };
}

export function detectPhishing(text: string): DetectionResult {
  if (!text) return { violated: false };
  for (const pattern of PHISHING_PATTERNS) {
    if (pattern.test(text)) {
      return {
        violated: true,
        type: "phishing",
        reason: "High-risk phishing / IP-grabber / scam link detected",
        severe: true,
      };
    }
  }
  return { violated: false };
}

export function detectLink(text: string, settings: ProtectionSettings): DetectionResult {
  if (!text) return { violated: false };

  if (OBFUSCATED_INVITE_REGEX.test(text)) {
    return {
      violated: true,
      type: "link",
      reason: "Obfuscated invite link detected",
      severe: false,
    };
  }

  const matches = text.match(URL_REGEX);
  if (!matches || matches.length === 0) {
    return { violated: false };
  }

  const whitelist = settings.linkWhitelist.map((w) => w.toLowerCase().trim()).filter(Boolean);

  for (const rawUrl of matches) {
    const lower = rawUrl.toLowerCase();
    const isAllowed = whitelist.some((domain) => lower.includes(domain));
    if (!isAllowed) {
      return {
        violated: true,
        type: "link",
        reason: "Unauthorized link detected",
        severe: false,
      };
    }
  }

  return { violated: false };
}

export function detectBlockedWord(text: string, settings: ProtectionSettings): DetectionResult {
  if (!settings.blockedWords.length || !text) {
    return { violated: false };
  }
  const lower = text.toLowerCase();
  const matched = settings.blockedWords.find((w) => w.trim() && lower.includes(w.toLowerCase().trim()));
  if (matched) {
    return {
      violated: true,
      type: "blocked_word",
      reason: "Blocked word detected",
      severe: false,
    };
  }
  return { violated: false };
}

export function detectFakeNumber(phoneDigits: string, settings: ProtectionSettings): DetectionResult {
  const digits = phoneDigits.replace(/\D/g, "");
  if (!digits || settings.fakeCountryPrefixes.length === 0) {
    return { violated: false };
  }
  const matched = settings.fakeCountryPrefixes.find((prefix) => {
    const clean = prefix.replace(/\D/g, "");
    return clean.length > 0 && digits.startsWith(clean);
  });
  if (matched) {
    return {
      violated: true,
      type: "fake_number",
      reason: `Number matches blocked prefix (+${matched})`,
      severe: false,
    };
  }
  return { violated: false };
}
