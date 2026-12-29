export type Platform = "whatsapp" | "telegram";

export type CallAction = "reject" | "reject_and_block";

export type ViolationType =
  | "crash"
  | "spam"
  | "media_flood"
  | "call"
  | "link"
  | "phishing"
  | "forward"
  | "blocked_word"
  | "raid"
  | "fake_number"
  | "blacklist";

export type EnforcementAction = "none" | "warn" | "delete" | "mute" | "kick" | "block";

export type ToggleSettingKey =
  | "antiCrash"
  | "antiSpam"
  | "antiMediaFlood"
  | "antiCall"
  | "antiLink"
  | "antiForward"
  | "antiRaid"
  | "antiFakeNumber"
  | "antiDelete"
  | "autoBlacklistOnCrash";

export interface ProtectionSettings {
  antiCrash: boolean;
  antiSpam: boolean;
  antiMediaFlood: boolean;
  antiCall: boolean;
  antiLink: boolean;
  antiForward: boolean;
  antiRaid: boolean;
  antiFakeNumber: boolean;
  antiDelete: boolean;
  autoBlacklistOnCrash: boolean;
  callAction: CallAction;
  maxWarnings: number;
  spamWindowMs: number;
  spamMaxMessages: number;
  mediaFloodWindowMs: number;
  mediaFloodMaxCount: number;
  raidWindowMs: number;
  raidMaxJoins: number;
  crashMaxChars: number;
  crashMaxZeroWidth: number;
  crashMaxCombining: number;
  crashMaxEmojis: number;
  crashMaxNewlines: number;
  linkWhitelist: string[];
  blockedWords: string[];
  fakeCountryPrefixes: string[];
}

export interface NormalizedMessage {
  platform: Platform;
  chatId: string;
  userId: string;
  userName?: string;
  isGroup: boolean;
  isAdminSender?: boolean;
  isForwarded?: boolean;
  isMedia?: boolean;
  mediaType?: "sticker" | "image" | "video" | "audio" | "document" | "other";
  text: string;
  rawLength?: number;
  vcardCount?: number;
  mentionCount?: number;
  hasStructuralAnomaly?: boolean;
  timestamp: number;
}

export interface DetectionResult {
  violated: boolean;
  type?: ViolationType;
  reason?: string;
  severe?: boolean;
}

export interface EngineDecision {
  allowed: boolean;
  action: EnforcementAction;
  type?: ViolationType;
  reason?: string;
  warnings: number;
  maxWarnings: number;
  autoBlacklisted?: boolean;
  message?: string;
}

export interface LogEntry {
  id: string;
  timestamp: string;
  platform: Platform;
  type: ViolationType;
  action: EnforcementAction;
  chatId: string;
  userId: string;
  userName?: string;
  reason: string;
}

export interface ProtectionStats {
  totalChecked: number;
  blockedCrash: number;
  blockedSpam: number;
  blockedMediaFlood: number;
  blockedCalls: number;
  blockedLinks: number;
  blockedPhishing: number;
  blockedForwards: number;
  blockedWords: number;
  blockedRaids: number;
  blockedFakeNumbers: number;
  blockedBlacklist: number;
  startedAt: string;
}

export interface StoreSchema {
  settings: ProtectionSettings;
  blacklist: string[];
  whitelist: string[];
  warnings: Record<string, number>;
  logs: LogEntry[];
  stats: ProtectionStats;
}
