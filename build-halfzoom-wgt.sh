#!/usr/bin/env bash
#
# build-halfzoom-wgt.sh — patchen + signen eines fertigen jellyfin-tizen .wgt,
# um den "Half Zoom" Aspect-Ratio-Modus einzubauen.
#
# Warum nicht vom jellyfin-web-Source bauen?
#   Der Tizen-Client bundelt seine UI (jellyfin-web/dist) in die .wgt ein.
#   Ein Source-Build braucht Node >=24 + 10-30 min Webpack und erzeugt evtl.
#   einen web-Stand, der nicht zum bereits installierten Client-Build passt.
#   Dieser Script nähert an: es nimmt ein offizielles/jeppervinkel .wgt,
#   ersetzt nur die 3 Half-Zoom-Änderungen (halfzoom.js, index.html-Tag,
#   tizen.js getPlugins) und signiert neu.
#
# Voraussetzungen:
#   - docker (läuft der Tizen-SDK-Container für Signierung)
#   - node + unzip + curl (für das Patching)
#
# Usage:
#   ./build-halfzoom-wgt.sh [BASE_WGT_URL] [OUT_WGT]
#
#   BASE_WGT_URL  (default: jeppervinkel "Jellyfin.wgt", d.h. master-web)
#   OUT_WGT       (default: dist/Jellyfin-HalfZoom.wgt)
#
# Um einen speziellen Build zu nehmen, z.B. den 10.11.z-Stand:
#   ./build-halfzoom-wgt.sh \
#     https://github.com/jeppevinkel/jellyfin-tizen-builds/releases/download/2026-11-24-1548/Jellyfin-10.11.z.wgt
#
set -euo pipefail

cd "$(dirname "$0")"

BASE_URL="${1:-https://github.com/jeppevinkel/jellyfin-tizen-builds/releases/download/2026-11-24-1548/Jellyfin.wgt}"
OUT="${2:-dist/Jellyfin-HalfZoom.wgt}"
SDK_IMAGE="${SDK_IMAGE:-ghcr.io/georift/install-jellyfin-tizen}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

command -v docker >/dev/null || { echo "Fehler: docker nicht gefunden" >&2; exit 1; }
command -v node    >/dev/null || { echo "Fehler: node nicht gefunden" >&2; exit 1; }
command -v unzip   >/dev/null || { echo "Fehler: unzip nicht gefunden" >&2; exit 1; }
command -v curl    >/dev/null || { echo "Fehler: curl nicht gefunden" >&2; exit 1; }

echo "==> 1/5 Basis-WGT laden: $BASE_URL"
curl -fL --progress-bar -o "$WORK/base.wgt" "$BASE_URL"

echo "==> 2/5 entpacken + alte Signaturen entfernen"
unzip -q "$WORK/base.wgt" -d "$WORK/app"
rm -f "$WORK/app/signature1.xml" "$WORK/app/author-signature.xml"

echo "==> 3/5 Half-Zoom-Änderungen anwenden"
# a) halfzoom.js in den wgt-Root (gleicher Ort wie tizen.js, erreichbar als ../halfzoom.js
#    von www/index.html)
cp halfzoom.js "$WORK/app/halfzoom.js"

# b) config.xml: Version des <widget> bumpen (NICHT die <?xml version=?>-Deklaration!),
#    damit die TV es als neue Version zeigt. Base jeppervinkel "0.1.0" -> "0.1.1".
node -e '
const fs = require("fs");
const f = process.argv[1];
let x = fs.readFileSync(f, "utf8");
const wm = x.match(/<widget\b[^>]*>/);
if (!wm) { console.log("    (config.xml: <widget>-Tag nicht gefunden, übersprungen)"); process.exit(0); }
const tag = wm[0];
const m = tag.match(/version="(\d+)\.(\d+)(?:\.(\d+))?"/);
if (m) {
  const major = m[1], minor = m[2];
  const nv = (m[3] !== undefined) ? major + "." + minor + "." + (parseInt(m[3], 10) + 1)
                                  : major + "." + minor + ".1";
  x = x.replace(tag, tag.replace(m[0], "version=\"" + nv + "\""));
  fs.writeFileSync(f, x);
  console.log("    config.xml: widget version " + m[0] + " -> " + nv);
} else {
  console.log("    (config.xml: widget version nicht gefunden, übersprungen)");
}
' "$WORK/app/config.xml"

# c) <script> in www/index.html nach dem tizen.js-Tag einfügen (vor main-bundle).
#    halfzoom.js muss window.halfzoom setzen, bevor pluginManager.loadPlugin()
#    den Spec-String "halfzoom" auflöst.
node scripts/hz-patch.cjs index "$WORK/app/www/index.html"

# d) tizen.js: NativeShell.getPlugins() gibt jetzt ["halfzoom"] zurück
#    (das ist die Tizen-spezifische Registrierung — im Browser-Client kommt der
#     Eintrag stattdessen über www/config.json "plugins".)
node scripts/hz-patch.cjs tizen "$WORK/app/tizen.js"

# Gate: the patched files must still parse. A broken tizen.js silently kills
# NativeShell (no plugins, no remote-key registration) — never ship that again.
node --check "$WORK/app/tizen.js" || { echo "Fehler: tizen.js syntaktisch kaputt" >&2; exit 1; }
node --check "$WORK/app/halfzoom.js" || { echo "Fehler: halfzoom.js syntaktisch kaputt" >&2; exit 1; }
grep -q 'src="../halfzoom.js"' "$WORK/app/www/index.html" || { echo "Fehler: halfzoom-Script-Tag fehlt" >&2; exit 1; }

echo "==> 4/5 im Tizen-SDK-Container paketieren + signieren (persistentes Author-Zertifikat)"
OUTNAME="$(basename "$OUT")"
OUTDIR="$(cd "$(dirname "$OUT")" && pwd)"
mkdir -p "$OUTDIR"
# The author certificate baked into the SDK image expired in 2021 (and the
# public distributor in 2022); Samsung TVs reject such packages with
# install failed[118012]. Use ONE persistent author key for all builds
# ($HOME/.tizen-halfzoom/author.p12): Samsung TVs only allow in-place updates
# when the author certificate matches, so a stable key keeps the app data
# (server URL/login) across updates. A new key is only generated on first run
# or when the file is removed — that next deploy needs the uninstall path.
AUTHOR_STORE="${AUTHOR_STORE:-$HOME/.tizen-halfzoom}"
mkdir -p "$AUTHOR_STORE"
docker run --rm --entrypoint sh \
  -v "$WORK/app:/app" \
  -v "$OUTDIR:/out" \
  -v "$AUTHOR_STORE:/author-store" \
  -e OUTNAME="$OUTNAME" \
  "$SDK_IMAGE" -c '
set -e
cd /app
if [ -f /author-store/author.p12 ]; then
  cp /author-store/author.p12 /home/developer/author.p12
  echo "    (persistentes Author-Zertifikat verwendet)"
else
  tizen certificate -a jellyfinhz -p developer -f hz-author \
    -n "Jellyfin HalfZoom" -e dev@example.org -c DE -s Berlin -o Tizen >/dev/null 2>&1
  cp /home/developer/tizen-studio-data/keystore/author/hz-author.p12 /home/developer/author.p12
  cp /home/developer/author.p12 /author-store/author.p12
  echo "    (neues Author-Zertifikat erzeugt + dauerhaft gespeichert)"
fi
rm -f "/out/$OUTNAME"
tizen package -t wgt -o /out -- /app
mv /out/Jellyfin.wgt "/out/$OUTNAME"
'
echo "    (Signatur-Info:"
echo "     - Signed mit dem dev-Zertifikat aus dem Tizen-SDK-Container"
echo "     - Die TV muss 'Permit to install applications' für dieses Zertifikat"
echo "       erlauben (Developer Mode), ODER die alte Jellyfin-App muss vorher"
echo "       deinstalliert werden — das Install-Skript macht das automatisch.)"

echo "==> 5/5 fertig"
ls -la "$OUT"
echo
echo "Ergebnis: $OUT"
echo
echo "Deploy auf die TV (TV muss im Developer Mode sein, Host-IP = dieser Rechner):"
echo "  ./deploy-tizen.sh <TV_IP> $OUT"
