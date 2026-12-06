/**
 * Jellyfin Web plugin: "Half Zoom" aspect ratio + anamorphic SAR correction
 * ---------------------------------------------------------------------------
 * Adds aspect-ratio options beside Auto / Zoom(cover) / Stretch(fill):
 *
 *   halfzoom       halves BOTH the letterbox/pillarbox bars AND the crop
 *                  (contain + transform: scale(k), k = (1 + max(D/A, A/D)) / 2)
 *
 *   sar-vsqueeze   anamorphic SAR correction ("V-Quetschung"): behaves like
 *                  "fill", then squeezes the image vertically (scaleY 1/sar)
 *                  so letterbox bars reappear at top/bottom. For content the
 *                  server reports as wide-DAR but whose pixel grid the client
 *                  renders square (Chromium ignores SAR in MSE/HLS).
 *
 *   sar-hstretch   "H-Streckung": behaves like "fill", then stretches
 *                  horizontally (scaleX sar) so the picture crops slightly
 *                  left/right and fills the screen edge to edge.
 *
 * sar = DAR / (videoWidth/videoHeight), i.e. the anamorphic factor the server
 * reports (e.g. 1.422 for 624x424 with SAR 64:45); 1.0 (square pixels or
 * unknown aspect) degrades both modes to plain "fill".
 *
 * 4:3 on 16:9 (halfzoom): bars 240px -> 120px and crop 180px -> 90px (at 1920x1080).
 * 16:9 on 16:9 (halfzoom): k = 1 (degrades to Auto). Works in both directions.
 *
 * How it plugs in (client-side only, no server changes):
 *   - Registers as a web plugin via the `window.halfzoom` global. The app's
 *     pluginManager (components/pluginManager.js#loadPlugin) instantiates any
 *     plugin spec that exists as a window global, passing a DI bundle.
 *   - Wraps playbackManager.getSupportedAspectRatios to append the entries.
 *   - Wraps playbackManager.setAspectRatio: the player persists the choice to
 *     localStorage (aspectRatio) as usual; the plugin then enforces/cleans the
 *     rendering, since the ids are not valid object-fit values.
 *
 * The plugin is idempotent (window.__halfzoomLoaded guard) and defensive
 * (never throws into the app; a missing dependency just no-ops).
 *
 * NOTE: the "Edge Stretch" variants (piecewise horizontal stretch, no crop)
 * were implemented and evaluated, but Tizen TVs give the 2D canvas no access
 * to video frames (canvas.drawImage(video) yields nothing), so they cannot be
 * rendered client-side on those devices. Details: EDGE_STRETCH-towi.md.
 */
(function () {
    'use strict';

    if (window.__halfzoomLoaded) return;
    window.__halfzoomLoaded = true;

    // Parse "4:3", "16:9", "1.41:1", "1.33" -> number, else null.
    function parseRatio(s) {
        if (s === null || s === undefined) return null;
        var str = String(s).trim();
        var m = str.match(/^([\d.]+)\s*[:x]\s*([\d.]+)$/i);
        if (m) {
            var w = parseFloat(m[1]);
            var h = parseFloat(m[2]);
            if (w > 0 && h > 0) return w / h;
            return null;
        }
        var f = parseFloat(str);
        return (isFinite(f) && f > 0) ? f : null;
    }

    // Content display aspect (DAR). Prefer the server-reported MediaStream.AspectRatio
    // (the authoritative display aspect, correct for anamorphic content); fall back to
    // the coded frame ratio. No cache: the value depends on the mutable MediaSource
    // (a new item reuses the same <video> element), and the recompute is a single
    // string parse - cheap enough to run on every menu build / media event.
    function contentAspect(pm, video) {
        var result = null;
        try {
            // pm.currentMediaSource(player) throws if player is null, so resolve
            // the current player on the playbackManager singleton first.
            var player = pm._currentPlayer;
            var ms = (player && pm.currentMediaSource) ? pm.currentMediaSource(player) : null;
            if (ms && ms.MediaStreams) {
                for (var i = 0; i < ms.MediaStreams.length; i++) {
                    var st = ms.MediaStreams[i];
                    if (st && String(st.Type) === 'Video') {
                        var a = parseRatio(st.AspectRatio);
                        if (a) { result = a; break; }
                        if (st.Width > 0 && st.Height > 0) { result = st.Width / st.Height; break; }
                    }
                }
            }
        } catch (e) { /* ignore, fall through */ }
        if (!result && video && video.videoWidth > 0 && video.videoHeight > 0) {
            result = video.videoWidth / video.videoHeight;
        }
        return result;
    }

    // True when the content has non-square pixels that the client ignores
    // (Chromium MSE/HLS): server DAR differs from the coded pixel aspect.
    // This is the condition under which the SER-fix modes are meaningful.
    function isAnamorphicBroken(pm, video) {
        var A = contentAspect(pm, video);
        if (!A || !(A > 0)) return false;
        var P = (video && video.videoWidth > 0 && video.videoHeight > 0)
            ? video.videoWidth / video.videoHeight
            : 0;
        if (!(P > 0)) return false;
        var sar = A / P;
        return Math.abs(sar - 1) >= 0.005;
    }

    function currentVideo() {
        try {
            return document.querySelector('.videoPlayerContainer video');
        } catch (e) {
            return null;
        }
    }

    window.halfzoom = async function () {
        return class HalfZoomPlugin {
            constructor(deps) {
                this.id = 'halfzoom';
                this.name = 'Half Zoom';
                this._deps = deps || {};
                this._pm = this._deps.playbackManager;
                this._appSettings = this._deps.appSettings;
                this._globalize = this._deps.globalize;
                this._hzApplied = false;
                this._init();
            }

            _de() {
                var loc = 'en';
                try { loc = (this._globalize && this._globalize.getCurrentLocale) ? this._globalize.getCurrentLocale() : 'en'; }
                catch (e) { /* keep en */ }
                return String(loc || 'en').toLowerCase();
            }

            displayName(id) {
                var loc = this._de();
                var de = loc === 'de' || loc.indexOf('de-') === 0 || loc.indexOf('de_') === 0;
                var names = {
                    halfzoom: de ? 'Halb Ausfüllen' : 'Half Zoom',
                    'sar-vsqueeze': de ? 'V-Quetschung (SER-fix)' : 'Vertical Squeeze (SER-fix)',
                    'sar-hstretch': de ? 'H-Streckung (SER-fix)' : 'Horizontal Stretch (SER-fix)'
                };
                return names[id] || id;
            }

            // Factor preview for one menu entry: the correction factor that
            // THIS mode would apply to the currently playing video, e.g.
            // "0,85×". Computed from the live <video> + server DAR, independent
            // of which mode is active. kind: 'v' -> D/A, 'h' -> A/D.
            // Null when nothing is playing or the factor is 1 (no correction).
            _factorFor(kind) {
                try {
                    var video = currentVideo();
                    if (!video || !video.videoWidth) return null;
                    // Only offer the SER-fix modes when the SAR is actually
                    // broken (sar != 1). For square-pixel content (HP8, HP7)
                    // the pixels are already correct and no correction is needed,
                    // even if the content DAR differs from the display DAR.
                    if (!isAnamorphicBroken(this._pm, video)) return null;
                    var W = video.clientWidth, H = video.clientHeight;
                    if (!W || !H) return null;
                    var D = W / H;
                    var A = contentAspect(this._pm, video);
                    if (!A || !(A > 0)) return null;
                    var f = (kind === 'v') ? (D / A) : (A / D);
                    if (!(f > 0) || Math.abs(f - 1) < 0.005) return null;
                    // German-style decimal comma, 2 digits.
                    return f.toFixed(2).replace('.', ',') + '×';
                } catch (e) { return null; }
            }

            // k = (1 + max(D/A, A/D)) / 2: the exact halfway between contain (1)
            // and cover (max(D/A, A/D)), so bars AND crop are both halved.
            _computeK(video) {
                var W = video.clientWidth;
                var H = video.clientHeight;
                if (!W || !H) return 1;
                var D = W / H;
                var A = contentAspect(this._pm, video);
                if (!A || !(A > 0)) A = D; // cannot tell -> no change
                var r = Math.max(D / A, A / D);
                return (1 + r) / 2;
            }

            // SAR correction factor: the ratio between the true display aspect
            // (DAR, server-reported) and the coded pixel aspect. For HP3:
            // DAR=2.093, pixelAspect=624/424=1.472, so sar=2.093/1.472=1.422.
            // This is the anamorphic stretch factor the DVD encoder applied.
            // Returns 1.0 when square pixels or aspect is unknown.
            _computeSar(video) {
                var A = contentAspect(this._pm, video);
                if (!A || !(A > 0)) return 1.0;
                var P = (video.videoWidth > 0 && video.videoHeight > 0)
                    ? video.videoWidth / video.videoHeight
                    : 0;
                if (!(P > 0)) return 1.0;
                return A / P;
            }


            // Apply halfzoom mode: contain + scale(k) to halve bars AND crop.
            _hzApply(video) {
                video.style['object-fit'] = 'contain';
                var k = this._computeK(video);
                video.style.transformOrigin = 'center center';
                video.style.transform = (k > 1.0005) ? ('scale(' + k + ')') : '';
                video.setAttribute('data-hz', '1');
                this._hzApplied = true;
            }

            // "V-Quetschung": like fill, then squeeze vertically so the
            // letterbox bars come back. The squeeze factor is D/A (display
            // aspect / content aspect), which undoes the horizontal stretch
            // that "fill" applied. For HP3 on 16:9: D/A = 1.778/2.093 = 0.85,
            // so the picture is 15% shorter -> letterbox bars appear.
            _sarVApply(video) {
                var W = video.clientWidth;
                var H = video.clientHeight;
                if (!W || !H) return;
                var D = W / H;
                var A = contentAspect(this._pm, video);
                if (!A || !(A > 0)) A = D;
                var ratio = D / A; // <1 when content is wider than display
                video.style['object-fit'] = 'fill';
                video.style.transformOrigin = 'center center';
                video.style.transform = (ratio < 0.9995) ? ('scaleY(' + ratio + ')') : '';
                video.setAttribute('data-hz', '1');
                this._hzApplied = true;
            }

            // "H-Streckung": like fill, then stretch horizontally; the picture
            // overflows left/right (crops) and fills the screen edge to edge.
            // The stretch factor is A/D (content aspect / display aspect).
            // For HP3 on 16:9: A/D = 2.093/1.778 = 1.18, so the picture is 18%
            // wider -> left/right edges are cropped.
            _sarHApply(video) {
                var W = video.clientWidth;
                var H = video.clientHeight;
                if (!W || !H) return;
                var D = W / H;
                var A = contentAspect(this._pm, video);
                if (!A || !(A > 0)) A = D;
                var ratio = A / D; // >1 when content is wider than display
                video.style['object-fit'] = 'fill';
                video.style.transformOrigin = 'center center';
                video.style.transform = (ratio > 1.0005) ? ('scaleX(' + ratio + ')') : '';
                video.setAttribute('data-hz', '1');
                this._hzApplied = true;
            }

            _hzClear(video) {
                if (!video || video.getAttribute('data-hz') !== '1') {
                    this._hzApplied = false;
                    return;
                }
                video.style.transform = '';
                video.removeAttribute('data-hz');
                this._hzApplied = false;
            }

            // Enforce (or clean up) the selected mode on a live <video>.
            _sync(video) {
                // _sync runs on every media event (loadedmetadata/play/pause/resize/
                // mutation/setAspectRatio) -> re-reads live metadata each time,
                // so a new item reusing the same <video> element is picked up.

                var mode = null;
                try { mode = this._appSettings ? this._appSettings.aspectRatio() : null; }
                catch (e) { mode = null; }

                if (mode === 'halfzoom') {
                    if (video) this._hzApply(video);
                } else if (mode === 'sar-vsqueeze') {
                    if (video) this._sarVApply(video);
                } else if (mode === 'sar-hstretch') {
                    if (video) this._sarHApply(video);
                } else {
                    this._hzClear(video);
                }
            }

            _init() {
                var pm = this._pm;
                if (!pm || typeof pm.getSupportedAspectRatios !== 'function') {
                    console.warn('[halfzoom] playbackManager not available; plugin inactive.');
                    return;
                }

                var self = this;

                // 1) Menu: append the entry after "cover", before "fill".
                var origRatios = pm.getSupportedAspectRatios;
                pm.getSupportedAspectRatios = function (player) {
                    var list;
                    try { list = origRatios.call(pm, player) || []; }
                    catch (e) { list = []; }
                    var out = list.slice();
                    var ids = {};
                    for (var i = 0; i < out.length; i++) ids[out[i].id] = true;
                    var factorV = self._factorFor('v');
                    var factorH = self._factorFor('h');
                    var entries = [];
                    if (!ids['halfzoom']) {
                        entries.push({ id: 'halfzoom', name: self.displayName('halfzoom') });
                    }
                    // Only show the SAR modes when the correction is actually
                    // meaningful (factor <= 0.95 or >= 1.05). No video / unknown
                    // DAR -> no factor -> hidden. The label uses a German comma,
                    // so compare via a dot-normalized parse.
                    var fV = factorV ? parseFloat(factorV.replace(',', '.')) : 0;
                    var fH = factorH ? parseFloat(factorH.replace(',', '.')) : 0;
                    var showV = fV > 0 && (fV <= 0.95 || fV >= 1.05);
                    var showH = fH > 0 && (fH <= 0.95 || fH >= 1.05);
                    if (!ids['sar-vsqueeze'] && showV) {
                        var vn = self.displayName('sar-vsqueeze');
                        vn += ' ' + factorV;
                        entries.push({ id: 'sar-vsqueeze', name: vn });
                    }
                    if (!ids['sar-hstretch'] && showH) {
                        var hn = self.displayName('sar-hstretch');
                        hn += ' ' + factorH;
                        entries.push({ id: 'sar-hstretch', name: hn });
                    }
                    if (!entries.length) return out;
                    var at = out.length;
                    for (i = 0; i < out.length; i++) {
                        if (out[i].id === 'cover') { at = i + 1; break; }
                    }
                    out.splice.apply(out, [at, 0].concat(entries));
                    return out;
                };

                // 2) Write path: persist + apply (player does the persistence),
                //    then enforce/clean up the rendering.
                var origSet = pm.setAspectRatio;
                pm.setAspectRatio = function (val, player) {
                    var r;
                    try { r = origSet.call(pm, val, player); }
                    catch (e) { r = undefined; }
                    try { self._sync(currentVideo()); } catch (e) { /* ignore */ }
                    return r;
                };

                // 3) Read/refresh path: (re)apply whenever a video is ready or the
                //    layout changes. Capture-phase listeners fire for non-bubbling
                //    media events on any descendant <video>.
                var onEvt = function () {
                    try { self._sync(currentVideo()); } catch (e) { /* ignore */ }
                };
                document.addEventListener('loadedmetadata', onEvt, true);
                document.addEventListener('loadeddata', onEvt, true);
                document.addEventListener('play', onEvt, true);
                document.addEventListener('pause', onEvt, true);
                window.addEventListener('resize', onEvt);

                // Safety net: catch a <video> created before the listeners above see it.
                if (typeof MutationObserver !== 'undefined' && document.body) {
                    var mo = new MutationObserver(function () {
                        try { self._sync(currentVideo()); } catch (e) { /* ignore */ }
                    });
                    mo.observe(document.body, { childList: true, subtree: true });
                }
            }
        };
    };
})();
