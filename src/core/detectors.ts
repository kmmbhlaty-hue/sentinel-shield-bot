import type { DetectionResult, NormalizedMessage, ProtectionSettings } from "./types.js";

// Zero-width, bidi override, and invisible formatting characters used in crash/virtext bugs
const ZERO_WIDTH_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u034F\u061C\u180E]/g;
// Combining diacritical marks used in Zalgo/lag text
const COMBINING_REGEX = /[\u0300-\u036F\u0483-\u0489\u064B-\u065F\u0670\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF\uFE20-\uFE2F]/g;
// Excessive repetition of the same character (e.g., 120+ identical chars/symbols)
const REPEATED_CHAR_REGEX = /(.)\1{99,}/u;
// Suspicious URLs and invite links
const URL_REGEX = /(?:https?:\/\/|www\.)[^\s]+|(?:chat\.whatsapp\.com|wa\.me|t\.me|telegram\.me|discord\.gg|bit\.ly|tinyurl\.com)\/[^\s]*/gi;

export interface SpamUserState {
  timestamps: number[];
  lastText: string;
  duplicateCount: number;
}

export function detectCrash(
  msg: Pick<NormalizedMessage, "text" | "rawLength" | "vcardCount" | "mentionCount">,
  settings: ProtectionSettings,
): DetectionResult {
  const text = msg.text ?? "";
  const effectiveLen = Math.max(text.length, msg.rawLength ?? 0);

  if (effectiveLen > settings.crashMaxChars) {
    return {
      violated: true,
      type: "crash",
      reason: `Oversized message (${effectiveLen} chars > ${settings.crashMaxChars})`,
      severe: true,
    };
  }

  if ((msg.vcardCount ?? 0) >= 8) {
    return {
      violated: true,
      type: "crash",
      reason: `vCard bomb detected (${msg.vcardCount} contacts)`,
      severe: true,
    };
  }

  if ((msg.mentionCount ?? 0) >= 40) {
    return {
      violated: true,
      type: "crash",
      reason: `Mass mention bomb (${msg.mentionCount} mentions)`,
      severe: true,
    };
  }

  const zeroWidthMatches = text.match(ZERO_WIDTH_REGEX);
  if (zeroWidthMatches && zeroWidthMatches.length > settings.crashMaxZeroWidth) {
    return {
      violated: true,
      type: "crash",
      reason: `Invisible/Bidi crash payload (${zeroWidthMatches.length} chars)`,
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

export function detectLink(text: string, settings: ProtectionSettings): DetectionResult {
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
        reason: `Unauthorized link detected`,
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
      reason: `Blocked word detected`,
      severe: false,
    };
  }
  return { violated: false };
}
