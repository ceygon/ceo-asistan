export const ALLOWED_ACTION_TYPES = new Set([
  "navigate",
  "open_tab",
  "go_back",
  "click",
  "type",
  "press_key",
  "select",
  "check",
  "wait_until_enabled",
  "wait_ms",
  "scroll",
  "highlight"
]);

export function normalizeNavUrl(rawUrl) {
  let s = String(rawUrl || "").trim();
  if (!s) return null;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) {
    if (/^[\w.-]+\.[a-zA-Z]{2,}(?:[/?#].*)?$/.test(s)) {
      s = `https://${s}`;
    } else {
      return null;
    }
  }
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function extractBalancedJson(text) {
  const src = String(text || "");
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === "}") {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start !== -1) {
          const candidate = src.slice(start, i + 1);
          try {
            const parsed = JSON.parse(candidate);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              return parsed;
            }
          } catch {
            // sonraki nesneyi dene
          }
          start = -1;
        }
      }
    }
  }
  return null;
}

export function parseCopilotResponse(rawText) {
  const text = String(rawText || "").trim();
  if (!text) {
    return { ok: false, error: "Model boş yanıt döndürdü.", actions: [], reply: "" };
  }

  let obj = null;
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match;
  while ((match = fenceRegex.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        obj = parsed;
        break;
      }
    } catch {
      // ignore
    }
  }

  if (!obj) {
    try {
      const direct = JSON.parse(text);
      if (direct && typeof direct === "object" && !Array.isArray(direct)) {
        obj = direct;
      }
    } catch {
      obj = extractBalancedJson(text);
    }
  }

  if (!obj) {
    return {
      ok: false,
      error: "Yapılandırılmış JSON aksiyon planı ayrıştırılamadı.",
      reply: text,
      actions: []
    };
  }

  const rawActions = Array.isArray(obj.actions) ? obj.actions : [];
  const validActions = [];
  for (const act of rawActions) {
    if (!act || typeof act !== "object") continue;
    const type = String(act.type || "").toLowerCase().trim();
    if (!ALLOWED_ACTION_TYPES.has(type)) continue;
    if (type === "navigate" || type === "open_tab") {
      const safeUrl = normalizeNavUrl(act.url);
      if (!safeUrl) continue;
      validActions.push({ ...act, type, url: safeUrl });
      continue;
    }
    validActions.push({ ...act, type });
  }

  return {
    ok: true,
    thought: String(obj.thought || ""),
    reply: String(obj.reply || ""),
    needsConfirmation: Boolean(obj.needs_confirmation),
    done: obj.done !== undefined ? Boolean(obj.done) : validActions.length === 0,
    actions: validActions
  };
}

const SENSITIVE_ACTION_PATTERN = /(?:^|[^a-z0-9çğıöşü])(delete account|hesabı sil|kalıcı sil|satın al|purchase|place order|siparişi tamamla|ödeme yap|pay now|checkout|transfer)(?:$|[^a-z0-9çğıöşü])/i;

export function assessActionSafety(actions = [], elements = [], safetyFlags = {}) {
  const reasons = [];
  if (safetyFlags?.hasCaptcha) {
    reasons.push("Sayfada CAPTCHA / robot doğrulaması algılandı.");
  }

  const elById = new Map();
  for (const el of elements || []) {
    if (el && el.id !== undefined) elById.set(String(el.id), el);
  }

  for (const act of actions || []) {
    const target = act.id !== undefined ? elById.get(String(act.id)) : null;
    if (act.type === "type" && target?.type === "password") {
      reasons.push(`Parola alanına yazma girişimi (eleman #${act.id}).`);
    }
    const labelText = [
      target?.label,
      target?.text,
      act.textMatch,
      act.reason
    ]
      .filter(Boolean)
      .join(" ");
    if (act.type === "click" && SENSITIVE_ACTION_PATTERN.test(labelText)) {
      reasons.push(`Hassas işlem butonu tespit edildi: "${labelText.slice(0, 60)}".`);
    }
  }

  return {
    requiresManualApproval: reasons.length > 0,
    reasons
  };
}
