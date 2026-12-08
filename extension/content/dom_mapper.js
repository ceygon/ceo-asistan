/**
 * Self-contained DOM mapper & Set-of-Mark overlay functions injected via chrome.scripting.executeScript.
 * CRITICAL: Every exported function MUST be completely self-contained with zero outer helper references.
 */

export function clearCopilotOverlays() {
  try {
    const layer = document.getElementById("agy-copilot-badge-layer");
    if (layer) layer.remove();
    const hl = document.getElementById("agy-copilot-highlight-layer");
    if (hl) hl.remove();
  } catch {
    // ignore
  }
  return { ok: true };
}

export function extractPageMap(options = {}) {
  const showBadges = Boolean(options?.showBadges);
  const maxElements = Number(options?.maxElements) || 280;
  const maxTextChars = Number(options?.maxTextChars) || 14000;

  const isFrame = typeof window !== "undefined" && window.top && window !== window.top;
  if (isFrame) {
    try {
      const hostFrame = window.frameElement;
      if (!hostFrame || window.top.location.origin !== window.location.origin) {
        return { ok: false, skipped: "cross-origin" };
      }
      const fr = hostFrame.getBoundingClientRect();
      if (fr.width < 120 || fr.height < 60) {
        return { ok: false, skipped: "tiny-frame" };
      }
    } catch {
      return { ok: false, skipped: "cross-origin" };
    }
  }

  const cleanStr = (v) => String(v || "").replace(/\s+/g, " ").trim();

  const isHiddenElement = (el) => {
    if (!el || el.nodeType !== 1) return true;
    if (el.hidden === true || el.getAttribute("aria-hidden") === "true") return true;
    const tag = String(el.tagName || "").toUpperCase();
    if (["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "TEMPLATE"].includes(tag)) return true;
    try {
      const st = window.getComputedStyle(el);
      if (!st) return false;
      if (st.display === "none" || st.visibility === "hidden" || st.visibility === "collapse") return true;
      if (st.opacity !== "" && parseFloat(st.opacity) === 0) return true;
    } catch {
      return false;
    }
    return false;
  };

  const hasVisibleBox = (el) => {
    if (!el || typeof el.getBoundingClientRect !== "function") return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };

  const findAssociatedLabel = (el) => {
    if (!el) return "";
    const ariaLabel = cleanStr(el.getAttribute("aria-label"));
    if (ariaLabel) return ariaLabel;

    const labelledBy = cleanStr(el.getAttribute("aria-labelledby"));
    if (labelledBy) {
      const parts = labelledBy
        .split(/\s+/)
        .map((id) => cleanStr(document.getElementById(id)?.innerText || document.getElementById(id)?.textContent))
        .filter(Boolean);
      if (parts.length) return parts.join(" ");
    }

    if (el.id) {
      try {
        const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (lbl) {
          const t = cleanStr(lbl.innerText || lbl.textContent);
          if (t) return t;
        }
      } catch {
        // ignore invalid escape
      }
    }

    const parentLabel = el.closest("label");
    if (parentLabel) {
      const clone = parentLabel.cloneNode(true);
      clone.querySelectorAll("input,select,textarea").forEach((n) => n.remove());
      const t = cleanStr(clone.textContent);
      if (t) return t;
    }

    const title = cleanStr(el.getAttribute("title"));
    if (title) return title;
    return "";
  };

  const findGroupLabel = (el) => {
    if (!el) return "";
    const fs = el.closest("fieldset");
    if (fs) {
      const legend = fs.querySelector("legend");
      if (legend) return cleanStr(legend.innerText || legend.textContent).slice(0, 120);
    }
    const rg = el.closest('[role="radiogroup"], [role="group"], .question, .form-group, .field');
    if (rg) {
      const lblId = cleanStr(rg.getAttribute("aria-labelledby"));
      if (lblId) {
        const ref = document.getElementById(lblId);
        if (ref) return cleanStr(ref.innerText || ref.textContent).slice(0, 120);
      }
      const heading = rg.querySelector("h1,h2,h3,h4,h5,legend,.question-title,.question-text,p");
      if (heading && !heading.contains(el)) {
        return cleanStr(heading.innerText || heading.textContent).slice(0, 120);
      }
    }
    return "";
  };

  const isDisabledElement = (el) => {
    if (!el) return false;
    if (el.disabled === true) return true;
    if (el.getAttribute("aria-disabled") === "true") return true;
    const cls = String(el.className || "").toLowerCase();
    if (/\b(disabled|is-disabled)\b/.test(cls)) return true;
    try {
      const st = window.getComputedStyle(el);
      if (st && st.pointerEvents === "none") return true;
    } catch {
      // ignore
    }
    return false;
  };

  // Önceki rozet katmanını temizle (metin çıkarımını kirletmesin)
  const oldLayer = document.getElementById("agy-copilot-badge-layer");
  if (oldLayer) oldLayer.remove();

  // Görünür metin çıkarımı
  const NOISE = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "TEMPLATE"]);
  const BLOCKS = new Set([
    "P", "DIV", "SECTION", "ARTICLE", "HEADER", "FOOTER", "MAIN", "ASIDE",
    "H1", "H2", "H3", "H4", "H5", "H6", "LI", "TR", "FIELDSET", "LEGEND", "FORM", "BR", "HR"
  ]);
  const textChunks = [];
  let charCount = 0;

  const walkText = (node) => {
    if (!node || charCount >= maxTextChars) return;
    if (node.nodeType === 3) {
      const val = String(node.nodeValue || "").replace(/\s+/g, " ");
      if (val.trim()) {
        textChunks.push(val);
        charCount += val.length;
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = String(node.tagName || "").toUpperCase();
    if (NOISE.has(tag)) return;
    if (node.id === "agy-copilot-badge-layer" || node.id === "agy-copilot-highlight-layer") return;
    if (isHiddenElement(node)) return;

    if (tag === "BR") {
      textChunks.push("\n");
      return;
    }
    const isBlock = BLOCKS.has(tag);
    if (isBlock) textChunks.push("\n");
    const kids = node.childNodes || [];
    for (let i = 0; i < kids.length; i += 1) {
      walkText(kids[i]);
      if (charCount >= maxTextChars) break;
    }
    if (tag === "TD" || tag === "TH") textChunks.push("\t");
    else if (isBlock) textChunks.push("\n");
  };

  if (document.body) walkText(document.body);
  const visibleText = textChunks
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, maxTextChars);

  // Etkileşimli elemanları topla
  const SELECTOR = [
    "button",
    "a[href]",
    "input",
    "textarea",
    "select",
    "summary",
    '[role="button"]',
    '[role="radio"]',
    '[role="checkbox"]',
    '[role="combobox"]',
    '[role="listbox"]',
    '[role="option"]',
    '[role="tab"]',
    '[role="switch"]',
    '[contenteditable="true"]',
    "[onclick]"
  ].join(",");

  const rawCandidates = Array.from(document.querySelectorAll(SELECTOR));
  const elements = [];
  const badgeSpecs = [];
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;

  // İki kademeli önceliklendirme: form kontrolleri/butonlar ve görünür alandaki linkler önce,
  // sayfa dışındaki ikincil linkler sonra alınır (Amazon/haber portallarında arama kutusu kaybolmasın).
  const tier1 = [];
  const tier2 = [];
  for (const el of rawCandidates) {
    if (el.closest("#agy-copilot-badge-layer, #agy-copilot-highlight-layer")) continue;
    const tag = String(el.tagName || "").toLowerCase();
    const type = String(el.getAttribute("type") || "").toLowerCase();
    if (tag === "input" && type === "hidden") continue;

    let visualEl = el;
    if (isHiddenElement(el) || !hasVisibleBox(el)) {
      if (tag === "input" && (type === "radio" || type === "checkbox")) {
        const lbl = el.closest("label") || (el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null);
        if (!lbl || isHiddenElement(lbl) || !hasVisibleBox(lbl)) continue;
        visualEl = lbl;
      } else {
        continue;
      }
    }

    const rect = visualEl.getBoundingClientRect();
    const inViewport = rect.bottom >= 0 && rect.right >= 0 && rect.top <= vh && rect.left <= vw;
    if (tag === "a" && !inViewport) {
      const linkLabel = cleanStr(el.innerText || el.textContent || el.getAttribute("aria-label"));
      if (linkLabel.length < 2) continue;
      tier2.push({ el, visualEl, rect, inViewport });
    } else {
      tier1.push({ el, visualEl, rect, inViewport });
    }
  }

  let nextId = 1;
  for (const entry of [...tier1, ...tier2]) {
    if (elements.length >= maxElements) break;
    const { el, rect, inViewport } = entry;
    const tag = String(el.tagName || "").toLowerCase();
    const type = String(el.getAttribute("type") || "").toLowerCase();
    const id = nextId;
    nextId += 1;

    el.setAttribute("data-agy-copilot-id", String(id));

    const role = cleanStr(el.getAttribute("role"));
    const label = findAssociatedLabel(el);
    let text = "";
    if (tag === "select") {
      const selOpt = el.options?.[el.selectedIndex];
      text = cleanStr(selOpt?.textContent || "");
    } else if (tag !== "input" && tag !== "textarea") {
      text = cleanStr(el.innerText || el.textContent).slice(0, 140);
    }

    let value = "";
    if (tag === "input" || tag === "textarea" || tag === "select") {
      value = type === "password" ? (el.value ? "***" : "") : cleanStr(el.value).slice(0, 120);
    } else if (el.isContentEditable) {
      value = cleanStr(el.innerText).slice(0, 120);
    }

    let optionsList = undefined;
    if (tag === "select" && el.options) {
      optionsList = Array.from(el.options).slice(0, 40).map((opt) => ({
        value: String(opt.value || ""),
        text: cleanStr(opt.textContent),
        selected: Boolean(opt.selected)
      }));
    }

    const item = {
      id,
      tag,
      type: type || undefined,
      role: role || undefined,
      name: cleanStr(el.getAttribute("name")) || undefined,
      label: label ? label.slice(0, 120) : undefined,
      text: text && text !== label ? text.slice(0, 120) : (!label ? text.slice(0, 120) : undefined),
      groupLabel: findGroupLabel(el) || undefined,
      placeholder: cleanStr(el.getAttribute("placeholder")) || undefined,
      value: value || undefined,
      checked: (type === "checkbox" || type === "radio") ? Boolean(el.checked) : undefined,
      disabled: isDisabledElement(el) || undefined,
      required: el.required ? true : undefined,
      ariaExpanded: el.getAttribute("aria-expanded") || undefined,
      inViewport,
      options: optionsList
    };

    elements.push(item);
    if (showBadges && inViewport) {
      const sx = window.scrollX || window.pageXOffset || 0;
      const sy = window.scrollY || window.pageYOffset || 0;
      const isChoice = type === "radio" || type === "checkbox" || role === "radio" || role === "checkbox";
      if (isChoice) {
        if (rect.left >= 28) {
          badgeSpecs.push({
            id,
            left: rect.left + sx - 5,
            top: rect.top + sy + rect.height / 2,
            transform: "translate(-100%,-50%)"
          });
        } else {
          badgeSpecs.push({
            id,
            left: rect.right + sx + 4,
            top: rect.top + sy + rect.height / 2,
            transform: "translate(0,-50%)"
          });
        }
      } else {
        badgeSpecs.push({
          id,
          left: rect.right + sx - 2,
          top: Math.max(2, rect.top + sy - 2),
          transform: "translate(-100%,-50%)"
        });
      }
    }
  }

  if (showBadges && badgeSpecs.length > 0 && document.body) {
    const layer = document.createElement("div");
    layer.id = "agy-copilot-badge-layer";
    layer.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;overflow:visible;pointer-events:none;z-index:2147483646;";
    for (const b of badgeSpecs) {
      const pill = document.createElement("div");
      pill.textContent = String(b.id);
      pill.style.cssText =
        `position:absolute;left:${Math.round(b.left)}px;top:${Math.round(b.top)}px;` +
        `transform:${b.transform};background:rgba(24,39,74,0.88);color:#31B7BC;border:1px solid rgba(49,183,188,0.85);` +
        "border-radius:999px;padding:1px 4px;font:700 9px/1.1 Arial,sans-serif;opacity:0.86;box-shadow:0 1px 4px rgba(0,0,0,.4);";
      layer.appendChild(pill);
    }
    document.body.appendChild(layer);
  }

  // Güvenlik sinyalleri
  const lowerText = visibleText.toLowerCase();
  const hasPasswordField = elements.some((e) => e.type === "password");
  const hasCaptcha =
    Boolean(document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha')) ||
    /\b(captcha|ben robot değilim|i am not a robot|verify you are human)\b/i.test(lowerText);
  const hasPaymentHints =
    /\b(kredi kartı|credit card|cvv|cvc|card number|ödeme yap|satın al|complete purchase|place order|checkout)\b/i.test(lowerText);

  return {
    ok: true,
    isFrame,
    title: cleanStr(document.title),
    url: String(window.location?.href || ""),
    selectionText: cleanStr(window.getSelection?.()?.toString() || "").slice(0, 2000),
    visibleText,
    elements,
    safetyFlags: {
      hasCaptcha,
      hasPasswordField,
      hasPaymentHints
    }
  };
}
