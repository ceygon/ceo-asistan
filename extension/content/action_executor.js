/**
 * Self-contained DOM action executor & button countdown inspector injected via chrome.scripting.executeScript.
 * CRITICAL: Every exported function MUST be 100% self-contained (zero outer helper references).
 */

export async function executePageAction(action = {}) {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const cleanStr = (v) => String(v || "").replace(/\s+/g, " ").trim();

  const showHighlightBox = (targetEl, labelText = "", persist = false) => {
    try {
      const old = document.getElementById("agy-copilot-highlight-layer");
      if (old) old.remove();
      const rect = targetEl.getBoundingClientRect();
      if (!rect || (rect.width <= 0 && rect.height <= 0)) return;
      const box = document.createElement("div");
      box.id = "agy-copilot-highlight-layer";
      box.style.cssText =
        `position:fixed;left:${Math.round(rect.left - 3)}px;top:${Math.round(rect.top - 3)}px;` +
        `width:${Math.round(rect.width + 6)}px;height:${Math.round(rect.height + 6)}px;` +
        "border:2px solid #31B7BC;border-radius:6px;background:rgba(49,183,188,0.12);" +
        "box-shadow:0 0 0 3px rgba(24,39,74,0.45);pointer-events:none;z-index:2147483647;transition:opacity .2s;";
      if (labelText) {
        const tag = document.createElement("div");
        tag.textContent = labelText.slice(0, 60);
        tag.style.cssText =
          "position:absolute;left:0;top:-22px;background:#18274A;color:#fff;border:1px solid #31B7BC;" +
          "border-radius:4px;padding:2px 6px;font:600 11px/1.2 Arial,sans-serif;white-space:nowrap;";
        box.appendChild(tag);
      }
      document.body.appendChild(box);
      if (!persist) {
        setTimeout(() => {
          try {
            box.remove();
          } catch {
            // ignore
          }
        }, 1200);
      }
    } catch {
      // ignore
    }
  };

  const isDisabled = (el) => {
    if (!el) return true;
    if (el.disabled === true) return true;
    if (el.getAttribute("aria-disabled") === "true") return true;
    const cls = String(el.className || "").toLowerCase();
    if (/\b(disabled|is-disabled)\b/.test(cls)) return true;
    return false;
  };

  const findElement = (act) => {
    if (act.id !== undefined && act.id !== null && String(act.id).trim() !== "") {
      const byId = document.querySelector(`[data-agy-copilot-id="${CSS.escape(String(act.id))}"]`);
      if (byId) return byId;
    }
    const needle = cleanStr(act.textMatch || act.value || "").toLowerCase();
    if (!needle) return null;
    const candidates = Array.from(
      document.querySelectorAll("button, a[href], input, select, textarea, [role='button'], [role='radio'], [role='checkbox'], [role='combobox'], [role='option'], label")
    );
    let partial = null;
    for (const c of candidates) {
      const txt = cleanStr(c.innerText || c.textContent || c.getAttribute("aria-label") || c.getAttribute("placeholder") || c.value).toLowerCase();
      if (!txt) continue;
      if (txt === needle) return c;
      if (!partial && txt.includes(needle)) partial = c;
    }
    return partial;
  };

  const resolveClickTarget = (el) => {
    if (!el) return null;
    const tag = String(el.tagName || "").toLowerCase();
    const type = String(el.getAttribute("type") || "").toLowerCase();
    if (tag === "input" && (type === "radio" || type === "checkbox")) {
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) {
        const lbl = el.closest("label") || (el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null);
        if (lbl) return lbl;
      }
    }
    return el;
  };

  const dispatchClickChain = (target) => {
    const opts = { bubbles: true, cancelable: true, view: window };
    target.dispatchEvent(new PointerEvent("pointerdown", opts));
    target.dispatchEvent(new MouseEvent("mousedown", opts));
    if (typeof target.focus === "function") target.focus({ preventScroll: true });
    target.dispatchEvent(new PointerEvent("pointerup", opts));
    target.dispatchEvent(new MouseEvent("mouseup", opts));
    if (typeof target.click === "function") target.click();
    else target.dispatchEvent(new MouseEvent("click", opts));
  };

  const setNativeValue = (el, val) => {
    const tag = String(el.tagName || "").toLowerCase();
    if (tag === "input") {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      if (setter) setter.call(el, val);
      else el.value = val;
    } else if (tag === "textarea") {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
      if (setter) setter.call(el, val);
      else el.value = val;
    } else if (el.isContentEditable) {
      el.innerText = val;
    } else {
      el.value = val;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const type = String(action.type || "").toLowerCase();

  if (type === "wait_ms") {
    const ms = Math.min(30000, Math.max(50, Number(action.ms) || 1000));
    await sleep(ms);
    return { ok: true, message: `${ms} ms beklendi.` };
  }

  if (type === "scroll") {
    const dir = String(action.direction || "down").toLowerCase();
    const amount = Number(action.amount) || 550;
    if (dir === "top") window.scrollTo({ top: 0, behavior: "smooth" });
    else if (dir === "bottom") window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
    else if (dir === "up") window.scrollBy({ top: -amount, behavior: "smooth" });
    else window.scrollBy({ top: amount, behavior: "smooth" });
    await sleep(250);
    return { ok: true, message: `Sayfa kaydırıldı (${dir}).` };
  }

  if (type === "press_key" && !action.id && !action.textMatch) {
    const key = String(action.key || "Enter");
    const active = document.activeElement || document.body;
    const keyCode = key === "Enter" ? 13 : (key === "Escape" ? 27 : (key === "Tab" ? 9 : 0));
    const kOpts = { key, code: key, keyCode, which: keyCode, bubbles: true, cancelable: true };
    active.dispatchEvent(new KeyboardEvent("keydown", kOpts));
    active.dispatchEvent(new KeyboardEvent("keypress", kOpts));
    active.dispatchEvent(new KeyboardEvent("keyup", kOpts));
    if (key === "Enter" && active.form) {
      if (typeof active.form.requestSubmit === "function") {
        try {
          active.form.requestSubmit();
        } catch {
          active.form.submit();
        }
      } else if (typeof active.form.submit === "function") {
        active.form.submit();
      }
    }
    return { ok: true, message: `"${key}" tuşu aktif odağa gönderildi.` };
  }

  const el = findElement(action);
  if (!el) {
    return {
      ok: false,
      message: `Hedef eleman bulunamadı (id=${action.id ?? "?"}, match="${action.textMatch || ""}").`
    };
  }

  const visual = resolveClickTarget(el) || el;
  try {
    visual.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
  } catch {
    // ignore
  }
  await sleep(120);

  if (type === "highlight") {
    showHighlightBox(visual, action.note || action.reason || "Copilot", true);
    return { ok: true, message: "Eleman vurgulandı." };
  }

  showHighlightBox(visual, action.reason || type, false);

  if (type === "click") {
    if (isDisabled(el)) {
      return { ok: false, message: "Hedef buton şu anda kilitli (disabled)." };
    }
    dispatchClickChain(visual);
    return { ok: true, message: `"${cleanStr(visual.innerText || el.getAttribute("aria-label") || el.value || "eleman").slice(0, 45)}" tıklandı.` };
  }

  if (type === "check") {
    const desired = action.checked !== undefined ? Boolean(action.checked) : true;
    if (typeof el.checked === "boolean") {
      if (el.checked !== desired) {
        dispatchClickChain(visual);
      }
      return { ok: true, message: `Seçim ${desired ? "işaretlendi" : "kaldırıldı"}.` };
    }
    dispatchClickChain(visual);
    return { ok: true, message: "Seçim tıklandı." };
  }

  if (type === "type") {
    if (isDisabled(el)) {
      return { ok: false, message: "Metin alanı kilitli (disabled)." };
    }
    if (typeof el.focus === "function") el.focus({ preventScroll: true });
    const textVal = String(action.text ?? "");
    const finalVal = action.clear === false ? `${el.value || ""}${textVal}` : textVal;
    setNativeValue(el, finalVal);
    if (action.submit === true) {
      await sleep(80);
      const enterOpts = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
      el.dispatchEvent(new KeyboardEvent("keydown", enterOpts));
      el.dispatchEvent(new KeyboardEvent("keypress", enterOpts));
      el.dispatchEvent(new KeyboardEvent("keyup", enterOpts));
      if (el.form) {
        if (typeof el.form.requestSubmit === "function") {
          try {
            el.form.requestSubmit();
          } catch {
            el.form.submit();
          }
        } else if (typeof el.form.submit === "function") {
          el.form.submit();
        }
      }
      return { ok: true, message: `"${textVal.slice(0, 40)}" yazıldı ve gönderildi.` };
    }
    return { ok: true, message: `"${textVal.slice(0, 40)}" yazıldı.` };
  }

  if (type === "press_key") {
    const key = String(action.key || "Enter");
    if (typeof el.focus === "function") el.focus({ preventScroll: true });
    const keyCode = key === "Enter" ? 13 : (key === "Escape" ? 27 : (key === "Tab" ? 9 : 0));
    const kOpts = { key, code: key, keyCode, which: keyCode, bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent("keydown", kOpts));
    el.dispatchEvent(new KeyboardEvent("keypress", kOpts));
    el.dispatchEvent(new KeyboardEvent("keyup", kOpts));
    if (key === "Enter" && el.form) {
      if (typeof el.form.requestSubmit === "function") {
        try {
          el.form.requestSubmit();
        } catch {
          el.form.submit();
        }
      } else if (typeof el.form.submit === "function") {
        el.form.submit();
      }
    }
    return { ok: true, message: `"${key}" tuşu gönderildi.` };
  }

  if (type === "select") {
    const targetVal = cleanStr(action.value ?? action.textMatch ?? "");
    const targetLow = targetVal.toLowerCase();
    const tag = String(el.tagName || "").toLowerCase();

    if (tag === "select" && el.options) {
      const opts = Array.from(el.options);
      let idx = opts.findIndex((o) => String(o.value) === targetVal);
      if (idx === -1) idx = opts.findIndex((o) => cleanStr(o.textContent).toLowerCase() === targetLow);
      if (idx === -1) idx = opts.findIndex((o) => cleanStr(o.textContent).toLowerCase().includes(targetLow));
      if (idx === -1) {
        return { ok: false, message: `Açılır menüde "${targetVal}" seçeneği bulunamadı.` };
      }
      el.selectedIndex = idx;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")?.set;
      if (setter) setter.call(el, opts[idx].value);
      else el.value = opts[idx].value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, message: `"${cleanStr(opts[idx].textContent)}" seçildi.` };
    }

    // Custom dropdown / combobox desteği
    dispatchClickChain(visual);
    await sleep(320);

    const optSelectors = '[role="option"], [role="menuitem"], [role="listitem"], li, button, a';
    const visibleOptions = Array.from(document.querySelectorAll(optSelectors)).filter((cand) => {
      if (cand === el || cand.contains(el)) return false;
      try {
        const st = window.getComputedStyle(cand);
        if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity) === 0) return false;
      } catch {
        return false;
      }
      const r = cand.getBoundingClientRect();
      return r.width > 5 && r.height > 5;
    });

    let chosen = visibleOptions.find((o) => cleanStr(o.innerText || o.textContent).toLowerCase() === targetLow);
    if (!chosen) {
      chosen = visibleOptions.find((o) => cleanStr(o.innerText || o.textContent).toLowerCase().includes(targetLow));
    }
    if (!chosen) {
      return { ok: false, message: `Özel menüde "${targetVal}" seçeneği bulunamadı.` };
    }
    showHighlightBox(chosen, targetVal, false);
    dispatchClickChain(chosen);
    return { ok: true, message: `Menüden "${cleanStr(chosen.innerText || chosen.textContent).slice(0, 45)}" seçildi.` };
  }

  return { ok: false, message: `Desteklenmeyen eylem türü: ${type}` };
}

export function inspectButtonState(target = {}) {
  const cleanStr = (v) => String(v || "").replace(/\s+/g, " ").trim();

  const isVisible = (el) => {
    if (!el || el.hidden) return false;
    try {
      const st = window.getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden") return false;
    } catch {
      return false;
    }
    const r = el.getBoundingClientRect();
    return el.offsetParent !== null || el.getClientRects().length > 0 || (r.width > 2 && r.height > 2);
  };

  const hasActiveCountdown = (labelText) => {
    const t = cleanStr(labelText).toLowerCase();
    if (!t) return false;
    // Örn: "Next (4s)", "İleri 12 sn", "00:15" — 0 veya 00:00 ise geri sayım bitmiştir
    const secMatch = t.match(/(?:^|[\s(\[-])(\d{1,3})\s*(?:s|sn|sec|saniye)\b/i);
    if (secMatch && Number(secMatch[1]) > 0) return true;
    const clockMatch = t.match(/\b(\d{1,2}):(\d{2})\b/);
    if (clockMatch && (Number(clockMatch[1]) > 0 || Number(clockMatch[2]) > 0)) return true;
    return false;
  };

  const isEnabled = (el, labelText) => {
    if (!el) return false;
    if (el.disabled === true) return false;
    if (el.getAttribute("aria-disabled") === "true") return false;
    const cls = String(el.className || "").toLowerCase();
    if (/\b(disabled|is-disabled|inactive|locked)\b/.test(cls)) return false;
    try {
      const st = window.getComputedStyle(el);
      if (st.pointerEvents === "none") return false;
      if (st.cursor === "not-allowed") return false;
      if (st.opacity !== "" && parseFloat(st.opacity) < 0.35) return false;
    } catch {
      // ignore
    }
    if (hasActiveCountdown(labelText)) return false;
    return true;
  };

  const getBtnLabel = (b) =>
    cleanStr(b.innerText || b.textContent || b.value || b.getAttribute("aria-label") || b.getAttribute("title"));

  document.querySelectorAll('[data-agy-autonext-target="1"]').forEach((n) => {
    n.removeAttribute("data-agy-autonext-target");
  });

  let el = null;
  if (target.id !== undefined && target.id !== null && String(target.id).trim() !== "") {
    const cand = document.querySelector(`[data-agy-copilot-id="${CSS.escape(String(target.id))}"]`);
    if (cand && isVisible(cand)) el = cand;
  }

  if (!el) {
    const keywords = String(target.textMatch || "Next,İleri,Devam,Continue,Sonraki")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

    const buttons = Array.from(
      document.querySelectorAll('button, input[type="button"], input[type="submit"], a, [role="button"], [aria-label], [title]')
    ).filter((cand) => {
      if (!isVisible(cand)) return false;
      const lbl = getBtnLabel(cand);
      return lbl.length > 0 && lbl.length <= 80;
    });

    for (const kw of keywords) {
      el = buttons.find((b) => {
        const t = getBtnLabel(b).toLowerCase();
        return t === kw || t.startsWith(kw + " ") || t.startsWith(kw + "(");
      });
      if (el) break;
    }
    if (!el) {
      for (const kw of keywords) {
        el = buttons.find((b) => getBtnLabel(b).toLowerCase().includes(kw));
        if (el) break;
      }
    }
  }

  if (!el) {
    return { found: false, enabled: false, text: "", id: null, countdownDetected: false };
  }

  el.setAttribute("data-agy-autonext-target", "1");
  const label = getBtnLabel(el);
  const countdownDetected = hasActiveCountdown(label);
  return {
    found: true,
    enabled: isEnabled(el, label),
    text: label,
    id: el.getAttribute("data-agy-copilot-id") || null,
    countdownDetected
  };
}

export function clickAutoNextTarget() {
  const cleanStr = (v) => String(v || "").replace(/\s+/g, " ").trim();
  const el = document.querySelector('[data-agy-autonext-target="1"]');
  if (!el) return { ok: false, text: "", message: "Hedef buton artık sayfada değil." };
  if (el.disabled === true || el.getAttribute("aria-disabled") === "true") {
    return { ok: false, text: "", message: "Buton henüz kilitli." };
  }
  const label = cleanStr(el.innerText || el.textContent || el.value || el.getAttribute("aria-label") || el.getAttribute("title"));
  try {
    el.scrollIntoView({ behavior: "auto", block: "center", inline: "nearest" });
  } catch {
    // ignore
  }
  const opts = { bubbles: true, cancelable: true, view: window };
  el.dispatchEvent(new PointerEvent("pointerdown", opts));
  el.dispatchEvent(new MouseEvent("mousedown", opts));
  if (typeof el.focus === "function") el.focus({ preventScroll: true });
  el.dispatchEvent(new PointerEvent("pointerup", opts));
  el.dispatchEvent(new MouseEvent("mouseup", opts));
  if (typeof el.click === "function") el.click();
  else el.dispatchEvent(new MouseEvent("click", opts));
  return { ok: true, text: label, message: `"${label}" tıklandı.` };
}

export function insertIntoFocusedField(rawText = "") {
  const text = String(rawText || "");
  if (!text) return { ok: false, message: "Yazılacak metin boş." };

  const isWritable = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (el.disabled || el.readOnly) return false;
    const tag = String(el.tagName || "").toUpperCase();
    if (tag === "TEXTAREA") return true;
    if (tag === "INPUT") {
      const t = String(el.getAttribute("type") || "text").toLowerCase();
      return ["text", "search", "email", "url", "tel", ""].includes(t);
    }
    return Boolean(el.isContentEditable);
  };

  let target = isWritable(document.activeElement) ? document.activeElement : null;
  if (!target) {
    const fallback = Array.from(document.querySelectorAll('textarea, [contenteditable="true"]')).find((el) => {
      if (!isWritable(el)) return false;
      const r = el.getBoundingClientRect();
      return r.width > 20 && r.height > 20;
    });
    target = fallback || null;
  }

  if (!target) {
    return { ok: false, message: "Sayfada odaklanılmış veya uygun bir metin kutusu bulunamadı." };
  }

  try {
    target.focus({ preventScroll: false });
    const tag = String(target.tagName || "").toUpperCase();
    if (tag === "INPUT") {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      if (setter) setter.call(target, text);
      else target.value = text;
    } else if (tag === "TEXTAREA") {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
      if (setter) setter.call(target, text);
      else target.value = text;
    } else {
      target.innerText = text;
    }
    target.dispatchEvent(new Event("input", { bubbles: true }));
    target.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true, message: "Metin sayfadaki kutuya yazıldı." };
  } catch (err) {
    return { ok: false, message: `Kutuya yazılamadı: ${err.message || err}` };
  }
}
