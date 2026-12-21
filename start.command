#!/bin/bash
# Klik dua kali file ini di Finder untuk menjalankan Stage Timer.
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "  Node.js belum terpasang."
  echo "  Unduh versi LTS di https://nodejs.org lalu jalankan file ini lagi."
  echo ""
  read -n 1 -s -r -p "  Tekan tombol apa saja untuk menutup…"
  exit 1
fi

PORT="${PORT:-3000}"
( sleep 1.5; open "http://localhost:${PORT}/controller" ) >/dev/null 2>&1 &
exec node server.js
