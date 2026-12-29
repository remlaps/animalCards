#!/usr/bin/env node
/**
 * test-cards.js
 *
 * Comprehensive regression test suite for animalCards.
 *
 * Run:   node test-cards.js
 *        node test-cards.js --update-snapshots   (regenerate baseline snapshots)
 *
 * Tests:
 *   1) Structural integrity         — re-runs validate-cards.js checks
 *   2) Historical resolution        — replays known (serial,blockHash) → expected card
 *   3) Card identity immutability   — fingerprints of every card must match the snapshot
 *   4) Generation window rules      — no overlaps, no gaps in (class, rarity, slot)
 *   5) Generic card rules           — exactly one per class, correct is_generic flag
 *   6) RABD difficulty computation  — tests difficulty.js at known blocks
 *   7) Determinism consistency      — same input → same output every time
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// Paths
const ROOT = __dirname;
const CONFIG_PATH = path.join(ROOT, 'cards-config.json');
const SNAPSHOT_PATH = path.join(ROOT, 'test-snapshots.json');
const VALIDATE_SCRIPT = path.join(ROOT, 'validate-cards.js');

// Helpers
const PASS = '\u2713';
const FAIL = '\u2716';
const WARN = '\u26A0';

let passed = 0;
let failed = 0;
let warns = 0;

function test(group, name, fn) {
    try {
        fn();
        passed++;
        console.log('  ' + PASS + ' [' + group + '] ' + name);
    } catch (err) {
        failed++;
        console.log('  ' + FAIL + ' [' + group + '] ' + name + ': ' + (err.message || String(err)));
    }
}

function warn(group, name, msg) {
    warns++;
    console.log('  ' + WARN + ' [' + group + '] ' + name + ': ' + msg);
}

// Deep diff: returns array of difference strings; empty = identical
function deepEqualDiff(a, b, label) {
    var diffs = [];
    (function walk(a, b, p) {
        if (a === b) return;
        if (a == null || b == null) { diffs.push(p + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); return; }
        if (typeof a !== typeof b) { diffs.push(p + ': type ' + typeof a + ' != ' + typeof b); return; }
        if (Array.isArray(a)) {
            if (!Array.isArray(b)) { diffs.push(p + ': array != non-array'); return; }
            for (var i = 0; i < Math.max(a.length, b.length); i++) walk(a[i], b[i], p + '[' + i + ']');
            return;
        }
        if (typeof a === 'object') {
            var allKeys = {};
            for (var k in a) allKeys[k] = true;
            for (var k in b) allKeys[k] = true;
            for (var k in allKeys) walk(a[k], b[k], p + '.' + k);
            return;
        }
        diffs.push(p + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b));
    })(a, b, label);
    return diffs;
}

function loadConfig() { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); }

function loadSnapshots() { return JSON.parse(fs.readFileSync(SNAPSHOT_PATH, 'utf8')); }

// ---------------------------------------------------------------------------
// 1) Structural integrity
// ---------------------------------------------------------------------------
function testStructuralIntegrity() {
    console.log('\n-- Structural integrity ------------------------------------');
    var result = spawnSync('node', [VALIDATE_SCRIPT], { cwd: ROOT, encoding: 'utf8' });
    test('1-validate', 'validate-cards.js exit code', function () {
        if (result.status !== 0) throw new Error('Failed with status ' + result.status + '\n' + result.stderr + result.stdout);
    });
    test('1-validate', 'validate-cards.js reports no errors', function () {
        if (result.stdout.includes('ERRORS')) throw new Error('Validation errors found:\n' + result.stdout);
    });
    var wc = (result.stdout.match(/\u26A0/g) || []).length;
    if (wc > 0) warn('1-validate', 'validate-cards.js reported ' + wc + ' warning(s)', 'Review warnings');
}
// ---------------------------------------------------------------------------
// 2) Historical resolution snapshots (async)
// ---------------------------------------------------------------------------
async function runSnapshotTests(cfg, snapshot) {
    console.log('\n-- Historical resolution snapshots ------------------------');
    const CardResolver = require('./card-resolver.js');
    var localPassed = 0, localFailed = 0;
    for (const tc of snapshot.snapshot_cases) {
        try {
            const r = await CardResolver.resolveCardForBlock(tc.serialNumber, tc.blockHash, cfg);
            var actual = { status: r.status, className: r.className, rarity: r.rarity, slot: r.slot, slotPick: r.slotPick, species: r.card ? r.card.species : null, card_id: r.card ? r.card.card_id : null, generic_reason: r.generic_reason || null };
            var diffs = deepEqualDiff(tc.expected, actual, '');
            if (diffs.length === 0) {
                localPassed++;
                console.log('  ' + PASS + ' [2-snapshot] ' + tc.serialNumber + ' -> ' + (tc.expected.species || '(generic)'));
            } else {
                localFailed++;
                console.log('  ' + FAIL + ' [2-snapshot] ' + tc.serialNumber + ':');
                diffs.forEach(function (d) { console.log('       ' + d); });
                console.log('       expected: ' + JSON.stringify(tc.expected));
                console.log('       actual:   ' + JSON.stringify(actual));
            }
        } catch (err) {
            localFailed++;
            console.log('  ' + FAIL + ' [2-snapshot] ' + tc.serialNumber + ': ' + (err.message || String(err)));
        }
    }
    passed += localPassed;
    failed += localFailed;
}

// ---------------------------------------------------------------------------
// 3) Card identity immutability
// ---------------------------------------------------------------------------
function testCardIdentity(cfg, snapshot) {
    console.log('\n-- Card identity immutability -----------------------------');
    var cards = cfg.cards || [];
    var fps = snapshot.card_fingerprints || {};
    for (const card of cards) {
        var cid = String(card.card_id);
        var old = fps[cid];
        if (!old) {
            warn('3-identity', 'card_id ' + cid + ' (' + card.species + ') is new (not in snapshot)', 'Verify intentional addition');
            continue;
        }
        test('3-identity', 'card_id ' + cid + ': species unchanged', function () {
            if (card.species !== old.species) throw new Error('"' + old.species + '" -> "' + card.species + '"');
        });
        test('3-identity', 'card_id ' + cid + ': class unchanged', function () {
            if (card.class !== old.class) throw new Error('"' + old.class + '" -> "' + card.class + '"');
        });
        test('3-identity', 'card_id ' + cid + ': rarity unchanged', function () {
            if (card.rarity !== old.rarity) throw new Error('"' + old.rarity + '" -> "' + card.rarity + '"');
        });
        test('3-identity', 'card_id ' + cid + ': is_generic unchanged', function () {
            if (Boolean(card.is_generic) !== old.is_generic) throw new Error('is_generic ' + old.is_generic + ' -> ' + Boolean(card.is_generic));
        });
        if (!card.is_generic && !old.is_generic) {
            test('3-identity', 'card_id ' + cid + ': slot unchanged', function () {
                if (card.slot !== old.slot) throw new Error('slot ' + old.slot + ' -> ' + card.slot);
            });
            test('3-identity', 'card_id ' + cid + ': start_block not narrowed', function () {
                var oldS = old.start_block == null ? -Infinity : old.start_block;
                var newS = card.start_block == null ? -Infinity : card.start_block;
                if (newS < oldS) throw new Error('start_block ' + old.start_block + ' -> ' + card.start_block + ' (went backwards!)');
            });
            test('3-identity', 'card_id ' + cid + ': end_block not narrowed', function () {
                var oldE = old.end_block == null ? Infinity : old.end_block;
                var newE = card.end_block == null ? Infinity : card.end_block;
                if (newE < oldE) throw new Error('end_block ' + old.end_block + ' -> ' + card.end_block + ' (window shrunk!)');
            });
        }
    }
    var currentIds = new Set(cards.map(function (c) { return String(c.card_id); }));
    for (var cid in fps) {
        if (!fps.hasOwnProperty(cid)) continue;
        test('3-identity', 'card_id ' + cid + ' still exists', function () {
            if (!currentIds.has(cid)) throw new Error('Card #' + cid + ' (' + fps[cid].species + ') is missing!');
        });
    }
}
// ---------------------------------------------------------------------------
// 4) Generation window rules
// ---------------------------------------------------------------------------
function testGenerationWindows(cfg) {
    console.log('\n-- Generation window rules ---------------------------------');
    var cards = cfg.cards || [];
    const CardResolver = require('./card-resolver.js');
    // Effective windows fold in each card's generation defaults when it omits its
    // own start_block/end_block, so these checks match the resolver's view.
    var effStart = function (c) { return CardResolver.effectiveBlockWindow(c, cfg).start; };
    var effEnd = function (c) { return CardResolver.effectiveBlockWindow(c, cfg).end; };
    var bySlot = {};
    for (const c of cards) {
        if (c.rarity === 'Generic') continue;
        var key = c.class + '|' + c.rarity + '|' + c.slot;
        if (!bySlot[key]) bySlot[key] = [];
        bySlot[key].push(c);
    }
    for (var key in bySlot) {
        if (!bySlot.hasOwnProperty(key)) continue;
        var group = bySlot[key];
        if (group.length < 2) continue;
        group.sort(function (a, b) { return effStart(a) - effStart(b); });
        for (var i = 0; i < group.length; i++) {
            for (var j = i + 1; j < group.length; j++) {
                (function (a, b) {
                    test('4-windows', 'No overlap: ' + key + ' (' + a.species + ' #' + a.card_id + ' vs ' + b.species + ' #' + b.card_id + ')', function () {
                        var bStart = effStart(b);
                        var aEnd = effEnd(a);
                        if (bStart <= aEnd) throw new Error('Overlap: "' + a.species + '" ends at ' + aEnd + ' but "' + b.species + '" starts at ' + bStart);
                    });
                })(group[i], group[j]);
            }
        }
        for (var i = 0; i + 1 < group.length; i++) {
            (function (a, b) {
                test('4-windows', 'No gap: ' + key + ' (' + a.species + ' -> ' + b.species + ')', function () {
                    var aEnd = effEnd(a);
                    var bStart = effStart(b);
                    if (Number.isFinite(aEnd) && Number.isFinite(bStart) && bStart > aEnd + 1) {
                        throw new Error('Gap from ' + (aEnd + 1) + ' to ' + (bStart - 1));
                    }
                });
            })(group[i], group[i + 1]);
        }
    }
}

// ---------------------------------------------------------------------------
// 8) Generations (block-window inheritance)
// ---------------------------------------------------------------------------
function testGenerations(cfg) {
    console.log('\n-- Generation block windows --------------------------------');
    const CardResolver = require('./card-resolver.js');
    // Synthetic config to exercise the per-field override semantics in isolation.
    const sc = { generations: [{ name: 'TestGen', number: 0, start_block: 100, end_block: 200 }] };
    function win(card) { return CardResolver.effectiveBlockWindow(card, sc); }

    test('8-generations', 'card with no blocks inherits generation window', function () {
        var w = win({ generation: 'TestGen' });
        if (w.start !== 100 || w.end !== 200) throw new Error('got ' + JSON.stringify(w));
    });
    test('8-generations', 'card start_block overrides generation start only', function () {
        var w = win({ generation: 'TestGen', start_block: 150 });
        if (w.start !== 150 || w.end !== 200) throw new Error('got ' + JSON.stringify(w));
    });
    test('8-generations', 'card end_block overrides generation end only', function () {
        var w = win({ generation: 'TestGen', end_block: 120 });
        if (w.start !== 100 || w.end !== 120) throw new Error('got ' + JSON.stringify(w));
    });
    test('8-generations', 'card blocks fully override generation', function () {
        var w = win({ generation: 'TestGen', start_block: 5, end_block: 10 });
        if (w.start !== 5 || w.end !== 10) throw new Error('got ' + JSON.stringify(w));
    });
    test('8-generations', 'unknown/absent generation is unbounded', function () {
        var w1 = win({ generation: 'Nope' });
        var w2 = win({});
        if (w1.start !== -Infinity || w1.end !== Infinity) throw new Error('unknown gen: ' + JSON.stringify(w1));
        if (w2.start !== -Infinity || w2.end !== Infinity) throw new Error('no gen: ' + JSON.stringify(w2));
    });
    test('8-generations', 'config generations exist and ascend by number', function () {
        if (!Array.isArray(cfg.generations)) throw new Error('no generations array in config');
        var last = -Infinity;
        cfg.generations.forEach(function (g) {
            if (g.number != null) {
                if (g.number <= last) throw new Error('generation numbers not strictly ascending at ' + g.name);
                last = g.number;
            }
        });
    });
}

// ---------------------------------------------------------------------------
// 5) Generic card rules
// ---------------------------------------------------------------------------
function testGenericCards(cfg) {
    console.log('\n-- Generic card rules -------------------------------------');
    var cards = cfg.cards || [];
    var generics = cards.filter(function (c) { return c.is_generic; });
    var byClass = {};
    for (const g of generics) {
        if (!byClass[g.class]) byClass[g.class] = [];
        byClass[g.class].push(g);
    }
    var classesWithSpecies = new Set(cards.filter(function (c) { return !c.is_generic; }).map(function (c) { return c.class; }));
    for (const cls of classesWithSpecies) {
        test('5-generics', 'Class "' + cls + '" has a generic for each generation', function () {
            var list = byClass[cls] || [];
            if (list.length === 0) throw new Error('No generic for class "' + cls + '"');
            // Every generation that has a species in this class needs exactly one generic.
            var gensWithSpecies = new Set(cards.filter(function (c) {
                return !c.is_generic && c.class === cls && c.generation;
            }).map(function (c) { return c.generation; }));
            for (const gen of gensWithSpecies) {
                var matches = list.filter(function (g) { return g.generation === gen; });
                if (matches.length === 0) throw new Error('No generic for class "' + cls + '" in generation "' + gen + '"');
                if (matches.length > 1) throw new Error('Multiple generics for class "' + cls + '" in generation "' + gen + '": ' + matches.map(function (c) { return '#' + c.card_id; }).join(', '));
            }
        });
    }
    for (const g of generics) {
        test('5-generics', 'Generic #' + g.card_id + ' rarity="Generic"', function () {
            if (g.rarity !== 'Generic') throw new Error('Got "' + g.rarity + '"');
        });
        test('5-generics', 'Generic #' + g.card_id + ' is_generic=true', function () {
            if (!g.is_generic) throw new Error('is_generic not true');
        });
        test('5-generics', 'Generic #' + g.card_id + ' has no slot', function () {
            if (g.slot != null) throw new Error('slot=' + g.slot);
        });
    }
}
// ---------------------------------------------------------------------------
// 10) Image checksum (chksum) integrity
// ---------------------------------------------------------------------------
function testImageChecksums(cfg) {
    console.log('\n-- Image checksum integrity --------------------------------');
    var cards = cfg.cards || [];
    var CHKSUM_RE = /^[0-9a-f]{64}$/;
    var chksumByUrl = new Map();
    var urlConflicts = [];
    var missingByGen = new Map();
    var retroMissing = 0;
    for (const c of cards) {
        if (c.chksum != null) {
            test('10-chksum', 'card #' + c.card_id + ' chksum is 64-char lowercase hex', function () {
                if (typeof c.chksum !== 'string' || !CHKSUM_RE.test(c.chksum)) {
                    throw new Error('malformed: ' + JSON.stringify(c.chksum));
                }
            });
        }
        if (c.image_url && c.chksum == null) {
            var g = c.generation || '(no generation)';
            missingByGen.set(g, (missingByGen.get(g) || 0) + 1);
            if (c.generation === 'Retrocene') retroMissing++;
        }
        if (c.image_url && c.chksum != null) {
            var prev = chksumByUrl.get(c.image_url);
            if (prev && prev.chksum !== c.chksum) {
                urlConflicts.push('#' + prev.card_id + ' vs #' + c.card_id);
            } else if (!prev) {
                chksumByUrl.set(c.image_url, { chksum: c.chksum, card_id: c.card_id });
            }
        }
    }
    test('10-chksum', 'cards sharing an image_url agree on chksum', function () {
        if (urlConflicts.length) throw new Error(urlConflicts.join(', '));
    });
    // The Retrocene generation is finalized; every Retrocene card with an image
    // must carry a pinned checksum. Other generations (e.g. Paleocene) may still
    // be awaiting final photos and are reported only as a warning.
    test('10-chksum', 'all Retrocene image cards have a chksum', function () {
        if (retroMissing > 0) throw new Error(retroMissing + ' Retrocene card(s) missing chksum');
    });
    if (missingByGen.size) {
        var parts = [];
        missingByGen.forEach(function (n, g) { parts.push(g + ': ' + n); });
        warn('10-chksum', 'cards with image_url but no chksum', parts.join(', '));
    }
}

// ---------------------------------------------------------------------------
// 11) Image checksum module — digest + rejection logic (shared with browser)
//     Exercises the exact code the runtime loader uses to accept/reject images.
// ---------------------------------------------------------------------------
async function testImageChksumModule(cfg) {
    console.log('\n-- Image checksum module (rejection logic) ----------------');
    var M;
    try { M = require('./image-chksum.js'); } catch (e) {
        test('11-chksum', 'image-chksum.js loads', function () { throw e; });
        return;
    }
    var enc = new TextEncoder();
    var abc = enc.encode('abc');
    var abcHex = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
    var wrongHex = abcHex.slice(0, -1) + (abcHex.slice(-1) === '0' ? '1' : '0');

    var sha = null, okMatch = null, badMatch = null, unpinned = null;
    try {
        sha = await M.sha256Hex(abc);
        okMatch = await M.matches(abc, abcHex);
        badMatch = await M.matches(abc, wrongHex);
        unpinned = await M.matches(abc, '');
    } catch (e) { /* leave nulls -> tests fail clearly */ }

    test('11-chksum', 'sha256Hex matches the known SHA-256("abc") vector', function () {
        if (sha !== abcHex) throw new Error('got ' + sha);
    });
    test('11-chksum', 'matches() accepts the correct checksum', function () {
        if (okMatch !== true) throw new Error('expected true, got ' + okMatch);
    });
    // The core guarantee: a mismatched checksum is REJECTED (matches -> false),
    // which is what makes the loader refuse/evict the image.
    test('11-chksum', 'matches() REJECTS a mismatched checksum', function () {
        if (badMatch !== false) throw new Error('expected false (reject), got ' + badMatch);
    });
    test('11-chksum', 'matches() allows when nothing is pinned', function () {
        if (unpinned !== true) throw new Error('expected true, got ' + unpinned);
    });

    // Integration (network): fetch real pinned Retrocene images and confirm the
    // same module accepts them under their stored chksum and rejects a tampered
    // one. Samples a few to stay fast; offline -> warn+skip, never false-fail.
    if (typeof fetch !== 'function') {
        warn('11-chksum', 'network integration test skipped', 'global fetch unavailable');
        return;
    }
    var pinned = (cfg.cards || []).filter(function (c) {
        return c.generation === 'Retrocene' && c.chksum && c.image_url;
    }).slice(0, 3);
    for (const card of pinned) {
        var bytes = null, netErr = null;
        try {
            var res = await fetch(card.image_url);
            if (!res.ok) throw new Error('HTTP ' + res.status);
            bytes = new Uint8Array(await res.arrayBuffer());
        } catch (e) { netErr = e; }
        if (netErr) {
            warn('11-chksum', 'network integration test skipped for #' + card.card_id,
                (netErr && netErr.message) || String(netErr));
            continue;
        }
        var tamperedHex = card.chksum.slice(0, -1) + (card.chksum.slice(-1) === '0' ? '1' : '0');
        const correct = await M.matches(bytes, card.chksum);
        const wrong = await M.matches(bytes, tamperedHex);
        test('11-chksum', 'fetched image #' + card.card_id + ' matches its pinned chksum', function () {
            if (correct !== true) throw new Error('expected match');
        });
        test('11-chksum', 'fetched image #' + card.card_id + ' is REJECTED under a wrong chksum', function () {
            if (wrong !== false) throw new Error('expected mismatch (reject)');
        });
    }
}

// ---------------------------------------------------------------------------
// 9) Generation-aware generic fallback
//    A burn that clears no rarity minimum resolves to the generic for the
//    block's generation: Retrocene-era -> Retrocene generic (ids 1-4),
//    Paleocene-era -> Paleocene generic (ids 231-234).
// ---------------------------------------------------------------------------
async function testGenericWindow(cfg) {
    console.log('\n-- Generation-aware generic fallback -----------------------');
    const CardResolver = require('./card-resolver.js');
    const constraints = { rarity_min_burn: { Common: 1, Rare: 1, Epic: 1, Legendary: 1, Mythic: 1 }, winning_burn_amount: 0 };
    const hash = 'a'.repeat(64);
    // Derive the Retrocene->Paleocene boundary from the active config so this
    // test tracks the real generation window instead of a hard-coded block
    // (the window is a config sentinel and moves when a generation activates).
    const retro = (cfg.generations || []).find(function (g) { return g.name === 'Retrocene'; });
    const paleo = (cfg.generations || []).find(function (g) { return g.name === 'Paleocene'; });
    const retroEnd = (retro && retro.end_block != null) ? retro.end_block
        : ((paleo && paleo.start_block != null) ? paleo.start_block - 1 : 999999998);
    const paleoStart = (paleo && paleo.start_block != null) ? paleo.start_block : retroEnd + 1;
    const cases = [
        { serial: '100000.0', gen: 'Retrocene' },
        { serial: retroEnd + '.0', gen: 'Retrocene' },
        { serial: paleoStart + '.0', gen: 'Paleocene' },
        { serial: (paleoStart + 1000000) + '.0', gen: 'Paleocene' }
    ];
    for (const tc of cases) {
        try {
            const r = await CardResolver.resolveCardForBlock(tc.serial, hash, cfg, constraints);
            const ok = r.status === 'generic' && r.card && r.card.is_generic && r.card.generation === tc.gen;
            if (ok) {
                passed++;
                console.log('  ' + PASS + ' [9-generic-window] ' + tc.serial + ' -> ' + tc.gen + ' generic (#' + r.card.card_id + ')');
            } else {
                failed++;
                console.log('  ' + FAIL + ' [9-generic-window] ' + tc.serial + ' -> ' + (r.card ? (r.card.generation + ' #' + r.card.card_id) : r.status) + ' (expected ' + tc.gen + ' generic)');
            }
        } catch (err) {
            failed++;
            console.log('  ' + FAIL + ' [9-generic-window] ' + tc.serial + ': ' + (err.message || String(err)));
        }
    }
}

// ---------------------------------------------------------------------------
// 6) RABD difficulty computation
// ---------------------------------------------------------------------------
function testRABD(cfg) {
    console.log('\n-- RABD difficulty computation -----------------------------');
    const CardDifficulty = require('./difficulty.js');
    var rd = cfg.rarity_difficulty || {};
    var eb = rd.enabled_block;
    if (eb != null && eb > 0) {
        var burns = CardDifficulty.effectiveMinBurns(eb - 1, cfg);
        for (var r in burns) {
            if (!burns.hasOwnProperty(r)) continue;
            (function (rar, v) {
                test('6-rabd', 'Min burn for ' + rar + ' before enabled_block is 0', function () {
                    if (v !== 0) throw new Error('Expected 0, got ' + v);
                });
            })(r, burns[r]);
        }
        var atBurns = CardDifficulty.effectiveMinBurns(eb, cfg);
        for (var r in atBurns) {
            if (!atBurns.hasOwnProperty(r)) continue;
            (function (rar, v) {
                test('6-rabd', 'Min burn for ' + rar + ' at enabled_block matches config', function () {
                    var exp = (rd.rarities && rd.rarities[rar] && rd.rarities[rar].base_min_burn_steem) || 0;
                    if (v !== exp) throw new Error('Expected ' + exp + ', got ' + v);
                });
            })(r, atBurns[r]);
        }
    }
    test('6-rabd', 'normalize() runs', function () {
        var n = CardDifficulty.normalize(cfg);
        if (!n || typeof n !== 'object') throw new Error('Invalid');
    });
    test('6-rabd', 'schedule sorted', function () {
        var s = CardDifficulty.normalize(cfg).schedule;
        for (var i = 1; i < s.length; i++) {
            if (s[i].block < s[i - 1].block) throw new Error('Unsorted at ' + i);
        }
    });
}
// ---------------------------------------------------------------------------
// 7) Determinism consistency
// ---------------------------------------------------------------------------
async function testDeterminism(cfg) {
    console.log('\n-- Determinism consistency --------------------------------');
    const CardResolver = require('./card-resolver.js');
    var cases = [
        { sn: '777777.0', hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
        { sn: '1234567.1', hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' },
        { sn: '8888888.0', hash: 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc' }
    ];
    for (const tc of cases) {
        try {
            var r1 = await CardResolver.resolveCardForBlock(tc.sn, tc.hash, cfg);
            var r2 = await CardResolver.resolveCardForBlock(tc.sn, tc.hash, cfg);
            var diffs = deepEqualDiff(r1, r2, '');
            if (diffs.length === 0) {
                passed++;
                console.log('  ' + PASS + ' [7-determinism] ' + tc.sn + ' resolves identically twice');
            } else {
                failed++;
                console.log('  ' + FAIL + ' [7-determinism] ' + tc.sn + ' differs!');
                diffs.forEach(function (d) { console.log('       ' + d); });
            }
        } catch (err) {
            failed++;
            console.log('  ' + FAIL + ' [7-determinism] ' + tc.sn + ': ' + (err.message || String(err)));
        }
    }
}

// ---------------------------------------------------------------------------
// 12) Transfer/burn memo protocol — history-free pieces (parser + window + gift)
// ---------------------------------------------------------------------------
function testTransferProtocol(cfg) {
    console.log('\n-- Transfer protocol (parser + activation window + gift) ---');
    const Ownership = require('./ownership.js');
    const G = '12-transfer-protocol';

    // --- memo grammar ---
    var g = Ownership.parseMemoIntent('ac @alice');
    test(G, 'parse gift: "ac @alice"', function () {
        if (!g || g.type !== 'gift' || g.account !== 'alice') throw new Error(JSON.stringify(g));
    });
    var t = Ownership.parseMemoIntent('ac @alice 112493991.0');
    test(G, 'parse transfer: "ac @alice <serial>"', function () {
        if (!t || t.type !== 'transfer' || t.account !== 'alice' || t.serial !== '112493991.0') throw new Error(JSON.stringify(t));
    });
    var t3 = Ownership.parseMemoIntent('ac @alice 112354000.0.3');
    test(G, 'parse transfer with trx-suffix serial', function () {
        if (!t3 || t3.type !== 'transfer' || t3.serial !== '112354000.0.3') throw new Error(JSON.stringify(t3));
    });
    var b = Ownership.parseMemoIntent('ac burn 112493991.0');
    test(G, 'parse burn: "ac burn <serial>"', function () {
        if (!b || b.type !== 'burn' || b.serial !== '112493991.0') throw new Error(JSON.stringify(b));
    });
    var ci = Ownership.parseMemoIntent('  AC   @Alice  ');
    test(G, 'keyword + account are case-insensitive', function () {
        if (!ci || ci.type !== 'gift' || ci.account !== 'alice') throw new Error(JSON.stringify(ci));
    });
    ['', 'hello world', '@remlaps/some-post', 'Targeting block number 108486823',
     'ac', 'ac @', 'ac @x', 'ac @ab', 'ac 112493991.0'].forEach(function (m) {
        test(G, 'unrecognized -> null: ' + JSON.stringify(m), function () {
            if (Ownership.parseMemoIntent(m) !== null) throw new Error('expected null');
        });
    });

    // --- per-command activation window ---
    var win = { transfer_protocol: { schema: 1, commands: { gift: { start_block: 100, end_block: 200 } } } };
    test(G, 'inactive before start_block', function () {
        if (Ownership.isCommandActive('gift', 99, win) !== false) throw new Error('expected false');
    });
    test(G, 'active at start_block (inclusive)', function () {
        if (Ownership.isCommandActive('gift', 100, win) !== true) throw new Error('expected true');
    });
    test(G, 'active at end_block (inclusive)', function () {
        if (Ownership.isCommandActive('gift', 200, win) !== true) throw new Error('expected true');
    });
    test(G, 'inactive after end_block', function () {
        if (Ownership.isCommandActive('gift', 201, win) !== false) throw new Error('expected false');
    });
    test(G, 'null end_block = active forever after start', function () {
        var c = { transfer_protocol: { commands: { gift: { start_block: 100, end_block: null } } } };
        if (Ownership.isCommandActive('gift', 99999999999, c) !== true) throw new Error('expected true');
    });
    test(G, 'undeclared command is inactive', function () {
        if (Ownership.isCommandActive('transfer', 150, win) !== false) throw new Error('expected false');
    });
    test(G, 'missing transfer_protocol -> inactive (safe default)', function () {
        if (Ownership.isCommandActive('gift', 150, {}) !== false) throw new Error('expected false');
    });

    // --- mint owner resolution (gift only; transfer/burn deferred) ---
    test(G, 'gift inside window -> owner = memo account', function () {
        var o = Ownership.resolveMintOwner('bob', 'ac @alice', 150, win);
        if (o !== 'alice') throw new Error('got ' + o);
    });
    test(G, 'gift outside window -> owner = burner', function () {
        var o = Ownership.resolveMintOwner('bob', 'ac @alice', 300, win);
        if (o !== 'bob') throw new Error('got ' + o);
    });
    test(G, 'ordinary memo -> owner = burner', function () {
        var o = Ownership.resolveMintOwner('bob', 'just a note', 150, win);
        if (o !== 'bob') throw new Error('got ' + o);
    });
    test(G, 'transfer directive (deferred) -> owner = burner', function () {
        var o = Ownership.resolveMintOwner('bob', 'ac @alice 112493991.0', 150, win);
        if (o !== 'bob') throw new Error('got ' + o);
    });
    test(G, 'burn directive (deferred) -> owner = burner', function () {
        var o = Ownership.resolveMintOwner('bob', 'ac burn 112493991.0', 150, win);
        if (o !== 'bob') throw new Error('got ' + o);
    });

    // --- block-anchored existence check (option 3) ---
    test(G, 'existedAt: missing created -> false', function () {
        if (Ownership.existedAt(null, '2024-01-01T00:00:00') !== false) throw new Error('expected false');
    });
    test(G, 'existedAt: created before burn -> true', function () {
        if (Ownership.existedAt('2020-01-01T00:00:00', '2024-01-01T00:00:00') !== true) throw new Error('expected true');
    });
    test(G, 'existedAt: created after burn -> false', function () {
        if (Ownership.existedAt('2025-01-01T00:00:00', '2024-01-01T00:00:00') !== false) throw new Error('expected false');
    });
    test(G, 'existedAt: created == burn -> true', function () {
        if (Ownership.existedAt('2024-01-01T00:00:00', '2024-01-01T00:00:00') !== true) throw new Error('expected true');
    });
    test(G, 'resolveMintOwnerAt: existing recipient (created before burn) -> recipient', function () {
        var o = Ownership.resolveMintOwnerAt('bob', 'ac @alice', 150, win, '2024-01-02T00:00:00', { alice: '2024-01-01T00:00:00' });
        if (o !== 'alice') throw new Error('got ' + o);
    });
    test(G, 'resolveMintOwnerAt: nonexistent recipient -> burner', function () {
        var o = Ownership.resolveMintOwnerAt('bob', 'ac @alice', 150, win, '2024-01-02T00:00:00', {});
        if (o !== 'bob') throw new Error('got ' + o);
    });
    test(G, 'resolveMintOwnerAt: recipient created after burn -> burner', function () {
        var o = Ownership.resolveMintOwnerAt('bob', 'ac @alice', 150, win, '2024-01-01T00:00:00', { alice: '2024-06-01T00:00:00' });
        if (o !== 'bob') throw new Error('got ' + o);
    });
    test(G, 'resolveMintOwnerAt: non-gift memo -> burner', function () {
        var o = Ownership.resolveMintOwnerAt('bob', 'just a note', 150, win, '2024-01-02T00:00:00', {});
        if (o !== 'bob') throw new Error('got ' + o);
    });

    // --- live config sanity ---
    test(G, 'cards-config.json transfer_protocol is well-formed', function () {
        var tp = cfg.transfer_protocol;
        if (!tp || typeof tp !== 'object') throw new Error('missing transfer_protocol');
        if (tp.schema != null && (!Number.isInteger(tp.schema) || tp.schema < 1)) throw new Error('bad schema');
        if (!tp.commands || typeof tp.commands !== 'object') throw new Error('missing commands');
        var gift = tp.commands.gift;
        if (!gift) throw new Error('missing commands.gift');
        if (gift.start_block != null && !Number.isInteger(gift.start_block)) throw new Error('bad gift start_block');
        if (gift.end_block != null && !Number.isInteger(gift.end_block)) throw new Error('bad gift end_block');
        if (gift.start_block != null && gift.end_block != null && gift.end_block < gift.start_block) throw new Error('gift end_block < start_block');
    });
}

// ---------------------------------------------------------------------------
// Snapshot update
// ---------------------------------------------------------------------------
async function updateSnapshots(cfg, snapshot) {
    console.log('Updating snapshots from current config...');
    const CardResolver = require('./card-resolver.js');
    for (const tc of snapshot.snapshot_cases) {
        const r = await CardResolver.resolveCardForBlock(tc.serialNumber, tc.blockHash, cfg);
        tc.expected = { status: r.status, className: r.className, rarity: r.rarity, slot: r.slot, slotPick: r.slotPick, species: r.card ? r.card.species : null, card_id: r.card ? r.card.card_id : null, generic_reason: r.generic_reason || null };
    }
    var fps = {};
    for (const card of cfg.cards) {
        var fp = { species: card.species, class: card.class, rarity: card.rarity, generation: card.generation, is_generic: Boolean(card.is_generic) };
        if (card.slot !== undefined) fp.slot = card.slot;
        fp.start_block = card.start_block != null ? card.start_block : null;
        fp.end_block = card.end_block != null ? card.end_block : null;
        fps[String(card.card_id)] = fp;
    }
    snapshot.card_fingerprints = fps;
    snapshot.generated_at = new Date().toISOString();
    snapshot.card_count = cfg.cards.length;
    fs.writeFileSync(SNAPSHOT_PATH, JSON.stringify(snapshot, null, 2) + '\n');
    console.log('Updated: ' + snapshot.snapshot_cases.length + ' cases, ' + Object.keys(fps).length + ' fingerprints');
}

// ---------------------------------------------------------------------------
// MAIN
// ---------------------------------------------------------------------------
async function main() {
    var updateMode = process.argv.includes('--update-snapshots');
    var cfg = loadConfig();
    var snapshot = loadSnapshots();
    console.log('animalCards Test Suite');
    console.log('Cards: ' + (cfg.cards || []).length + ', Snapshot cases: ' + snapshot.snapshot_cases.length);
    if (updateMode) { await updateSnapshots(cfg, snapshot); return; }
    testStructuralIntegrity();
    testCardIdentity(cfg, snapshot);
    testGenerationWindows(cfg);
    testGenerations(cfg);
    testGenericCards(cfg);
    testImageChecksums(cfg);
    await testImageChksumModule(cfg);
    testRABD(cfg);
    await testGenericWindow(cfg);
    await runSnapshotTests(cfg, snapshot);
    await testDeterminism(cfg);
    testTransferProtocol(cfg);
    console.log('\n-----------------------------------------------------------------');
    console.log('Results: ' + passed + ' passed, ' + failed + ' failed, ' + warns + ' warnings');
    if (failed > 0) { console.log('\nSOME TESTS FAILED'); process.exit(1); }
    if (warns > 0) console.log('\nPassed with warnings');
    else console.log('\nAll tests passed.');
}

main().catch(function (err) { console.error('Fatal: ' + (err.message || String(err))); process.exit(1); });