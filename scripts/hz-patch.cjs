/**
 * hz-patch.cjs — applies the "Half Zoom" modifications to an extracted
 * jellyfin-tizen wgt. Invoked by build-halfzoom-wgt.sh; standalone for testing:
 *
 *   node hz-patch.cjs index  <path/to/www/index.html>
 *   node hz-patch.cjs tizen  <path/to/tizen.js>
 *
 * Both are idempotent (re-running is a no-op).
 */
'use strict';
const fs = require('fs');

function main() {
    const [, , mode, file] = process.argv;
    if (!mode || !file) {
        console.error('usage: node hz-patch.cjs <index|tizen> <file>');
        process.exit(2);
    }

    if (mode === 'index') {
        const hzTag = '<script src="../halfzoom.js" defer=""></script>';
        let html = fs.readFileSync(file, 'utf8');
        if (html.includes(hzTag)) {
            console.log('    (index.html: halfzoom-Tag schon vorhanden)');
            return;
        }
        const tizenTag = '<script src="../tizen.js" defer=""></script>';
        if (!html.includes(tizenTag)) {
            console.error('Fehler: tizen.js-Tag in www/index.html nicht gefunden');
            process.exit(1);
        }
        // after the tizen.js tag, before the main bundle
        html = html.replace(tizenTag, tizenTag + '\n' + hzTag);
        fs.writeFileSync(file, html);
        console.log('    index.html: halfzoom.js-Tag injiziert');
        return;
    }

    if (mode === 'tizen') {
        let src = fs.readFileSync(file, 'utf8');
        if (src.includes('return ["halfzoom"]')) {
            console.log('    (tizen.js: getPlugins schon gepatcht)');
            return;
        }
        const before = src.length;
        // Only swap the returned array; keep the function head/braces untouched
        // (replacing the closing brace as well produced invalid JS before).
        src = src.replace(
            /(getPlugins:\s*function\s*\(\)\s*\{[\s\S]*?return\s+)\[\];/,
            '$1["halfzoom"];'
        );
        if (src.length === before) {
            console.error('Fehler: getPlugins in tizen.js nicht gefunden');
            process.exit(1);
        }
        // Hard gate: never write a file that no longer parses.
        try {
            new Function(src); // syntax check only
        } catch (e) {
            console.error('Fehler: gepatchtes tizen.js ist syntaktisch ungueltig: ' + e.message);
            process.exit(1);
        }
        fs.writeFileSync(file, src);
        console.log('    tizen.js: getPlugins -> ["halfzoom"]');
        return;
    }

    console.error(`unknown mode: ${mode}`);
    process.exit(2);
}

main();
