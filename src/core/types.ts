export type Platform = "whatsapp" | "telegram";

export type CallAction = "reject" | "reject_and_block";

export type ViolationType =
  | "crash"
  | "spam"
  | "call"
  | "link"
  | "forward"
  | "blocked_word"
  | "blacklist";

export type EnforcementAction = "none" | "warn" | "delete" | "mute" | "kick" | "block";

export interface ProtectionSettings {
  antiCrash: boolean;
  antiSpam: boolean;
  antiCall: boolean;
  antiLink: boolean;
  antiForward: boolean;
  callAction: CallAction;
  maxWarnings: number;
  spamWindowMs: number;
  spamMaxMessages: number;
  crashMaxChars: number;
  crashMaxZeroWidth: number;
  crashMaxCombining: number;
  linkWhitelist: string[];
  blockedWords: string[];
}

export interface NormalizedMessage {
  platform: Platform;
  chatId: string;
  userId: string;
  userName?: string;
  isGroup: boolean;
  isAdminSender?: boolean;
  isForwarded?: boolean;
  text: string;
  rawLength?: number;
  vcardCount?: number;
  mentionCount?: number;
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
  blockedCalls: number;
  blockedLinks: number;
  blockedForwards: number;
  blockedWords: number;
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
