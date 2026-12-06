// Node harness: loads halfzoom.js against a minimal DOM stub and exercises the
// plugin's aspect logic (menu patch, persistence, k computation, CSS apply).
'use strict';
const fs = require('fs');
const assert = require('assert');
const path = require('path');

// --- minimal DOM stub ---
const handlers = {};
const windowHandlers = {};

function makeEl(tag) {
    return {
        tag,
        children: [],
        parentNode: null,
        style: {},
        attrs: {},
        setAttribute(k, v) { this.attrs[k] = v; },
        getAttribute(k) { return (k in this.attrs) ? this.attrs[k] : null; },
        removeAttribute(k) { delete this.attrs[k]; },
        insertBefore(node, ref) {
            if (node.parentNode) node.parentNode.removeChild(node);
            const i = ref ? this.children.indexOf(ref) : this.children.length;
            this.children.splice(i === -1 ? this.children.length : i, 0, node);
            node.parentNode = this;
            return node;
        },
        appendChild(node) { return this.insertBefore(node, null); },
        removeChild(node) {
            const i = this.children.indexOf(node);
            if (i !== -1) this.children.splice(i, 1);
            node.parentNode = null;
            return node;
        },
    };
}

const container = makeEl('div');           // .videoPlayerContainer
container.classList = { add() {}, remove() {} };
const video = makeEl('video');
video.clientWidth = 1920;
video.clientHeight = 1080;
video.videoWidth = 1440;
video.videoHeight = 1080;
video.currentTime = 0;
video.paused = false;
video.isConnected = true;
container.appendChild(video);

const body = makeEl('body');
const head = makeEl('head');

global.window = {
    addEventListener(ev, fn) { windowHandlers[ev] = fn; },
    devicePixelRatio: 1,
};
global.MutationObserver = class { observe() {} };

global.document = {
    body: body,
    head: head,
    querySelector(sel) {
        if (sel === '.videoPlayerContainer video') return video;
        return null;
    },
    createElement(tag) { return makeEl(tag); },
    addEventListener(ev, fn) { handlers[ev] = fn; },
};

// --- fake playbackManager (mirrors playbackmanager.js shape) ---
const stored = {};
const fakeAppSettings = {
    aspectRatio(v) {
        if (v !== undefined) { stored.aspectRatio = v; return; }
        return stored.aspectRatio || '';
    }
};
const fakePlayer = {
    _aspect: 'auto',
    // Mirror real HtmlVideoPlayer.setAspectRatio: persist via appSettings AND
    // apply object-fit. 'halfzoom' is an invalid object-fit, so the browser
    // ignores it -> the plugin wrapper corrects it to contain+scale.
    setAspectRatio(v) { this._aspect = v; fakeAppSettings.aspectRatio(v); },
    getAspectRatio() { return this._aspect; },
    getSupportedAspectRatios() {
        return [
            { name: 'Auto', id: 'auto' },
            { name: 'Ausfüllen', id: 'cover' },
            { name: 'Strecken', id: 'fill' }
        ];
    },
    currentMediaSource() {
        return { MediaStreams: [{ Type: 'Video', AspectRatio: '4:3', Width: 1440, Height: 1080 }] };
    }
};
const fakePm = {
    _currentPlayer: fakePlayer,
    currentMediaSource(p) {
        if (!p) throw new Error('player cannot be null');
        if (p.currentMediaSource) return p.currentMediaSource();
        return null;
    },
    getSupportedAspectRatios(p) {
        p = p || this._currentPlayer;
        if (p && p.getSupportedAspectRatios) return p.getSupportedAspectRatios();
        return [];
    },
    setAspectRatio(val, p) {
        p = p || this._currentPlayer;
        if (p && p.setAspectRatio) p.setAspectRatio(val);
    },
    getAspectRatio(p) {
        p = p || this._currentPlayer;
        if (p && p.getAspectRatio) return p.getAspectRatio();
    },
    _currentPlayerRef: fakePlayer
};

// --- load plugin ---
const src = fs.readFileSync(path.join(__dirname, '..', 'halfzoom.js'), 'utf8');
(0, eval)(src);
assert.strictEqual(typeof global.window.halfzoom, 'function', 'window.halfzoom must be an async factory');

(async () => {
    const PluginClass = await global.window.halfzoom();
    const plugin = new PluginClass({
        playbackManager: fakePm,
        appSettings: fakeAppSettings,
        globalize: { getCurrentLocale: () => 'de-DE' },
    });

    // ---- 1) menu: SAR entries after "cover", before "fill" ----
    // The test video is 1440x1080 (P=4/3) with 4:3 DAR -> sar = 1 (square
    // pixels) -> SAR entries HIDDEN. Only halfzoom is added.
    const ids = fakePm.getSupportedAspectRatios().map(r => r.id);
    assert.deepStrictEqual(ids, ['auto', 'cover', 'halfzoom', 'fill'], 'menu order (square pixels): ' + ids);
    const again = fakePm.getSupportedAspectRatios().map(r => r.id);
    assert.strictEqual(again.filter(x => x === 'halfzoom').length, 1, 'no double halfzoom entry');
    const name = fakePm.getSupportedAspectRatios().find(r => r.id === 'halfzoom').name;
    assert.strictEqual(name, 'Halb Ausfüllen', 'de name, got: ' + name);

    // ---- 1a) anamorphic content (sar != 1) -> SAR entries appear with factors ----
    // video 1440x1080 (P=4/3=1.333), DAR 2:1 (A=2.0) -> sar = 1.5 (broken)
    // D = 16/9 = 1.778. V: D/A = 0.889 ("0,89x"), H: A/D = 1.125 ("1,13x")
    fakePlayer.currentMediaSource = () => ({ MediaStreams: [{ Type: 'Video', AspectRatio: '2:1', Width: 1440, Height: 1080 }] });
    const idsA = fakePm.getSupportedAspectRatios().map(r => r.id);
    assert.deepStrictEqual(idsA, ['auto', 'cover', 'halfzoom', 'sar-vsqueeze', 'sar-hstretch', 'fill'], 'menu order (anamorphic): ' + idsA);
    const vsqueezeName = fakePm.getSupportedAspectRatios().find(r => r.id === 'sar-vsqueeze').name;
    assert.ok(/^V-Quetschung \(SER-fix\) 0,89×$/.test(vsqueezeName), 'de sar-vsqueeze name, got: ' + vsqueezeName);
    const hstretchName = fakePm.getSupportedAspectRatios().find(r => r.id === 'sar-hstretch').name;
    assert.ok(/^H-Streckung \(SER-fix\) 1,13×$/.test(hstretchName), 'de sar-hstretch name, got: ' + hstretchName);
    // restore 4:3 DAR (square pixels) for the following tests
    fakePlayer.currentMediaSource = () => ({ MediaStreams: [{ Type: 'Video', AspectRatio: '4:3', Width: 1440, Height: 1080 }] });

    // ---- 1b) per-entry factor preview, independent of the active mode ----
    // Anamorphic content: video 1440x1080 (P=4/3), DAR 2:1 (A=2.0), sar=1.5
    // D = 16/9. V: D/A = 0.889 -> "0,89x"; H: A/D = 1.125 -> "1,13x"
    fakePlayer.currentMediaSource = () => ({ MediaStreams: [{ Type: 'Video', AspectRatio: '2:1', Width: 1440, Height: 1080 }] });
    let vsqueezeName2 = fakePm.getSupportedAspectRatios().find(r => r.id === 'sar-vsqueeze').name;
    assert.ok(/V-Quetschung \(SER-fix\) 0,89×/.test(vsqueezeName2), 'vsqueeze factor in auto, got: ' + vsqueezeName2);
    let hstretchName2 = fakePm.getSupportedAspectRatios().find(r => r.id === 'sar-hstretch').name;
    assert.ok(/H-Streckung \(SER-fix\) 1,13×/.test(hstretchName2), 'hstretch factor in auto, got: ' + hstretchName2);
    // same factors while a SAR mode is active (no mode dependence)
    fakePm.setAspectRatio('sar-vsqueeze');
    vsqueezeName2 = fakePm.getSupportedAspectRatios().find(r => r.id === 'sar-vsqueeze').name;
    hstretchName2 = fakePm.getSupportedAspectRatios().find(r => r.id === 'sar-hstretch').name;
    assert.ok(/V-Quetschung \(SER-fix\) 0,89×/.test(vsqueezeName2), 'vsqueeze factor in v-mode, got: ' + vsqueezeName2);
    assert.ok(/H-Streckung \(SER-fix\) 1,13×/.test(hstretchName2), 'hstretch factor in v-mode, got: ' + hstretchName2);
    // square-pixel content (sar = 1) -> entries hidden
    fakePlayer.currentMediaSource = () => ({ MediaStreams: [{ Type: 'Video', AspectRatio: '4:3', Width: 1440, Height: 1080 }] });
    fakePm.setAspectRatio('auto');
    const ids2 = fakePm.getSupportedAspectRatios().map(r => r.id);
    assert.ok(ids2.indexOf('sar-vsqueeze') === -1, 'sar-vsqueeze hidden for square pixels, got: ' + ids2);
    assert.ok(ids2.indexOf('sar-hstretch') === -1, 'sar-hstretch hidden for square pixels, got: ' + ids2);
    // wide content with square pixels (HP8-like: 1920x800, DAR 12:5) -> hidden
    fakePlayer.currentMediaSource = () => ({ MediaStreams: [{ Type: 'Video', AspectRatio: '12:5', Width: 1920, Height: 800 }] });
    video.videoWidth = 1920;
    video.videoHeight = 800;
    const idsHP8 = fakePm.getSupportedAspectRatios().map(r => r.id);
    assert.ok(idsHP8.indexOf('sar-vsqueeze') === -1, 'sar-vsqueeze hidden for HP8-like content, got: ' + idsHP8);
    assert.ok(idsHP8.indexOf('sar-hstretch') === -1, 'sar-hstretch hidden for HP8-like content, got: ' + idsHP8);
    // restore 4:3 DAR + 1440x1080 for the following tests
    fakePlayer.currentMediaSource = () => ({ MediaStreams: [{ Type: 'Video', AspectRatio: '4:3', Width: 1440, Height: 1080 }] });
    video.videoWidth = 1440;
    video.videoHeight = 1080;

    // ---- 2) Half Zoom: persist + contain + scale(7/6) for 4:3 on 16:9 ----
    fakePm.setAspectRatio('halfzoom');
    assert.strictEqual(stored.aspectRatio, 'halfzoom', 'persisted halfzoom');
    assert.strictEqual(video.style['object-fit'], 'contain');
    assert.strictEqual(video.style.transformOrigin, 'center center');
    let k = parseFloat((video.style.transform || '').match(/scale\(([\d.]+)\)/)[1]);
    assert.ok(Math.abs(k - 7 / 6) < 1e-9, 'halfzoom k=7/6, got ' + k);
    assert.strictEqual(video.getAttribute('data-hz'), '1');

    // ---- 3) re-applied on a media event (video element recreated/cleared) ----
    video.style.transform = '';
    video.removeAttribute('data-hz');
    assert.ok(typeof handlers.loadedmetadata === 'function', 'loadedmetadata listener registered');
    handlers.loadedmetadata();
    assert.strictEqual(video.getAttribute('data-hz'), '1', 're-applied on loadedmetadata');
    k = parseFloat((video.style.transform || '').match(/scale\(([\d.]+)\)/)[1]);
    assert.ok(Math.abs(k - 7 / 6) < 1e-9, 'k still 7/6 after event');

    // ---- 4) switch to auto: transform/attribute cleared ----
    fakePm.setAspectRatio('auto');
    assert.strictEqual(stored.aspectRatio, 'auto');
    assert.strictEqual(video.style.transform, '', 'no transform on auto');
    assert.strictEqual(video.getAttribute('data-hz'), null, 'data-hz removed on auto');

    // ---- 5) 16:9 content on 16:9 display -> k = 1 (degrades to Auto) ----
    fakePlayer.currentMediaSource = () => ({ MediaStreams: [{ Type: 'Video', AspectRatio: '16:9', Width: 1920, Height: 1080 }] });
    fakePm.setAspectRatio('halfzoom');
    assert.strictEqual(video.style.transform, '', 'no transform when ratios match');
    assert.strictEqual(video.getAttribute('data-hz'), '1', 'still marked as halfzoom');

    // ---- 6) anamorphic content: DAR from MediaStream.AspectRatio, not the
    //         coded frame (720x480 would be 1.5; the DAR is 16:9) ----
    // 4:3 display (1280x960), content DAR 16:9 -> k = (1 + 4/3) / 2 = 7/6.
    // Using the coded ratio 720/480 = 1.5 would give k = 1.0625 instead.
    video.clientWidth = 1280;
    video.clientHeight = 960;
    video.videoWidth = 720;
    video.videoHeight = 480;
    fakePlayer.currentMediaSource = () => ({ MediaStreams: [{ Type: 'Video', AspectRatio: '16:9', Width: 720, Height: 480 }] });
    fakePm.setAspectRatio('halfzoom');
    k = parseFloat((video.style.transform || '').match(/scale\(([\d.]+)\)/)[1]);
    assert.ok(Math.abs(k - 7 / 6) < 1e-9, 'anamorphic: DAR used (k=7/6), got ' + k);
    // ---- 7) SAR vertical squeeze: fill + scaleY(D/A) for anamorphic content ----
    // Anamorphic: 624x424 pixel grid (1.472), DAR 2.093 (SAR 64:45)
    // Display 16:9 (1.778). squeeze = D/A = 1.778/2.093 = 0.85.
    video.clientWidth = 1920;
    video.clientHeight = 1080;
    video.videoWidth = 624;
    video.videoHeight = 424;
    fakePlayer.currentMediaSource = () => ({ MediaStreams: [{ Type: 'Video', AspectRatio: '2.093:1', Width: 624, Height: 424 }] });
    fakePm.setAspectRatio('sar-vsqueeze');
    assert.strictEqual(video.style['object-fit'], 'fill', 'sar-vsqueeze should use fill');
    let scaleY = parseFloat((video.style.transform || '').match(/scaleY\(([\d.]+)\)/)[1]);
    let expectedSqueeze = (16 / 9) / 2.093; // 0.85
    assert.ok(Math.abs(scaleY - expectedSqueeze) < 0.01, 'sar-vsqueeze scaleY mismatch: ' + scaleY + ' expected ' + expectedSqueeze);

    // ---- 8) SAR horizontal stretch: fill + scaleX(A/D) ----
    // stretch = A/D = 2.093/1.778 = 1.18.
    fakePm.setAspectRatio('sar-hstretch');
    assert.strictEqual(video.style['object-fit'], 'fill', 'sar-hstretch should use fill');
    let scaleX = parseFloat((video.style.transform || '').match(/scaleX\(([\d.]+)\)/)[1]);
    let expectedStretch = 2.093 / (16 / 9); // 1.18
    assert.ok(Math.abs(scaleX - expectedStretch) < 0.01, 'sar-hstretch scaleX mismatch: ' + scaleX + ' expected ' + expectedStretch);

    // ---- 9) SAR modes degrade to plain fill when content matches display ----
    // Square-pixel content: 1920x1080, DAR 16:9 -> D/A = 1, A/D = 1
    video.videoWidth = 1920;
    video.videoHeight = 1080;
    fakePlayer.currentMediaSource = () => ({ MediaStreams: [{ Type: 'Video', AspectRatio: '16:9', Width: 1920, Height: 1080 }] });
    fakePm.setAspectRatio('sar-vsqueeze');
    assert.strictEqual(video.style.transform, '', 'sar-vsqueeze with D/A=1 should have no transform');
    fakePm.setAspectRatio('sar-hstretch');
    assert.strictEqual(video.style.transform, '', 'sar-hstretch with A/D=1 should have no transform');

    // ---- 10) switching back to auto clears everything ----
    fakePm.setAspectRatio('auto');
    assert.strictEqual(video.style.transform, '', 'auto clears transform');
    assert.strictEqual(video.getAttribute('data-hz'), null, 'auto removes data-hz');

    console.log('ALL HALFZOOM + SAR CORRECTION TESTS PASSED');
})().catch(e => { console.error('FAIL:', e && e.stack || e); process.exit(1); });
