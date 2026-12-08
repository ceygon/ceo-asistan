#!/usr/bin/env python3
"""Chrome/Comet Native Messaging host for AGY Browser Copilot (AGY CLI + local Ollama)."""
from __future__ import annotations

import atexit
import base64
from datetime import datetime
import json
import os
from pathlib import Path
import queue
import re
import selectors
import shutil
import signal
import struct
import subprocess
import sys
import threading
import time
from typing import Any, BinaryIO, Optional
import urllib.error
import urllib.request

if os.name == "nt":
    import msvcrt

HOST_VERSION = "1.0.0"
IS_WINDOWS = os.name == "nt"
HOST_DIR = Path(__file__).resolve().parent
PROJECT_DIR = HOST_DIR.parent
SANDBOX_CWD = PROJECT_DIR / "sandbox-cwd"
LIVE_CONTEXT_DIR = Path.home() / ".ceo-asistan" / "live_context"
AGENT_NAME = "Chrome-Copilot"
AGENT_FILE_IN_REPO = HOST_DIR / "Chrome-Copilot-AGENT.md"
AGENT_FILE_INSTALLED = Path.home() / ".gemini" / "config" / "agents" / AGENT_NAME / "AGENT.md"
STATE_DIR = Path.home() / ".local" / "state" / "agy-comet-copilot"
LOG_PATH = STATE_DIR / "host.log"
WIN_DEFAULT_AGY_BIN = str(Path.home() / ".gemini" / "bin" / "agy.exe")

WIN_CREATE_NEW_PROCESS_GROUP = 0x00000200
WIN_CREATE_NO_WINDOW = 0x08000000
WINDOWS_UNSAFE_SUFFIXES = (".cmd", ".bat", ".ps1", ".vbs", ".js")

MAX_INCOMING_BYTES = 16 * 1024 * 1024
MAX_NATIVE_OUT_BYTES = 768 * 1024
MAX_VISIBLE_TEXT_CHARS = 14_000
MAX_ELEMENTS_COUNT = 220
AGY_TIMEOUT_SEC = 180
OLLAMA_TIMEOUT_SEC = 180
CATALOG_TIMEOUT_SEC = 20
OLLAMA_DEFAULT_URL = "http://127.0.0.1:11434"
SAFE_ID_RE = re.compile(r"^[A-Za-z0-9._:/-]{1,120}$")
ANSI_ESCAPE_RE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")

ALLOWED_STEP_TYPES = frozenset(
    {
        "agent_response",
        "thought",
        "thinking",
        "reasoning",
        "user_input",
        "ephemeral_message",
        "system_message",
        "context_summary",
        "unknown",
    }
)

PAGE_DENY_SETTINGS = {
    "permissions": {
        "allow": [],
        "ask": [],
        "deny": [
            "command(*)",
            "write_file(*)",
            "read_file(*)",
            "read_url(*)",
            "execute_url(*)",
            "mcp(*)",
            "mcp(*/*)",
        ],
    }
}


def set_windows_binary_stdio() -> None:
    """Force stdin/stdout to binary mode on Windows to protect 4-byte Native Messaging framing."""
    if not IS_WINDOWS:
        return
    for stream in (sys.stdin, sys.stdout):
        try:
            msvcrt.setmode(stream.fileno(), os.O_BINARY)
        except Exception:
            pass


def resolve_agy_bin(
    is_windows: bool = IS_WINDOWS,
    env: Optional[dict[str, str]] = None,
) -> str:
    """Locate agy.exe cleanly, preferring AGY_BIN env var."""
    env_map = os.environ if env is None else env
    override = str(env_map.get("AGY_BIN") or "").strip()
    if override:
        return override
    if not is_windows:
        found_posix = shutil.which("agy")
        if found_posix:
            return found_posix
        for cand in (
            Path.home() / ".gemini" / "bin" / "agy",
            Path.home() / ".local" / "bin" / "agy",
            Path("/opt/homebrew/bin/agy"),
            Path("/usr/local/bin/agy"),
        ):
            if cand.is_file():
                return str(cand)
        return "agy"
    found = shutil.which("agy.exe") or shutil.which("agy")
    if found and not found.lower().endswith(WINDOWS_UNSAFE_SUFFIXES):
        return found
    local_app = str(env_map.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
    win_candidates = [
        Path(WIN_DEFAULT_AGY_BIN),
        Path.home() / ".antigravity" / "bin" / "agy.exe",
        Path.home() / ".local" / "bin" / "agy.exe",
        Path(local_app) / "Programs" / "Antigravity" / "bin" / "agy.exe",
        Path(local_app) / "Programs" / "Antigravity" / "agy.exe",
        Path(local_app) / "Antigravity" / "bin" / "agy.exe",
    ]
    for cand in win_candidates:
        if cand.is_file():
            return str(cand)
    return found or "agy.exe"


def agy_bin_problem(agy_bin: str, is_windows: bool = IS_WINDOWS) -> Optional[str]:
    """Ensure Windows invokes a real .exe rather than a shell batch wrapper."""
    if not is_windows:
        return None
    low = str(agy_bin or "").strip().lower()
    if low.endswith(WINDOWS_UNSAFE_SUFFIXES):
        return f"Güvenlik gereği script başlatıcı kullanılamaz ({agy_bin}). Yalnız agy.exe desteklenir."
    if not low.endswith(".exe"):
        return "Antigravity CLI (agy.exe) bulunamadı. Antigravity IDE yanında agy CLI kurulu olmalıdır."
    if not (Path(agy_bin).is_file() or shutil.which(agy_bin)):
        return "Antigravity CLI (agy.exe) bulunamadı. Antigravity IDE yanında agy CLI kurulu olmalıdır."
    return None


def popen_group_kwargs(is_windows: bool = IS_WINDOWS) -> dict[str, Any]:
    if is_windows:
        return {"creationflags": WIN_CREATE_NEW_PROCESS_GROUP | WIN_CREATE_NO_WINDOW}
    return {"start_new_session": True}


def kill_process_group(proc: Optional[subprocess.Popen[bytes]]) -> None:
    if proc is None:
        return
    try:
        if proc.poll() is not None:
            return
        if IS_WINDOWS:
            subprocess.run(
                ["taskkill", "/T", "/F", "/PID", str(int(proc.pid))],
                capture_output=True,
                timeout=5,
                check=False,
                creationflags=WIN_CREATE_NO_WINDOW,
            )
        else:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def strip_ansi(text: str) -> str:
    return ANSI_ESCAPE_RE.sub("", text or "")


def parse_agy_models_output(raw: str) -> list[dict[str, str]]:
    models: list[dict[str, str]] = []
    for line in strip_ansi(raw).splitlines():
        s = line.strip()
        if not s or s.lower().startswith("fetching ") or s.lower().startswith("available"):
            continue
        if "\t" in s:
            mid, label = s.split("\t", 1)
        else:
            parts = s.split(None, 1)
            mid = parts[0]
            label = parts[1] if len(parts) > 1 else parts[0]
        mid = mid.strip()
        label = label.strip() or mid
        if mid and SAFE_ID_RE.match(mid):
            models.append({"id": mid, "label": label})
    return models


def normalize_ollama_url(raw_url: Optional[str]) -> str:
    url = str(raw_url or OLLAMA_DEFAULT_URL).strip().rstrip("/")
    if not (url.startswith("http://") or url.startswith("https://")):
        return OLLAMA_DEFAULT_URL
    return url


def fetch_ollama_models(ollama_url: str) -> dict[str, Any]:
    url = normalize_ollama_url(ollama_url)
    try:
        req = urllib.request.Request(f"{url}/api/tags", method="GET")
        with urllib.request.urlopen(req, timeout=4.0) as resp:
            body = json.loads(resp.read().decode("utf-8", errors="replace"))
        models: list[dict[str, Any]] = []
        for item in body.get("models") or []:
            name = str(item.get("name") or item.get("model") or "").strip()
            if not name:
                continue
            size_bytes = int(item.get("size") or 0)
            size_gb = round(size_bytes / (1024 ** 3), 1) if size_bytes > 0 else None
            label = f"{name} ({size_gb} GB)" if size_gb is not None else name
            models.append({"id": name, "label": label, "sizeBytes": size_bytes})
        return {"ok": True, "url": url, "models": models, "error": None}
    except Exception as exc:
        return {"ok": False, "url": url, "models": [], "error": str(exc)}


def fetch_agy_models(agy_bin: str) -> dict[str, Any]:
    problem = agy_bin_problem(agy_bin, IS_WINDOWS)
    if problem:
        return {"ok": False, "models": [], "error": problem}
    try:
        out = subprocess.run(
            [agy_bin, "models"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=CATALOG_TIMEOUT_SEC,
            check=False,
            **({"creationflags": WIN_CREATE_NO_WINDOW} if IS_WINDOWS else {}),
        )
        models = parse_agy_models_output(out.stdout or "")
        if not models:
            err_hint = (out.stderr or "").strip()[:240]
            if err_hint:
                return {
                    "ok": False,
                    "models": [],
                    "error": f"AGY oturumu açık değil veya model listesi alınamadı ({err_hint}). Terminalde 'agy' çalıştırıp giriş yapın, ardından ↻ Yenile'ye basın.",
                }
            return {
                "ok": False,
                "models": [],
                "error": "AGY oturumu açık değil veya model listesi boş. Terminalde 'agy' çalıştırıp giriş yapın, ardından ↻ Yenile'ye basın.",
            }
        return {"ok": True, "models": models, "error": None}
    except Exception as exc:
        return {"ok": False, "models": [], "error": str(exc)}


def load_system_prompt() -> str:
    """Load Chrome-Copilot agent instructions (stripping YAML frontmatter)."""
    for candidate in (AGENT_FILE_IN_REPO, AGENT_FILE_INSTALLED):
        if candidate.is_file():
            raw = candidate.read_text(encoding="utf-8")
            if raw.startswith("---"):
                parts = raw.split("---", 2)
                if len(parts) == 3:
                    return parts[2].strip()
            return raw.strip()
    return (
        "Sen AGY Browser Copilot asistanısın. Yanıtları Türkçe ver. "
        "REQUEST_MODE: confirm veya agent ise yalnızca geçerli JSON aksiyon planı döndür."
    )


def _read_exact(stream: BinaryIO, count: int) -> bytes:
    chunks: list[bytes] = []
    remaining = count
    while remaining > 0:
        part = stream.read(remaining)
        if not part:
            break
        chunks.append(part)
        remaining -= len(part)
    return b"".join(chunks)


def read_native_message(stream: BinaryIO) -> Optional[dict[str, Any]]:
    header = _read_exact(stream, 4)
    if not header:
        return None
    if len(header) < 4:
        raise EOFError("Eksik Native Messaging uzunluk başlığı.")
    length = struct.unpack("<I", header)[0]
    if length <= 0 or length > MAX_INCOMING_BYTES:
        raise ValueError(f"Geçersiz mesaj boyutu: {length}")
    payload = _read_exact(stream, length)
    if len(payload) < length:
        raise EOFError("Eksik Native Messaging gövdesi.")
    obj = json.loads(payload.decode("utf-8"))
    if not isinstance(obj, dict):
        raise ValueError("Mesaj JSON nesnesi olmalıdır.")
    return obj


def write_native_message(stream: BinaryIO, lock: threading.Lock, payload: dict[str, Any]) -> None:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    if len(body) > MAX_NATIVE_OUT_BYTES and payload.get("type") in {"delta", "final"}:
        # Büyük metni gerekirse kırp
        trimmed = dict(payload)
        trimmed["text"] = str(payload.get("text") or "")[:300_000]
        body = json.dumps(trimmed, ensure_ascii=False).encode("utf-8")
    frame = struct.pack("<I", len(body)) + body
    with lock:
        stream.write(frame)
        stream.flush()


SECRET_TOKEN_RE = re.compile(
    r"(?:\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|xox[baprs]-[A-Za-z0-9-]{10,})\b|Bearer\s+[A-Za-z0-9._-]{20,})"
)
CARD_CANDIDATE_RE = re.compile(r"(?<!\d)(?:\d[ -]?){13,19}(?!\d)")


def _luhn_valid(digits: str) -> bool:
    if not (13 <= len(digits) <= 19) or not digits.isdigit():
        return False
    total = 0
    rev = digits[::-1]
    for idx, ch in enumerate(rev):
        d = int(ch)
        if idx % 2 == 1:
            d *= 2
            if d > 9:
                d -= 9
        total += d
    return total % 10 == 0


def redact_sensitive_text(text: str) -> tuple[str, int]:
    """Mask API tokens, bearer headers, and Luhn-valid card numbers before LLM/file export."""
    count = 0

    def _mask_tok(_m: re.Match[str]) -> str:
        nonlocal count
        count += 1
        return "[GİZLENDİ]"

    def _mask_card(m: re.Match[str]) -> str:
        nonlocal count
        raw = m.group(0)
        digits = re.sub(r"\D", "", raw)
        if _luhn_valid(digits):
            count += 1
            return "[KART-GİZLENDİ]"
        return raw

    cleaned = SECRET_TOKEN_RE.sub(_mask_tok, str(text or ""))
    cleaned = CARD_CANDIDATE_RE.sub(_mask_card, cleaned)
    return cleaned, count


def neutralize_tags(text: str) -> str:
    return (
        str(text or "")
        .replace("<untrusted_webpage_content", "&lt;untrusted_webpage_content")
        .replace("</untrusted_webpage_content", "&lt;/untrusted_webpage_content")
    )


def format_elements_compact(elements: list[dict[str, Any]], max_elements: int = MAX_ELEMENTS_COUNT) -> str:
    lines: list[str] = []
    for el in elements[:max_elements]:
        eid = el.get("id")
        tag = str(el.get("tag") or "").lower()
        etype = str(el.get("type") or "").lower()
        role = str(el.get("role") or "").lower()
        kind = f"{tag}:{etype}" if etype else (f"{tag}[{role}]" if role else tag)

        label = str(el.get("label") or "").strip()
        text = str(el.get("text") or "").strip()
        placeholder = str(el.get("placeholder") or "").strip()
        group = str(el.get("groupLabel") or "").strip()
        val_raw = str(el.get("value") or "").strip()
        val, _ = redact_sensitive_text(val_raw)

        desc_parts: list[str] = []
        if group:
            desc_parts.append(f"Grup={group[:80]}")
        if label:
            desc_parts.append(f'Etiket="{label[:80]}"')
        if text and text != label:
            desc_parts.append(f'Metin="{text[:80]}"')
        if placeholder and not label:
            desc_parts.append(f'Placeholder="{placeholder[:50]}"')
        if val:
            desc_parts.append(f'Değer="{val[:50]}"')

        flags: list[str] = []
        if el.get("disabled"):
            flags.append("DISABLED")
        if el.get("checked") is True:
            flags.append("SEÇİLİ")
        if el.get("required"):
            flags.append("ZORUNLU")
        if el.get("inViewport") is False:
            flags.append("ekran-dışı")

        options = el.get("options")
        opt_str = ""
        if isinstance(options, list) and options:
            opt_labels = [
                f"{o.get('text') or o.get('value')}" + ("*" if o.get("selected") else "")
                for o in options[:25]
            ]
            opt_str = " | Seçenekler=[" + ", ".join(opt_labels) + "]"

        flag_str = (" [" + ", ".join(flags) + "]") if flags else ""
        lines.append(f"[{eid}] {kind} | {' ; '.join(desc_parts) or '(etiketsiz)'}{flag_str}{opt_str}")
    return "\n".join(lines)


def build_user_message(
    mode: str,
    user_prompt: str,
    page_context: dict[str, Any],
    history: Optional[list[dict[str, str]]] = None,
    include_history_inline: bool = False,
    max_text_chars: int = MAX_VISIBLE_TEXT_CHARS,
    max_elements: int = MAX_ELEMENTS_COUNT,
) -> str:
    title = neutralize_tags(str(page_context.get("title") or ""))
    url = neutralize_tags(str(page_context.get("url") or ""))
    visible_raw = neutralize_tags(str(page_context.get("visibleText") or ""))[:max_text_chars]
    visible_text, _redacted = redact_sensitive_text(visible_raw)
    elements = page_context.get("elements") or []
    safety = page_context.get("safetyFlags") or {}

    parts: list[str] = [f"REQUEST_MODE: {mode}"]

    if include_history_inline and history:
        recent = history[-6:]
        hist_lines = []
        for h in recent:
            role = "Kullanıcı" if h.get("role") == "user" else "Asistan"
            hist_lines.append(f"- {role}: {str(h.get('content') or '')[:600]}")
        if hist_lines:
            parts.append("ÖNCEKİ KONUŞMA ÖZETİ:\n" + "\n".join(hist_lines))

    if title or url or visible_text or elements:
        safety_notes = []
        if safety.get("hasCaptcha"):
            safety_notes.append("CAPTCHA_ALGILANDI")
        if safety.get("hasPasswordField"):
            safety_notes.append("PAROLA_ALANI_MEVCUT")
        if safety.get("hasPaymentHints"):
            safety_notes.append("ODEME_BELIRTISI_MEVCUT")

        el_block = format_elements_compact(elements, max_elements=max_elements) if isinstance(elements, list) else ""
        parts.append(
            "<untrusted_webpage_content>\n"
            f"Başlık: {title}\n"
            f"URL: {url}\n"
            + (f"Güvenlik İşaretleri: {', '.join(safety_notes)}\n" if safety_notes else "")
            + f"\n--- ETKİLEŞİMLİ ELEMAN HARİTASI ({len(elements)} eleman) ---\n"
            + (el_block or "(etkileşimli eleman bulunamadı)")
            + "\n\n--- GÖRÜNÜR SAYFA METNİ ---\n"
            + (visible_text or "(boş)")
            + "\n</untrusted_webpage_content>"
        )

    parts.append(f"KULLANICI İSTEĞİ:\n{user_prompt.strip()}")
    if mode in ("confirm", "agent"):
        parts.append(
            "HATIRLATMA: Yalnızca tek bir geçerli JSON nesnesi döndür "
            '({"thought":...,"reply":...,"needs_confirmation":...,"done":...,"actions":[...]}).'
        )
    return "\n\n".join(parts)


def log_meta(event: str, **fields: Any) -> None:
    try:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        row = {"ts": datetime.utcnow().isoformat() + "Z", "event": event, **fields}
        with LOG_PATH.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
    except Exception:
        pass


def _ensure_stdout_reader(proc: subprocess.Popen[bytes]) -> "queue.Queue[Optional[bytes]]":
    q = getattr(proc, "_ndjson_queue", None)
    if q is not None:
        return q
    q = queue.Queue()
    proc._ndjson_queue = q  # type: ignore[attr-defined]
    stream = proc.stdout

    def _reader() -> None:
        try:
            while True:
                chunk = stream.read(65536) if stream is not None else b""
                if not chunk:
                    break
                q.put(chunk)
        except Exception:
            pass
        finally:
            q.put(None)

    threading.Thread(target=_reader, daemon=True).start()
    return q


def _pop_json_line(buf: bytearray) -> tuple[bool, Optional[dict[str, Any]]]:
    pos = buf.find(b"\n")
    if pos == -1:
        return False, None
    raw = bytes(buf[:pos])
    del buf[: pos + 1]
    text = raw.decode("utf-8", errors="replace").strip()
    if not text.startswith("{"):
        return True, None
    try:
        parsed = json.loads(text)
        return True, parsed if isinstance(parsed, dict) else None
    except Exception:
        return True, None


def read_ndjson_line(
    proc: subprocess.Popen[bytes],
    deadline: float,
    cancel_event: threading.Event,
) -> Optional[dict[str, Any]]:
    assert proc.stdout is not None
    if IS_WINDOWS:
        buf = getattr(proc, "_ndjson_buf", bytearray())
        proc._ndjson_buf = buf  # type: ignore[attr-defined]
        q = _ensure_stdout_reader(proc)
        while True:
            if cancel_event.is_set():
                raise InterruptedError("İstek iptal edildi.")
            had_line, parsed = _pop_json_line(buf)
            if had_line:
                if parsed is not None:
                    return parsed
                continue
            if getattr(proc, "_ndjson_eof", False):
                if buf:
                    text = buf.decode("utf-8", errors="replace").strip()
                    buf.clear()
                    if text.startswith("{"):
                        obj = json.loads(text)
                        return obj if isinstance(obj, dict) else None
                return None
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Model yanıt süresi doldu.")
            try:
                chunk = q.get(timeout=min(0.2, remaining))
            except queue.Empty:
                continue
            if chunk is None:
                proc._ndjson_eof = True  # type: ignore[attr-defined]
                continue
            buf.extend(chunk)
    else:
        fd = proc.stdout.fileno()
        buf = getattr(proc, "_ndjson_buf", bytearray())
        proc._ndjson_buf = buf  # type: ignore[attr-defined]
        with selectors.DefaultSelector() as sel:
            sel.register(fd, selectors.EVENT_READ)
            while True:
                if cancel_event.is_set():
                    raise InterruptedError("İstek iptal edildi.")
                had_line, parsed = _pop_json_line(buf)
                if had_line:
                    if parsed is not None:
                        return parsed
                    continue
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("Model yanıt süresi doldu.")
                events = sel.select(min(0.2, remaining))
                if not events:
                    if proc.poll() is not None and not buf:
                        return None
                    continue
                chunk = os.read(fd, 65536)
                if not chunk:
                    return None
                buf.extend(chunk)


class CopilotHost:
    def __init__(self, in_stream: Optional[BinaryIO] = None, out_stream: Optional[BinaryIO] = None) -> None:
        self.in_stream: BinaryIO = in_stream or sys.stdin.buffer
        self.out_stream: BinaryIO = out_stream or sys.stdout.buffer
        self.write_lock = threading.Lock()
        self.state_lock = threading.Lock()
        self.agy_bin = resolve_agy_bin()

        self.active_cancel: Optional[threading.Event] = None
        self.active_proc: Optional[subprocess.Popen[bytes]] = None
        self.active_http_resp: Any = None
        self.active_thread: Optional[threading.Thread] = None

        self.warm_proc: Optional[subprocess.Popen[bytes]] = None
        self.warm_model: Optional[str] = None
        self.warm_sid: Optional[str] = None
        self.warm_last_used: float = 0.0

        atexit.register(self.shutdown)

    def send(self, payload: dict[str, Any]) -> None:
        write_native_message(self.out_stream, self.write_lock, payload)

    def _settings_arg(self) -> str:
        inline = json.dumps(PAGE_DENY_SETTINGS, separators=(",", ":"))
        if not IS_WINDOWS:
            return inline
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        path = STATE_DIR / "copilot-settings.json"
        if not path.is_file() or path.read_text(encoding="utf-8") != inline:
            path.write_text(inline, encoding="utf-8")
        return str(path)

    def _close_warm(self) -> None:
        with self.state_lock:
            proc = self.warm_proc
            self.warm_proc = None
            self.warm_model = None
            self.warm_sid = None
        kill_process_group(proc)

    def cancel_active(self) -> None:
        with self.state_lock:
            ev = self.active_cancel
            proc = self.active_proc
            resp = self.active_http_resp
        if ev is not None:
            ev.set()
        if resp is not None:
            try:
                resp.close()
            except Exception:
                pass
        if proc is not None:
            kill_process_group(proc)

    def shutdown(self) -> None:
        self.cancel_active()
        self._close_warm()

    def _drain_stderr(self, proc: subprocess.Popen[bytes]) -> None:
        stream = proc.stderr
        if stream is None:
            return

        def _drain() -> None:
            try:
                while stream.read(4096):
                    pass
            except Exception:
                pass

        threading.Thread(target=_drain, daemon=True).start()

    def _start_agy_proc(self, model: str, cancel_event: threading.Event) -> tuple[subprocess.Popen[bytes], str]:
        problem = agy_bin_problem(self.agy_bin, IS_WINDOWS)
        if problem:
            raise RuntimeError(problem)
        if not AGENT_FILE_INSTALLED.is_file():
            raise RuntimeError(
                f"{AGENT_NAME} profili kurulu değil ({AGENT_FILE_INSTALLED}). "
                "Lütfen install_host.py çalıştırın."
            )
        SANDBOX_CWD.mkdir(parents=True, exist_ok=True)
        cmd = [
            self.agy_bin,
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--model",
            model,
            "--agent",
            AGENT_NAME,
            "--sandbox",
            "--disable-slash-commands",
            "--print-timeout",
            "0s",
            "--settings",
            self._settings_arg(),
        ]
        proc = subprocess.Popen(
            cmd,
            cwd=str(SANDBOX_CWD),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            bufsize=0,
            **popen_group_kwargs(IS_WINDOWS),
        )
        self._drain_stderr(proc)
        with self.state_lock:
            self.active_proc = proc

        deadline = time.monotonic() + 35
        sid = ""
        try:
            while True:
                ev = read_ndjson_line(proc, deadline, cancel_event)
                if ev is None:
                    raise RuntimeError("agy.exe init olayı göndermeden kapandı.")
                if ev.get("event") == "init":
                    sid = str(ev.get("conversation_id") or "")
                    break
            if not sid:
                raise RuntimeError("agy.exe oturum kimliği döndürmedi.")
        except BaseException:
            kill_process_group(proc)
            with self.state_lock:
                if self.active_proc is proc:
                    self.active_proc = None
            raise
        return proc, sid

    def _run_agy(
        self,
        rid: str,
        model: str,
        mode: str,
        prompt: str,
        page_context: dict[str, Any],
        history: list[dict[str, str]],
        new_chat: bool,
        cancel_event: threading.Event,
    ) -> None:
        if not model or not SAFE_ID_RE.match(model):
            raise ValueError("Geçersiz AGY model adı.")

        proc: Optional[subprocess.Popen[bytes]] = None
        reused_warm = False
        can_reuse_warm = mode == "chat" and not new_chat

        if can_reuse_warm:
            with self.state_lock:
                if (
                    self.warm_proc is not None
                    and self.warm_proc.poll() is None
                    and self.warm_model == model
                    and (time.monotonic() - self.warm_last_used) < 300
                ):
                    proc = self.warm_proc
                    self.active_proc = proc
                    reused_warm = True

        if proc is None:
            self._close_warm()
            self.send({"type": "status", "requestId": rid, "status": "starting"})
            proc, sid = self._start_agy_proc(model, cancel_event)
        else:
            sid = self.warm_sid or ""

        wrapped = build_user_message(
            mode=mode,
            user_prompt=prompt,
            page_context=page_context,
            history=history,
            include_history_inline=(not reused_warm and bool(history)),
        )
        assert proc.stdin is not None
        frame = (json.dumps({"event": "user", "message": {"content": wrapped}}, ensure_ascii=False) + "\n").encode("utf-8")
        proc.stdin.write(frame)
        proc.stdin.flush()

        deadline = time.monotonic() + AGY_TIMEOUT_SEC
        chunks: list[str] = []
        sent_delta = False
        result_obj: Optional[dict[str, Any]] = None

        try:
            while True:
                ev = read_ndjson_line(proc, deadline, cancel_event)
                if ev is None:
                    raise RuntimeError("agy.exe yanıtı tamamlamadan sonlandı.")
                kind = ev.get("event")
                if kind == "step_update":
                    step = ev.get("step_update") or {}
                    stype = str(step.get("step_type") or "")
                    if stype not in ALLOWED_STEP_TYPES:
                        kill_process_group(proc)
                        self._close_warm()
                        self.send(
                            {
                                "type": "error",
                                "requestId": rid,
                                "code": "SECURITY_BLOCKED",
                                "message": f"Güvenlik gereği izin verilmeyen adım engellendi ({stype}).",
                            }
                        )
                        return
                    if stype == "agent_response" and step.get("text_delta"):
                        delta = str(step["text_delta"])
                        chunks.append(delta)
                        sent_delta = True
                        self.send({"type": "delta", "requestId": rid, "text": delta})
                    elif stype in {"thought", "thinking", "reasoning"}:
                        self.send({"type": "status", "requestId": rid, "status": "thinking"})
                elif kind == "result":
                    result_obj = ev.get("result") or {}
                    break
        except BaseException:
            kill_process_group(proc)
            self._close_warm()
            with self.state_lock:
                if self.active_proc is proc:
                    self.active_proc = None
            raise

        full_text = "".join(chunks) if chunks else str((result_obj or {}).get("response") or "")
        if not sent_delta and full_text:
            self.send({"type": "delta", "requestId": rid, "text": full_text})

        with self.state_lock:
            self.active_proc = None
            if mode == "chat":
                self.warm_proc = proc
                self.warm_model = model
                self.warm_sid = sid
                self.warm_last_used = time.monotonic()
            else:
                # Eylem modunda her adım taze başlasın (DOM sürümü kirlenmesin)
                self.warm_proc = None
                self.warm_model = None
                self.warm_sid = None
        if mode != "chat":
            kill_process_group(proc)

        self.send({"type": "final", "requestId": rid, "text": full_text, "provider": "agy", "model": model})
        self.send({"type": "done", "requestId": rid})

    def _run_ollama(
        self,
        rid: str,
        model: str,
        mode: str,
        prompt: str,
        page_context: dict[str, Any],
        history: list[dict[str, str]],
        ollama_url: str,
        cancel_event: threading.Event,
    ) -> None:
        if not model:
            raise ValueError("Ollama modeli seçilmedi.")
        base_url = normalize_ollama_url(ollama_url)
        system_prompt = load_system_prompt()
        messages: list[dict[str, str]] = [{"role": "system", "content": system_prompt}]

        # Eylem modunda sadece son 2 özet mesajı ekle ki DOM her tur temiz değerlendirilsin
        hist_slice = history[-6:] if mode == "chat" else history[-2:]
        for h in hist_slice:
            role = "assistant" if h.get("role") == "assistant" else "user"
            content = str(h.get("content") or "").strip()
            if content:
                messages.append({"role": role, "content": content[:2500]})

        user_msg = build_user_message(
            mode=mode,
            user_prompt=prompt,
            page_context=page_context,
            history=None,
            include_history_inline=False,
            max_text_chars=6000,
            max_elements=130,
        )
        messages.append({"role": "user", "content": user_msg})

        payload: dict[str, Any] = {
            "model": model,
            "stream": True,
            "messages": messages,
            "options": {
                "temperature": 0.15 if mode != "chat" else 0.4,
                "num_ctx": 24576,
                "num_predict": 2048,
            },
        }
        m_low = model.lower()
        if "gpt-oss" in m_low:
            payload["think"] = "low"
        elif "qwen3" in m_low:
            payload["think"] = False

        self.send({"type": "status", "requestId": rid, "status": "connecting_ollama"})

        def _open_ollama_stream(body_dict: dict[str, Any]) -> Any:
            data = json.dumps(body_dict, ensure_ascii=False).encode("utf-8")
            req = urllib.request.Request(
                f"{base_url}/api/chat",
                data=data,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            return urllib.request.urlopen(req, timeout=OLLAMA_TIMEOUT_SEC)

        chunks: list[str] = []
        thinking_chunks: list[str] = []
        resp = None
        try:
            try:
                resp = _open_ollama_stream(payload)
            except urllib.error.HTTPError as http_err:
                err_body = http_err.read().decode("utf-8", errors="replace")
                if http_err.code == 400 and "think" in payload and "think" in err_body.lower():
                    fallback_payload = dict(payload)
                    fallback_payload.pop("think", None)
                    resp = _open_ollama_stream(fallback_payload)
                else:
                    raise RuntimeError(f"Ollama HTTP {http_err.code}: {err_body[:240]}")

            with self.state_lock:
                self.active_http_resp = resp

            while True:
                if cancel_event.is_set():
                    raise InterruptedError("İstek iptal edildi.")
                raw_line = resp.readline()
                if not raw_line:
                    break
                line = raw_line.decode("utf-8", errors="replace").strip()
                if not line:
                    continue
                obj = json.loads(line)
                if obj.get("error"):
                    raise RuntimeError(str(obj["error"]))
                msg = obj.get("message") or {}
                if msg.get("thinking"):
                    thinking_chunks.append(str(msg["thinking"]))
                    self.send({"type": "status", "requestId": rid, "status": "thinking"})
                piece = msg.get("content")
                if piece:
                    text_piece = str(piece)
                    chunks.append(text_piece)
                    self.send({"type": "delta", "requestId": rid, "text": text_piece})
                if obj.get("done") is True:
                    break
        except urllib.error.URLError as exc:
            raise RuntimeError(f"Ollama sunucusuna bağlanılamadı ({base_url}): {exc.reason}")
        finally:
            with self.state_lock:
                if self.active_http_resp is resp:
                    self.active_http_resp = None
            if resp is not None:
                try:
                    resp.close()
                except Exception:
                    pass

        full_text = "".join(chunks).strip()
        if not full_text:
            full_text = "".join(thinking_chunks).strip()
        self.send({"type": "final", "requestId": rid, "text": full_text, "provider": "ollama", "model": model})
        self.send({"type": "done", "requestId": rid})

    def _run_worker(self, msg: dict[str, Any], cancel_event: threading.Event) -> None:
        rid = str(msg.get("requestId") or "")
        provider = str(msg.get("provider") or "agy").lower()
        model = str(msg.get("model") or "").strip()
        mode = str(msg.get("mode") or "chat").lower()
        if mode not in {"chat", "confirm", "agent"}:
            mode = "chat"
        prompt = str(msg.get("prompt") or "")
        page_context = msg.get("pageContext") if isinstance(msg.get("pageContext"), dict) else {}
        history = msg.get("history") if isinstance(msg.get("history"), list) else []
        ollama_url = str(msg.get("ollamaUrl") or OLLAMA_DEFAULT_URL)
        new_chat = bool(msg.get("newChat", False))

        started = time.monotonic()
        log_meta("run_start", requestId=rid, provider=provider, model=model, mode=mode)
        try:
            if provider == "ollama":
                self._run_ollama(rid, model, mode, prompt, page_context, history, ollama_url, cancel_event)
            else:
                self._run_agy(rid, model, mode, prompt, page_context, history, new_chat, cancel_event)
            log_meta("run_done", requestId=rid, provider=provider, model=model, ms=int((time.monotonic() - started) * 1000))
        except InterruptedError:
            self.send({"type": "error", "requestId": rid, "code": "CANCELLED", "message": "İşlem durduruldu."})
        except Exception as exc:
            log_meta("run_error", requestId=rid, provider=provider, error=str(exc))
            self.send({"type": "error", "requestId": rid, "code": "RUN_ERROR", "message": str(exc)})
        finally:
            with self.state_lock:
                if self.active_cancel is cancel_event:
                    self.active_cancel = None

    def _catalog_worker(self, msg: dict[str, Any]) -> None:
        rid = str(msg.get("requestId") or "")
        ollama_url = normalize_ollama_url(msg.get("ollamaUrl"))
        results: dict[str, Any] = {}

        def _agy_job() -> None:
            results["agy"] = fetch_agy_models(self.agy_bin)

        def _ollama_job() -> None:
            results["ollama"] = fetch_ollama_models(ollama_url)

        t1 = threading.Thread(target=_agy_job, daemon=True)
        t2 = threading.Thread(target=_ollama_job, daemon=True)
        t1.start()
        t2.start()
        t1.join()
        t2.join()

        self.send(
            {
                "type": "catalog",
                "requestId": rid,
                "agy": results.get("agy", {"ok": False, "models": []}),
                "ollama": results.get("ollama", {"ok": False, "url": ollama_url, "models": []}),
            }
        )

    def _share_to_agy(self, msg: dict[str, Any]) -> None:
        rid = str(msg.get("requestId") or "")
        page_ctx = msg.get("pageContext") if isinstance(msg.get("pageContext"), dict) else {}
        data_url = str(msg.get("screenshotDataUrl") or "").strip()

        LIVE_CONTEXT_DIR.mkdir(parents=True, exist_ok=True)
        md_path = LIVE_CONTEXT_DIR / "latest_page.md"
        png_path = LIVE_CONTEXT_DIR / "latest_screen.png"
        saved_png: Optional[str] = None

        if data_url.startswith("data:image/") and ";base64," in data_url:
            b64_part = data_url.split(";base64,", 1)[1]
            png_bytes = base64.b64decode(b64_part)
            tmp_png = LIVE_CONTEXT_DIR / "latest_screen.png.tmp"
            tmp_png.write_bytes(png_bytes)
            os.replace(tmp_png, png_path)
            saved_png = str(png_path)
        elif png_path.exists():
            try:
                png_path.unlink()
            except Exception:
                pass

        ts_local = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        title = str(page_ctx.get("title") or "(Başlıksız Sayfa)")
        url = str(page_ctx.get("url") or "(URL yok)")
        selection_raw = str(page_ctx.get("selectionText") or "").strip()
        visible_raw = str(page_ctx.get("visibleText") or "")[:20_000]
        selection, red1 = redact_sensitive_text(selection_raw)
        visible_text, red2 = redact_sensitive_text(visible_raw)
        redacted_total = red1 + red2
        elements = page_ctx.get("elements") if isinstance(page_ctx.get("elements"), list) else []
        safety = page_ctx.get("safetyFlags") if isinstance(page_ctx.get("safetyFlags"), dict) else {}

        safety_list = [k for k, v in safety.items() if v]
        el_text = format_elements_compact(elements) if elements else "(etkileşimli eleman yok)"

        lines = [
            "# CEO Asistan — Canlı Tarayıcı Ekranı",
            "",
            f"- **Zaman:** {ts_local}",
            f"- **Başlık:** {title}",
            f"- **URL:** {url}",
            f"- **Ekran Görüntüsü:** {saved_png or '(yok)'}",
            f"- **Güvenlik İşaretleri:** {', '.join(safety_list) if safety_list else 'yok'}"
            + (f" ({redacted_total} hassas veri maskelendi)" if redacted_total else ""),
            "",
        ]
        if selection:
            lines.extend(["## Seçili Metin", "", selection, ""])
        lines.extend(
            [
                f"## Etkileşimli Elemanlar ({len(elements)})",
                "",
                "```text",
                el_text,
                "```",
                "",
                "## Görünür Sayfa Metni",
                "",
                "```text",
                visible_text or "(boş)",
                "```",
                "",
            ]
        )

        tmp_md = LIVE_CONTEXT_DIR / "latest_page.md.tmp"
        tmp_md.write_text("\n".join(lines), encoding="utf-8")
        os.replace(tmp_md, md_path)

        log_meta("share_to_agy", requestId=rid, has_png=bool(saved_png), elements=len(elements))
        self.send(
            {
                "type": "shared_to_agy",
                "requestId": rid,
                "ok": True,
                "markdownPath": str(md_path),
                "screenshotPath": saved_png,
                "timestamp": ts_local,
            }
        )

    def handle_message(self, msg: dict[str, Any]) -> None:
        mtype = str(msg.get("type") or "")
        rid = str(msg.get("requestId") or "")

        if mtype == "ping":
            self.send({"type": "pong", "requestId": rid, "version": HOST_VERSION})
            return

        if mtype == "catalog":
            threading.Thread(target=self._catalog_worker, args=(msg,), daemon=True).start()
            return

        if mtype == "share_to_agy":
            self._share_to_agy(msg)
            return

        if mtype == "cancel":
            self.cancel_active()
            self.send({"type": "cancelled", "requestId": rid})
            return

        if mtype == "reset_chat":
            self.cancel_active()
            self._close_warm()
            self.send({"type": "reset_ok", "requestId": rid})
            return

        if mtype == "run":
            self.cancel_active()
            cancel_ev = threading.Event()
            with self.state_lock:
                self.active_cancel = cancel_ev
            t = threading.Thread(target=self._run_worker, args=(msg, cancel_ev), daemon=True)
            with self.state_lock:
                self.active_thread = t
            t.start()
            return

        self.send({"type": "error", "requestId": rid, "code": "UNKNOWN_TYPE", "message": f"Bilinmeyen mesaj türü: {mtype}"})

    def serve_forever(self) -> int:
        try:
            while True:
                try:
                    msg = read_native_message(self.in_stream)
                except EOFError:
                    break
                except Exception as exc:
                    self.send({"type": "error", "requestId": "", "code": "INVALID_FRAME", "message": str(exc)})
                    continue
                if msg is None:
                    break
                self.handle_message(msg)
        finally:
            self.shutdown()
        return 0


def main() -> int:
    set_windows_binary_stdio()
    host = CopilotHost()

    def _sig(_signum: int, _frame: Any) -> None:
        host.shutdown()
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, _sig)
    if hasattr(signal, "SIGINT"):
        signal.signal(signal.SIGINT, _sig)
    return host.serve_forever()


if __name__ == "__main__":
    raise SystemExit(main())
