import { extractPageMap, clearCopilotOverlays } from "../content/dom_mapper.js";
import { executePageAction, inspectButtonState, insertIntoFocusedField, clickAutoNextTarget } from "../content/action_executor.js";
import { parseCopilotResponse, assessActionSafety } from "./action_protocol.js";

const HOST_NAME = "com.ceyhun.agy_copilot";
const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";

const SLASH_COMMANDS = [
  { cmd: "/ozet", desc: "Sayfayı 5 maddede özetle", prompt: "Bu sayfayı en fazla 5 net madde halinde özetle." },
  { cmd: "/cevir", desc: "Sayfayı/seçili metni Türkçeye çevir", prompt: "Bu sayfanın (varsa seçili metnin) özünü akıcı ve doğal Türkçeye çevir." },
  { cmd: "/form", desc: "Ekrandaki formu/soruları çöz", prompt: "Ekrandaki formu, soruları, radio seçeneklerini ve açılır menüleri analiz et; her alan/soru için en doğru değerleri doldur veya seç." },
  { cmd: "/hata", desc: "Ekrandaki hatayı analiz et", prompt: "Ekrandaki hata, uyarı veya sorun mesajını analiz et; olası kök nedenini ve net çözüm adımlarını yaz." },
  { cmd: "/yanit", desc: "E-posta/mesaj yanıt taslağı yaz", prompt: "Açık e-posta veya mesaja uygun, kısa ve profesyonel bir yanıt taslağı yaz." }
];

const state = {
  port: null,
  connected: false,
  mode: "confirm", // confirm | agent
  provider: "agy", // agy | ollama
  agyModels: [],
  ollamaModels: [],
  agyModel: "gemini-4-hydrogen-low",
  ollamaModel: "",
  ollamaUrl: DEFAULT_OLLAMA_URL,
  maxSteps: 12,
  theme: "dark",
  showBadges: false,
  running: false,
  abortAgent: false,
  history: [],
  lastScan: null,
  activeRunResolvers: new Map(),
  autoNext: {
    active: false,
    timerId: null,
    tabId: null,
    tabTitle: "",
    clickCount: 0,
    lastClickAt: 0
  }
};

const els = {
  bridgeDot: document.getElementById("bridgeDot"),
  pageBadge: document.getElementById("pageBadge"),
  badgesBtn: document.getElementById("badgesBtn"),
  newChatBtn: document.getElementById("newChatBtn"),
  themeBtn: document.getElementById("themeBtn"),
  settingsBtn: document.getElementById("settingsBtn"),
  settingsDrawer: document.getElementById("settingsDrawer"),
  closeSettingsBtn: document.getElementById("closeSettingsBtn"),
  ollamaUrlInput: document.getElementById("ollamaUrlInput"),
  maxStepsInput: document.getElementById("maxStepsInput"),
  saveSettingsBtn: document.getElementById("saveSettingsBtn"),
  autoNextToggleBtn: document.getElementById("autoNextToggleBtn"),
  autoNextDrawer: document.getElementById("autoNextDrawer"),
  closeAutoNextBtn: document.getElementById("closeAutoNextBtn"),
  autoNextKeywords: document.getElementById("autoNextKeywords"),
  autoNextLoopCheck: document.getElementById("autoNextLoopCheck"),
  autoNextTabInfo: document.getElementById("autoNextTabInfo"),
  autoNextStatus: document.getElementById("autoNextStatus"),
  autoNextStartBtn: document.getElementById("autoNextStartBtn"),
  shareAgyBtn: document.getElementById("shareAgyBtn"),
  solveFormBtn: document.getElementById("solveFormBtn"),
  chatStream: document.getElementById("chatStream"),
  emptyState: document.getElementById("emptyState"),
  activeTabTitle: document.getElementById("activeTabTitle"),
  noticeBar: document.getElementById("noticeBar"),
  slashMenu: document.getElementById("slashMenu"),
  promptInput: document.getElementById("promptInput"),
  provAgyBtn: document.getElementById("provAgyBtn"),
  provOllamaBtn: document.getElementById("provOllamaBtn"),
  modelSelect: document.getElementById("modelSelect"),
  refreshCatalogBtn: document.getElementById("refreshCatalogBtn"),
  stopBtn: document.getElementById("stopBtn"),
  sendBtn: document.getElementById("sendBtn")
};

function showNotice(msg, isError = true) {
  if (!msg) {
    els.noticeBar.hidden = true;
    els.noticeBar.textContent = "";
    return;
  }
  els.noticeBar.textContent = msg;
  els.noticeBar.style.borderColor = isError ? "var(--danger)" : "var(--ocean)";
  els.noticeBar.hidden = false;
}

function setBridgeStatus(kind, title) {
  els.bridgeDot.className = `dot ${kind}`;
  els.bridgeDot.title = title;
}

function setRunning(flag) {
  state.running = flag;
  els.sendBtn.hidden = flag;
  els.stopBtn.hidden = !flag;
  els.solveFormBtn.disabled = flag;
}

function applyTheme(theme) {
  state.theme = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", state.theme);
  els.themeBtn.textContent = state.theme === "dark" ? "☀" : "☾";
}

function setMode(mode) {
  const normalized = mode === "agent" ? "agent" : "confirm";
  state.mode = normalized;
  document.querySelectorAll(".mode-pill").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === normalized);
  });
  savePrefs();
}

function setProvider(provider) {
  state.provider = provider === "ollama" ? "ollama" : "agy";
  els.provAgyBtn.classList.toggle("active", state.provider === "agy");
  els.provOllamaBtn.classList.toggle("active", state.provider === "ollama");
  populateModelSelect();
  savePrefs();
}

function populateModelSelect() {
  const select = els.modelSelect;
  select.replaceChildren();
  const list = state.provider === "ollama" ? state.ollamaModels : state.agyModels;

  if (!list.length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = state.provider === "ollama" ? "Ollama modeli bulunamadı" : "AGY modeli yok";
    select.appendChild(opt);
    return;
  }

  for (const m of list) {
    const opt = document.createElement("option");
    opt.value = m.id;
    opt.textContent = m.label || m.id;
    select.appendChild(opt);
  }

  const preferred = state.provider === "ollama" ? state.ollamaModel : state.agyModel;
  if (preferred && list.some((m) => m.id === preferred)) {
    select.value = preferred;
  } else {
    select.value = list[0].id;
    if (state.provider === "ollama") state.ollamaModel = list[0].id;
    else state.agyModel = list[0].id;
  }
}

async function savePrefs() {
  try {
    await chrome.storage.local.set({
      copilotPrefs: {
        mode: state.mode,
        provider: state.provider,
        agyModel: state.agyModel,
        ollamaModel: state.ollamaModel,
        ollamaUrl: state.ollamaUrl,
        maxSteps: state.maxSteps,
        theme: state.theme
      }
    });
  } catch {
    // ignore
  }
}

async function loadPrefs() {
  try {
    const data = await chrome.storage.local.get("copilotPrefs");
    const p = data?.copilotPrefs;
    if (!p) return;
    if (p.mode) setMode(p.mode);
    if (p.agyModel) state.agyModel = p.agyModel;
    if (p.ollamaModel) state.ollamaModel = p.ollamaModel;
    if (p.ollamaUrl) {
      state.ollamaUrl = p.ollamaUrl;
      els.ollamaUrlInput.value = p.ollamaUrl;
    }
    if (p.maxSteps) {
      state.maxSteps = Math.max(1, Math.min(25, Number(p.maxSteps) || 12));
      els.maxStepsInput.value = String(state.maxSteps);
    }
    if (p.theme) applyTheme(p.theme);
    if (p.provider) state.provider = p.provider;
  } catch {
    // ignore
  }
}

function connectNativeHost() {
  try {
    const port = chrome.runtime.connectNative(HOST_NAME);
    state.port = port;
    port.onMessage.addListener(handleHostMessage);
    port.onDisconnect.addListener(() => {
      state.connected = false;
      state.port = null;
      const errMsg = chrome.runtime.lastError?.message || "Native host bağlantısı kesildi.";
      setBridgeStatus("dot-err", errMsg);
      showNotice(`Köprü kesildi: ${errMsg}`);
      for (const [, entry] of state.activeRunResolvers) {
        entry.reject(new Error(errMsg));
      }
      state.activeRunResolvers.clear();
      setRunning(false);
    });
    port.postMessage({ type: "ping", requestId: "init-ping" });
    requestCatalog();
  } catch (err) {
    setBridgeStatus("dot-err", String(err));
    showNotice(`Native host başlatılamadı: ${err.message || err}`);
  }
}

function requestCatalog() {
  if (!state.port) return;
  state.port.postMessage({
    type: "catalog",
    requestId: `cat-${Date.now()}`,
    ollamaUrl: state.ollamaUrl
  });
}

function handleHostMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  const rid = msg.requestId;

  if (msg.type === "pong") {
    state.connected = true;
    setBridgeStatus("dot-ok", `Native Host v${msg.version} bağlı`);
    return;
  }

  if (msg.type === "catalog") {
    state.agyModels = msg.agy?.ok ? (msg.agy.models || []) : [];
    state.ollamaModels = msg.ollama?.ok ? (msg.ollama.models || []) : [];
    setProvider(state.provider);
    if (!msg.agy?.ok && !msg.ollama?.ok) {
      showNotice("Hem AGY hem Ollama model listesi alınamadı. Ayarları kontrol edin.");
    } else {
      showNotice("");
    }
    return;
  }

  const pending = rid ? state.activeRunResolvers.get(rid) : null;
  if (msg.type === "shared_to_agy") {
    if (pending) {
      state.activeRunResolvers.delete(rid);
      pending.resolve(msg);
    }
    return;
  }

  if (!pending) return;

  if (msg.type === "status") {
    pending.onStatus?.(msg.status);
  } else if (msg.type === "delta") {
    pending.onDelta?.(msg.text || "");
  } else if (msg.type === "final") {
    pending.finalText = msg.text ?? pending.finalText;
  } else if (msg.type === "done") {
    state.activeRunResolvers.delete(rid);
    pending.resolve(pending.finalText);
  } else if (msg.type === "error") {
    state.activeRunResolvers.delete(rid);
    pending.reject(new Error(msg.message || "Bilinmeyen hata"));
  }
}

function renderSafeMarkdown(container, text) {
  container.replaceChildren();
  const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
  let inCode = false;
  let codeLines = [];
  let ul = null;

  const flushUl = () => {
    if (ul) {
      container.appendChild(ul);
      ul = null;
    }
  };

  const appendInline = (parent, line) => {
    const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    for (const part of parts) {
      if (!part) continue;
      if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
        const strong = document.createElement("strong");
        strong.textContent = part.slice(2, -2);
        parent.appendChild(strong);
      } else if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
        const code = document.createElement("code");
        code.className = "md-code";
        code.textContent = part.slice(1, -1);
        parent.appendChild(code);
      } else {
        parent.appendChild(document.createTextNode(part));
      }
    }
  };

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      flushUl();
      if (!inCode) {
        inCode = true;
        codeLines = [];
      } else {
        const pre = document.createElement("pre");
        pre.className = "md-pre";
        pre.textContent = codeLines.join("\n");
        container.appendChild(pre);
        inCode = false;
        codeLines = [];
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    if (bullet) {
      if (!ul) {
        ul = document.createElement("ul");
        ul.className = "md-ul";
      }
      const li = document.createElement("li");
      appendInline(li, bullet[1]);
      ul.appendChild(li);
      continue;
    }
    flushUl();
    if (!line.trim()) continue;
    const p = document.createElement("p");
    p.className = "md-p";
    appendInline(p, line);
    container.appendChild(p);
  }
  flushUl();
  if (inCode && codeLines.length) {
    const pre = document.createElement("pre");
    pre.className = "md-pre";
    pre.textContent = codeLines.join("\n");
    container.appendChild(pre);
  }
}

function appendUserBubble(text) {
  if (els.emptyState) els.emptyState.hidden = true;
  const div = document.createElement("div");
  div.className = "msg msg-user";
  div.textContent = text;
  els.chatStream.appendChild(div);
  els.chatStream.scrollTop = els.chatStream.scrollHeight;
}

function createAssistantBubble(metaText) {
  if (els.emptyState) els.emptyState.hidden = true;
  const wrap = document.createElement("div");
  wrap.className = "msg msg-assistant";
  const meta = document.createElement("div");
  meta.className = "msg-meta";
  meta.textContent = metaText;
  const body = document.createElement("div");
  body.textContent = "Düşünüyor…";
  wrap.appendChild(meta);
  wrap.appendChild(body);
  els.chatStream.appendChild(wrap);
  els.chatStream.scrollTop = els.chatStream.scrollHeight;
  return { wrap, meta, body };
}

function attachReplyActions(bubbleWrap, rawText) {
  const clean = String(rawText || "").trim();
  if (!clean) return;
  const old = bubbleWrap.querySelector(".msg-actions");
  if (old) old.remove();

  const bar = document.createElement("div");
  bar.className = "msg-actions";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "msg-act-btn";
  copyBtn.textContent = "📋 Kopyala";
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(clean);
      copyBtn.textContent = "✓ Kopyalandı";
      setTimeout(() => {
        copyBtn.textContent = "📋 Kopyala";
      }, 1500);
    } catch (err) {
      showNotice(`Kopyalanamadı: ${err.message || err}`);
    }
  });

  const insertBtn = document.createElement("button");
  insertBtn.type = "button";
  insertBtn.className = "msg-act-btn";
  insertBtn.textContent = "↳ Kutuya Yaz";
  insertBtn.addEventListener("click", async () => {
    try {
      const tab = await getActiveTab();
      if (!tab?.id) return;
      const res = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: insertIntoFocusedField,
        args: [clean]
      });
      const out = res?.[0]?.result;
      showNotice(out?.message || "Tamamlandı.", !(out?.ok));
    } catch (err) {
      showNotice(`Kutuya yazılamadı: ${err.message || err}`);
    }
  });

  bar.appendChild(copyBtn);
  bar.appendChild(insertBtn);
  bubbleWrap.appendChild(bar);
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

async function refreshTabHeader() {
  const tab = await getActiveTab();
  if (tab && els.activeTabTitle) {
    els.activeTabTitle.textContent = tab.title || tab.url || "Aktif sekme";
  }
}

async function scanActiveTab(showBadges = state.showBadges) {
  const tab = await getActiveTab();
  if (!tab?.id || !/^https?:|^file:/i.test(tab.url || "")) {
    return {
      ok: false,
      error: "Bu sekme taranabilir bir web sayfası değil (http/https/file).",
      title: tab?.title || "",
      url: tab?.url || "",
      visibleText: "",
      elements: [],
      safetyFlags: {}
    };
  }

  let results;
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: extractPageMap,
      args: [{ showBadges, maxElements: 280, maxTextChars: 14000 }]
    });
  } catch (err) {
    const rawMsg = String(err?.message || err || "");
    const friendly = rawMsg.includes("file://")
      ? 'Yerel dosya (file://) okumak için eklenti ayrıntılarından "Dosya URL\'lerine erişime izin ver / Allow access to file URLs" anahtarını açın (veya sayfayı http://127.0.0.1:8765 üzerinden açın).'
      : rawMsg || "Sayfa betiği çalıştırılamadı.";
    return {
      ok: false,
      error: friendly,
      title: tab.title || "",
      url: tab.url || "",
      visibleText: "",
      elements: [],
      safetyFlags: {}
    };
  }

  const frames = (results || []).map((r) => r?.result).filter((r) => r && r.ok);
  if (!frames.length) {
    return { ok: false, error: "Sayfa içeriği okunamadı.", title: tab.title, url: tab.url, visibleText: "", elements: [], safetyFlags: {} };
  }

  const main = frames.find((f) => !f.isFrame) || frames[0];
  let mergedText = main.visibleText || "";
  const mergedElements = [...(main.elements || [])];

  for (const fr of frames) {
    if (fr === main) continue;
    if (fr.visibleText) mergedText += `\n\n[Alt Çerçeve]\n${fr.visibleText}`;
    if (Array.isArray(fr.elements)) {
      for (const el of fr.elements) {
        if (mergedElements.length < 220) mergedElements.push(el);
      }
    }
  }

  const snapshot = {
    ok: true,
    tabId: tab.id,
    windowId: tab.windowId,
    title: main.title || tab.title || "",
    url: main.url || tab.url || "",
    selectionText: main.selectionText || "",
    visibleText: mergedText.slice(0, 14000),
    elements: mergedElements,
    safetyFlags: main.safetyFlags || {}
  };
  state.lastScan = snapshot;
  els.pageBadge.textContent = `${mergedElements.length} öğe`;
  return snapshot;
}

async function toggleBadges() {
  state.showBadges = !state.showBadges;
  els.badgesBtn.setAttribute("aria-pressed", String(state.showBadges));
  const tab = await getActiveTab();
  if (!tab?.id) return;
  if (state.showBadges) {
    await scanActiveTab(true);
  } else {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: clearCopilotOverlays
    });
  }
}

function callModel({ mode, prompt, pageContext, newChat = false, onStatus, onDelta }) {
  if (!state.port) {
    return Promise.reject(new Error("Native Host bağlı değil."));
  }
  const model = state.provider === "ollama" ? state.ollamaModel : state.agyModel;
  if (!model) {
    return Promise.reject(new Error("Seçili sağlayıcıda aktif model yok."));
  }

  const rid = `req-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`;
  return new Promise((resolve, reject) => {
    state.activeRunResolvers.set(rid, {
      resolve,
      reject,
      onStatus,
      onDelta,
      finalText: ""
    });
    state.port.postMessage({
      type: "run",
      requestId: rid,
      provider: state.provider,
      model,
      mode,
      prompt,
      pageContext,
      history: state.history.slice(-8),
      ollamaUrl: state.ollamaUrl,
      newChat
    });
  });
}

function describeAction(act) {
  const t = act.type;
  const target = act.id ? `#${act.id}` : "";
  const txt = act.text ? `"${String(act.text).slice(0, 30)}"` : "";
  const val = act.value ? `"${String(act.value).slice(0, 30)}"` : "";
  const match = act.textMatch ? `"${String(act.textMatch).slice(0, 30)}"` : "";
  if (t === "navigate") return `Siteye git: ${act.url}`;
  if (t === "open_tab") return `Yeni sekmede aç: ${act.url}`;
  if (t === "go_back") return "Geri git";
  if (t === "click") return `Tıkla ${target} ${match}`.trim();
  if (t === "type") return `Yaz${act.submit ? " & Ara" : ""} ${target}: ${txt}`;
  if (t === "press_key") return `Tuşa bas (${act.key || "Enter"}) ${target}`.trim();
  if (t === "select") return `Seç ${target}: ${val || match}`;
  if (t === "check") return `${act.checked === false ? "Kaldır" : "İşaretle"} ${target} ${match}`.trim();
  if (t === "wait_until_enabled") return `Aktif olana kadar bekle & bas (${target || match || "Next"})`;
  if (t === "wait_ms") return `Bekle (${act.ms || 1000} ms)`;
  if (t === "scroll") return `Kaydır (${act.direction || "down"})`;
  if (t === "highlight") return `Vurgula ${target}`;
  return t;
}

async function waitForTabComplete(tabId, timeoutMs = 15000) {
  const started = Date.now();
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(onUpd);
      clearInterval(poller);
      clearTimeout(timer);
      resolve();
    };
    const onUpd = (updatedId, info) => {
      if (updatedId === tabId && info.status === "complete") {
        finish();
      }
    };
    chrome.tabs.onUpdated.addListener(onUpd);
    const poller = setInterval(async () => {
      try {
        const t = await chrome.tabs.get(tabId);
        if (t?.status === "complete" && Date.now() - started > 300) {
          finish();
        }
      } catch {
        finish();
      }
    }, 350);
    const timer = setTimeout(finish, timeoutMs);
  });
  await new Promise((r) => setTimeout(r, 500));
}

async function waitUntilButtonEnabled(tabId, action, statusCb) {
  const timeoutMs = Math.min(600_000, Math.max(5_000, (Number(action.timeoutSec) || 180) * 1000));
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (state.abortAgent) return { ok: false, message: "Kullanıcı tarafından durduruldu." };
    const res = await chrome.scripting.executeScript({
      target: { tabId },
      func: inspectButtonState,
      args: [{ id: action.id, textMatch: action.textMatch || "Next,İleri,Devam,Continue,Sonraki" }]
    });
    const info = res?.[0]?.result;
    if (info?.found && info.enabled) {
      statusCb?.(`Aktif: "${info.text}"`);
      if (action.thenClick !== false) {
        const clickRes = await chrome.scripting.executeScript({
          target: { tabId },
          func: executePageAction,
          args: [{ type: "click", id: info.id || action.id, textMatch: action.textMatch, reason: "Süre doldu" }]
        });
        return clickRes?.[0]?.result || { ok: true, message: `"${info.text}" tıklandı.` };
      }
      return { ok: true, message: `"${info.text}" aktifleşti.` };
    }
    const elapsed = Math.round((Date.now() - started) / 1000);
    statusCb?.(info?.found ? `Bekleniyor: "${info.text}" (${elapsed}sn)` : `Buton aranıyor… (${elapsed}sn)`);
    await new Promise((r) => setTimeout(r, 500));
  }
  return { ok: false, message: "Zaman aşımı: hedef buton aktifleşmedi." };
}

async function executeActionList(tabId, actions, itemRows, statusSummaryCb) {
  let currentTabId = tabId;
  if (state.showBadges) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: currentTabId, allFrames: true },
        func: clearCopilotOverlays
      });
    } catch {
      // ignore
    }
  }
  const logs = [];
  for (let i = 0; i < actions.length; i += 1) {
    if (state.abortAgent) {
      logs.push("İşlem durduruldu.");
      break;
    }
    const act = actions[i];
    const row = itemRows[i];
    if (row) {
      row.statusEl.textContent = "⏳";
      row.statusEl.className = "act-status running";
    }

    let outcome;
    if (act.type === "navigate") {
      statusSummaryCb?.(`Açılıyor: ${act.url}`);
      await chrome.tabs.update(currentTabId, { url: act.url });
      await waitForTabComplete(currentTabId);
      outcome = { ok: true, message: `Sayfa yüklendi: ${act.url}` };
    } else if (act.type === "open_tab") {
      statusSummaryCb?.(`Yeni sekme: ${act.url}`);
      const created = await chrome.tabs.create({ url: act.url, active: true });
      if (created?.id) {
        currentTabId = created.id;
        await waitForTabComplete(currentTabId);
      }
      outcome = { ok: true, message: `Yeni sekme açıldı: ${act.url}` };
    } else if (act.type === "go_back") {
      statusSummaryCb?.("Önceki sayfaya dönülüyor…");
      await chrome.tabs.goBack(currentTabId);
      await waitForTabComplete(currentTabId);
      outcome = { ok: true, message: "Önceki sayfaya dönüldü." };
    } else if (act.type === "wait_until_enabled") {
      outcome = await waitUntilButtonEnabled(currentTabId, act, (txt) => {
        if (row) row.detailEl.textContent = txt;
        statusSummaryCb?.(txt);
      });
    } else {
      const execRes = await chrome.scripting.executeScript({
        target: { tabId: currentTabId },
        func: executePageAction,
        args: [act]
      });
      outcome = execRes?.[0]?.result || { ok: false, message: "Eylem sonucu alınamadı." };

      if (
        outcome.ok &&
        (act.type === "click" || (act.type === "type" && act.submit) || (act.type === "press_key" && (act.key || "Enter") === "Enter"))
      ) {
        await new Promise((r) => setTimeout(r, 350));
        const activeNow = await getActiveTab();
        if (activeNow?.id) {
          if (activeNow.id !== currentTabId || activeNow.status === "loading") {
            currentTabId = activeNow.id;
            await waitForTabComplete(currentTabId);
          }
        }
      }
    }

    if (row) {
      row.statusEl.textContent = outcome.ok ? "✓" : "✕";
      row.statusEl.className = `act-status ${outcome.ok ? "done" : "failed"}`;
      if (outcome.message) row.detailEl.textContent = outcome.message;
    }
    logs.push(`${describeAction(act)} -> ${outcome.ok ? "OK" : "HATA"}: ${outcome.message || ""}`);
    await new Promise((r) => setTimeout(r, 220));
  }
  return logs;
}

function renderActionCard(parentWrap, parsed, safety, tabId, autoExecute) {
  const card = document.createElement("div");
  card.className = "action-card";

  const head = document.createElement("div");
  head.className = "action-card-title";
  const titleSpan = document.createElement("span");
  titleSpan.textContent = `Planlanan Eylemler (${parsed.actions.length})`;
  const stateSpan = document.createElement("span");
  stateSpan.textContent = autoExecute ? "Uygulanıyor…" : "Onay bekliyor";
  head.appendChild(titleSpan);
  head.appendChild(stateSpan);
  card.appendChild(head);

  if (safety.requiresManualApproval) {
    const warn = document.createElement("div");
    warn.className = "safety-banner";
    warn.textContent = `⚠️ Güvenlik Kontrolü: ${safety.reasons.join(" ")}`;
    card.appendChild(warn);
  }

  const list = document.createElement("div");
  list.className = "action-list";
  const itemRows = parsed.actions.map((act) => {
    const item = document.createElement("div");
    item.className = "action-item";
    const statusEl = document.createElement("span");
    statusEl.className = "act-status pending";
    statusEl.textContent = "•";
    const textWrap = document.createElement("div");
    const mainTxt = document.createElement("div");
    mainTxt.textContent = describeAction(act);
    const detailEl = document.createElement("div");
    detailEl.style.color = "var(--muted)";
    detailEl.style.fontSize = "11px";
    detailEl.textContent = act.reason || "";
    textWrap.appendChild(mainTxt);
    if (act.reason) textWrap.appendChild(detailEl);
    item.appendChild(statusEl);
    item.appendChild(textWrap);
    list.appendChild(item);
    return { statusEl, detailEl };
  });
  card.appendChild(list);

  if (!autoExecute) {
    const controls = document.createElement("div");
    controls.className = "action-card-controls";
    const cancelBtn = document.createElement("button");
    cancelBtn.className = "secondary-btn";
    cancelBtn.type = "button";
    cancelBtn.textContent = "İptal";

    const applyBtn = document.createElement("button");
    applyBtn.className = "primary-btn";
    applyBtn.type = "button";
    applyBtn.textContent = "▶ Uygula";

    cancelBtn.addEventListener("click", () => {
      stateSpan.textContent = "İptal edildi";
      controls.remove();
    });
    applyBtn.addEventListener("click", async () => {
      applyBtn.disabled = true;
      cancelBtn.disabled = true;
      stateSpan.textContent = "Uygulanıyor…";
      setRunning(true);
      state.abortAgent = false;
      await executeActionList(tabId, parsed.actions, itemRows, (s) => {
        stateSpan.textContent = s;
      });
      stateSpan.textContent = "Tamamlandı";
      controls.remove();
      setRunning(false);
      await scanActiveTab(state.showBadges);
    });
    controls.appendChild(cancelBtn);
    controls.appendChild(applyBtn);
    card.appendChild(controls);
  }

  parentWrap.appendChild(card);
  els.chatStream.scrollTop = els.chatStream.scrollHeight;
  return { card, stateSpan, itemRows };
}

async function handleSendPrompt(overridePrompt = null, overrideMode = null) {
  if (state.running) return;
  const userText = (overridePrompt ?? els.promptInput.value).trim();
  if (!userText) return;
  if (!overridePrompt) els.promptInput.value = "";

  if (overrideMode && overrideMode !== state.mode) {
    setMode(overrideMode);
  }

  showNotice("");
  appendUserBubble(userText);
  state.history.push({ role: "user", content: userText });

  state.abortAgent = false;
  setRunning(true);

  const activeModel = state.provider === "ollama" ? state.ollamaModel : state.agyModel;
  const provTag = `${state.provider === "ollama" ? "🦙" : "☁️"} ${activeModel || "?"}`;

  try {
    // Confirm veya Agent modu (soru sorulursa doğrudan metin yanıtı üretir, aksiyon gerekirse kart çıkarır)
    const maxLoops = state.mode === "agent" ? state.maxSteps : 1;
    let stepPrompt = userText;
    let lastLogs = [];

    for (let step = 1; step <= maxLoops; step += 1) {
      if (state.abortAgent) break;
      const scan = await scanActiveTab(state.showBadges);
      if (!scan.ok) {
        const b = createAssistantBubble(`${provTag} • Hata`);
        b.body.textContent = scan.error || "Sayfa taranamadı.";
        break;
      }

      const stepLabel = state.mode === "agent" ? `Otonom ${step}/${maxLoops}` : "Onaylı";
      const bubble = createAssistantBubble(`${provTag} • ${stepLabel}`);
      bubble.body.textContent = "Sayfa analiz ediliyor…";

      const effectivePrompt =
        step === 1
          ? stepPrompt
          : `Ana hedef: "${userText}"\nÖnceki adımda yapılanlar:\n${lastLogs.join("\n")}\nGüncel sayfayı kontrol et ve hedef tamamlanmadıysa sıradaki adımları planla; bittiyse done: true döndür.`;

      const raw = await callModel({
        mode: state.mode,
        prompt: effectivePrompt,
        pageContext: scan,
        newChat: step === 1,
        onStatus: (st) => {
          bubble.body.textContent = st === "thinking" ? "Planlanıyor (düşünüyor)…" : "Model yanıtlıyor…";
        }
      });

      const parsed = parseCopilotResponse(raw);
      if (!parsed.ok) {
        const msgText = parsed.reply || parsed.error;
        renderSafeMarkdown(bubble.body, msgText);
        attachReplyActions(bubble.wrap, msgText);
        state.history.push({ role: "assistant", content: msgText });
        break;
      }

      const shownReply = parsed.reply || parsed.thought || "Eylem planı hazır.";
      renderSafeMarkdown(bubble.body, shownReply);
      attachReplyActions(bubble.wrap, shownReply);
      state.history.push({ role: "assistant", content: shownReply });

      if (!parsed.actions.length) {
        break;
      }

      const safety = assessActionSafety(parsed.actions, scan.elements, scan.safetyFlags);
      const shouldAutoRun = state.mode === "agent" && !parsed.needsConfirmation && !safety.requiresManualApproval;
      const cardUi = renderActionCard(bubble.wrap, parsed, safety, scan.tabId, shouldAutoRun);

      if (!shouldAutoRun) {
        // Onay modunda veya güvenlik kapısında kullanıcıdan buton tıkı beklenir
        break;
      }

      lastLogs = await executeActionList(scan.tabId, parsed.actions, cardUi.itemRows, (s) => {
        cardUi.stateSpan.textContent = s;
      });
      cardUi.stateSpan.textContent = "Tamamlandı";

      if (parsed.done || state.abortAgent) {
        break;
      }
      // Sayfa geçişi veya DOM güncellemesi için kısa bekleme
      await new Promise((r) => setTimeout(r, 900));
    }
  } catch (err) {
    const b = createAssistantBubble(`${provTag} • Hata`);
    b.body.textContent = `Hata: ${err.message || err}`;
    showNotice(err.message || String(err));
  } finally {
    setRunning(false);
    await refreshTabHeader();
  }
}

function stopCurrentRun() {
  state.abortAgent = true;
  if (state.port) {
    state.port.postMessage({ type: "cancel", requestId: `cancel-${Date.now()}` });
  }
  setRunning(false);
}

async function startNewChat() {
  stopCurrentRun();
  state.history = [];
  els.chatStream.replaceChildren();
  if (els.emptyState) {
    els.emptyState.hidden = false;
    els.chatStream.appendChild(els.emptyState);
  }
  if (state.port) {
    state.port.postMessage({ type: "reset_chat", requestId: `rst-${Date.now()}` });
  }
  await refreshTabHeader();
}

function withTimeout(promise, ms = 5000, label = "İşlem") {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} zaman aşımı`)), ms))
  ]);
}

function stopAutoNext(reasonText = "Durduruldu") {
  state.autoNext.active = false;
  if (state.autoNext.timerId) {
    clearTimeout(state.autoNext.timerId);
    state.autoNext.timerId = null;
  }
  state.autoNext.tabId = null;
  state.autoNext.tabTitle = "";
  els.autoNextStartBtn.textContent = "Başlat";
  els.autoNextStartBtn.classList.remove("danger");
  els.autoNextToggleBtn.classList.remove("running");
  els.autoNextTabInfo.hidden = true;
  els.autoNextTabInfo.textContent = "";
  els.autoNextStatus.textContent = reasonText;
}

async function autoNextTick() {
  if (!state.autoNext.active) return;
  let nextDelayMs = 600;
  try {
    const targetTabId = state.autoNext.tabId;
    if (!targetTabId) {
      stopAutoNext("Hedef sekme bulunamadı");
      return;
    }

    let tabInfo;
    try {
      tabInfo = await withTimeout(chrome.tabs.get(targetTabId), 3000, "Sekme kontrolü");
    } catch {
      stopAutoNext("Kilitli sekme kapatıldı");
      return;
    }

    if (tabInfo?.title) {
      state.autoNext.tabTitle = tabInfo.title;
      els.autoNextTabInfo.textContent = `📌 Kilitli sekme: ${tabInfo.title}`;
    }

    if (tabInfo?.status === "loading") {
      els.autoNextStatus.textContent = "⏳ Sayfa yükleniyor…";
      nextDelayMs = 700;
      return;
    }

    const kw = els.autoNextKeywords.value || "Next,İleri,Devam,Continue,Sonraki";
    const results = await withTimeout(
      chrome.scripting.executeScript({
        target: { tabId: targetTabId, allFrames: true },
        func: inspectButtonState,
        args: [{ textMatch: kw }]
      }),
      5000,
      "Buton tarama"
    );

    const frameMatches = (results || []).filter((r) => r?.result?.found);
    const readyMatch = frameMatches.find((r) => r.result.enabled) || null;
    const anyMatch = readyMatch || frameMatches[0] || null;

    if (readyMatch) {
      const now = Date.now();
      if (now - state.autoNext.lastClickAt < 1800) {
        els.autoNextStatus.textContent = `⏳ Geçiş bekleniyor ("${readyMatch.result.text}")`;
        nextDelayMs = 500;
        return;
      }

      els.autoNextStatus.textContent = `Tıklanıyor: "${readyMatch.result.text}"`;
      const targetScope =
        typeof readyMatch.frameId === "number"
          ? { tabId: targetTabId, frameIds: [readyMatch.frameId] }
          : { tabId: targetTabId };

      const clickRes = await withTimeout(
        chrome.scripting.executeScript({
          target: targetScope,
          func: clickAutoNextTarget
        }),
        5000,
        "Auto-Next tıklama"
      );

      const outcome = clickRes?.[0]?.result;
      if (outcome?.ok) {
        state.autoNext.lastClickAt = Date.now();
        state.autoNext.clickCount += 1;
        if (!els.autoNextLoopCheck.checked) {
          stopAutoNext(`✓ Tıklandı: "${outcome.text || readyMatch.result.text}"`);
          return;
        }
        els.autoNextStatus.textContent = `✓ Tıklandı (#${state.autoNext.clickCount}): "${outcome.text || readyMatch.result.text}" — sonraki bekleniyor`;
        nextDelayMs = 1500;
        return;
      }
      els.autoNextStatus.textContent = `⏳ Tekrar deneniyor: ${outcome?.message || "kilitli"}`;
      nextDelayMs = 600;
      return;
    }

    els.autoNextStatus.textContent = anyMatch
      ? `⏳ Kilitli: "${anyMatch.result.text}"`
      : "⏳ Buton aranıyor…";
  } catch (err) {
    els.autoNextStatus.textContent = `⏳ Yeniden deneniyor (${err.message || "bekleme"})`;
    nextDelayMs = 800;
  } finally {
    if (state.autoNext.active) {
      state.autoNext.timerId = setTimeout(autoNextTick, nextDelayMs);
    }
  }
}

async function toggleAutoNext() {
  if (state.autoNext.active) {
    stopAutoNext();
    return;
  }
  const tab = await getActiveTab();
  if (!tab?.id || !/^https?:|^file:/i.test(tab.url || "")) {
    els.autoNextStatus.textContent = "Bu sekmede Auto-Next çalışmaz (http/https/file olmalı).";
    return;
  }
  state.autoNext.active = true;
  state.autoNext.tabId = tab.id;
  state.autoNext.tabTitle = tab.title || tab.url || "Sekme";
  state.autoNext.clickCount = 0;
  state.autoNext.lastClickAt = 0;

  els.autoNextStartBtn.textContent = "Durdur";
  els.autoNextStartBtn.classList.add("danger");
  els.autoNextToggleBtn.classList.add("running");
  els.autoNextTabInfo.textContent = `📌 Kilitli sekme: ${state.autoNext.tabTitle}`;
  els.autoNextTabInfo.hidden = false;
  els.autoNextStatus.textContent = "İzleniyor (başka sekmeye geçebilirsiniz)…";
  autoNextTick();
}

async function consumePendingContextAction() {
  try {
    const data = await chrome.storage.session.get("pendingAction");
    const act = data?.pendingAction;
    if (!act) return;
    await chrome.storage.session.remove("pendingAction");
    if (act.kind === "summarize") {
      await handleSendPrompt("Bu sayfayı özetle ve ana noktaları çıkar.");
    } else if (act.kind === "solve_form") {
      await handleSendPrompt("Ekrandaki formu veya soruları oku, mantıklı seçenekleri işaretle/doldur.");
    } else if (act.kind === "ask_selection" && act.selectionText) {
      await handleSendPrompt(`Seçili metni analiz et ve açıkla:\n\n"${act.selectionText}"`);
    }
  } catch {
    // ignore
  }
}

function wireEvents() {
  document.querySelectorAll(".mode-pill").forEach((btn) => {
    btn.addEventListener("click", () => setMode(btn.dataset.mode));
  });

  els.provAgyBtn.addEventListener("click", () => setProvider("agy"));
  els.provOllamaBtn.addEventListener("click", () => setProvider("ollama"));

  els.modelSelect.addEventListener("change", () => {
    if (state.provider === "ollama") state.ollamaModel = els.modelSelect.value;
    else state.agyModel = els.modelSelect.value;
    savePrefs();
  });

  els.refreshCatalogBtn.addEventListener("click", () => {
    requestCatalog();
    showNotice("Model listesi yenileniyor…", false);
  });

  els.badgesBtn.addEventListener("click", toggleBadges);
  els.newChatBtn.addEventListener("click", startNewChat);
  els.themeBtn.addEventListener("click", () => {
    applyTheme(state.theme === "dark" ? "light" : "dark");
    savePrefs();
  });

  els.settingsBtn.addEventListener("click", () => {
    els.settingsDrawer.hidden = !els.settingsDrawer.hidden;
    if (!els.settingsDrawer.hidden) els.autoNextDrawer.hidden = true;
  });
  els.closeSettingsBtn.addEventListener("click", () => {
    els.settingsDrawer.hidden = true;
  });
  els.saveSettingsBtn.addEventListener("click", () => {
    state.ollamaUrl = els.ollamaUrlInput.value.trim() || DEFAULT_OLLAMA_URL;
    state.maxSteps = Math.max(1, Math.min(25, Number(els.maxStepsInput.value) || 12));
    savePrefs();
    requestCatalog();
    els.settingsDrawer.hidden = true;
    showNotice("Ayarlar kaydedildi, modeller yenileniyor…", false);
  });

  els.autoNextToggleBtn.addEventListener("click", () => {
    els.autoNextDrawer.hidden = !els.autoNextDrawer.hidden;
    if (!els.autoNextDrawer.hidden) els.settingsDrawer.hidden = true;
  });
  els.closeAutoNextBtn.addEventListener("click", () => {
    els.autoNextDrawer.hidden = true;
  });
  els.autoNextStartBtn.addEventListener("click", toggleAutoNext);

  els.shareAgyBtn.addEventListener("click", async () => {
    if (!state.port) {
      showNotice("Native Host bağlı değil.");
      return;
    }
    els.shareAgyBtn.disabled = true;
    showNotice("Ekran görüntüsü ve sayfa içeriği Antigravity'ye aktarılıyor…", false);
    try {
      const tab = await getActiveTab();
      if (tab?.id && state.showBadges) {
        try {
          await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: clearCopilotOverlays });
        } catch {
          // ignore
        }
      }
      const scan = await scanActiveTab(false);
      if (!scan.ok) {
        showNotice(scan.error || "Sayfa okunamadı.");
        return;
      }

      let screenshotDataUrl = "";
      if (tab?.windowId !== undefined) {
        try {
          screenshotDataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
        } catch {
          screenshotDataUrl = "";
        }
      }

      const rid = `share-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
      const res = await new Promise((resolve, reject) => {
        state.activeRunResolvers.set(rid, { resolve, reject });
        state.port.postMessage({
          type: "share_to_agy",
          requestId: rid,
          pageContext: scan,
          screenshotDataUrl
        });
      });

      const bubble = createAssistantBubble(`📤 Antigravity Köprüsü • ${res.timestamp || "Az önce"}`);
      renderSafeMarkdown(
        bubble.body,
        `Sayfa aktarıldı: **${scan.title || scan.url}** (${scan.elements.length} öğe${res.screenshotPath ? ", ekran görüntüsü dahil" : ""}).\n\nAntigravity sohbetinde **"AGY'ye gönderdim, bak"** demen yeterli.`
      );
      showNotice('✓ AGY\'ye gönderildi! Antigravity sohbetinde "AGY\'ye gönderdim bak" demen yeterli.', false);
    } catch (err) {
      showNotice(`AGY'ye gönderilemedi: ${err.message || err}`);
    } finally {
      els.shareAgyBtn.disabled = false;
      if (state.showBadges) scanActiveTab(true).catch(() => {});
    }
  });

  els.solveFormBtn.addEventListener("click", () => {
    handleSendPrompt(
      "Ekrandaki formu, soruları, radio seçeneklerini ve açılır menüleri analiz et; her alan/soru için en doğru değerleri doldur veya seç."
    );
  });

  document.querySelectorAll(".suggest-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      handleSendPrompt(btn.dataset.prompt, btn.dataset.mode || null);
    });
  });

  els.sendBtn.addEventListener("click", () => handleSendPrompt());
  els.stopBtn.addEventListener("click", stopCurrentRun);

  let slashActiveIdx = 0;
  let visibleSlashItems = [];

  const closeSlashMenu = () => {
    els.slashMenu.hidden = true;
    els.slashMenu.replaceChildren();
    visibleSlashItems = [];
  };

  const applySlashItem = (item) => {
    closeSlashMenu();
    els.promptInput.value = "";
    handleSendPrompt(item.prompt);
  };

  const renderSlashMenu = (filterText) => {
    const q = filterText.toLowerCase();
    visibleSlashItems = SLASH_COMMANDS.filter((c) => c.cmd.startsWith(q));
    if (!visibleSlashItems.length) {
      closeSlashMenu();
      return;
    }
    if (slashActiveIdx >= visibleSlashItems.length) slashActiveIdx = 0;
    els.slashMenu.replaceChildren();
    visibleSlashItems.forEach((item, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `slash-item${idx === slashActiveIdx ? " active" : ""}`;
      const left = document.createElement("span");
      left.className = "slash-cmd";
      left.textContent = item.cmd;
      const right = document.createElement("span");
      right.className = "slash-desc";
      right.textContent = item.desc;
      btn.appendChild(left);
      btn.appendChild(right);
      btn.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        applySlashItem(item);
      });
      els.slashMenu.appendChild(btn);
    });
    els.slashMenu.hidden = false;
  };

  els.promptInput.addEventListener("input", () => {
    const val = els.promptInput.value;
    if (val.startsWith("/") && !/\s/.test(val)) {
      slashActiveIdx = 0;
      renderSlashMenu(val);
    } else {
      closeSlashMenu();
    }
  });

  els.promptInput.addEventListener("keydown", (e) => {
    if (!els.slashMenu.hidden && visibleSlashItems.length) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        slashActiveIdx = (slashActiveIdx + 1) % visibleSlashItems.length;
        renderSlashMenu(els.promptInput.value);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        slashActiveIdx = (slashActiveIdx - 1 + visibleSlashItems.length) % visibleSlashItems.length;
        renderSlashMenu(els.promptInput.value);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        applySlashItem(visibleSlashItems[slashActiveIdx]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        closeSlashMenu();
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendPrompt();
    }
  });

  chrome.tabs.onActivated.addListener(() => {
    refreshTabHeader();
    scanActiveTab(state.showBadges).catch(() => {});
  });
  chrome.tabs.onUpdated.addListener((_tabId, info) => {
    if (info.status === "complete") {
      refreshTabHeader();
      scanActiveTab(state.showBadges).catch(() => {});
    }
  });
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "COPILOT_PENDING_ACTION") {
      consumePendingContextAction();
    }
  });
}

async function init() {
  await loadPrefs();
  applyTheme(state.theme);
  setProvider(state.provider);
  wireEvents();
  connectNativeHost();
  await refreshTabHeader();
  await scanActiveTab(false).catch(() => {});
  await consumePendingContextAction();
}

init();
