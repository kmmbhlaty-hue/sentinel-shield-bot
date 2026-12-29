import {
  detectBlockedWord,
  detectCrash,
  detectFakeNumber,
  detectLink,
  detectMediaFlood,
  detectPhishing,
  detectSpam,
  type SpamUserState,
} from "./detectors.js";
import type { Store } from "./store.js";
import type { EngineDecision, LogEntry, NormalizedMessage, ViolationType } from "./types.js";

export type AlertHandler = (entry: LogEntry) => void | Promise<void>;

export class ProtectionEngine {
  private readonly spamState = new Map<string, SpamUserState>();
  private readonly callAttempts = new Map<string, number>();
  private readonly joinHistory = new Map<string, number[]>();
  private readonly alertHandlers: AlertHandler[] = [];

  constructor(private readonly store: Store) {
    // Periodically clean up stale spam windows to keep memory low on small hosts
    setInterval(() => {
      const cutoff = Date.now() - 60_000;
      for (const [key, state] of this.spamState.entries()) {
        state.timestamps = state.timestamps.filter((t) => t >= cutoff);
        state.mediaTimestamps = state.mediaTimestamps.filter((t) => t >= cutoff);
        if (state.timestamps.length === 0 && state.mediaTimestamps.length === 0) {
          this.spamState.delete(key);
        }
      }
      for (const [groupId, times] of this.joinHistory.entries()) {
        const filtered = times.filter((t) => t >= cutoff);
        if (filtered.length === 0) {
          this.joinHistory.delete(groupId);
        } else {
          this.joinHistory.set(groupId, filtered);
        }
      }
    }, 60_000).unref();
  }

  public onAlert(handler: AlertHandler): void {
    this.alertHandlers.push(handler);
  }

  private emitAlert(entry: LogEntry): void {
    for (const handler of this.alertHandlers) {
      Promise.resolve(handler(entry)).catch(() => {
        // Never crash engine due to alert failure
      });
    }
  }

  private getOrCreateSpamState(userKey: string): SpamUserState {
    let state = this.spamState.get(userKey);
    if (!state) {
      state = { timestamps: [], mediaTimestamps: [], lastText: "", duplicateCount: 0 };
      this.spamState.set(userKey, state);
    }
    return state;
  }

  public evaluate(msg: NormalizedMessage): EngineDecision {
    this.store.incrementChecked();
    const settings = this.store.getSettings();
    const userKey = `${msg.platform}:${msg.chatId}:${msg.userId}`;

    // Admins & whitelisted users bypass protection checks
    if (msg.isAdminSender || this.store.isWhitelisted(msg.userId)) {
      return { allowed: true, action: "none", warnings: 0, maxWarnings: settings.maxWarnings };
    }

    // 1. Shared Blacklist (cross-platform)
    if (this.store.isBlacklisted(msg.userId)) {
      return this.enforce(msg, "blacklist", "User is globally blacklisted", true, false);
    }

    // 2. Anti-Crash (highest priority — auto-blacklists across WA+TG if enabled)
    if (settings.antiCrash) {
      const crash = detectCrash(msg, settings);
      if (crash.violated && crash.type) {
        return this.enforce(
          msg,
          crash.type,
          crash.reason ?? "Crash payload",
          true,
          settings.autoBlacklistOnCrash,
        );
      }
    }

    // 3. Anti-Phishing / IP Grabber (always severe)
    const phishing = detectPhishing(msg.text);
    if (phishing.violated && phishing.type) {
      return this.enforce(
        msg,
        phishing.type,
        phishing.reason ?? "Phishing link detected",
        true,
        settings.autoBlacklistOnCrash,
      );
    }

    // 4. Blocked words
    const word = detectBlockedWord(msg.text, settings);
    if (word.violated && word.type) {
      return this.enforce(msg, word.type, word.reason ?? "Blocked word", false, false);
    }

    // 5. Anti-Link (groups)
    if (settings.antiLink && msg.isGroup) {
      const link = detectLink(msg.text, settings);
      if (link.violated && link.type) {
        return this.enforce(msg, link.type, link.reason ?? "Unauthorized link", false, false);
      }
    }

    // 6. Anti-Forward (groups)
    if (settings.antiForward && msg.isGroup && msg.isForwarded) {
      return this.enforce(msg, "forward", "Forwarded messages are blocked", false, false);
    }

    // 7. Anti-Media / Sticker Flood
    if (settings.antiMediaFlood && msg.isMedia) {
      const state = this.getOrCreateSpamState(userKey);
      const media = detectMediaFlood(msg.timestamp, settings, state);
      if (media.violated && media.type) {
        return this.enforce(msg, media.type, media.reason ?? "Media flood", false, false);
      }
    }

    // 8. Anti-Spam (text flood & duplicates)
    if (settings.antiSpam) {
      const state = this.getOrCreateSpamState(userKey);
      const spam = detectSpam(msg.text, msg.timestamp, settings, state);
      if (spam.violated && spam.type) {
        return this.enforce(msg, spam.type, spam.reason ?? "Spam detected", false, false);
      }
    }

    return { allowed: true, action: "none", warnings: 0, maxWarnings: settings.maxWarnings };
  }

  public checkGroupJoin(
    platform: "whatsapp" | "telegram",
    chatId: string,
    userId: string,
  ): { isRaid: boolean; isFakeNumber: boolean; reason?: string } {
    const settings = this.store.getSettings();
    const now = Date.now();

    if (this.store.isWhitelisted(userId)) {
      return { isRaid: false, isFakeNumber: false };
    }

    if (settings.antiFakeNumber) {
      const fake = detectFakeNumber(userId, settings);
      if (fake.violated) {
        this.store.recordViolation("fake_number");
        const entry = this.store.addLog({
          platform,
          type: "fake_number",
          action: "kick",
          chatId,
          userId,
          reason: fake.reason ?? "Blocked fake/country prefix",
        });
        this.emitAlert(entry);
        return { isRaid: false, isFakeNumber: true, reason: fake.reason };
      }
    }

    if (settings.antiRaid) {
      const windowStart = now - settings.raidWindowMs;
      const times = (this.joinHistory.get(chatId) ?? []).filter((t) => t >= windowStart);
      times.push(now);
      this.joinHistory.set(chatId, times);

      if (times.length >= settings.raidMaxJoins) {
        this.store.recordViolation("raid");
        const entry = this.store.addLog({
          platform,
          type: "raid",
          action: "kick",
          chatId,
          userId,
          reason: `Group raid detected (${times.length} joins in ${Math.round(settings.raidWindowMs / 1000)}s)`,
        });
        this.emitAlert(entry);
        return { isRaid: true, isFakeNumber: false, reason: entry.reason };
      }
    }

    return { isRaid: false, isFakeNumber: false };
  }

  public recordCallEvent(
    platform: "whatsapp" | "telegram",
    userId: string,
    chatId: string,
    userName: string | undefined,
    blocked: boolean,
  ): void {
    this.store.recordViolation("call");
    const attempts = (this.callAttempts.get(userId) ?? 0) + 1;
    this.callAttempts.set(userId, attempts);

    let autoBlacklisted = false;
    if (attempts >= 2 && this.store.getSettings().autoBlacklistOnCrash) {
      autoBlacklisted = this.store.addBlacklist(userId);
    }

    const entry = this.store.addLog({
      platform,
      type: "call",
      action: blocked ? "block" : "delete",
      chatId,
      userId,
      userName,
      reason: autoBlacklisted
        ? `Repeat call spam (${attempts}x) — rejected, blocked & auto-blacklisted`
        : blocked
          ? "Incoming call rejected & caller blocked"
          : "Incoming call rejected",
    });
    this.emitAlert(entry);
  }

  public recordDeletedMessage(
    platform: "whatsapp" | "telegram",
    chatId: string,
    userId: string,
    preview: string,
  ): void {
    const entry = this.store.addLog({
      platform,
      type: "spam",
      action: "none",
      chatId,
      userId,
      reason: `Deleted message recovered: ${preview.slice(0, 140)}`,
    });
    this.emitAlert(entry);
  }

  private enforce(
    msg: NormalizedMessage,
    type: ViolationType,
    reason: string,
    severe: boolean,
    shouldAutoBlacklist: boolean,
  ): EngineDecision {
    const settings = this.store.getSettings();
    const userKey = `${msg.platform}:${msg.chatId}:${msg.userId}`;
    this.store.recordViolation(type);

    let action: EngineDecision["action"] = "delete";
    let warnings = 0;
    let autoBlacklisted = false;

    if (type === "blacklist" || severe) {
      action = msg.isGroup ? "kick" : "block";
      warnings = settings.maxWarnings;
      this.store.clearWarnings(userKey);
      if (shouldAutoBlacklist && type !== "blacklist") {
        autoBlacklisted = this.store.addBlacklist(msg.userId);
      }
    } else {
      warnings = this.store.addWarning(userKey);
      if (warnings >= settings.maxWarnings) {
        action = msg.isGroup ? "kick" : "mute";
        this.store.clearWarnings(userKey);
      } else {
        action = "warn";
      }
    }

    const entry = this.store.addLog({
      platform: msg.platform,
      type,
      action,
      chatId: msg.chatId,
      userId: msg.userId,
      userName: msg.userName,
      reason: autoBlacklisted ? `${reason} [Auto-Blacklisted WA+TG]` : reason,
    });
    this.emitAlert(entry);

    return {
      allowed: false,
      action,
      type,
      reason,
      warnings,
      maxWarnings: settings.maxWarnings,
      autoBlacklisted,
      message: this.formatArabicWarning(type, action, warnings, settings.maxWarnings),
    };
  }

  private formatArabicWarning(
    type: ViolationType,
    action: EngineDecision["action"],
    warnings: number,
    maxWarnings: number,
  ): string {
    const labels: Record<ViolationType, string> = {
      crash: "رسالة ضارة / Crash",
      spam: "سبام / تكرار رسائل",
      media_flood: "إغراق استيكرات / ميديا",
      call: "مكالمة محظورة",
      link: "رابط غير مسموح به",
      phishing: "رابط تصيد / مشبوه",
      forward: "إعادة توجيه رسائل",
      blocked_word: "كلمة محظورة",
      raid: "هجوم Raid على المجموعة",
      fake_number: "رقم وهمي / كود دولة محظور",
      blacklist: "حساب محظور عالمياً",
    };
    const label = labels[type] ?? type;

    if (action === "kick") {
      return `🛡️ تم طرد المستخدم من المجموعة بسبب: ${label}`;
    }
    if (action === "block") {
      return `🛡️ تم حظر المستخدم بسبب: ${label}`;
    }
    if (action === "mute") {
      return `🛡️ تم كتم المستخدم لتجاوز التحذيرات (${label})`;
    }
    return `⚠️ تحذير (${warnings}/${maxWarnings}) — السبب: ${label}`;
  }
}
