#!/usr/bin/env node
/**
 * chksum-cards.js
 *
 * Pin each card's image content with a SHA-256 checksum (`chksum`) in
 * cards-config.json.
 *
 * Each card stores `chksum`: the SHA-256 (lowercase hex) of the exact raw bytes
 * served at `image_url`. The hosting URL can then move (postimg, an IPFS
 * gateway, any CDN) without the displayed image changing — the runtime loader
 * (blockchain-api.js) hashes every downloaded or cached blob and refuses any
 * that does not match the card's pinned value.
 *
 * Usage:
 *   node chksum-cards.js                         # populate Retrocene (default)
 *   node chksum-cards.js --generation Paleocene  # populate another generation
 *   node chksum-cards.js --check                 # verify stored chksums match
 *   node chksum-cards.js --generation <name> --check
 *
 * Only cards whose `generation` matches are modified; every other card is left
 * byte-for-byte untouched (the file is edited by targeted line insertion, so
 * the existing formatting is preserved). Generations may share an image_url
 * (e.g. Paleocene placeholders reuse the Retrocene photos), so the target card
 * is matched by config order — one `image_url` line per card — not by URL.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_CONFIG = path.join(__dirname, 'cards-config.json');
const DEFAULT_GENERATION = 'Retrocene';
const CONCURRENCY = 6;
const MAX_ATTEMPTS = 4;
const REQUEST_TIMEOUT_MS = 45000;
const CHKSUM_RE = /^[0-9a-f]{64}$/;

function usage() {
    console.log('Usage: node chksum-cards.js [--generation <name>] [--check] [--file <path>]');
}

function parseArgs(argv) {
    const args = { generation: DEFAULT_GENERATION, check: false, file: DEFAULT_CONFIG };
    for (let i = 2; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--check' || a === '--verify') { args.check = true; continue; }
        if (a === '--generation') {
            args.generation = argv[++i];
            if (!args.generation) throw new Error('--generation requires a value');
            continue;
        }
        if (a === '--file') {
            args.file = argv[++i];
            if (!args.file) throw new Error('--file requires a path');
            continue;
        }
        if (a === '--help' || a === '-h') { usage(); process.exit(0); }
        throw new Error('Unknown argument: ' + a);
    }
    return args;
}

function sha256Hex(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

function shortUrl(u) {
    return String(u).replace(/^https?:\/\//, '').slice(0, 60);
}

async function fetchOnce(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, REQUEST_TIMEOUT_MS);
    try {
        const res = await fetch(url, { method: 'GET', redirect: 'follow', signal: ctrl.signal });
        if (!res.ok) {
            const err = new Error('HTTP ' + res.status);
            if (res.status === 404 || res.status === 410) err.definitive = true;
            throw err;
        }
        const buf = Buffer.from(await res.arrayBuffer());
        if (!buf.length) throw new Error('empty response body');
        return buf;
    } finally {
        clearTimeout(timer);
    }
}

async function fetchWithRetry(url) {
    let lastErr;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        try {
            return await fetchOnce(url);
        } catch (e) {
            lastErr = e;
            if (e.definitive) break;
            if (attempt < MAX_ATTEMPTS) await sleep(800 * Math.pow(2, attempt - 1));
        }
    }
    throw lastErr || new Error('fetch failed');
}

async function computeDigests(urls) {
    const list = Array.from(new Set(urls));
    const digestByUrl = new Map();
    const failures = [];
    let index = 0;
    let done = 0;
    async function worker() {
        while (index < list.length) {
            const url = list[index++];
            try {
                const buf = await fetchWithRetry(url);
                const hex = sha256Hex(buf);
                digestByUrl.set(url, hex);
                done++;
                console.log('  [' + done + '/' + list.length + '] ' + hex + '  ' + shortUrl(url));
            } catch (e) {
                const msg = e && e.message ? e.message : String(e);
                failures.push({ url: url, error: msg });
                console.error('  [FAIL] ' + shortUrl(url) + ' — ' + msg);
            }
        }
    }
    const workers = [];
    for (let i = 0; i < Math.min(CONCURRENCY, list.length); i++) workers.push(worker());
    await Promise.all(workers);
    return { digestByUrl: digestByUrl, failures: failures };
}

// Insert/update `chksum` lines in the config text for in-scope cards only,
// preserving every other byte of the file. Returns the new text.
function applyChecksums(text, cfg, targetGen, digestByUrl) {
    const eol = text.indexOf('\r\n') !== -1 ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);
    const cardsWithImage = (cfg.cards || []).filter(function (c) { return c.image_url; });
    const IMG_LINE = /^\s*"image_url"\s*:/;
    const lineCount = lines.filter(function (l) { return IMG_LINE.test(l); }).length;
    if (lineCount !== cardsWithImage.length) {
        throw new Error('Refusing to edit: found ' + lineCount + ' "image_url" line(s) but ' +
            cardsWithImage.length + ' card(s) with image_url. File layout changed?');
    }
    const out = [];
    let cursor = 0;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!IMG_LINE.test(line)) { out.push(line); continue; }
        const card = cardsWithImage[cursor++];
        const um = line.match(/"image_url"\s*:\s*"([^"]*)"/);
        const lineUrl = um ? um[1] : null;
        if (lineUrl !== card.image_url) {
            throw new Error('Refusing to edit: image_url order mismatch at card #' + card.card_id + '.');
        }
        // Only cards in the selected generation are managed.
        if (card.generation !== targetGen) { out.push(line); continue; }
        const digest = digestByUrl.get(card.image_url);
        if (!digest) { out.push(line); continue; }   // no digest (shouldn't happen)

        const indent = (line.match(/^(\s*)/) || ['', ''])[1];
        const next = lines[i + 1] || '';
        const isChksumLine = /^\s*"chksum"\s*:\s*"[0-9a-fA-F]*"\s*,?\s*$/.test(next);
        const imgHasComma = /,\s*$/.test(line);

        if (isChksumLine) {
            const nextHasComma = /,\s*$/.test(next);
            out.push(line);
            out.push(indent + '"chksum": "' + digest + '"' + (nextHasComma ? ',' : ''));
            i++; // consume the previous chksum line
        } else if (imgHasComma) {
            out.push(line);
            out.push(indent + '"chksum": "' + digest + '",');
        } else {
            // image_url was the last field: add a comma and append chksum last.
            out.push(line.replace(/\s*$/, '') + ',');
            out.push(indent + '"chksum": "' + digest + '"');
        }
    }
    return out.join(eol);
}

async function main() {
    const args = parseArgs(process.argv);
    const raw = fs.readFileSync(args.file, 'utf8');
    const cfg = JSON.parse(raw);

    const inScope = (cfg.cards || []).filter(function (c) {
        return c.generation === args.generation && c.image_url;
    });
    if (!inScope.length) {
        console.log('No cards found for generation "' + args.generation + '" with an image_url.');
        return;
    }
    console.log('chksum-cards.js — generation "' + args.generation + '": ' + inScope.length + ' card(s)');

    const urls = inScope.map(function (c) { return c.image_url; });
    const unique = new Set(urls).size;
    console.log('Fetching ' + unique + ' unique image(s)...');
    const result = await computeDigests(urls);

    if (result.failures.length) {
        console.error('\n' + result.failures.length + ' image(s) could not be fetched:');
        result.failures.forEach(function (f) { console.error('  x ' + f.url + ' — ' + f.error); });
        console.error('\nAborting without changes. Re-run once the images are reachable.');
        process.exit(1);
    }
    for (const entry of result.digestByUrl) {
        if (!CHKSUM_RE.test(entry[1])) throw new Error('Unexpected digest format for ' + entry[0]);
    }

    if (args.check) {
        let bad = 0, missing = 0, ok = 0;
        for (const c of inScope) {
            const expected = result.digestByUrl.get(c.image_url);
            if (!c.chksum) {
                missing++;
                console.log('  MISSING  #' + c.card_id + ' ' + c.species);
            } else if (c.chksum !== expected) {
                bad++;
                console.log('  MISMATCH #' + c.card_id + ' ' + c.species +
                    ' stored=' + c.chksum + ' served=' + expected);
            } else {
                ok++;
            }
        }
        console.log('\nChecked ' + inScope.length + ': ' + ok + ' ok, ' + bad +
            ' mismatch, ' + missing + ' missing.');
        if (bad || missing) process.exit(1);
        console.log('All ' + args.generation + ' checksums match.');
        return;
    }

    const newText = applyChecksums(raw, cfg, args.generation, result.digestByUrl);
    // Sanity: the edited file must still be valid JSON and carry the digests.
    const reparsed = JSON.parse(newText);
    const verify = reparsed.cards.filter(function (c) {
        return c.generation === args.generation && c.image_url;
    });
    for (const c of verify) {
        if (c.chksum !== result.digestByUrl.get(c.image_url)) {
            throw new Error('Internal error: chksum not applied for card #' + c.card_id);
        }
    }
    fs.writeFileSync(args.file, newText);
    console.log('\nWrote chksum for ' + inScope.length + ' ' + args.generation +
        ' card(s) to ' + path.basename(args.file) + '.');
}

main().catch(function (err) {
    console.error('chksum-cards.js: ' + (err && err.message ? err.message : String(err)));
    process.exit(1);
});


