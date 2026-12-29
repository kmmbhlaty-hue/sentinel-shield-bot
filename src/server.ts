import express from "express";
import { config } from "./config.js";
import type { TelegramAdapter } from "./adapters/telegram.js";
import type { WhatsAppAdapter } from "./adapters/whatsapp.js";
import type { Store } from "./core/store.js";
import { logger } from "./logger.js";

export function startServer(
  store: Store,
  telegram: TelegramAdapter,
  whatsapp: WhatsAppAdapter,
) {
  const app = express();
  app.disable("x-powered-by");

  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      uptimeSeconds: Math.round(process.uptime()),
      telegram: telegram.getStatus(),
      whatsapp: {
        enabled: whatsapp.getStatus().enabled,
        status: whatsapp.getStatus().status,
        hasQr: whatsapp.getStatus().hasQr,
      },
      stats: store.getStats(),
    });
  });

  app.get("/", (_req, res) => {
    const wa = whatsapp.getStatus();
    const tg = telegram.getStatus();
    const stats = store.getStats();

    res.type("html").send(`<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Sentinel Shield Bot</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0f172a; color: #e2e8f0; margin: 0; padding: 32px 16px; }
    .card { max-width: 680px; margin: 0 auto; background: #1e293b; border-radius: 16px; padding: 24px; border: 1px solid #334155; }
    h1 { margin-top: 0; font-size: 1.5rem; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-top: 16px; }
    .box { background: #0f172a; padding: 14px; border-radius: 12px; border: 1px solid #334155; }
    .label { color: #94a3b8; font-size: 0.85rem; }
    .value { font-size: 1.2rem; font-weight: 700; margin-top: 4px; }
    a { color: #38bdf8; }
  </style>
</head>
<body>
  <div class="card">
    <h1>🛡️ Sentinel Shield Bot</h1>
    <p>بوت الحماية المشترك بين واتساب وتليجرام (Anti-Crash / Anti-Spam / Anti-Call / Anti-Link)</p>
    <div class="grid">
      <div class="box"><div class="label">WhatsApp</div><div class="value">${wa.status}</div></div>
      <div class="box"><div class="label">Telegram</div><div class="value">${tg.status}</div></div>
      <div class="box"><div class="label">الرسائل المفحوصة</div><div class="value">${stats.totalChecked}</div></div>
      <div class="box"><div class="label">هجمات Crash</div><div class="value">${stats.blockedCrash}</div></div>
      <div class="box"><div class="label">السبام</div><div class="value">${stats.blockedSpam}</div></div>
      <div class="box"><div class="label">المكالمات المرفوضة</div><div class="value">${stats.blockedCalls}</div></div>
    </div>
    <p style="margin-top:20px;">
      <a href="/health">/health</a> | <a href="/qr">WhatsApp QR</a>
    </p>
  </div>
</body>
</html>`);
  });

  app.get("/qr", (req, res) => {
    if (config.dashboardToken && req.query.token !== config.dashboardToken) {
      res.status(401).send("Unauthorized — append ?token=YOUR_DASHBOARD_TOKEN");
      return;
    }

    const wa = whatsapp.getStatus();
    if (wa.status === "open") {
      res.type("html").send(`<!doctype html><html lang="ar" dir="rtl"><body style="font-family:system-ui;background:#0f172a;color:#e2e8f0;text-align:center;padding:60px;"><h1>🟢 الواتساب متصل بالفعل!</h1></body></html>`);
      return;
    }

    if (!wa.qrDataUrl) {
      res.type("html").send(`<!doctype html><html lang="ar" dir="rtl"><head><meta http-equiv="refresh" content="5" /></head><body style="font-family:system-ui;background:#0f172a;color:#e2e8f0;text-align:center;padding:60px;"><h2>الحالة الحالية: ${wa.status}</h2><p>انتظر قليلاً وسيتم تحديث الصفحة تلقائياً...</p></body></html>`);
      return;
    }

    res.type("html").send(`<!doctype html><html lang="ar" dir="rtl"><head><meta http-equiv="refresh" content="15" /></head><body style="font-family:system-ui;background:#0f172a;color:#e2e8f0;text-align:center;padding:40px;"><h2>📱 امسح الـ QR لربط بوت الواتساب</h2><img src="${wa.qrDataUrl}" alt="WhatsApp QR" style="background:#fff;padding:16px;border-radius:12px;" /><p>WhatsApp → Linked Devices → Link a Device</p></body></html>`);
  });

  const server = app.listen(config.port, "0.0.0.0", () => {
    logger.info({ port: config.port }, "HTTP status & health server listening");
  });

  return server;
}
