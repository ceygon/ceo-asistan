#!/usr/bin/env python3
"""Install Native Messaging host and Chrome-Copilot profile for Chrome, Edge, Comet, Brave, and Chromium (Windows & macOS)."""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import shutil
import stat
import struct
import subprocess
import sys
from pathlib import Path
from typing import Any, Optional

HOST_NAME = "com.ceyhun.agy_copilot"
PROJECT_DIR = Path(__file__).resolve().parent.parent
HOST_DIR = PROJECT_DIR / "host"
EXT_DIR = PROJECT_DIR / "extension"
AGENT_SRC = HOST_DIR / "Chrome-Copilot-AGENT.md"
AGENT_DST = Path.home() / ".gemini" / "config" / "agents" / "Chrome-Copilot" / "AGENT.md"
LIVE_CONTEXT_DIR = Path.home() / ".ceo-asistan" / "live_context"
IS_WINDOWS = os.name == "nt"

WINDOWS_BROWSER_REG_PATHS = [
    ("Chrome", f"Software\\Google\\Chrome\\NativeMessagingHosts\\{HOST_NAME}"),
    ("Edge", f"Software\\Microsoft\\Edge\\NativeMessagingHosts\\{HOST_NAME}"),
    ("Perplexity Comet", f"Software\\Perplexity\\Comet\\NativeMessagingHosts\\{HOST_NAME}"),
    ("Comet Root", f"Software\\Comet\\NativeMessagingHosts\\{HOST_NAME}"),
    ("Comet Browser", f"Software\\Comet\\Browser\\NativeMessagingHosts\\{HOST_NAME}"),
    ("Brave", f"Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\{HOST_NAME}"),
    ("Vivaldi", f"Software\\Vivaldi\\NativeMessagingHosts\\{HOST_NAME}"),
    ("Opera", f"Software\\Opera Software\\NativeMessagingHosts\\{HOST_NAME}"),
    ("Chromium", f"Software\\Chromium\\NativeMessagingHosts\\{HOST_NAME}"),
]


def _win_short_path(path_str: str) -> str:
    """Return 8.3 short path on Windows when available (avoids Turkish/Unicode .bat issues)."""
    if not IS_WINDOWS or not path_str:
        return path_str
    try:
        import ctypes

        buf = ctypes.create_unicode_buffer(1024)
        res = ctypes.windll.kernel32.GetShortPathNameW(str(path_str), buf, 1024)
        if res and buf.value:
            return buf.value
    except Exception:
        pass
    return path_str

MAC_BROWSER_HOST_DIRS = [
    ("Chrome", Path.home() / "Library/Application Support/Google/Chrome/NativeMessagingHosts"),
    ("Perplexity Comet", Path.home() / "Library/Application Support/Perplexity/Comet/NativeMessagingHosts"),
    ("Comet", Path.home() / "Library/Application Support/Comet/NativeMessagingHosts"),
    ("Edge", Path.home() / "Library/Application Support/Microsoft Edge/NativeMessagingHosts"),
    ("Brave", Path.home() / "Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"),
    ("Arc", Path.home() / "Library/Application Support/Arc/User Data/NativeMessagingHosts"),
    ("Chromium", Path.home() / "Library/Application Support/Chromium/NativeMessagingHosts"),
]


def extension_id_from_manifest(manifest_path: Path) -> str:
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    key_b64 = str(data.get("key") or "").strip()
    if not key_b64:
        raise ValueError("manifest.json içinde 'key' alanı eksik. Önce generate_assets.py çalıştırın.")
    pub_der = base64.b64decode(key_b64)
    digest = hashlib.sha256(pub_der).digest()[:16]
    return "".join(
        chr(ord("a") + ((b >> 4) & 0x0F)) + chr(ord("a") + (b & 0x0F))
        for b in digest
    )


def frame_msg(payload: dict[str, Any]) -> bytes:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    return struct.pack("<I", len(body)) + body


def read_framed(data: bytes) -> Optional[dict[str, Any]]:
    if len(data) < 4:
        return None
    size = struct.unpack("<I", data[:4])[0]
    body = data[4 : 4 + size]
    if len(body) != size:
        return None
    return json.loads(body.decode("utf-8"))


def ping_host(launcher: list[str]) -> tuple[bool, str]:
    rid = "ping\n\x1a-tr-şğüöçı"
    try:
        proc = subprocess.run(
            launcher,
            input=frame_msg({"type": "ping", "requestId": rid}),
            capture_output=True,
            timeout=15,
            check=False,
        )
    except Exception as exc:
        return False, f"başlatılamadı: {exc}"
    try:
        reply = read_framed(proc.stdout)
    except Exception as exc:
        return False, f"yanıt çözülemedi: {exc}; stderr={proc.stderr[-250:]!r}"
    if not reply or reply.get("type") != "pong" or reply.get("requestId") != rid:
        return False, f"beklenmeyen yanıt: {reply!r}"
    return True, f"pong v{reply.get('version')}"


def install_agent_profile() -> str:
    src_text = AGENT_SRC.read_text(encoding="utf-8")
    AGENT_DST.parent.mkdir(parents=True, exist_ok=True)
    if AGENT_DST.is_file() and AGENT_DST.read_text(encoding="utf-8") == src_text:
        return "güncel"
    AGENT_DST.write_text(src_text, encoding="utf-8")
    return "kuruldu"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kontrol", action="store_true", help="Yalnızca ön denetim yap.")
    args = parser.parse_args()

    sys.path.insert(0, str(HOST_DIR))
    import agy_copilot_host as host_mod  # noqa: E402

    agy_bin = host_mod.resolve_agy_bin()
    agy_err = host_mod.agy_bin_problem(agy_bin, IS_WINDOWS)
    agy_catalog = host_mod.fetch_agy_models(agy_bin) if agy_err is None else {"ok": False, "models": [], "error": agy_err}
    ollama_info = host_mod.fetch_ollama_models(host_mod.OLLAMA_DEFAULT_URL)
    ext_id = extension_id_from_manifest(EXT_DIR / "manifest.json")

    checks = [
        {"denetim": "Python", "ok": sys.version_info >= (3, 9), "detay": sys.version.split()[0]},
        {"denetim": "Antigravity CLI (agy)", "ok": agy_err is None, "detay": agy_err or agy_bin},
        {
            "denetim": "Antigravity Oturumu (agy models)",
            "ok": bool(agy_catalog.get("ok")),
            "detay": f"{len(agy_catalog.get('models') or [])} model algılandı"
            if agy_catalog.get("ok")
            else f"oturum yok veya agy girişi gerekli: {agy_catalog.get('error')}",
        },
        {
            "denetim": "Ollama (opsiyonel)",
            "ok": bool(ollama_info.get("ok")),
            "detay": f"{len(ollama_info.get('models') or [])} yerel model" if ollama_info.get("ok") else "kurulu/çalışıyor değil (opsiyonel)",
        },
        {"denetim": "Extension ID", "ok": len(ext_id) == 32, "detay": ext_id},
    ]

    if args.kontrol:
        print(json.dumps({"kip": "kontrol", "denetimler": checks}, ensure_ascii=False, indent=2))
        return 0

    LIVE_CONTEXT_DIR.mkdir(parents=True, exist_ok=True)
    profile_state = install_agent_profile()
    host_py = HOST_DIR / "agy_copilot_host.py"
    registered_browsers: list[dict[str, str]] = []

    if IS_WINDOWS:
        launcher = HOST_DIR / "run_host.bat"
        safe_agy = _win_short_path(agy_bin)
        safe_py = _win_short_path(sys.executable)
        safe_host = _win_short_path(str(host_py))
        bat_content = (
            "@echo off\r\n"
            "chcp 65001 >nul\r\n"
            "set PYTHONUTF8=1\r\n"
            "set PYTHONUNBUFFERED=1\r\n"
            f'set "AGY_BIN={safe_agy}"\r\n'
            f'"{safe_py}" -u "{safe_host}" %*\r\n'
        )
        with open(launcher, "w", encoding="utf-8", newline="") as fh:
            fh.write(bat_content)

        ok_ping, ping_detail = ping_host(["cmd.exe", "/d", "/c", str(launcher)])
        checks.append({"denetim": "Native Host Ping", "ok": ok_ping, "detay": ping_detail})
        if not ok_ping:
            print(json.dumps({"sonuç": "HATA", "denetimler": checks}, ensure_ascii=False, indent=2))
            return 1

        manifest_file = HOST_DIR / f"{HOST_NAME}.json"
        host_manifest = {
            "name": HOST_NAME,
            "description": "CEO Asistan Native Messaging Host",
            "path": str(launcher),
            "type": "stdio",
            "allowed_origins": [f"chrome-extension://{ext_id}/"],
        }
        manifest_file.write_text(json.dumps(host_manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

        import winreg  # noqa: E402

        for label, reg_path in WINDOWS_BROWSER_REG_PATHS:
            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, reg_path) as key:
                winreg.SetValueEx(key, "", 0, winreg.REG_SZ, str(manifest_file))
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, reg_path) as key:
                val = winreg.QueryValueEx(key, "")[0]
            if val == str(manifest_file):
                registered_browsers.append({"tarayici": label, "yol": f"HKCU\\{reg_path}"})
    else:
        launcher = HOST_DIR / "run_host.sh"
        sh_content = (
            "#!/usr/bin/env bash\n"
            "export PYTHONUTF8=1\n"
            "export PYTHONUNBUFFERED=1\n"
            f'export AGY_BIN="{agy_bin}"\n'
            f'exec "{sys.executable}" -u "{host_py}" "$@"\n'
        )
        launcher.write_text(sh_content, encoding="utf-8")
        os.chmod(launcher, launcher.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)

        ok_ping, ping_detail = ping_host([str(launcher)])
        checks.append({"denetim": "Native Host Ping", "ok": ok_ping, "detay": ping_detail})
        if not ok_ping:
            print(json.dumps({"sonuç": "HATA", "denetimler": checks}, ensure_ascii=False, indent=2))
            return 1

        host_manifest = {
            "name": HOST_NAME,
            "description": "CEO Asistan Native Messaging Host",
            "path": str(launcher),
            "type": "stdio",
            "allowed_origins": [f"chrome-extension://{ext_id}/"],
        }
        manifest_text = json.dumps(host_manifest, indent=2, ensure_ascii=False) + "\n"
        manifest_file = HOST_DIR / f"{HOST_NAME}.json"
        manifest_file.write_text(manifest_text, encoding="utf-8")

        for label, host_dir in MAC_BROWSER_HOST_DIRS:
            if label == "Chrome" or host_dir.parent.exists():
                host_dir.mkdir(parents=True, exist_ok=True)
                target = host_dir / f"{HOST_NAME}.json"
                target.write_text(manifest_text, encoding="utf-8")
                registered_browsers.append({"tarayici": label, "yol": str(target)})

    summary_payload: dict[str, Any] = {
        "sonuç": "TAMAM",
        "extension_id": ext_id,
        "agent_profili": profile_state,
        "live_context_dir": str(LIVE_CONTEXT_DIR),
        "host_manifest": str(manifest_file),
        "kayitli_tarayicilar": registered_browsers,
        "denetimler": checks,
    }
    if not agy_catalog.get("ok"):
        summary_payload["uyari"] = (
            "Antigravity CLI (agy) modelleri henüz listelenemedi. "
            "Terminalde 'agy' yazıp oturum açın (veya agy CLI kurulu olduğundan emin olun)."
        )
    print(json.dumps(summary_payload, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
