# Half Zoom & SAR-Fix — additional Aspect-Ratio modes

Adds aspect-ratio options to the video player, beside *Auto / Zoom (cover) /
Stretch (fill)*:

**Half Zoom** (de: *Halb Ausfüllen*) — the exact halfway between Auto and Zoom:
the pillarbox/letterbox bars shrink to **half** AND the crop is **half**, for any
content/display aspect pair, in both directions.

Use case: 4:3 content on a 16:9 display. At 1920×1080 the bars go 240px → 120px
and the top/bottom crop appears (90px per side instead of 180px for full Zoom).
16:9 on 16:9 gives `k = 1` and degrades to Auto.

**V-Quetschung / H-Streckung (SER-fix)** — correction modes for content with a
broken (non-square) sample aspect ratio; see [SAR-Fix modes](#sar-fix-modes) below.

## How it works

`halfzoom.js` is a web-client plugin (no server changes):

- It registers as a web plugin via the `window.halfzoom` global. The app's
  `pluginManager.loadPlugin()` instantiates any plugin spec that exists as a
  window global and passes a DI bundle (`playbackManager`, `appSettings`, …).
- It appends the menu entry to `playbackManager.getSupportedAspectRatios()`
  (after `cover`, before `fill`) and wraps `playbackManager.setAspectRatio()`:
  the player persists the choice to `localStorage` (`aspectRatio = "halfzoom"`)
  as usual.
- `halfzoom` is not a valid `object-fit`, so the plugin corrects the rendering
  on the `<video>`: `object-fit: contain` + `transform: scale(k)`,
  `transform-origin: center`.
  `k = (1 + max(D/A, A/D)) / 2` where `A` = content display aspect (the
  server-reported `MediaStream.AspectRatio` — the DAR, correct for anamorphic
  content; **not** `videoWidth/videoHeight`, because Chromium ignores SAR in MSE
  streams; recomputed on every call, no cache) and `D` = display
  aspect. 4:3↔16:9 → `k = 7/6`; identical ratios → `k = 1` (no transform).
- Re-applied on `loadedmetadata`/`play` (capture phase), `resize`, mode change,
  and via a `MutationObserver` (the `<video>` element is recreated on every play).

## SAR-Fix modes

Some sources encode anamorphic material with non-square pixels: e.g. a DVD rip
with coded pixels 624×424 whose real display aspect (DAR, as reported by the
server's `MediaStream.AspectRatio`) is 2.093:1. The Tizen/Chromium video
pipeline ignores SAR in MSE streams, so the picture renders **vertically
stretched**. Two menu entries fix that geometry client-side:

- **V-Quetschung (SER-fix)** (`sar-vsqueeze`) — `object-fit: fill` +
  `scaleY(D/A)`: fills the screen like *Stretch*, then squeezes vertically so
  letterbox bars return and the geometry is correct again.
- **H-Streckung (SER-fix)** (`sar-hstretch`) — `object-fit: fill` +
  `scaleX(A/D)`: corrects the other way round — stretches horizontally, filling
  the whole screen and cutting a bit off the sides.

**Visibility:** the entries only appear when a correction is actually needed —
`isAnamorphicBroken()` requires `sar = DAR / (videoWidth/videoHeight)` to
differ from 1.0 by more than 0.5%. Square-pixel content (e.g. 1920×800 with
DAR 12:5) never shows them; a merely wide DAR (letterbox scope film) is not a
broken SAR either.

**Factor labels:** each entry shows its own correction factor, computed from the
live video and the server DAR, independent of which mode is currently active
(e.g. `V-Quetschung (SER-fix) 0,85×` — squeeze to 85% height). The label uses
the locale decimal separator.

## Edge Stretch — shelved

The "edge stretch" variants (fill the width by stretching only the horizontal
edges, centre 1:1) were implemented and evaluated; Tizen TVs give the 2D canvas
no access to video frames (`canvas.drawImage(video)` yields nothing), so they
cannot be rendered client-side on those devices. The implementation, the exact
maths and all measurements are documented in `EDGE_STRETCH-towi.md` (kept out
of the repository).

## Files

| File | Purpose |
|---|---|
| `halfzoom.js` | the plugin (window-global, idempotent, defensive) |
| `scripts/hz-patch.cjs` | patches an extracted wgt (`index` + `tizen` modes) |
| `build-halfzoom-wgt.sh` | build a signed `dist/Jellyfin-HalfZoom.wgt` from a base wgt |
| `deploy-tizen.sh` | install the wgt on a TV via docker (sdb + tizen CLI) |
| `test/halfzoom.test.cjs` | unit tests (plain node, no deps): `node test/halfzoom.test.cjs` |
| `tizen.js` | `NativeShell.getPlugins()` returns `["halfzoom"]` (repo/from-source build) |
| `gulpfile.babel.js` | injects `<script src="../halfzoom.js">` into `www/index.html` (from-source build) |

## Build the wgt (recommended, ~1 min)

Patches a stock jellyfin-tizen wgt (default: jeppervinkel's `Jellyfin.wgt`
master-web — the same web the default `make samsung` install uses) with the
plugin (halfzoom.js, `www/index.html` tag, `tizen.js` getPlugins), bumps the
`<widget>` version (0.1.0 → 0.1.1) and signs it:

```sh
./build-halfzoom-wgt.sh
# -> dist/Jellyfin-HalfZoom.wgt
# other base:
./build-halfzoom-wgt.sh <BASE_WGT_URL> [OUT_WGT]
```

Requires `docker` (runs `ghcr.io/georift/install-jellyfin-tizen` as a Tizen SDK
container), `node`, `unzip`, `curl`.

**Certificate note (important):** the author certificate baked into that SDK
image expired in 2021, and Samsung TVs reject such packages with
`install failed[118012]`. The build therefore signs with a persistent author
key kept outside the container at `$HOME/.tizen-halfzoom/author.p12` (generated
on first run, Tizen Developers CA, valid until 2027-01-01). **One stable key
across all builds** is what makes in-place updates possible — Samsung TVs only
update an installed app when the author certificate matches, and an update keeps
the app data (server URL/login). Only a key change (first build, deleted file,
or after the CA expiry in Jan 2027) forces the uninstall path once.

## Install on the TV

TV must be in **Developer mode** with the *Host PC IP* pointing at the machine
that runs the install (same as the existing `make samsung` flow).

```sh
./deploy-tizen.sh <TV_IP> [wgt]
```

The TV's IP is not the machine you run the script on. Find it by scanning the
LAN for the Tizen sdb port (26101) from the host the TV is paired with:

```sh
for i in $(seq 1 254); do (timeout 0.4 bash -c "echo > /dev/tcp/192.168.2.$i/26101" \
  2>/dev/null && echo "TV at 192.168.2.$i") & done; wait
```

Pitfalls the script handles (learned the hard way on a UE55NU7409):

1. `tizen uninstall` with the *app id* (`AprZAARz4r.Jellyfin`) fails with
   `[132]` on Samsung TVs — use `sdb shell 0 vd_appuninstall AprZAARz4r`
   (the **package** name). If an older install signed with a different
   certificate survives, the new package is rejected with
   `install failed[118012]`.
2. Right after `sdb connect` the TV is briefly `offline` in `sdb devices`; the
   script retries until the state is `device` and takes the device *name*
   column (`UE55NU7409`) as the tizen target.
3. The deploy tries a plain `tizen install` **first** (in-place update, keeps
   app data) and only falls back to uninstall + install when the TV rejects it
   because the author certificate differs.

**Signing note:** the wgt is signed with a freshly generated *author*
certificate (Tizen Developers CA) inside the SDK container, not with the
author certificate of the stock jellyfin-tizen builds. If a manually installed
copy with another certificate ever blocks the install (`install failed[118012]`),
delete Jellyfin on the TV itself (Apps → Jellyfin → Delete) and run the deploy
again.

## Build from source (canonical, when re-basing onto a web release)

The repo changes (`halfzoom.js` + `tizen.js` + `gulpfile.babel.js`) make any
from-source jellyfin-tizen build include the plugin automatically:

```sh
# jellyfin-web needs node >= 24 (e.g. nix: nix shell nixpkgs#nodejs-24)
cd jellyfin-web && npm ci --no-audit && USE_SYSTEM_FONTS=1 npm run build:production
cd jellyfin-tizen && JELLYFIN_WEB_DIR=../jellyfin-web/dist npm ci --no-audit
tizen build-web -e ".*" -e gulpfile.babel.js -e README.md -e "node_modules/*" -e "package*.json" -e "yarn.lock"
tizen package -t wgt -o . -- .buildResult
```

## Desktop web (browser) variant

For the browser client the same `halfzoom.js` works, but registration goes
through the web's static `config.json` (`plugins` array, fetched by
`webSettings.getPlugins`) instead of `tizen.js`:

1. Inject `halfzoom.js` into the served web shell — e.g. the
   [JavaScript Injector](https://github.com/n00bcodr/Jellyfin-JavaScript-Injector)
   server plugin (URL script) — note it only rewrites `/web`, `/web/`,
   `/web/index.html` requests, so it cannot reach the Tizen app (local bundle).
2. Add `"halfzoom"` to the `plugins` array of `config.json`. The injected
   script does not self-register: `config.json` is loaded via XHR
   (`fetchLocal`), so a `window.fetch` wrap would not intercept it; editing the
   file is the supported path (it is user-editable and survives as long as the
   web install isn't replaced).

## Known limitations

- Applies only to the local HTML video player (`htmlVideoPlayer`).
  Chromecast/session players and PiP are separate paths and ignore it.
- Burned-in/ASS subtitles rendered on elements *next to* the `<video>` inside
  `.videoPlayerContainer` are not scaled along (the transform is applied to the
  `<video>` only). `k` is recomputed from container size, so orientation
  changes work; the transform is a pure ratio, resolution-independent.
- Menu order after install: `auto, cover, halfzoom, fill`.
- **Troubleshooting:** if the menu shows no new entry *and* remote media keys
  (e.g. pause; the TV then shows its "press another key" help overlay) stop
  working, `tizen.js` failed to parse — a broken `tizen.js` kills the whole
  `window.NativeShell`, which provides both the plugin list and the TV key
  registration. The build gates on `node --check` for `tizen.js`/
  `halfzoom.js` and on the `../halfzoom.js` script tag, and the patcher itself
  refuses to write a file that does not parse.
