#!/bin/bash
# Rilis installer aplikasi desktop baru, lalu umumkan ke semua aplikasi yang sudah terpasang.
#   tools/release-desktop.sh 1.0.2
# 1) naikkan versi desktop/package.json, commit, tag desktop-v<versi>, push
# 2) tunggu GitHub Actions selesai membuat installer (.dmg Mac Intel & Apple Silicon, .exe Windows)
# 3) salin installer ke repo publik senasigit/matador-stage-timer-downloads (hanya installer, tanpa source code)
# 4) firebase deploy → manifest update memuat versi baru + link unduh langsung;
#    aplikasi yang terpasang menampilkan notifikasi "Versi baru … — Unduh".
set -euo pipefail
cd "$(dirname "$0")/.."
V="${1:?Pakai: tools/release-desktop.sh <versi, mis. 1.0.2>}"
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Versi harus seperti 1.0.2"; exit 1; }
git diff --quiet && git diff --cached --quiet || { echo "Commit dulu perubahan yang ada."; exit 1; }

(cd desktop && npm version "$V" --no-git-tag-version >/dev/null)
git add desktop/package.json desktop/package-lock.json
git commit -m "Aplikasi desktop $V"
git tag "desktop-v$V"
git push origin HEAD "desktop-v$V"

echo "Menunggu GitHub Actions membuat installer…"
sleep 15
RUN=$(gh run list --workflow desktop.yml --branch "desktop-v$V" --limit 1 --json databaseId -q '.[0].databaseId')
gh run watch "$RUN" --exit-status --interval 30

gh release view "desktop-v$V" --json assets -q '.assets[].name'

PUB=senasigit/matador-stage-timer-downloads
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
gh release download "desktop-v$V" --dir "$TMP" --pattern '*.dmg' --pattern '*.exe'
gh release create "desktop-v$V" --repo "$PUB" --title "Stage Timer $V" --latest \
  --notes "Installer Stage Timer $V untuk Mac (Apple Silicon & Intel) dan Windows. Cara pasang: lihat README." \
  "$TMP"/*.dmg "$TMP"/*.exe
firebase deploy --only hosting --project matador-stage-timer
echo "Selesai: aplikasi yang terpasang akan menawarkan versi $V."
