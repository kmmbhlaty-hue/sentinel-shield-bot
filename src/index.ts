import { TelegramAdapter } from "./adapters/telegram.js";
import { WhatsAppAdapter } from "./adapters/whatsapp.js";
import { config } from "./config.js";
import { ProtectionEngine } from "./core/engine.js";
import { Store } from "./core/store.js";
import { logger } from "./logger.js";
import { startServer } from "./server.js";

async function main() {
  logger.info("Starting Sentinel Shield unified WhatsApp + Telegram protection bot...");

  const store = new Store(config.dataDir, config.defaultSettings);
  const engine = new ProtectionEngine(store);
  const whatsapp = new WhatsAppAdapter(store, engine);
  const telegram = new TelegramAdapter(store, engine, whatsapp);

  // Forward security alerts from both platforms to Telegram admins
  engine.onAlert(async (entry) => {
    await telegram.sendAlertEntry(entry);
  });

  // Forward WhatsApp QR code / pairing code to Telegram admins automatically
  whatsapp.setHooks({
    onQr: async (_qr, pngBuffer) => {
      await telegram.sendQrToAdmins(pngBuffer);
    },
    onPairingCode: async (code) => {
      await telegram.notifyAdmins(`🔑 كود ربط الواتساب (Pairing Code): ${code}`);
    },
    onStatusChange: async (status) => {
      if (status === "open") {
        await telegram.notifyAdmins("🟢 تم اتصال بوت الواتساب بنجاح!");
      }
    },
  });

  const server = startServer(store, telegram, whatsapp);

  await Promise.allSettled([telegram.start(), whatsapp.start()]);

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "Shutting down gracefully...");
    store.flushSync();
    await Promise.allSettled([telegram.stop(), whatsapp.stop()]);
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  logger.fatal({ err }, "Fatal startup error");
  process.exit(1);
});
