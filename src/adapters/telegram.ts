import { Bot, InlineKeyboard, InputFile, type Context } from "grammy";
import { config } from "../config.js";
import type { ProtectionEngine } from "../core/engine.js";
import type { Store } from "../core/store.js";
import type { LogEntry } from "../core/types.js";
import { logger } from "../logger.js";
import type { WhatsAppAdapter } from "./whatsapp.js";

type ToggleKey = "antiCrash" | "antiSpam" | "antiCall" | "antiLink" | "antiForward";

export class TelegramAdapter {
  private bot: Bot | null = null;
  private status: "disabled" | "starting" | "running" | "stopped" = config.telegram.enabled
    ? "starting"
    : "disabled";
  private botUsername: string | null = null;

  constructor(
    private readonly store: Store,
    private readonly engine: ProtectionEngine,
    private readonly whatsapp: WhatsAppAdapter,
  ) {}

  public getStatus() {
    return {
      enabled: config.telegram.enabled,
      status: this.status,
      username: this.botUsername,
      adminCount: config.telegram.adminIds.length,
    };
  }

  private isAdmin(userId?: number): boolean {
    if (!userId) return false;
    return config.telegram.adminIds.includes(userId);
  }

  public async notifyAdmins(text: string): Promise<void> {
    if (!this.bot || config.telegram.adminIds.length === 0) return;
    for (const adminId of config.telegram.adminIds) {
      try {
        await this.bot.api.sendMessage(adminId, text);
      } catch (err) {
        logger.debug({ err, adminId }, "Could not send Telegram alert to admin");
      }
    }
  }

  public async sendQrToAdmins(pngBuffer: Buffer): Promise<void> {
    if (!this.bot || config.telegram.adminIds.length === 0) return;
    for (const adminId of config.telegram.adminIds) {
      try {
        await this.bot.api.sendPhoto(adminId, new InputFile(pngBuffer, "whatsapp-qr.png"), {
          caption: "📱 امسح هذا الـ QR لربط بوت الواتساب بحسابك (WhatsApp → Linked Devices)",
        });
      } catch (err) {
        logger.debug({ err, adminId }, "Could not send WA QR to Telegram admin");
      }
    }
  }

  public async sendAlertEntry(entry: LogEntry): Promise<void> {
    const icon = entry.platform === "whatsapp" ? "🟢 WA" : "🔵 TG";
    const text = [
      `🚨 تنبيه حماية [${icon}]`,
      `• النوع: ${entry.type}`,
      `• الإجراء: ${entry.action}`,
      `• المستخدم: ${entry.userName ? `${entry.userName} ` : ""}(${entry.userId})`,
      `• السبب: ${entry.reason}`,
    ].join("\n");
    await this.notifyAdmins(text);
  }

  private buildSettingsKeyboard(): InlineKeyboard {
    const s = this.store.getSettings();
    const mark = (v: boolean) => (v ? "✅" : "❌");
    return new InlineKeyboard()
      .text(`${mark(s.antiCrash)} Anti-Crash`, "toggle:antiCrash")
      .text(`${mark(s.antiSpam)} Anti-Spam`, "toggle:antiSpam")
      .row()
      .text(`${mark(s.antiCall)} Anti-Call (WA)`, "toggle:antiCall")
      .text(`${mark(s.antiLink)} Anti-Link`, "toggle:antiLink")
      .row()
      .text(`${mark(s.antiForward)} Anti-Forward`, "toggle:antiForward")
      .row()
      .text("📊 الحالة", "menu:status")
      .text("📜 السجل", "menu:logs");
  }

  private buildStatusText(): string {
    const stats = this.store.getStats();
    const wa = this.whatsapp.getStatus();
    const s = this.store.getSettings();
    const onOff = (v: boolean) => (v ? "مفعل ✅" : "معطل ❌");

    return [
      "🛡️ Sentinel Shield — الحالة المباشرة",
      "",
      `• تليجرام: ${this.status === "running" ? "متصل ✅" : this.status}`,
      `• واتساب: ${wa.status === "open" ? "متصل ✅" : wa.status}`,
      "",
      "⚙️ الإعدادات:",
      `• Anti-Crash: ${onOff(s.antiCrash)}`,
      `• Anti-Spam: ${onOff(s.antiSpam)}`,
      `• Anti-Call: ${onOff(s.antiCall)}`,
      `• Anti-Link: ${onOff(s.antiLink)}`,
      `• Anti-Forward: ${onOff(s.antiForward)}`,
      "",
      "📊 الإحصائيات:",
      `• الرسائل المفحوصة: ${stats.totalChecked}`,
      `• هجمات Crash: ${stats.blockedCrash}`,
      `• السبام: ${stats.blockedSpam}`,
      `• المكالمات المرفوضة: ${stats.blockedCalls}`,
      `• الروابط المحذوفة: ${stats.blockedLinks}`,
      `• المحظورون (Blacklist): ${this.store.getLists().blacklist.length}`,
    ].join("\n");
  }

  private buildLogsText(): string {
    const logs = this.store.getLogs(10);
    if (logs.length === 0) return "📜 لا توجد مخالفات مسجلة حتى الآن.";
    const lines = logs.map((l, i) => {
      const p = l.platform === "whatsapp" ? "WA" : "TG";
      return `${i + 1}. [${p}] ${l.type} → ${l.action} | ${l.userId}`;
    });
    return ["📜 آخر 10 أحداث حماية:", "", ...lines].join("\n");
  }

  public async start(): Promise<void> {
    if (!config.telegram.enabled) {
      logger.info("Telegram adapter is disabled (no TELEGRAM_BOT_TOKEN provided)");
      this.status = "disabled";
      return;
    }

    const bot = new Bot(config.telegram.botToken);
    this.bot = bot;

    bot.catch((err) => {
      logger.error({ err: err.error }, "Telegram bot error");
    });

    // Admin commands
    bot.command(["start", "help"], async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) {
        await ctx.reply("🛡️ Sentinel Shield يعمل لحماية المجموعات.");
        return;
      }
      await ctx.reply(
        [
          "🛡️ لوحة تحكم Sentinel Shield (مشترك واتساب + تليجرام)",
          "",
          "الأوامر:",
          "/status — الحالة والإحصائيات",
          "/settings — تفعيل / إيقاف أنظمة الحماية",
          "/logs — آخر 10 أحداث حماية",
          "/ban <id> — إضافة للحظر المشترك (WA + TG)",
          "/unban <id> — إزالة من الحظر المشترك",
          "/whitelist <id> — إضافة للقائمة البيضاء",
          "/unwhitelist <id> — إزالة من القائمة البيضاء",
          "/wa_qr — عرض كود QR للواتساب",
          "/wa_reconnect — إعادة اتصال الواتساب",
        ].join("\n"),
        { reply_markup: this.buildSettingsKeyboard() },
      );
    });

    bot.command("status", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      await ctx.reply(this.buildStatusText(), { reply_markup: this.buildSettingsKeyboard() });
    });

    bot.command("settings", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      await ctx.reply("⚙️ اضغط على أي زر للتبديل بين التفعيل والتعطيل:", {
        reply_markup: this.buildSettingsKeyboard(),
      });
    });

    bot.command("logs", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      await ctx.reply(this.buildLogsText());
    });

    bot.command("ban", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const target = ctx.match.trim();
      if (!target) {
        await ctx.reply("الاستخدام: /ban <رقم واتساب أو ID تليجرام>");
        return;
      }
      const added = this.store.addBlacklist(target);
      await ctx.reply(added ? `✅ تمت إضافة ${target} إلى الحظر المشترك.` : `ℹ️ ${target} موجود بالفعل.`);
    });

    bot.command("unban", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const target = ctx.match.trim();
      if (!target) {
        await ctx.reply("الاستخدام: /unban <رقم أو ID>");
        return;
      }
      const removed = this.store.removeBlacklist(target);
      await ctx.reply(removed ? `✅ تمت إزالة ${target} من الحظر.` : `ℹ️ ${target} غير موجود.`);
    });

    bot.command("whitelist", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const target = ctx.match.trim();
      if (!target) {
        await ctx.reply("الاستخدام: /whitelist <رقم أو ID>");
        return;
      }
      const added = this.store.addWhitelist(target);
      await ctx.reply(added ? `✅ تمت إضافة ${target} إلى القائمة البيضاء.` : `ℹ️ ${target} موجود بالفعل.`);
    });

    bot.command("unwhitelist", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const target = ctx.match.trim();
      if (!target) {
        await ctx.reply("الاستخدام: /unwhitelist <رقم أو ID>");
        return;
      }
      const removed = this.store.removeWhitelist(target);
      await ctx.reply(removed ? `✅ تمت إزالة ${target} من القائمة البيضاء.` : `ℹ️ ${target} غير موجود.`);
    });

    bot.command("wa_qr", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const wa = this.whatsapp.getStatus();
      if (wa.status === "open") {
        await ctx.reply("🟢 الواتساب متصل بالفعل!");
        return;
      }
      if (!wa.qrDataUrl) {
        await ctx.reply(`ℹ️ لا يوجد QR حالياً. الحالة: ${wa.status}`);
        return;
      }
      const base64 = wa.qrDataUrl.split(",")[1];
      if (base64) {
        await ctx.replyWithPhoto(new InputFile(Buffer.from(base64, "base64"), "wa-qr.png"), {
          caption: "📱 امسح هذا الـ QR لربط الواتساب",
        });
      }
    });

    bot.command("wa_reconnect", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      await ctx.reply("🔄 جارٍ إعادة اتصال الواتساب...");
      await this.whatsapp.reconnect();
    });

    // Inline button callbacks
    bot.on("callback_query:data", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) {
        await ctx.answerCallbackQuery({ text: "غير مصرح لك", show_alert: true });
        return;
      }
      const data = ctx.callbackQuery.data;

      if (data.startsWith("toggle:")) {
        const key = data.slice("toggle:".length) as ToggleKey;
        const allowed: ToggleKey[] = ["antiCrash", "antiSpam", "antiCall", "antiLink", "antiForward"];
        if (allowed.includes(key)) {
          const next = this.store.toggleSetting(key);
          await ctx.answerCallbackQuery({ text: `${key}: ${next ? "مفعل ✅" : "معطل ❌"}` });
          await ctx.editMessageReplyMarkup({ reply_markup: this.buildSettingsKeyboard() }).catch(() => {});
        }
        return;
      }

      if (data === "menu:status") {
        await ctx.answerCallbackQuery();
        await ctx.reply(this.buildStatusText(), { reply_markup: this.buildSettingsKeyboard() });
        return;
      }

      if (data === "menu:logs") {
        await ctx.answerCallbackQuery();
        await ctx.reply(this.buildLogsText());
      }
    });

    // Group & DM message protection
    bot.on("message", async (ctx) => {
      await this.handleMessage(ctx);
    });

    const me = await bot.api.getMe();
    this.botUsername = me.username ?? null;
    this.status = "running";
    logger.info({ username: me.username }, "Telegram bot started");

    // Start polling in the background without blocking startup
    bot.start({
      drop_pending_updates: true,
      onStart: () => {
        logger.info("Telegram long-polling active");
      },
    });
  }

  private async handleMessage(ctx: Context): Promise<void> {
    const msg = ctx.message;
    const from = ctx.from;
    const chat = ctx.chat;
    if (!msg || !from || !chat) return;
    if (from.is_bot) return;

    const text = msg.text ?? msg.caption ?? "";
    const isGroup = chat.type === "group" || chat.type === "supergroup";

    // Ignore admin commands
    if (text.startsWith("/") && this.isAdmin(from.id)) return;

    let isAdminSender = this.isAdmin(from.id);
    if (!isAdminSender && isGroup) {
      try {
        const member = await ctx.api.getChatMember(chat.id, from.id);
        isAdminSender = member.status === "administrator" || member.status === "creator";
      } catch {
        // ignore
      }
    }

    const isForwarded = Boolean("forward_origin" in msg && msg.forward_origin);

    const decision = this.engine.evaluate({
      platform: "telegram",
      chatId: String(chat.id),
      userId: String(from.id),
      userName: from.first_name,
      isGroup,
      isAdminSender,
      isForwarded,
      text,
      rawLength: text.length,
      timestamp: Date.now(),
    });

    if (decision.allowed) return;

    // Delete offending message
    try {
      await ctx.deleteMessage();
    } catch (err) {
      logger.debug({ err, chatId: chat.id }, "Could not delete TG message (bot may lack admin rights)");
    }

    // Apply enforcement in groups
    if (isGroup) {
      if (decision.action === "kick") {
        try {
          await ctx.api.banChatMember(chat.id, from.id);
        } catch (err) {
          logger.debug({ err }, "Could not ban TG user");
        }
      } else if (decision.action === "mute") {
        try {
          await ctx.api.restrictChatMember(
            chat.id,
            from.id,
            { can_send_messages: false },
            { until_date: Math.floor(Date.now() / 1000) + 3600 },
          );
        } catch (err) {
          logger.debug({ err }, "Could not mute TG user");
        }
      }
    }

    if (decision.message) {
      try {
        await ctx.reply(decision.message);
      } catch {
        // ignore
      }
    }
  }

  public async stop(): Promise<void> {
    if (!this.bot) return;
    try {
      await this.bot.stop();
    } catch {
      // ignore
    }
    this.status = "stopped";
  }
}
