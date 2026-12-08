#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
echo "=== CEO Asistan Kurulumu (macOS / Linux) ==="
python3 scripts/install_host.py
echo ""
echo "Simdi Comet veya Chrome'da comet://extensions / chrome://extensions acip"
echo "Load unpacked -> $(pwd)/extension klasorunu secin."
