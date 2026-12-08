#!/usr/bin/env python3
"""Generate PNG icons and deterministic RSA public key in manifest.json for AGY Browser Copilot."""
from __future__ import annotations

import base64
import hashlib
import json
import math
import os
import shutil
import struct
import subprocess
import zlib
from pathlib import Path

ICON_SIZES = (16, 48, 128)
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
PROJECT_DIR = Path(__file__).resolve().parent.parent
EXT_DIR = PROJECT_DIR / "extension"


def compute_extension_id(pub_der: bytes) -> str:
    digest = hashlib.sha256(pub_der).digest()[:16]
    return "".join(
        chr(ord("a") + ((b >> 4) & 0x0F)) + chr(ord("a") + (b & 0x0F))
        for b in digest
    )


def _der_len(length: int) -> bytes:
    if length < 0x80:
        return bytes([length])
    raw = length.to_bytes((length.bit_length() + 7) // 8, "big")
    return bytes([0x80 | len(raw)]) + raw


def _der_tlv(tag: int, content: bytes) -> bytes:
    return bytes([tag]) + _der_len(len(content)) + content


def _der_int(unsigned_bytes: bytes) -> bytes:
    b = unsigned_bytes.lstrip(b"\x00") or b"\x00"
    if b[0] & 0x80:
        b = b"\x00" + b
    return _der_tlv(0x02, b)


def generate_public_key_der() -> bytes:
    """Generate an ephemeral 2048-bit RSA public key in SubjectPublicKeyInfo DER format."""
    if os.name == "nt":
        ps_cmd = (
            "$rsa = New-Object System.Security.Cryptography.RSACryptoServiceProvider(2048); "
            "try { $p = $rsa.ExportParameters($false); "
            "Write-Output ([Convert]::ToBase64String($p.Modulus) + ':' + [Convert]::ToBase64String($p.Exponent)) } "
            "finally { $rsa.Dispose() }"
        )
        res = subprocess.run(
            ["powershell.exe", "-NoProfile", "-Command", ps_cmd],
            capture_output=True,
            text=True,
            check=True,
        )
        mod_b64, exp_b64 = (res.stdout or "").strip().split(":", 1)
        modulus = base64.b64decode(mod_b64)
        exponent = base64.b64decode(exp_b64)
        rsa_pubkey = _der_tlv(0x30, _der_int(modulus) + _der_int(exponent))
        # rsaEncryption OID (1.2.840.113549.1.1.1) + NULL
        alg_id = _der_tlv(
            0x30,
            bytes.fromhex("06092a864886f70d0101010500"),
        )
        bit_string = _der_tlv(0x03, b"\x00" + rsa_pubkey)
        return _der_tlv(0x30, alg_id + bit_string)

    openssl = shutil.which("openssl") or "/usr/bin/openssl"
    gen = subprocess.run([openssl, "genrsa", "2048"], capture_output=True, check=True)
    pub = subprocess.run(
        [openssl, "rsa", "-pubout", "-outform", "DER"],
        input=gen.stdout,
        capture_output=True,
        check=True,
    )
    return pub.stdout


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def encode_rgba_png(width: int, height: int, pixels: bytearray) -> bytes:
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    raw = bytearray()
    stride = width * 4
    for y in range(height):
        raw.append(0)
        raw.extend(pixels[y * stride : (y + 1) * stride])
    idat = zlib.compress(bytes(raw), level=9)
    return PNG_SIGNATURE + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")


def _blend(buf: bytearray, idx: int, r: float, g: float, b: float, a: float) -> None:
    if a <= 0.0:
        return
    a = min(1.0, max(0.0, a))
    dr, dg, db, da = buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3] / 255.0
    oa = a + da * (1.0 - a)
    if oa <= 0.0:
        return
    buf[idx] = int(round((r * a + dr * da * (1.0 - a)) / oa))
    buf[idx + 1] = int(round((g * a + dg * da * (1.0 - a)) / oa))
    buf[idx + 2] = int(round((b * a + db * da * (1.0 - a)) / oa))
    buf[idx + 3] = int(round(oa * 255.0))


def _dist_seg(px: float, py: float, x1: float, y1: float, x2: float, y2: float) -> float:
    vx, vy = x2 - x1, y2 - y1
    wx, wy = px - x1, py - y1
    sq = vx * vx + vy * vy
    if sq == 0.0:
        return math.hypot(wx, wy)
    t = max(0.0, min(1.0, (wx * vx + wy * vy) / sq))
    return math.hypot(px - (x1 + t * vx), py - (y1 + t * vy))


def render_icon(size: int) -> bytes:
    """Render an Ocean/Navy badge (#18274A -> #0f766e) with a bright cyan cursor/spark glyph."""
    pixels = bytearray(size * size * 4)
    margin = max(0.75, size * 0.06)
    half = (size / 2.0) - margin
    radius = max(2.5, size * 0.24)
    cx = cy = size / 2.0

    # Pointer arrow + spark
    p1x, p1y = 0.28 * size, 0.24 * size
    p2x, p2y = 0.28 * size, 0.74 * size
    p3x, p3y = 0.72 * size, 0.50 * size
    stroke = max(1.0, size * 0.075)
    sp_x, sp_y = 0.72 * size, 0.26 * size
    sp_len = max(1.6, size * 0.11)
    sp_t = max(0.65, size * 0.032)

    for y in range(size):
        py = y + 0.5
        for x in range(size):
            px = x + 0.5
            idx = (y * size + x) * 4
            dx = abs(px - cx) - (half - radius)
            dy = abs(py - cy) - (half - radius)
            d_bg = math.hypot(max(dx, 0.0), max(dy, 0.0)) + min(max(dx, dy), 0.0) - radius
            cov_bg = max(0.0, min(1.0, 0.5 - d_bg))
            if cov_bg > 0.0:
                t = max(0.0, min(1.0, (x + y) / (2.0 * size)))
                _blend(pixels, idx, 24.0 + (15.0 - 24.0) * t, 39.0 + (118.0 - 39.0) * t, 74.0 + (110.0 - 74.0) * t, cov_bg)
                if -1.3 <= d_bg <= 0.0:
                    _blend(pixels, idx, 49.0, 183.0, 188.0, 0.55 * cov_bg)

            d_play = min(
                _dist_seg(px, py, p1x, p1y, p2x, p2y),
                _dist_seg(px, py, p1x, p1y, p3x, p3y),
                _dist_seg(px, py, p2x, p2y, p3x, p3y),
            ) - stroke
            cov_p = max(0.0, min(1.0, 0.5 - d_play))
            if cov_p > 0.0:
                _blend(pixels, idx, 241.0, 245.0, 249.0, cov_p)

            d_sp = min(
                _dist_seg(px, py, sp_x - sp_len, sp_y, sp_x + sp_len, sp_y),
                _dist_seg(px, py, sp_x, sp_y - sp_len, sp_x, sp_y + sp_len),
            ) - sp_t
            cov_sp = max(0.0, min(1.0, 0.5 - d_sp))
            if cov_sp > 0.0:
                _blend(pixels, idx, 49.0, 183.0, 188.0, cov_sp)

    return encode_rgba_png(size, size, pixels)


def main() -> int:
    manifest_path = EXT_DIR / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    existing_key = str(manifest.get("key") or "").strip()
    if existing_key:
        pub_der = base64.b64decode(existing_key)
    else:
        pub_der = generate_public_key_der()
        manifest["key"] = base64.b64encode(pub_der).decode("ascii")
        manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    ext_id = compute_extension_id(pub_der)
    icons_dir = EXT_DIR / "icons"
    icons_dir.mkdir(parents=True, exist_ok=True)
    for size in ICON_SIZES:
        (icons_dir / f"icon-{size}.png").write_bytes(render_icon(size))

    print(json.dumps({"extension_id": ext_id, "icons_dir": str(icons_dir)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
