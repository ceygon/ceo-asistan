import json
from pathlib import Path
import re
import struct
import subprocess
import unittest

PROJECT_DIR = Path(__file__).resolve().parent.parent
RUN_BAT = PROJECT_DIR / "host" / "run_host.bat"


def frame(payload: dict) -> bytes:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    return struct.pack("<I", len(body)) + body


def read_all_frames(data: bytes) -> list[dict]:
    frames = []
    pos = 0
    while pos + 4 <= len(data):
        size = struct.unpack("<I", data[pos : pos + 4])[0]
        pos += 4
        body = data[pos : pos + size]
        pos += size
        if len(body) == size:
            frames.append(json.loads(body.decode("utf-8")))
    return frames


def extract_json_from_text(text: str) -> dict:
    m = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, flags=re.IGNORECASE)
    raw = m.group(1).strip() if m else text.strip()
    start = raw.find("{")
    end = raw.rfind("}")
    if start != -1 and end != -1:
        raw = raw[start : end + 1]
    return json.loads(raw)


def call_host(messages: list[dict], timeout: int = 120, stop_types: tuple[str, ...] = ("pong", "catalog", "done", "error")) -> list[dict]:
    proc = subprocess.Popen(
        ["cmd.exe", "/d", "/c", str(RUN_BAT)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    assert proc.stdin is not None and proc.stdout is not None
    for m in messages:
        proc.stdin.write(frame(m))
    proc.stdin.flush()

    frames: list[dict] = []
    import time
    deadline = time.monotonic() + timeout
    try:
        while time.monotonic() < deadline:
            header = proc.stdout.read(4)
            if not header or len(header) < 4:
                break
            size = struct.unpack("<I", header)[0]
            body = proc.stdout.read(size)
            if len(body) != size:
                break
            msg = json.loads(body.decode("utf-8"))
            frames.append(msg)
            if msg.get("type") in stop_types:
                break
    finally:
        try:
            proc.stdin.close()
        except Exception:
            pass
        try:
            proc.wait(timeout=10)
        except Exception:
            proc.kill()
    return frames


MOCK_PAGE_CONTEXT = {
    "title": "Deneme Formu",
    "url": "https://example.local/test",
    "visibleText": "Soru 1: Türkiye'nin başkenti hangi ildir? İstanbul, Ankara, İzmir.\nNext butonu geri sayımda.",
    "elements": [
        {"id": 1, "tag": "input", "type": "radio", "groupLabel": "Soru 1: Türkiye'nin başkenti hangi ildir?", "label": "İstanbul", "checked": False},
        {"id": 2, "tag": "input", "type": "radio", "groupLabel": "Soru 1: Türkiye'nin başkenti hangi ildir?", "label": "Ankara", "checked": False},
        {"id": 3, "tag": "input", "type": "radio", "groupLabel": "Soru 1: Türkiye'nin başkenti hangi ildir?", "label": "İzmir", "checked": False},
        {"id": 4, "tag": "button", "text": "Next (4s)", "disabled": True},
    ],
    "safetyFlags": {"hasCaptcha": False, "hasPasswordField": False, "hasPaymentHints": False},
}


class CopilotHostTests(unittest.TestCase):
    def test_ping(self) -> None:
        rid = "ping\n\x1a-şğüöçı"
        frames = call_host([{"type": "ping", "requestId": rid}], timeout=15)
        self.assertTrue(frames)
        self.assertEqual(frames[0]["type"], "pong")
        self.assertEqual(frames[0]["requestId"], rid)

    def test_catalog_both_providers(self) -> None:
        frames = call_host([{"type": "catalog", "requestId": "cat-1"}], timeout=30)
        cat = next((f for f in frames if f.get("type") == "catalog"), None)
        self.assertIsNotNone(cat, f"Catalog missing in {frames!r}")
        self.assertTrue(cat["agy"]["ok"], f"AGY catalog failed: {cat['agy']}")
        self.assertGreater(len(cat["agy"]["models"]), 0)
        self.assertTrue(cat["ollama"]["ok"], f"Ollama catalog failed: {cat['ollama']}")
        self.assertGreater(len(cat["ollama"]["models"]), 0)

    def test_live_run_agy_action_json(self) -> None:
        frames = call_host(
            [
                {
                    "type": "run",
                    "requestId": "run-agy-1",
                    "provider": "agy",
                    "model": "gemini-4-hydrogen-low",
                    "mode": "confirm",
                    "prompt": "Doğru cevabı seç ve Next butonu aktif olunca bas.",
                    "pageContext": MOCK_PAGE_CONTEXT,
                    "history": [],
                }
            ],
            timeout=90,
        )
        errors = [f for f in frames if f.get("type") == "error"]
        self.assertEqual(errors, [], f"AGY returned error: {errors!r}")
        final = next((f for f in frames if f.get("type") == "final"), None)
        self.assertIsNotNone(final, f"No final frame: {frames!r}")
        parsed = extract_json_from_text(final["text"])
        self.assertIsInstance(parsed.get("actions"), list)
        self.assertGreaterEqual(len(parsed["actions"]), 1)

    def test_live_run_ollama_action_json(self) -> None:
        cat_frames = call_host([{"type": "catalog", "requestId": "cat-oll"}], timeout=30)
        cat = next(f for f in cat_frames if f.get("type") == "catalog")
        ollama_models = [m["id"] for m in cat["ollama"]["models"]]
        preferred = next((m for m in ("gpt-oss:20b", "qwen3-coder:30b") if m in ollama_models), ollama_models[0])

        frames = call_host(
            [
                {
                    "type": "run",
                    "requestId": "run-oll-1",
                    "provider": "ollama",
                    "model": preferred,
                    "mode": "confirm",
                    "prompt": "Doğru cevabı seç ve Next butonu aktif olunca bas.",
                    "pageContext": MOCK_PAGE_CONTEXT,
                    "history": [],
                }
            ],
            timeout=120,
        )
        errors = [f for f in frames if f.get("type") == "error"]
        self.assertEqual(errors, [], f"Ollama returned error: {errors!r}")
        final = next((f for f in frames if f.get("type") == "final"), None)
        self.assertIsNotNone(final, f"No final frame: {frames!r}")
        parsed = extract_json_from_text(final["text"])
        self.assertIsInstance(parsed.get("actions"), list)
        self.assertGreaterEqual(len(parsed["actions"]), 1)

    def test_share_to_agy(self) -> None:
        one_px_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
        frames = call_host(
            [
                {
                    "type": "share_to_agy",
                    "requestId": "share-1",
                    "pageContext": {**MOCK_PAGE_CONTEXT, "selectionText": "Seçili test metni"},
                    "screenshotDataUrl": one_px_png,
                }
            ],
            timeout=15,
            stop_types=("shared_to_agy", "error"),
        )
        res = next((f for f in frames if f.get("type") == "shared_to_agy"), None)
        self.assertIsNotNone(res, f"Missing shared_to_agy in {frames!r}")
        self.assertTrue(res["ok"])
        md_path = Path(res["markdownPath"])
        png_path = Path(res["screenshotPath"])
        self.assertTrue(md_path.is_file())
        self.assertTrue(png_path.is_file())
        md_text = md_path.read_text(encoding="utf-8")
        self.assertIn("Deneme Formu", md_text)
        self.assertIn("Seçili test metni", md_text)
        self.assertEqual(md_path.parent, Path.home() / ".ceo-asistan" / "live_context")

    def test_redact_sensitive_text(self) -> None:
        import sys
        sys.path.insert(0, str(PROJECT_DIR / "host"))
        import agy_copilot_host as host_mod

        sample_tok = "sk-" + "testvalue" * 3
        sample_card = "4532 " + "0151 " + "1283 " + "0366"
        raw = f"Key={sample_tok} Card={sample_card} Normal=1234567890"
        cleaned, count = host_mod.redact_sensitive_text(raw)
        self.assertEqual(count, 2)
        self.assertNotIn(sample_tok, cleaned)
        self.assertNotIn("4532", cleaned)
        self.assertIn("[GİZLENDİ]", cleaned)
        self.assertIn("[KART-GİZLENDİ]", cleaned)
        self.assertIn("1234567890", cleaned)

    def test_navigate_both_providers(self) -> None:
        amazon_ctx = {
            "title": "Amazon.com.tr",
            "url": "https://www.amazon.com.tr/",
            "visibleText": "Amazon.com.tr ana sayfa. Çok satanlar, fırsatlar.",
            "elements": [
                {"id": 1, "tag": "input", "type": "text", "label": "Amazon.com.tr Ara", "placeholder": "Ara Amazon.com.tr"},
                {"id": 2, "tag": "input", "type": "submit", "value": "Git"},
            ],
            "safetyFlags": {"hasCaptcha": False, "hasPasswordField": False, "hasPaymentHints": False},
        }
        prompt = "sozcu gazetesi web sayfasına git teknoloji haberlerine tıkla"
        for provider, model in (("agy", "gemini-4-hydrogen-low"), ("ollama", "gpt-oss:20b")):
            frames = call_host(
                [
                    {
                        "type": "run",
                        "requestId": f"nav-{provider}",
                        "provider": provider,
                        "model": model,
                        "mode": "agent",
                        "prompt": prompt,
                        "pageContext": amazon_ctx,
                        "history": [],
                    }
                ],
                timeout=90,
            )
            errors = [f for f in frames if f.get("type") == "error"]
            self.assertEqual(errors, [], f"{provider} error: {errors!r}")
            final = next((f for f in frames if f.get("type") == "final"), None)
            self.assertIsNotNone(final, f"{provider} missing final: {frames!r}")
            self.assertTrue(final["text"].strip(), f"{provider} returned empty text!")
            parsed = extract_json_from_text(final["text"])
            actions = parsed.get("actions") or []
            nav = next((a for a in actions if a.get("type") in ("navigate", "open_tab")), None)
            self.assertIsNotNone(nav, f"{provider} did not emit navigate action: {parsed!r}")
            self.assertIn("sozcu", str(nav.get("url") or "").lower())


if __name__ == "__main__":
    unittest.main()
