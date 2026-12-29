import { existsSync, mkdirSync } from "node:fs";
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

export class WhatsAppAdapter {
  private sock: WASocket | null = null;
  private status: WhatsAppStatus = config.whatsapp.enabled ? "connecting" : "disabled";
  private lastQr: string | null = null;
  private lastQrDataUrl: string | null = null;
  private lastPairingCode: string | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private stopping = false;
  private hooks: WhatsAppHooks = {};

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
      browser: ["SentinelShield", "Chrome", "1.0.0"],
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
        this.lastQr = qr;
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
        this.lastQr = null;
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
    // Message Protection Handler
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
      return { text: "", rawLength: 0, vcardCount: 0, mentionCount: 0, isForwarded: false };
    }

    const text =
      content.conversation ??
      content.extendedTextMessage?.text ??
      content.imageMessage?.caption ??
      content.videoMessage?.caption ??
      content.documentMessage?.caption ??
      content.buttonsResponseMessage?.selectedDisplayText ??
      content.listResponseMessage?.title ??
      "";

    const vcardCount =
      (content.contactsArrayMessage?.contacts?.length ?? 0) + (content.contactMessage ? 1 : 0);

    const contextInfo =
      content.extendedTextMessage?.contextInfo ??
      content.imageMessage?.contextInfo ??
      content.videoMessage?.contextInfo ??
      content.documentMessage?.contextInfo;

    const mentionCount = contextInfo?.mentionedJid?.length ?? 0;
    const isForwarded = Boolean(contextInfo?.isForwarded);

    let rawLength = text.length;
    try {
      rawLength = Math.max(text.length, JSON.stringify(content).length > 15_000 ? 15_000 : text.length);
    } catch {
      rawLength = text.length;
    }

    return { text, rawLength, vcardCount, mentionCount, isForwarded };
  }

  private async handleMessage(sock: WASocket, msg: WAMessage): Promise<void> {
    const remoteJid = msg.key.remoteJid ?? "";
    if (!remoteJid || remoteJid === "status@broadcast") return;

    const isGroup = remoteJid.endsWith("@g.us");
    const senderJid = isGroup ? msg.key.participant ?? "" : remoteJid;
    const senderDigits = senderJid.split("@")[0]?.replace(/\D/g, "") ?? "";

    if (config.whatsapp.ownerNumber && senderDigits === config.whatsapp.ownerNumber) {
      return;
    }

    const meta = this.extractMessageMeta(msg);
    const decision = this.engine.evaluate({
      platform: "whatsapp",
      chatId: remoteJid,
      userId: senderDigits || senderJid,
      userName: msg.pushName ?? undefined,
      isGroup,
      isForwarded: meta.isForwarded,
      text: meta.text,
      rawLength: meta.rawLength,
      vcardCount: meta.vcardCount,
      mentionCount: meta.mentionCount,
      timestamp: Date.now(),
    });

    if (decision.allowed) return;

    // 1. Always try to delete the offending message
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
