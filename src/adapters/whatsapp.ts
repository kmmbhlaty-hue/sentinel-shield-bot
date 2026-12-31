import { existsSync, mkdirSync, rmSync } from "node:fs";
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket,
} from "@whiskeysockets/baileys";
import qrcodeTerminal from "qrcode-terminal";
import QRCode from "qrcode";
import { config } from "../config.js";
import type { ProtectionEngine } from "../core/engine.js";
import type { Store } from "../core/store.js";
import { logger } from "../logger.js";

export type WhatsAppStatus = "disabled" | "connecting" | "qr" | "pairing_code" | "open" | "closed";

export interface WhatsAppHooks {
  onQr?: (qrData: string, pngBuffer: Buffer) => void | Promise<void>;
  onPairingCode?: (code: string) => void | Promise<void>;
  onStatusChange?: (status: WhatsAppStatus) => void | Promise<void>;
}

const MAX_CACHE_ENTRIES = 500;

export class WhatsAppAdapter {
  private sock: WASocket | null = null;
  private status: WhatsAppStatus = config.whatsapp.enabled ? "connecting" : "disabled";
  private lastQrDataUrl: string | null = null;
  private lastPairingCode: string | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private stopping = false;
  private hooks: WhatsAppHooks = {};
  // Small capped ring buffer for anti-delete (keeps Railway RAM usage tiny)
  private readonly messageCache = new Map<string, { userId: string; chatId: string; text: string }>();

  constructor(
    private readonly store: Store,
    private readonly engine: ProtectionEngine,
  ) {}

  public setHooks(hooks: WhatsAppHooks): void {
    this.hooks = hooks;
  }

  public getStatus() {
    return {
      enabled: config.whatsapp.enabled,
      status: this.status,
      hasQr: Boolean(this.lastQrDataUrl),
      qrDataUrl: this.lastQrDataUrl,
      pairingCode: this.lastPairingCode,
    };
  }

  private setStatus(status: WhatsAppStatus): void {
    this.status = status;
    Promise.resolve(this.hooks.onStatusChange?.(status)).catch(() => {});
  }

  private cacheMessage(keyId: string | null | undefined, chatId: string, userId: string, text: string): void {
    if (!keyId || !text) return;
    if (this.messageCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.messageCache.keys().next().value;
      if (oldestKey) this.messageCache.delete(oldestKey);
    }
    this.messageCache.set(keyId, { chatId, userId, text: text.slice(0, 300) });
  }

  public async start(): Promise<void> {
    if (!config.whatsapp.enabled) {
      logger.info("WhatsApp adapter is disabled");
      this.setStatus("disabled");
      return;
    }

    this.stopping = false;
    if (!existsSync(config.sessionDir)) {
      mkdirSync(config.sessionDir, { recursive: true });
    }

    await this.connect();
  }

  public async reconnect(): Promise<void> {
    if (!config.whatsapp.enabled) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      this.sock?.end(undefined);
    } catch {
      // ignore
    }
    this.sock = null;
    this.reconnectAttempts = 0;
    await this.connect();
  }

  public async resetSession(): Promise<void> {
    if (!config.whatsapp.enabled) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      this.sock?.end(undefined);
    } catch {
      // ignore
    }
    this.sock = null;
    this.lastQrDataUrl = null;
    this.lastPairingCode = null;
    this.reconnectAttempts = 0;

    try {
      if (existsSync(config.sessionDir)) {
        rmSync(config.sessionDir, { recursive: true, force: true });
      }
      mkdirSync(config.sessionDir, { recursive: true });
      logger.warn({ sessionDir: config.sessionDir }, "Cleared WhatsApp session directory for fresh QR login");
    } catch (err) {
      logger.error({ err }, "Failed to clear WhatsApp session directory");
    }

    await this.connect();
  }

  public async stop(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      this.sock?.end(undefined);
    } catch {
      // ignore
    }
    this.sock = null;
    this.setStatus("closed");
  }

  public async createGroups(
    count: number,
    options?: {
      titlePrefix?: string;
      participants?: string[];
      onProgress?: (done: number, failed: number, total: number) => void | Promise<void>;
    },
  ): Promise<{ created: number; failed: number; groupIds: string[]; errors: string[] }> {
    const sock = this.sock;
    if (!sock || this.status !== "open") {
      throw new Error("الواتساب غير متصل حالياً.");
    }

    const total = Math.max(1, Math.min(5, Math.floor(count)));
    const dateLabel = new Date().toISOString().slice(0, 10).replace(/-/g, "/");
    const baseTitle = options?.titlePrefix?.trim() || `Sentinel Group ${dateLabel}`;
    const participants = (options?.participants ?? [])
      .map((p) => p.replace(/\D/g, ""))
      .filter((p) => p.length >= 8)
      .map((p) => `${p}@s.whatsapp.net`);

    const groupIds: string[] = [];
    const errors: string[] = [];
    let created = 0;
    let failed = 0;

    for (let i = 1; i <= total; i++) {
      const title = total > 1 ? `${baseTitle} #${i}` : baseTitle;
      try {
        const metadata = await sock.groupCreate(title, participants);
        groupIds.push(metadata.id);

        try {
          await sock.groupUpdateDescription(
            metadata.id,
            `🛡️ Sentinel Shield — تم الإنشاء بتاريخ ${dateLabel}`,
          );
        } catch {
          // Description update is optional
        }

        await sock.sendMessage(metadata.id, {
          text: [
            "🛡️ تم إنشاء المجموعة بنجاح",
            `• الاسم: ${title}`,
            `• التاريخ: ${dateLabel}`,
            "• الحماية: Sentinel Shield",
          ].join("\n"),
        });

        created += 1;
      } catch (err) {
        failed += 1;
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`#${i}: ${msg}`);
        logger.error({ err, index: i, title }, "Failed to create WhatsApp group");
      }

      if (options?.onProgress) {
        await Promise.resolve(options.onProgress(created, failed, total)).catch(() => {});
      }

      if (i < total) {
        // Safe delay to avoid WhatsApp rate limits / account restrictions
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }

    return { created, failed, groupIds, errors };
  }

  public async listGroups(): Promise<
    Array<{ id: string; subject: string; participantCount: number; createdAt: string }>
  > {
    const sock = this.sock;
    if (!sock || this.status !== "open") {
      throw new Error("الواتساب غير متصل حالياً.");
    }

    const groups = await sock.groupFetchAllParticipating();
    return Object.values(groups)
      .map((g) => ({
        id: g.id,
        subject: g.subject || "بدون اسم",
        participantCount: g.participants?.length ?? 0,
        createdAt: g.creation
          ? new Date(g.creation * 1000).toISOString().slice(0, 10)
          : "غير معروف",
      }))
      .sort((a, b) => b.participantCount - a.participantCount);
  }

  public async getGroupInviteLink(groupId: string): Promise<string> {
    const sock = this.sock;
    if (!sock || this.status !== "open") {
      throw new Error("الواتساب غير متصل حالياً.");
    }

    const jid = groupId.includes("@") ? groupId.trim() : `${groupId.trim()}@g.us`;
    const code = await sock.groupInviteCode(jid);
    if (!code) {
      throw new Error("تعذّر الحصول على رابط الدعوة (تأكد أن البوت مشرف).");
    }
    return `https://chat.whatsapp.com/${code}`;
  }

  public async addMembersToGroup(
    groupId: string,
    phoneNumbers: string[],
    onProgress?: (done: number, total: number) => void | Promise<void>,
  ): Promise<Array<{ phone: string; ok: boolean; status: string }>> {
    const sock = this.sock;
    if (!sock || this.status !== "open") {
      throw new Error("الواتساب غير متصل حالياً.");
    }

    const jid = groupId.includes("@") ? groupId.trim() : `${groupId.trim()}@g.us`;
    const cleaned = Array.from(
      new Set(phoneNumbers.map((p) => p.replace(/\D/g, "")).filter((p) => p.length >= 8)),
    ).slice(0, 5);

    if (cleaned.length === 0) {
      throw new Error("لم يتم العثور على أرقام صالحة (اكتب الرقم بالكود الدولي بدون +).");
    }

    const statusLabels: Record<string, string> = {
      "200": "تمت الإضافة ✅",
      "403": "خصوصية المستخدم تمنع الإضافة 🔒",
      "404": "الرقم غير مسجل على واتساب ❌",
      "408": "انتهت مهلة الطلب ⏱️",
      "409": "موجود بالفعل في المجموعة ℹ️",
    };

    const results: Array<{ phone: string; ok: boolean; status: string }> = [];

    for (let i = 0; i < cleaned.length; i++) {
      const phone = cleaned[i];
      const memberJid = `${phone}@s.whatsapp.net`;
      try {
        const res = await sock.groupParticipantsUpdate(jid, [memberJid], "add");
        const code = String(res?.[0]?.status ?? "200");
        results.push({
          phone,
          ok: code === "200",
          status: statusLabels[code] ?? `حالة: ${code}`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        results.push({ phone, ok: false, status: `فشل: ${msg}` });
      }

      if (onProgress) {
        await Promise.resolve(onProgress(i + 1, cleaned.length)).catch(() => {});
      }

      if (i < cleaned.length - 1) {
        // Safe delay between additions to protect the account
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }

    return results;
  }

  private async connect(): Promise<void> {
    this.setStatus("connecting");
    const { state, saveCreds } = await useMultiFileAuthState(config.sessionDir);
    let version: [number, number, number] | undefined;

    try {
      const fetched = await fetchLatestBaileysVersion();
      version = fetched.version;
    } catch (err) {
      logger.warn({ err }, "Could not fetch latest WA version, using Baileys default");
    }

    const sock = makeWASocket({
      version,
      auth: state,
      logger: logger.child({ module: "baileys" }),
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      browser: ["SentinelShield", "Chrome", "2.0.0"],
    });

    this.sock = sock;

    sock.ev.on("creds.update", saveCreds);

    // Request Pairing Code if phone number is configured and session is not registered yet
    if (config.whatsapp.pairingPhone && !state.creds.registered) {
      setTimeout(async () => {
        try {
          if (this.sock !== sock) return;
          const code = await sock.requestPairingCode(config.whatsapp.pairingPhone);
          this.lastPairingCode = code;
          this.setStatus("pairing_code");
          logger.info({ code }, "WhatsApp Pairing Code generated");
          await this.hooks.onPairingCode?.(code);
        } catch (err) {
          logger.error({ err }, "Failed to request WhatsApp pairing code");
        }
      }, 3000).unref();
    }

    sock.ev.on("connection.update", async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        this.lastQrDataUrl = await QRCode.toDataURL(qr).catch(() => null);
        this.setStatus("qr");
        qrcodeTerminal.generate(qr, { small: true });
        logger.info("WhatsApp QR generated — scan it from terminal, /qr, or Telegram /wa_qr");

        try {
          const pngBuffer = await QRCode.toBuffer(qr, { width: 320, margin: 2 });
          await this.hooks.onQr?.(qr, pngBuffer);
        } catch (err) {
          logger.warn({ err }, "Failed to forward WA QR code");
        }
      }

      if (connection === "open") {
        this.reconnectAttempts = 0;
        this.lastQrDataUrl = null;
        this.lastPairingCode = null;
        this.setStatus("open");
        logger.info("WhatsApp connected successfully");
      }

      if (connection === "close") {
        const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)
          ?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        this.setStatus("closed");

        if (this.stopping || loggedOut) {
          logger.warn({ statusCode, loggedOut }, "WhatsApp connection closed without auto-reconnect");
          return;
        }

        this.reconnectAttempts += 1;
        const delayMs = Math.min(30_000, 2000 * Math.pow(1.5, Math.min(this.reconnectAttempts, 6)));
        logger.info({ delayMs, attempt: this.reconnectAttempts }, "Scheduling WhatsApp reconnect");
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          void this.connect();
        }, delayMs);
        this.reconnectTimer.unref();
      }
    });

    // ========================
    // Anti-Call Handler
    // ========================
    sock.ev.on("call", async (calls) => {
      const settings = this.store.getSettings();
      if (!settings.antiCall) return;

      for (const call of calls) {
        if (call.status !== "offer") continue;
        const callerJid = call.from;
        const callerDigits = callerJid.split("@")[0]?.replace(/\D/g, "") ?? "";

        if (
          (config.whatsapp.ownerNumber && callerDigits === config.whatsapp.ownerNumber) ||
          this.store.isWhitelisted(callerDigits) ||
          this.store.isWhitelisted(callerJid)
        ) {
          continue;
        }

        let blocked = false;
        try {
          await sock.rejectCall(call.id, call.from);
          if (settings.callAction === "reject_and_block") {
            await sock.updateBlockStatus(callerJid, "block");
            blocked = true;
          }
          logger.warn({ callerJid, blocked }, "Rejected incoming WhatsApp call");
        } catch (err) {
          logger.error({ err, callerJid }, "Failed to reject/block WhatsApp call");
        }

        this.engine.recordCallEvent("whatsapp", callerDigits || callerJid, callerJid, undefined, blocked);
      }
    });

    // ========================
    // Anti-Raid & Anti-Fake Numbers Handler
    // ========================
    sock.ev.on("group-participants.update", async (update) => {
      if (update.action !== "add") return;
      const groupId = update.id;

      for (const participant of update.participants) {
        const digits = participant.split("@")[0]?.replace(/\D/g, "") ?? "";
        if (config.whatsapp.ownerNumber && digits === config.whatsapp.ownerNumber) continue;

        const result = this.engine.checkGroupJoin("whatsapp", groupId, digits || participant);
        if (result.isFakeNumber || result.isRaid) {
          try {
            await sock.groupParticipantsUpdate(groupId, [participant], "remove");
          } catch (err) {
            logger.debug({ err, groupId, participant }, "Could not remove raid/fake member");
          }
        }
        if (result.isRaid) {
          // Lock group temporarily (admin-only messages) to stop the raid
          try {
            await sock.groupSettingUpdate(groupId, "announcement");
            await sock.sendMessage(groupId, {
              text: "🛡️ تم قفل المجموعة مؤقتاً بسبب اكتشاف هجوم Raid!",
            });
          } catch (err) {
            logger.debug({ err, groupId }, "Could not lock group on raid");
          }
        }
      }
    });

    // ========================
    // Message Protection & Anti-Delete Handler
    // ========================
    sock.ev.on("messages.upsert", async ({ messages, type }) => {
      if (type !== "notify") return;
      for (const msg of messages) {
        if (!msg.message || msg.key.fromMe) continue;
        await this.handleMessage(sock, msg).catch((err) => {
          logger.error({ err }, "Error processing WhatsApp message");
        });
      }
    });
  }

  private extractMessageMeta(msg: WAMessage) {
    const content = msg.message;
    if (!content) {
      return {
        text: "",
        rawLength: 0,
        vcardCount: 0,
        mentionCount: 0,
        isForwarded: false,
        isMedia: false,
        mediaType: undefined,
        hasStructuralAnomaly: false,
        isRevoke: false,
        revokedId: undefined as string | undefined,
      };
    }

    // Detect protocol delete/revoke message
    if (content.protocolMessage?.type === 0 && content.protocolMessage.key?.id) {
      return {
        text: "",
        rawLength: 0,
        vcardCount: 0,
        mentionCount: 0,
        isForwarded: false,
        isMedia: false,
        mediaType: undefined,
        hasStructuralAnomaly: false,
        isRevoke: true,
        revokedId: content.protocolMessage.key.id,
      };
    }

    const text =
      content.conversation ??
      content.extendedTextMessage?.text ??
      content.imageMessage?.caption ??
      content.videoMessage?.caption ??
      content.documentMessage?.caption ??
      content.buttonsResponseMessage?.selectedDisplayText ??
      content.listResponseMessage?.title ??
      content.interactiveMessage?.body?.text ??
      "";

    const vcardCount =
      (content.contactsArrayMessage?.contacts?.length ?? 0) + (content.contactMessage ? 1 : 0);

    const contextInfo =
      content.extendedTextMessage?.contextInfo ??
      content.imageMessage?.contextInfo ??
      content.videoMessage?.contextInfo ??
      content.documentMessage?.contextInfo ??
      content.stickerMessage?.contextInfo;

    const mentionCount = contextInfo?.mentionedJid?.length ?? 0;
    const isForwarded = Boolean(contextInfo?.isForwarded);

    let mediaType: "sticker" | "image" | "video" | "audio" | "document" | "other" | undefined;
    if (content.stickerMessage) mediaType = "sticker";
    else if (content.imageMessage) mediaType = "image";
    else if (content.videoMessage) mediaType = "video";
    else if (content.audioMessage) mediaType = "audio";
    else if (content.documentMessage) mediaType = "document";

    // Detect WhatsApp structural bug payloads (huge doc page count, NaN/huge location, massive buttons/list)
    let hasStructuralAnomaly = false;
    const docPages = content.documentMessage?.pageCount ?? 0;
    if (docPages > 50_000 || docPages < 0) hasStructuralAnomaly = true;

    const loc = content.locationMessage;
    if (loc) {
      const lat = loc.degreesLatitude ?? 0;
      const lng = loc.degreesLongitude ?? 0;
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
        hasStructuralAnomaly = true;
      }
    }

    let rawLength = text.length;
    try {
      const serializedLen = JSON.stringify(content).length;
      if (serializedLen > 25_000) {
        rawLength = Math.max(text.length, serializedLen);
      }
    } catch {
      hasStructuralAnomaly = true;
    }

    return {
      text,
      rawLength,
      vcardCount,
      mentionCount,
      isForwarded,
      isMedia: Boolean(mediaType),
      mediaType,
      hasStructuralAnomaly,
      isRevoke: false,
      revokedId: undefined as string | undefined,
    };
  }

  private async handleMessage(sock: WASocket, msg: WAMessage): Promise<void> {
    const remoteJid = msg.key.remoteJid ?? "";
    if (!remoteJid || remoteJid === "status@broadcast") return;

    const isGroup = remoteJid.endsWith("@g.us");
    const senderJid = isGroup ? msg.key.participant ?? "" : remoteJid;
    const senderDigits = senderJid.split("@")[0]?.replace(/\D/g, "") ?? "";

    const meta = this.extractMessageMeta(msg);

    // Anti-Delete handling
    if (meta.isRevoke && meta.revokedId) {
      if (this.store.getSettings().antiDelete) {
        const cached = this.messageCache.get(meta.revokedId);
        if (cached) {
          this.messageCache.delete(meta.revokedId);
          this.engine.recordDeletedMessage("whatsapp", remoteJid, cached.userId, cached.text);
        }
      }
      return;
    }

    if (config.whatsapp.ownerNumber && senderDigits === config.whatsapp.ownerNumber) {
      return;
    }

    // Cache text for anti-delete before enforcement
    if (this.store.getSettings().antiDelete && meta.text) {
      this.cacheMessage(msg.key.id, remoteJid, senderDigits || senderJid, meta.text);
    }

    const decision = this.engine.evaluate({
      platform: "whatsapp",
      chatId: remoteJid,
      userId: senderDigits || senderJid,
      userName: msg.pushName ?? undefined,
      isGroup,
      isForwarded: meta.isForwarded,
      isMedia: meta.isMedia,
      mediaType: meta.mediaType,
      text: meta.text,
      rawLength: meta.rawLength,
      vcardCount: meta.vcardCount,
      mentionCount: meta.mentionCount,
      hasStructuralAnomaly: meta.hasStructuralAnomaly,
      timestamp: Date.now(),
    });

    if (decision.allowed) return;

    // 1. Delete offending message
    try {
      await sock.sendMessage(remoteJid, { delete: msg.key });
    } catch (err) {
      logger.debug({ err, remoteJid }, "Could not delete WA message (bot may lack admin rights)");
    }

    // 2. Enforce action
    if (decision.action === "kick" && isGroup && senderJid) {
      try {
        await sock.groupParticipantsUpdate(remoteJid, [senderJid], "remove");
      } catch (err) {
        logger.debug({ err, remoteJid, senderJid }, "Could not remove WA participant");
      }
    } else if (decision.action === "block" && !isGroup && senderJid) {
      try {
        await sock.updateBlockStatus(senderJid, "block");
      } catch (err) {
        logger.debug({ err, senderJid }, "Could not block WA sender");
      }
    }

    // 3. Send brief notice in Arabic
    if (decision.message) {
      try {
        await sock.sendMessage(remoteJid, {
          text: decision.message,
          mentions: isGroup && senderJid ? [senderJid] : undefined,
        });
      } catch {
        // ignore notice send failure
      }
    }
  }
}
