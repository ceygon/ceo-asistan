import { inspectButtonState, clickAutoNextTarget } from "./content/action_executor.js";

const MENU_SUMMARIZE = "copilot-summarize";
const MENU_FILL_FORM = "copilot-fill-form";
const MENU_ASK_SELECTION = "copilot-ask-selection";
const ALARM_AUTONEXT = "autonext-keepalive";

const autoNextJobs = new Map(); // tabId -> { tabId, active, keywords, loop, statusText, tabTitle, clickCount, lastClickAt, timerId }

function withTimeout(promise, ms = 5000, label = "İşlem") {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} zaman aşımı`)), ms))
  ]);
}

async function setupMenus() {
  try {
    await chrome.contextMenus.removeAll();
    chrome.contextMenus.create({
      id: MENU_SUMMARIZE,
      title: "CEO Asistan ile sayfayı analiz et",
      contexts: ["page", "frame"]
    });
    chrome.contextMenus.create({
      id: MENU_FILL_FORM,
      title: "CEO Asistan ile sayfadaki formu/soruları çöz",
      contexts: ["page", "frame"]
    });
    chrome.contextMenus.create({
      id: MENU_ASK_SELECTION,
      title: "CEO Asistan ile seçili metni sor",
      contexts: ["selection"]
    });
  } catch (err) {
    console.error("Menü hatası:", err);
  }
}

async function initPerTabSidePanelDefaults() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
    await chrome.sidePanel.setOptions({ enabled: false });
  } catch (err) {
    console.error("sidePanel varsayılan ayarı hatası:", err);
  }
}

function serializeJob(job) {
  if (!job) return null;
  return {
    tabId: job.tabId,
    active: Boolean(job.active),
    keywords: job.keywords || "Next, İleri, Devam, Continue, Sonraki, Submit",
    loop: Boolean(job.loop),
    statusText: job.statusText || "Hazır",
    tabTitle: job.tabTitle || "",
    clickCount: job.clickCount || 0
  };
}

async function persistJobs() {
  try {
    const activeList = Array.from(autoNextJobs.values())
      .filter((j) => j.active)
      .map(serializeJob);
    await chrome.storage.session.set({ autoNextJobs: activeList });
    if (activeList.length > 0) {
      await chrome.alarms.create(ALARM_AUTONEXT, { periodInMinutes: 0.5 });
    } else {
      await chrome.alarms.clear(ALARM_AUTONEXT);
    }
  } catch {
    // ignore
  }
}

function broadcastJobState(tabId, job) {
  try {
    chrome.runtime.sendMessage({
      type: "AUTONEXT_STATE",
      tabId,
      job: serializeJob(job)
    }).catch(() => {});
  } catch {
    // ignore
  }
}

function stopJob(tabId, reasonText = "Durduruldu") {
  const job = autoNextJobs.get(tabId);
  if (job?.timerId) {
    clearTimeout(job.timerId);
    job.timerId = null;
  }
  const finalJob = {
    ...(job || { tabId, keywords: "Next, İleri, Devam, Continue, Sonraki, Submit", loop: false, tabTitle: "", clickCount: 0 }),
    active: false,
    statusText: reasonText
  };
  autoNextJobs.delete(tabId);
  broadcastJobState(tabId, finalJob);
  persistJobs();
}

async function runAutoNextTick(tabId) {
  const job = autoNextJobs.get(tabId);
  if (!job || !job.active) return;

  let nextDelayMs = 600;
  try {
    let tabInfo;
    try {
      tabInfo = await withTimeout(chrome.tabs.get(tabId), 3000, "Sekme kontrolü");
    } catch {
      stopJob(tabId, "Sekme kapatıldı");
      return;
    }

    if (tabInfo?.title) {
      job.tabTitle = tabInfo.title;
    }

    if (tabInfo?.status === "loading") {
      job.statusText = "⏳ Sayfa yükleniyor…";
      broadcastJobState(tabId, job);
      nextDelayMs = 700;
      return;
    }

    const results = await withTimeout(
      chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: inspectButtonState,
        args: [{ textMatch: job.keywords }]
      }),
      5000,
      "Buton tarama"
    );

    if (!job.active) return;

    const frameMatches = (results || []).filter((r) => r?.result?.found);
    const readyMatch = frameMatches.find((r) => r.result.enabled) || null;
    const anyMatch = readyMatch || frameMatches[0] || null;

    if (readyMatch) {
      const now = Date.now();
      if (now - (job.lastClickAt || 0) < 1800) {
        job.statusText = `⏳ Geçiş bekleniyor ("${readyMatch.result.text}")`;
        broadcastJobState(tabId, job);
        nextDelayMs = 500;
        return;
      }

      job.statusText = `Tıklanıyor: "${readyMatch.result.text}"`;
      broadcastJobState(tabId, job);

      const targetScope =
        typeof readyMatch.frameId === "number"
          ? { tabId, frameIds: [readyMatch.frameId] }
          : { tabId };

      const clickRes = await withTimeout(
        chrome.scripting.executeScript({
          target: targetScope,
          func: clickAutoNextTarget
        }),
        5000,
        "Auto-Next tıklama"
      );

      if (!job.active) return;

      const outcome = clickRes?.[0]?.result;
      if (outcome?.ok) {
        job.lastClickAt = Date.now();
        job.clickCount = (job.clickCount || 0) + 1;
        if (!job.loop) {
          stopJob(tabId, `✓ Tıklandı: "${outcome.text || readyMatch.result.text}"`);
          return;
        }
        job.statusText = `✓ Tıklandı (#${job.clickCount}): "${outcome.text || readyMatch.result.text}" — sonraki bekleniyor`;
        broadcastJobState(tabId, job);
        nextDelayMs = 1500;
        return;
      }

      job.statusText = `⏳ Tekrar deneniyor: ${outcome?.message || "kilitli"}`;
      broadcastJobState(tabId, job);
      nextDelayMs = 600;
      return;
    }

    job.statusText = anyMatch ? `⏳ Kilitli: "${anyMatch.result.text}"` : "⏳ Buton aranıyor…";
    broadcastJobState(tabId, job);
  } catch (err) {
    if (job.active) {
      job.statusText = `⏳ Yeniden deneniyor (${err.message || "bekleme"})`;
      broadcastJobState(tabId, job);
      nextDelayMs = 800;
    }
  } finally {
    const current = autoNextJobs.get(tabId);
    if (current && current.active) {
      current.timerId = setTimeout(() => runAutoNextTick(tabId), nextDelayMs);
    }
  }
}

async function startJob({ tabId, keywords, loop }) {
  if (!tabId) return null;
  const old = autoNextJobs.get(tabId);
  if (old?.timerId) clearTimeout(old.timerId);

  let tabTitle = "";
  try {
    const t = await chrome.tabs.get(tabId);
    tabTitle = t?.title || t?.url || "";
  } catch {
    // ignore
  }

  const job = {
    tabId,
    active: true,
    keywords: keywords || "Next, İleri, Devam, Continue, Sonraki, Submit",
    loop: Boolean(loop),
    statusText: "İzleniyor…",
    tabTitle,
    clickCount: 0,
    lastClickAt: 0,
    timerId: null
  };
  autoNextJobs.set(tabId, job);
  await persistJobs();
  broadcastJobState(tabId, job);
  runAutoNextTick(tabId);
  return serializeJob(job);
}

chrome.runtime.onInstalled.addListener(async () => {
  await initPerTabSidePanelDefaults();
  await setupMenus();
});

chrome.runtime.onStartup.addListener(async () => {
  await initPerTabSidePanelDefaults();
});

chrome.action.onClicked.addListener((tab) => {
  if (!tab?.id) return;
  try {
    chrome.sidePanel.setOptions({
      tabId: tab.id,
      path: `sidepanel/sidepanel.html?tabId=${tab.id}`,
      enabled: true
    });
    chrome.sidePanel.open({ tabId: tab.id });
  } catch (err) {
    console.error("Yan panel açılamadı:", err);
  }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  let kind = null;
  if (info.menuItemId === MENU_SUMMARIZE) kind = "summarize";
  else if (info.menuItemId === MENU_FILL_FORM) kind = "solve_form";
  else if (info.menuItemId === MENU_ASK_SELECTION) kind = "ask_selection";
  if (!kind || !tab?.id) return;

  try {
    chrome.sidePanel.setOptions({
      tabId: tab.id,
      path: `sidepanel/sidepanel.html?tabId=${tab.id}`,
      enabled: true
    });
    chrome.sidePanel.open({ tabId: tab.id });

    const pendingAction = {
      id: crypto.randomUUID(),
      kind,
      selectionText: kind === "ask_selection" ? info.selectionText || "" : "",
      tabId: tab.id,
      createdAt: Date.now()
    };
    await chrome.storage.session.set({ [`pendingAction_${tab.id}`]: pendingAction });
    try {
      await chrome.runtime.sendMessage({ type: "COPILOT_PENDING_ACTION", tabId: tab.id, pendingAction });
    } catch {
      // Yan panel yeni açılıyorsa açılışta storage.session'dan okuyacak
    }
  } catch (err) {
    console.error("Bağlam menüsü hatası:", err);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (autoNextJobs.has(tabId)) {
    stopJob(tabId, "Sekme kapatıldı");
  }
  chrome.storage.session.remove(`pendingAction_${tabId}`).catch(() => {});
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== ALARM_AUTONEXT) return;
  if (autoNextJobs.size === 0) {
    try {
      const data = await chrome.storage.session.get("autoNextJobs");
      const saved = Array.isArray(data?.autoNextJobs) ? data.autoNextJobs : [];
      for (const item of saved) {
        if (item?.tabId && item.active && !autoNextJobs.has(item.tabId)) {
          startJob({ tabId: item.tabId, keywords: item.keywords, loop: item.loop });
        }
      }
    } catch {
      // ignore
    }
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return false;
  if (msg.type === "AUTONEXT_START") {
    startJob({ tabId: msg.tabId, keywords: msg.keywords, loop: msg.loop })
      .then((job) => sendResponse({ ok: true, job }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  if (msg.type === "AUTONEXT_STOP") {
    stopJob(msg.tabId, "Durduruldu");
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === "AUTONEXT_GET") {
    const job = autoNextJobs.get(msg.tabId);
    sendResponse({ ok: true, job: serializeJob(job) });
    return false;
  }
  return false;
});
