import { detectBlockedWord, detectCrash, detectLink, detectSpam, type SpamUserState } from "./detectors.js";
import type { Store } from "./store.js";
import type { EngineDecision, LogEntry, NormalizedMessage, ViolationType } from "./types.js";

export type AlertHandler = (entry: LogEntry) => void | Promise<void>;

export class ProtectionEngine {
  private readonly spamState = new Map<string, SpamUserState>();
  private readonly alertHandlers: AlertHandler[] = [];

  constructor(private readonly store: Store) {
    // Periodically clean up stale spam windows to keep memory low on small hosts
    setInterval(() => {
      const cutoff = Date.now() - 60_000;
      for (const [key, state] of this.spamState.entries()) {
        state.timestamps = state.timestamps.filter((t) => t >= cutoff);
        if (state.timestamps.length === 0) {
          this.spamState.delete(key);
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
      return this.enforce(msg, "blacklist", "User is globally blacklisted", true);
    }

    // 2. Anti-Crash (highest priority)
    if (settings.antiCrash) {
      const crash = detectCrash(msg, settings);
      if (crash.violated && crash.type) {
        return this.enforce(msg, crash.type, crash.reason ?? "Crash payload", true);
      }
    }

    // 3. Blocked words
    const word = detectBlockedWord(msg.text, settings);
    if (word.violated && word.type) {
      return this.enforce(msg, word.type, word.reason ?? "Blocked word", false);
    }

    // 4. Anti-Link (groups)
    if (settings.antiLink && msg.isGroup) {
      const link = detectLink(msg.text, settings);
      if (link.violated && link.type) {
        return this.enforce(msg, link.type, link.reason ?? "Unauthorized link", false);
      }
    }

    // 5. Anti-Forward (groups)
    if (settings.antiForward && msg.isGroup && msg.isForwarded) {
      return this.enforce(msg, "forward", "Forwarded messages are blocked", false);
    }

    // 6. Anti-Spam
    if (settings.antiSpam) {
      let state = this.spamState.get(userKey);
      if (!state) {
        state = { timestamps: [], lastText: "", duplicateCount: 0 };
        this.spamState.set(userKey, state);
      }
      const spam = detectSpam(msg.text, msg.timestamp, settings, state);
      if (spam.violated && spam.type) {
        return this.enforce(msg, spam.type, spam.reason ?? "Spam detected", false);
      }
    }

    return { allowed: true, action: "none", warnings: 0, maxWarnings: settings.maxWarnings };
  }

  public recordCallEvent(
    platform: "whatsapp" | "telegram",
    userId: string,
    chatId: string,
    userName: string | undefined,
    blocked: boolean,
  ): void {
    this.store.recordViolation("call");
    const entry = this.store.addLog({
      platform,
      type: "call",
      action: blocked ? "block" : "delete",
      chatId,
      userId,
      userName,
      reason: blocked ? "Incoming call rejected & caller blocked" : "Incoming call rejected",
    });
    this.emitAlert(entry);
  }

  private enforce(
    msg: NormalizedMessage,
    type: ViolationType,
    reason: string,
    severe: boolean,
  ): EngineDecision {
    const settings = this.store.getSettings();
    const userKey = `${msg.platform}:${msg.chatId}:${msg.userId}`;
    this.store.recordViolation(type);

    let action: EngineDecision["action"] = "delete";
    let warnings = 0;

    if (type === "blacklist" || severe) {
      action = msg.isGroup ? "kick" : "block";
      warnings = settings.maxWarnings;
      this.store.clearWarnings(userKey);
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
      reason,
    });
    this.emitAlert(entry);

    return {
      allowed: false,
      action,
      type,
      reason,
      warnings,
      maxWarnings: settings.maxWarnings,
      message: this.formatArabicWarning(type, action, warnings, settings.maxWarnings),
    };
  }

  private formatArabicWarning(
    type: string,
    action: EngineDecision["action"],
    warnings: number,
    maxWarnings: number,
  ): string {
    const labels: Record<string, string> = {
      crash: "رسالة ضارة / Crash",
      spam: "سبام / تكرار رسائل",
      link: "رابط غير مسموح به",
      forward: "إعادة توجيه رسائل",
      blocked_word: "كلمة محظورة",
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
