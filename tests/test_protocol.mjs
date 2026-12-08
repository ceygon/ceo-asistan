import test from "node:test";
import assert from "node:assert/strict";
import { parseCopilotResponse, assessActionSafety, normalizeNavUrl } from "../extension/sidepanel/action_protocol.js";

test("parseCopilotResponse parses raw JSON action plan", () => {
  const raw = JSON.stringify({
    thought: "Formu dolduruyorum",
    reply: "Yanıtlar seçildi.",
    needs_confirmation: false,
    done: false,
    actions: [
      { type: "type", id: 1, text: "Ceyhun" },
      { type: "click", id: 4, textMatch: "Ankara" },
      { type: "select", id: 8, value: "Antalya" },
      { type: "wait_until_enabled", id: 12, textMatch: "Next", thenClick: true }
    ]
  });
  const res = parseCopilotResponse(raw);
  assert.equal(res.ok, true);
  assert.equal(res.actions.length, 4);
  assert.equal(res.done, false);
  assert.equal(res.actions[3].type, "wait_until_enabled");
});

test("parseCopilotResponse extracts fenced json and filters disallowed actions", () => {
  const raw = [
    "İşte planım:",
    "```json",
    '{"thought":"ok","reply":"Hazır","done":true,"actions":[{"type":"click","id":2},{"type":"run_shell","cmd":"whoami"}]}',
    "```",
    "Tamamdır."
  ].join("\n");
  const res = parseCopilotResponse(raw);
  assert.equal(res.ok, true);
  assert.equal(res.actions.length, 1);
  assert.equal(res.actions[0].type, "click");
});

test("parseCopilotResponse extracts JSON surrounded by noisy text", () => {
  const raw = 'Düşünce: merhaba {"reply":"Deneme","done":true,"actions":[{"type":"scroll","direction":"down"}]} bitiş';
  const res = parseCopilotResponse(raw);
  assert.equal(res.ok, true);
  assert.equal(res.actions[0].type, "scroll");
});

test("parseCopilotResponse returns ok=false on plain text", () => {
  const res = parseCopilotResponse("Sadece sohbet metni, JSON yok.");
  assert.equal(res.ok, false);
  assert.deepEqual(res.actions, []);
});

test("assessActionSafety flags password fields, sensitive buttons, and captcha", () => {
  const elements = [
    { id: 1, tag: "input", type: "password", label: "Parola" },
    { id: 2, tag: "button", label: "Hesabı Sil" }
  ];
  const actions = [
    { type: "type", id: 1, text: "1234" },
    { type: "click", id: 2, textMatch: "Hesabı Sil" }
  ];
  const safety = assessActionSafety(actions, elements, { hasCaptcha: true });
  assert.equal(safety.requiresManualApproval, true);
  assert.equal(safety.reasons.length, 3);
});

test("parseCopilotResponse supports navigate/open_tab/go_back/press_key and rejects unsafe URLs", () => {
  assert.equal(normalizeNavUrl("sozcu.com.tr"), "https://sozcu.com.tr/");
  assert.equal(normalizeNavUrl("javascript:alert(1)"), null);
  const raw = JSON.stringify({
    reply: "Sözcü açılıyor.",
    done: false,
    actions: [
      { type: "navigate", url: "sozcu.com.tr" },
      { type: "open_tab", url: "javascript:alert(1)" },
      { type: "press_key", id: 5, key: "Enter" },
      { type: "go_back" }
    ]
  });
  const res = parseCopilotResponse(raw);
  assert.equal(res.ok, true);
  assert.equal(res.actions.length, 3);
  assert.equal(res.actions[0].type, "navigate");
  assert.equal(res.actions[0].url, "https://sozcu.com.tr/");
  assert.equal(res.actions[1].type, "press_key");
  assert.equal(res.actions[2].type, "go_back");
});

test("assessActionSafety allows Add to Cart but blocks Checkout/Pay", () => {
  const safeCart = assessActionSafety(
    [{ type: "click", id: 10, textMatch: "Sepete Ekle" }],
    [{ id: 10, tag: "button", label: "Sepete Ekle" }],
    { hasCaptcha: false, hasPasswordField: false, hasPaymentHints: false }
  );
  assert.equal(safeCart.requiresManualApproval, false);

  const unsafePay = assessActionSafety(
    [{ type: "click", id: 11, textMatch: "Ödeme Yap" }],
    [{ id: 11, tag: "button", label: "Ödeme Yap" }],
    { hasCaptcha: false, hasPasswordField: false, hasPaymentHints: true }
  );
  assert.equal(unsafePay.requiresManualApproval, true);
});
