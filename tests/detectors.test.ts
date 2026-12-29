import assert from "node:assert/strict";
import test from "node:test";
import { detectCrash, detectLink, detectSpam } from "../src/core/detectors.js";
import type { ProtectionSettings } from "../src/core/types.js";

const settings: ProtectionSettings = {
  antiCrash: true,
  antiSpam: true,
  antiCall: true,
  antiLink: true,
  antiForward: false,
  callAction: "reject_and_block",
  maxWarnings: 3,
  spamWindowMs: 7000,
  spamMaxMessages: 4,
  crashMaxChars: 500,
  crashMaxZeroWidth: 20,
  crashMaxCombining: 30,
  linkWhitelist: ["github.com", "youtube.com"],
  blockedWords: ["scamword"],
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

test("detectCrash blocks vCard bombs", () => {
  const res = detectCrash({ text: "", vcardCount: 12 }, settings);
  assert.equal(res.violated, true);
  assert.equal(res.type, "crash");
});

test("detectSpam blocks message flooding in time window", () => {
  const state = { timestamps: [], lastText: "", duplicateCount: 0 };
  const now = 10000;
  for (let i = 0; i < 4; i++) {
    assert.equal(detectSpam(`msg-${i}`, now + i * 200, settings, state).violated, false);
  }
  const fifth = detectSpam("msg-4", now + 900, settings, state);
  assert.equal(fifth.violated, true);
  assert.equal(fifth.type, "spam");
});

test("detectSpam blocks repeated identical messages", () => {
  const state = { timestamps: [], lastText: "", duplicateCount: 0 };
  assert.equal(detectSpam("hello spam", 1000, settings, state).violated, false);
  assert.equal(detectSpam("hello spam", 5000, settings, state).violated, false);
  const third = detectSpam("hello spam", 10000, settings, state);
  assert.equal(third.violated, true);
  assert.equal(third.type, "spam");
});

test("detectLink allows whitelisted links and blocks others", () => {
  assert.equal(detectLink("Check https://github.com/test", settings).violated, false);
  const blocked = detectLink("Join https://chat.whatsapp.com/ABC123", settings);
  assert.equal(blocked.violated, true);
  assert.equal(blocked.type, "link");
});
