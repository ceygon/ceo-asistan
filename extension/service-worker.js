const MENU_SUMMARIZE = "copilot-summarize";
const MENU_FILL_FORM = "copilot-fill-form";
const MENU_ASK_SELECTION = "copilot-ask-selection";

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

chrome.runtime.onInstalled.addListener(async () => {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (err) {
    console.error("setPanelBehavior hatası:", err);
  }
  await setupMenus();
});

chrome.runtime.onStartup.addListener(async () => {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (err) {
    console.error("onStartup setPanelBehavior hatası:", err);
  }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  let kind = null;
  if (info.menuItemId === MENU_SUMMARIZE) kind = "summarize";
  else if (info.menuItemId === MENU_FILL_FORM) kind = "solve_form";
  else if (info.menuItemId === MENU_ASK_SELECTION) kind = "ask_selection";
  if (!kind) return;

  try {
    if (tab?.windowId !== undefined) {
      await chrome.sidePanel.open({ windowId: tab.windowId });
    }
    const pendingAction = {
      id: crypto.randomUUID(),
      kind,
      selectionText: kind === "ask_selection" ? info.selectionText || "" : "",
      tabId: tab?.id ?? null,
      createdAt: Date.now()
    };
    await chrome.storage.session.set({ pendingAction });
    try {
      await chrome.runtime.sendMessage({ type: "COPILOT_PENDING_ACTION", pendingAction });
    } catch {
      // Yan panel yeni açılıyorsa açılışta storage.session'dan okuyacak
    }
  } catch (err) {
    console.error("Bağlam menüsü hatası:", err);
  }
});
