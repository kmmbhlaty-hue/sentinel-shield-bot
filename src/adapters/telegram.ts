import { Bot, InlineKeyboard, InputFile, type Context } from "grammy";
import { config } from "../config.js";
import type { ProtectionEngine } from "../core/engine.js";
import type { Store } from "../core/store.js";
import type { LogEntry, ToggleSettingKey } from "../core/types.js";
import { logger } from "../logger.js";
import type { WhatsAppAdapter } from "./whatsapp.js";

const TOGGLE_KEYS: ToggleSettingKey[] = [
  "antiCrash",
  "antiSpam",
  "antiMediaFlood",
  "antiCall",
  "antiLink",
  "antiForward",
  "antiRaid",
  "antiFakeNumber",
  "antiDelete",
  "autoBlacklistOnCrash",
];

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
      .text(`${mark(s.antiMediaFlood)} Anti-Sticker`, "toggle:antiMediaFlood")
      .text(`${mark(s.antiCall)} Anti-Call`, "toggle:antiCall")
      .row()
      .text(`${mark(s.antiLink)} Anti-Link`, "toggle:antiLink")
      .text(`${mark(s.antiForward)} Anti-Forward`, "toggle:antiForward")
      .row()
      .text(`${mark(s.antiRaid)} Anti-Raid`, "toggle:antiRaid")
      .text(`${mark(s.antiFakeNumber)} Anti-Fake`, "toggle:antiFakeNumber")
      .row()
      .text(`${mark(s.antiDelete)} Anti-Delete`, "toggle:antiDelete")
      .text(`${mark(s.autoBlacklistOnCrash)} Auto-Ban`, "toggle:autoBlacklistOnCrash")
      .row()
      .text("📊 الحالة", "menu:status")
      .text("📜 السجل", "menu:logs");
  }

  private buildStatusText(): string {
    const stats = this.store.getStats();
    const wa = this.whatsapp.getStatus();
    const s = this.store.getSettings();
    const onOff = (v: boolean) => (v ? "✅" : "❌");

    return [
      "🛡️ Sentinel Shield V2 — أقصى حماية",
      "",
      `• تليجرام: ${this.status === "running" ? "متصل ✅" : this.status}`,
      `• واتساب: ${wa.status === "open" ? "متصل ✅" : wa.status}`,
      "",
      "⚙️ الأنظمة:",
      `Crash ${onOff(s.antiCrash)} | Spam ${onOff(s.antiSpam)} | Sticker ${onOff(s.antiMediaFlood)}`,
      `Call ${onOff(s.antiCall)} | Link ${onOff(s.antiLink)} | Forward ${onOff(s.antiForward)}`,
      `Raid ${onOff(s.antiRaid)} | Fake ${onOff(s.antiFakeNumber)} | Delete ${onOff(s.antiDelete)}`,
      `Auto-Blacklist on Crash: ${onOff(s.autoBlacklistOnCrash)}`,
      "",
      "📊 الإحصائيات:",
      `• المفحوصة: ${stats.totalChecked}`,
      `• Crash: ${stats.blockedCrash} | Phishing: ${stats.blockedPhishing}`,
      `• Spam: ${stats.blockedSpam} | Media: ${stats.blockedMediaFlood}`,
      `• Calls: ${stats.blockedCalls} | Links: ${stats.blockedLinks}`,
      `• Raids: ${stats.blockedRaids} | Fake#: ${stats.blockedFakeNumbers}`,
      `• Blacklist: ${this.store.getLists().blacklist.length} | Words: ${s.blockedWords.length}`,
    ].join("\n");
  }

  private buildLogsText(): string {
    const logs = this.store.getLogs(12);
    if (logs.length === 0) return "📜 لا توجد مخالفات مسجلة حتى الآن.";
    const lines = logs.map((l, i) => {
      const p = l.platform === "whatsapp" ? "WA" : "TG";
      return `${i + 1}. [${p}] ${l.type} → ${l.action} | ${l.userId}`;
    });
    return ["📜 آخر 12 حدث حماية:", "", ...lines].join("\n");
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

    bot.command(["start", "help"], async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) {
        await ctx.reply("🛡️ Sentinel Shield يعمل لحماية المجموعات.");
        return;
      }
      await ctx.reply(
        [
          "🛡️ لوحة تحكم Sentinel Shield V2 (مشترك واتساب + تليجرام)",
          "",
          "الأوامر الأساسية:",
          "/status — الحالة والإحصائيات",
          "/settings — تفعيل/تعطيل كل دروع الحماية",
          "/logs — آخر 12 حدث حماية",
          "/clearwarns — تصفير التحذيرات",
          "",
          "الحظر المشترك:",
          "/ban <id> | /unban <id> | /blacklist",
          "/whitelist <id> | /unwhitelist <id>",
          "",
          "الفلاتر الذكية:",
          "/addword <كلمة> | /delword <كلمة> | /words",
          "/allowlink <domain> | /denylink <domain> | /links",
          "/fake_add <كود> | /fake_del <كود> | /fake",
          "",
          "الواتساب:",
          "/wa_qr | /wa_reconnect | /wa_reset",
          "/wa_group <عدد 1-5> [اسم] — إنشاء جروب واتساب محمي",
          "",
          "أدوات الجروبات (عربي + اختصار):",
          "جروبات (ج) أو /wa_groups (/wg) — قائمة الجروبات وتاريخ إنشائها",
          "رابط <id> (ر) أو /wa_invite (/wi) — رابط دعوة الجروب",
          "اضف <id> <أرقام> (اض) أو /wa_add (/wa) — إضافة 1-5 أرقام بأمان",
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
      await ctx.reply("⚙️ اضغط على أي درع لتفعيله أو تعطيله:", {
        reply_markup: this.buildSettingsKeyboard(),
      });
    });

    bot.command("logs", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      await ctx.reply(this.buildLogsText());
    });

    bot.command("clearwarns", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const count = this.store.clearAllWarnings();
      await ctx.reply(`✅ تم تصفير تحذيرات ${count} مستخدم.`);
    });

    bot.command("ban", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const target = ctx.match.trim();
      if (!target) return void ctx.reply("الاستخدام: /ban <رقم واتساب أو ID تليجرام>");
      const added = this.store.addBlacklist(target);
      await ctx.reply(added ? `✅ تمت إضافة ${target} إلى الحظر المشترك.` : `ℹ️ ${target} موجود بالفعل.`);
    });

    bot.command("unban", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const target = ctx.match.trim();
      if (!target) return void ctx.reply("الاستخدام: /unban <رقم أو ID>");
      const removed = this.store.removeBlacklist(target);
      await ctx.reply(removed ? `✅ تمت إزالة ${target} من الحظر.` : `ℹ️ ${target} غير موجود.`);
    });

    bot.command("blacklist", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const list = this.store.getLists().blacklist;
      await ctx.reply(list.length ? `🚫 القائمة السوداء (${list.length}):\n${list.join("\n")}` : "القائمة السوداء فارغة.");
    });

    bot.command("whitelist", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const target = ctx.match.trim();
      if (!target) {
        const list = this.store.getLists().whitelist;
        await ctx.reply(list.length ? `✅ القائمة البيضاء (${list.length}):\n${list.join("\n")}` : "القائمة البيضاء فارغة.");
        return;
      }
      const added = this.store.addWhitelist(target);
      await ctx.reply(added ? `✅ تمت إضافة ${target} إلى القائمة البيضاء.` : `ℹ️ ${target} موجود بالفعل.`);
    });

    bot.command("unwhitelist", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const target = ctx.match.trim();
      if (!target) return void ctx.reply("الاستخدام: /unwhitelist <رقم أو ID>");
      const removed = this.store.removeWhitelist(target);
      await ctx.reply(removed ? `✅ تمت إزالة ${target} من القائمة البيضاء.` : `ℹ️ ${target} غير موجود.`);
    });

    // Blocked words management
    bot.command("addword", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const word = ctx.match.trim();
      if (!word) return void ctx.reply("الاستخدام: /addword <كلمة>");
      const ok = this.store.addBlockedWord(word);
      await ctx.reply(ok ? `✅ تم حظر الكلمة: ${word}` : "ℹ️ الكلمة محظورة بالفعل.");
    });

    bot.command("delword", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const word = ctx.match.trim();
      if (!word) return void ctx.reply("الاستخدام: /delword <كلمة>");
      const ok = this.store.removeBlockedWord(word);
      await ctx.reply(ok ? `✅ تم حذف الكلمة: ${word}` : "ℹ️ الكلمة غير موجودة.");
    });

    bot.command("words", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const list = this.store.getSettings().blockedWords;
      await ctx.reply(list.length ? `🤬 الكلمات المحظورة:\n${list.join("، ")}` : "لا توجد كلمات محظورة حالياً.");
    });

    // Allowed links management
    bot.command("allowlink", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const domain = ctx.match.trim();
      if (!domain) return void ctx.reply("الاستخدام: /allowlink <domain.com>");
      const ok = this.store.addAllowedLink(domain);
      await ctx.reply(ok ? `✅ تم السماح بالدومين: ${domain}` : "ℹ️ الدومين موجود بالفعل.");
    });

    bot.command("denylink", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const domain = ctx.match.trim();
      if (!domain) return void ctx.reply("الاستخدام: /denylink <domain.com>");
      const ok = this.store.removeAllowedLink(domain);
      await ctx.reply(ok ? `✅ تمت إزالة الدومين: ${domain}` : "ℹ️ الدومين غير موجود.");
    });

    bot.command("links", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const list = this.store.getSettings().linkWhitelist;
      await ctx.reply(list.length ? `🔗 الروابط المسموحة:\n${list.join("\n")}` : "لا توجد روابط مسموحة.");
    });

    // Fake country prefixes management
    bot.command("fake_add", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const prefix = ctx.match.trim();
      if (!prefix) return void ctx.reply("الاستخدام: /fake_add <كود الدولة بدون + مثلاً 212>");
      const ok = this.store.addFakePrefix(prefix);
      await ctx.reply(ok ? `✅ تم حظر كود الدولة: +${prefix.replace(/\D/g, "")}` : "ℹ️ الكود موجود بالفعل.");
    });

    bot.command("fake_del", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const prefix = ctx.match.trim();
      if (!prefix) return void ctx.reply("الاستخدام: /fake_del <كود الدولة>");
      const ok = this.store.removeFakePrefix(prefix);
      await ctx.reply(ok ? `✅ تمت إزالة كود الدولة: +${prefix.replace(/\D/g, "")}` : "ℹ️ الكود غير موجود.");
    });

    bot.command("fake", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const list = this.store.getSettings().fakeCountryPrefixes;
      await ctx.reply(
        list.length ? `🌐 أكواد الدول المحظورة:\n${list.map((p) => `+${p}`).join("، ")}` : "لا توجد أكواد محظورة.",
      );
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

    bot.command(["wa_groups", "wg"], async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      await this.handleListGroups(ctx);
    });

    bot.command(["wa_invite", "wi"], async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      await this.handleGroupInvite(ctx, ctx.match.trim());
    });

    bot.command(["wa_add", "wa"], async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      await this.handleAddMembers(ctx, ctx.match.trim());
    });

    bot.command("wa_reconnect", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      await ctx.reply("🔄 جارٍ إعادة اتصال الواتساب...");
      await this.whatsapp.reconnect();
    });

    bot.command("wa_reset", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      await ctx.reply("♻️ جارٍ مسح الجلسة القديمة وتوليد QR جديد...");
      await this.whatsapp.resetSession();
    });

    bot.command("wa_group", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) return;
      const raw = ctx.match.trim();
      const parts = raw ? raw.split(/\s+/) : [];
      const count = parts.length > 0 ? Number.parseInt(parts[0], 10) : 1;

      if (!Number.isFinite(count) || count < 1 || count > 5) {
        await ctx.reply(
          "⚠️ الاستخدام: /wa_group <العدد من 1 إلى 5> [اسم المجموعة]\nمثال: /wa_group 2 جروب الحماية",
        );
        return;
      }

      const titlePrefix = parts.slice(1).join(" ").trim() || undefined;
      const statusMsg = await ctx.reply(
        `⏳ جاري إنشاء ${count} مجموعة واتساب (بفاصل أمان 5 ثوانٍ)...`,
      );

      try {
        const result = await this.whatsapp.createGroups(count, {
          titlePrefix,
          participants: config.whatsapp.ownerNumber ? [config.whatsapp.ownerNumber] : [],
          onProgress: async (done, failed, total) => {
            const pct = Math.round(((done + failed) / total) * 100);
            const text = [
              "🛡️ جاري إنشاء مجموعات الواتساب...",
              `• المطلوب: ${total}`,
              `• تم الإنشاء: ${done}`,
              `• فشل: ${failed}`,
              `• التقدم: ${pct}%`,
            ].join("\n");
            await ctx.api
              .editMessageText(statusMsg.chat.id, statusMsg.message_id, text)
              .catch(() => {});
          },
        });

        const finalLines = [
          "🎉 انتهت عملية إنشاء المجموعات!",
          `• المطلوب: ${count}`,
          `• تم الإنشاء: ${result.created}`,
          `• فشل: ${result.failed}`,
        ];
        if (result.errors.length > 0) {
          finalLines.push("", "الأخطاء:", ...result.errors.slice(0, 3));
        }

        await ctx.api
          .editMessageText(statusMsg.chat.id, statusMsg.message_id, finalLines.join("\n"))
          .catch(() => {});
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await ctx.api
          .editMessageText(statusMsg.chat.id, statusMsg.message_id, `❌ فشل: ${msg}`)
          .catch(() => {});
      }
    });

    // Inline button callbacks
    bot.on("callback_query:data", async (ctx) => {
      if (!this.isAdmin(ctx.from?.id)) {
        await ctx.answerCallbackQuery({ text: "غير مصرح لك", show_alert: true });
        return;
      }
      const data = ctx.callbackQuery.data;

      if (data.startsWith("toggle:")) {
        const key = data.slice("toggle:".length) as ToggleSettingKey;
        if (TOGGLE_KEYS.includes(key)) {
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

    if (text.startsWith("/") && this.isAdmin(from.id)) return;

    // Arabic admin commands & short aliases (with or without leading "/")
    if (this.isAdmin(from.id) && text.trim()) {
      const handled = await this.handleArabicAdminCommand(ctx, text.trim());
      if (handled) return;
    }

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
    const isMedia = Boolean(
      "sticker" in msg ||
        "photo" in msg ||
        "video" in msg ||
        "animation" in msg ||
        "document" in msg,
    );

    const decision = this.engine.evaluate({
      platform: "telegram",
      chatId: String(chat.id),
      userId: String(from.id),
      userName: from.first_name,
      isGroup,
      isAdminSender,
      isForwarded,
      isMedia,
      text,
      rawLength: text.length,
      timestamp: Date.now(),
    });

    if (decision.allowed) return;

    try {
      await ctx.deleteMessage();
    } catch (err) {
      logger.debug({ err, chatId: chat.id }, "Could not delete TG message (bot may lack admin rights)");
    }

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

  private async handleArabicAdminCommand(ctx: Context, rawText: string): Promise<boolean> {
    const parts = rawText.split(/\s+/);
    const cmd = parts[0].replace(/^\//, "").toLowerCase();
    const args = parts.slice(1).join(" ").trim();

    if (cmd === "جروبات" || cmd === "ج") {
      await this.handleListGroups(ctx);
      return true;
    }
    if (cmd === "رابط" || cmd === "ر") {
      await this.handleGroupInvite(ctx, args);
      return true;
    }
    if (cmd === "اضف" || cmd === "أضف" || cmd === "اض") {
      await this.handleAddMembers(ctx, args);
      return true;
    }
    return false;
  }

  private escapeHtml(text: string): string {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  private async handleListGroups(ctx: Context): Promise<void> {
    try {
      const groups = await this.whatsapp.listGroups();
      if (groups.length === 0) {
        await ctx.reply("ℹ️ لا توجد جروبات واتساب على هذا الرقم حالياً.");
        return;
      }

      const CHUNK_SIZE = 15;
      const totalChunks = Math.ceil(groups.length / CHUNK_SIZE);

      for (let c = 0; c < totalChunks; c++) {
        const start = c * CHUNK_SIZE;
        const slice = groups.slice(start, start + CHUNK_SIZE);
        const lines = slice.map(
          (g, idx) =>
            `${start + idx + 1}. <b>${this.escapeHtml(g.subject)}</b>\n` +
            `   👥 ${g.participantCount} | 📅 ${g.createdAt}\n` +
            `   🆔 <code>${this.escapeHtml(g.id)}</code>`,
        );
        const header =
          totalChunks > 1
            ? `📋 جروبات الواتساب (${groups.length}) — جزء ${c + 1}/${totalChunks}:`
            : `📋 جروبات الواتساب (${groups.length}):`;
        await ctx.reply(`${header}\n\n${lines.join("\n\n")}`, {
          parse_mode: "HTML",
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await ctx.reply(`❌ ${msg}`);
    }
  }

  private async handleGroupInvite(ctx: Context, args: string): Promise<void> {
    const groupId = args.split(/\s+/)[0]?.trim();
    if (!groupId) {
      await ctx.reply("⚠️ الاستخدام:\n`رابط <groupId>` أو `ر <groupId>`\n(هات الـ ID من أمر: `جروبات`)", {
        parse_mode: "Markdown",
      });
      return;
    }
    try {
      const link = await this.whatsapp.getGroupInviteLink(groupId);
      await ctx.reply(`🔗 رابط دعوة المجموعة:\n${link}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await ctx.reply(`❌ ${msg}`);
    }
  }

  private async handleAddMembers(ctx: Context, args: string): Promise<void> {
    const parts = args.split(/\s+/).filter(Boolean);
    if (parts.length < 2) {
      await ctx.reply(
        [
          "⚠️ الاستخدام:",
          "`اضف <groupId> <رقم1,رقم2>` (أو الاختصار: `اض`)",
          "مثال: `اضف 1203630xxxx@g.us 201012345678,201112345678`",
          "الحد الأقصى: 5 أرقام في المرة (فاصل أمان 5 ثوانٍ).",
        ].join("\n"),
        { parse_mode: "Markdown" },
      );
      return;
    }

    const groupId = parts[0];
    const phones = parts.slice(1).join(",").split(/[,\s]+/).filter(Boolean);
    const count = Math.min(5, phones.length);
    const statusMsg = await ctx.reply(`⏳ جاري محاولة إضافة ${count} رقم (فاصل أمان 5 ثوانٍ)...`);

    try {
      const results = await this.whatsapp.addMembersToGroup(groupId, phones, async (done, total) => {
        await ctx.api
          .editMessageText(
            statusMsg.chat.id,
            statusMsg.message_id,
            `⏳ جاري الإضافة... (${done}/${total})`,
          )
          .catch(() => {});
      });

      const lines = results.map((r) => `• ${r.phone}: ${r.status}`);
      await ctx.api
        .editMessageText(
          statusMsg.chat.id,
          statusMsg.message_id,
          ["✅ نتيجة إضافة الأعضاء:", ...lines].join("\n"),
        )
        .catch(() => {});
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await ctx.api
        .editMessageText(statusMsg.chat.id, statusMsg.message_id, `❌ ${msg}`)
        .catch(() => {});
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
