import assert from "node:assert/strict";
import test from "node:test";
import {
  detectCrash,
  detectFakeNumber,
  detectLink,
  detectMediaFlood,
  detectPhishing,
  detectSpam,
} from "../src/core/detectors.js";
import type { ProtectionSettings } from "../src/core/types.js";

const settings: ProtectionSettings = {
  antiCrash: true,
  antiSpam: true,
  antiMediaFlood: true,
  antiCall: true,
  antiLink: true,
  antiForward: false,
  antiRaid: true,
  antiFakeNumber: true,
  antiDelete: true,
  autoBlacklistOnCrash: true,
  callAction: "reject_and_block",
  maxWarnings: 3,
  spamWindowMs: 7000,
  spamMaxMessages: 4,
  mediaFloodWindowMs: 10000,
  mediaFloodMaxCount: 3,
  raidWindowMs: 15000,
  raidMaxJoins: 5,
  crashMaxChars: 500,
  crashMaxZeroWidth: 20,
  crashMaxCombining: 30,
  crashMaxEmojis: 25,
  crashMaxNewlines: 25,
  linkWhitelist: ["github.com", "youtube.com"],
  blockedWords: ["scamword"],
  fakeCountryPrefixes: ["212", "92"],
};

test("detectCrash allows normal Arabic/English messages", () => {
  const res = detectCrash({ text: "السلام عليكم، عامل إيه؟ Hello!" }, settings);
  assert.equal(res.violated, false);
});

test("detectCrash blocks oversized virtext payloads", () => {
  const res = detectCrash({ text: "a".repeat(600) }, settings);
  assert.equal(res.violated, true);
  assert.equal(res.type, "crash");
  assert.equal(res.severe, true);
});

test("detectCrash blocks zero-width / bidi crash bombs", () => {
  const res = detectCrash({ text: "hi" + "\u200B".repeat(30) }, settings);
  assert.equal(res.violated, true);
  assert.equal(res.type, "crash");
});

test("detectCrash blocks Braille lag-art bombs", () => {
  const res = detectCrash({ text: "⣿".repeat(50) }, settings);
  assert.equal(res.violated, true);
  assert.equal(res.type, "crash");
});

test("detectCrash blocks emoji bombs", () => {
  const res = detectCrash({ text: "🔥".repeat(30) }, settings);
  assert.equal(res.violated, true);
  assert.equal(res.type, "crash");
});

test("detectCrash blocks newline floods", () => {
  const res = detectCrash({ text: "x" + "\n".repeat(40) + "y" }, settings);
  assert.equal(res.violated, true);
  assert.equal(res.type, "crash");
});

test("detectCrash blocks structural anomalies and vCard bombs", () => {
  assert.equal(detectCrash({ text: "", hasStructuralAnomaly: true }, settings).violated, true);
  assert.equal(detectCrash({ text: "", vcardCount: 10 }, settings).violated, true);
});

test("detectSpam blocks message flooding and duplicates", () => {
  const state = { timestamps: [], mediaTimestamps: [], lastText: "", duplicateCount: 0 };
  const now = 10000;
  for (let i = 0; i < 4; i++) {
    assert.equal(detectSpam(`msg-${i}`, now + i * 200, settings, state).violated, false);
  }
  assert.equal(detectSpam("msg-4", now + 900, settings, state).violated, true);

  const dupState = { timestamps: [], mediaTimestamps: [], lastText: "", duplicateCount: 0 };
  assert.equal(detectSpam("hello spam", 1000, settings, dupState).violated, false);
  assert.equal(detectSpam("hello spam", 5000, settings, dupState).violated, false);
  assert.equal(detectSpam("hello spam", 10000, settings, dupState).violated, true);
});

test("detectMediaFlood blocks sticker/media spam", () => {
  const state = { timestamps: [], mediaTimestamps: [], lastText: "", duplicateCount: 0 };
  assert.equal(detectMediaFlood(1000, settings, state).violated, false);
  assert.equal(detectMediaFlood(2000, settings, state).violated, false);
  assert.equal(detectMediaFlood(3000, settings, state).violated, false);
  assert.equal(detectMediaFlood(4000, settings, state).violated, true);
});

test("detectPhishing catches IP grabbers and raw IP URLs", () => {
  assert.equal(detectPhishing("https://grabify.link/ABCD").violated, true);
  assert.equal(detectPhishing("http://192.168.1.5/login").violated, true);
  assert.equal(detectPhishing("https://github.com/user/repo").violated, false);
});

test("detectLink allows whitelisted links and blocks obfuscated invites", () => {
  assert.equal(detectLink("Check https://github.com/test", settings).violated, false);
  assert.equal(detectLink("Join https://chat.whatsapp.com/ABC123", settings).violated, true);
  assert.equal(detectLink("Join t . me/scam", settings).violated, true);
});

test("detectFakeNumber matches configured blocked prefixes", () => {
  assert.equal(detectFakeNumber("212612345678", settings).violated, true);
  assert.equal(detectFakeNumber("201012345678", settings).violated, false);
});
