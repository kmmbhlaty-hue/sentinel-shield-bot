import "dotenv/config";
import { z } from "zod";
import type { CallAction, ProtectionSettings } from "./core/types.js";

const boolFromEnv = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v === "") return fallback;
      return ["1", "true", "yes", "on"].includes(v.toLowerCase());
    });

const intFromEnv = (fallback: number, min = 0) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v === "") return fallback;
      const n = Number.parseInt(v, 10);
      return Number.isFinite(n) && n >= min ? n : fallback;
    });

const envSchema = z.object({
  PORT: intFromEnv(3000, 1),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  DATA_DIR: z.string().default("./data"),
  SESSION_DIR: z.string().default("./sessions"),
  DASHBOARD_TOKEN: z.string().optional().default(""),

  TELEGRAM_ENABLED: boolFromEnv(true),
  TELEGRAM_BOT_TOKEN: z.string().optional().default(""),
  TELEGRAM_ADMIN_IDS: z.string().optional().default(""),

  WHATSAPP_ENABLED: boolFromEnv(true),
  WHATSAPP_PAIRING_PHONE: z.string().optional().default(""),
  WHATSAPP_OWNER_NUMBER: z.string().optional().default(""),

  ANTI_CRASH_ENABLED: boolFromEnv(true),
  ANTI_SPAM_ENABLED: boolFromEnv(true),
  ANTI_MEDIA_FLOOD_ENABLED: boolFromEnv(true),
  ANTI_CALL_ENABLED: boolFromEnv(true),
  ANTI_LINK_ENABLED: boolFromEnv(true),
  ANTI_FORWARD_ENABLED: boolFromEnv(false),
  ANTI_RAID_ENABLED: boolFromEnv(true),
  ANTI_FAKE_NUMBER_ENABLED: boolFromEnv(false),
  ANTI_DELETE_ENABLED: boolFromEnv(true),
  AUTO_BLACKLIST_ON_CRASH: boolFromEnv(true),

  CALL_ACTION: z.enum(["reject", "reject_and_block"]).default("reject_and_block"),
  MAX_WARNINGS: intFromEnv(3, 1),
  SPAM_WINDOW_MS: intFromEnv(7000, 1000),
  SPAM_MAX_MESSAGES: intFromEnv(5, 2),
  MEDIA_FLOOD_WINDOW_MS: intFromEnv(10000, 2000),
  MEDIA_FLOOD_MAX_COUNT: intFromEnv(4, 2),
  RAID_WINDOW_MS: intFromEnv(15000, 3000),
  RAID_MAX_JOINS: intFromEnv(5, 2),
  CRASH_MAX_CHARS: intFromEnv(4000, 500),
  CRASH_MAX_ZERO_WIDTH: intFromEnv(40, 5),
  CRASH_MAX_COMBINING: intFromEnv(80, 10),
  CRASH_MAX_EMOJIS: intFromEnv(60, 15),
  CRASH_MAX_NEWLINES: intFromEnv(60, 15),
});

const parsed = envSchema.parse(process.env);

const parseList = (raw: string): string[] =>
  raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export const config = {
  port: parsed.PORT,
  logLevel: parsed.LOG_LEVEL,
  dataDir: parsed.DATA_DIR,
  sessionDir: parsed.SESSION_DIR,
  dashboardToken: parsed.DASHBOARD_TOKEN,

  telegram: {
    enabled: parsed.TELEGRAM_ENABLED && Boolean(parsed.TELEGRAM_BOT_TOKEN),
    botToken: parsed.TELEGRAM_BOT_TOKEN,
    adminIds: parseList(parsed.TELEGRAM_ADMIN_IDS)
      .map((id) => Number.parseInt(id, 10))
      .filter((id) => Number.isFinite(id)),
  },

  whatsapp: {
    enabled: parsed.WHATSAPP_ENABLED,
    pairingPhone: parsed.WHATSAPP_PAIRING_PHONE.replace(/\D/g, ""),
    ownerNumber: parsed.WHATSAPP_OWNER_NUMBER.replace(/\D/g, ""),
  },

  defaultSettings: {
    antiCrash: parsed.ANTI_CRASH_ENABLED,
    antiSpam: parsed.ANTI_SPAM_ENABLED,
    antiMediaFlood: parsed.ANTI_MEDIA_FLOOD_ENABLED,
    antiCall: parsed.ANTI_CALL_ENABLED,
    antiLink: parsed.ANTI_LINK_ENABLED,
    antiForward: parsed.ANTI_FORWARD_ENABLED,
    antiRaid: parsed.ANTI_RAID_ENABLED,
    antiFakeNumber: parsed.ANTI_FAKE_NUMBER_ENABLED,
    antiDelete: parsed.ANTI_DELETE_ENABLED,
    autoBlacklistOnCrash: parsed.AUTO_BLACKLIST_ON_CRASH,
    callAction: parsed.CALL_ACTION as CallAction,
    maxWarnings: parsed.MAX_WARNINGS,
    spamWindowMs: parsed.SPAM_WINDOW_MS,
    spamMaxMessages: parsed.SPAM_MAX_MESSAGES,
    mediaFloodWindowMs: parsed.MEDIA_FLOOD_WINDOW_MS,
    mediaFloodMaxCount: parsed.MEDIA_FLOOD_MAX_COUNT,
    raidWindowMs: parsed.RAID_WINDOW_MS,
    raidMaxJoins: parsed.RAID_MAX_JOINS,
    crashMaxChars: parsed.CRASH_MAX_CHARS,
    crashMaxZeroWidth: parsed.CRASH_MAX_ZERO_WIDTH,
    crashMaxCombining: parsed.CRASH_MAX_COMBINING,
    crashMaxEmojis: parsed.CRASH_MAX_EMOJIS,
    crashMaxNewlines: parsed.CRASH_MAX_NEWLINES,
    linkWhitelist: ["github.com", "youtube.com", "youtu.be"],
    blockedWords: [],
    fakeCountryPrefixes: [],
  } satisfies ProtectionSettings,
};
