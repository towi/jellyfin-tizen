#!/usr/bin/env bash
#
# deploy-tizen.sh — installiert das Jellyfin-HalfZoom.wgt auf einem Samsung-TV.
#
# Usage:
#   ./deploy-tizen.sh <TV_IP> [pfad-zum-wgt]
#
# Voraussetzungen:
#   - TV im Developer Mode, "Host PC IP" = IP dieses Rechners
#     (Settings -> General -> Developer mode; IP dieses Rechners eingeben)
#   - docker
#
# Hinweis Netzwerk:
#   Das Skript nutzt --network host, damit der Container sdb direkt über das
#   Host-LAN erreichen kann. Ohne --network host (Bridge-Netzwerk) kann der
#   Container die LAN-IP des TVs (192.168.2.x) nicht erreichen, auch wenn der
#   Port 26101 offen ist.
#
# Wichtiger Hinweis zur Signatur:
#   Das WGT ist mit dem dev-Zertifikat des Tizen-SDK-Containers signiert,
#   NICHT mit dem Zertifikat von jeppervinkel/jellyfin-tizen-builds.
#   -> Die bisher installierte Jellyfin-App wird erst deinstalliert
#      (gleiche App-ID, anderes Author-Zertifikat, sonst Install-Fehler).
#   -> Falls die TV das dev-Zertifikat noch nicht kennt: TV im Developer
#      Mode mit "Permit to install applications" für das dev-Zertifikat
#      freigeben (oder einmalig hier: sdb + tizen install-permit).
#
set -euo pipefail

TV_IP="${1:?Usage: ./deploy-tizen.sh <TV_IP> [wgt]}"
WGT="${2:-$(cd "$(dirname "$0")" && pwd)/Jellyfin-HalfZoom.wgt}"
SDK_IMAGE="${SDK_IMAGE:-ghcr.io/georift/install-jellyfin-tizen}"
APP_ID="AprZAARz4r.Jellyfin"
APP_PKG="AprZAARz4r"

[ -f "$WGT" ] || { echo "Fehler: WGT nicht gefunden: $WGT" >&2; exit 1; }
command -v docker >/dev/null || { echo "Fehler: docker nicht gefunden" >&2; exit 1; }
WGT_ABS="$(cd "$(dirname "$WGT")" && pwd)/$(basename "$WGT")"

echo "==> Installiere $WGT_ABS auf $TV_IP"
docker run --rm --network host --entrypoint sh \
  -v "$WGT_ABS:/app/halfzoom.wgt:ro" \
  -e TV_IP="$TV_IP" \
  -e APP_ID="$APP_ID" \
  -e APP_PKG="$APP_PKG" \
  "$SDK_IMAGE" -c '
set -e
echo "==> sdb connect $TV_IP"
sdb connect "$TV_IP" || { echo "Fehler: TV nicht erreichbar. Developer Mode + Host-IP prüfen."; exit 1; }
# The TV passes through "offline" briefly right after connect; wait until the
# state is really "device" and take the serial (addr:port) as the tizen target.
TV_NAME=""
n=0
while [ "$n" -lt 20 ]; do
  TV_NAME="$(sdb devices | awk "NR>1 && \$2==\"device\" {print \$3; exit}")"
  [ -n "$TV_NAME" ] && break
  n=$((n + 1))
  sleep 1
done
if [ -z "$TV_NAME" ]; then
  echo "Fehler: kein Tizen-Gerät gefunden (sdb devices leer / offline)."
  sdb devices
  exit 1
fi
echo "==> TV: $TV_NAME"
echo "==> Installiere Jellyfin-HalfZoom (Update versuchen, ohne zu deinstallieren)"
# Same author certificate as the installed build -> the TV updates in place and
# keeps the app data (server URL/login). Only if that is rejected (different
# certificate, e.g. the very first deploy after a key change) fall back to
# uninstall + install, which wipes the app data.
INSTALL_OUT="$(tizen install -n /app/halfzoom.wgt -t "$TV_NAME" 2>&1 || true)"
echo "$INSTALL_OUT" | grep -E "successfully|failed|Total" | tail -3 || true
case "$INSTALL_OUT" in
  *"successfully installed"*)
    echo "    (In-Place-Update - App-Daten bleiben erhalten)" ;;
  *)
    echo "==> In-Place-Update abgelehnt -> deinstalliere Altversion und installiere neu"
    # vd_appuninstall takes the PACKAGE name (AprZAARz4r), not the app id
    # (AprZAARz4r.Jellyfin). With the app id it fails with [132] and leaves the
    # old install (signed with another certificate) in place, which then blocks
    # the new package with install failed[118012].
    if sdb shell 0 vd_appuninstall "$APP_PKG" 2>/dev/null | grep -q "uninstall completed"; then
      echo "    (alte Installation entfernt - App-Daten werden zurückgesetzt)"
      sleep 2
    else
      echo "    (keine alte Installation gefunden)"
    fi
    tizen install -n /app/halfzoom.wgt -t "$TV_NAME"
    ;;
esac
echo
echo "==> Fertig. Auf der TV: Apps -> Downloaded -> Jellyfin."
'
