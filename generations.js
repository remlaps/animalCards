/**
 * generations.js
 *
 * Shared generation helpers for the animalCards display pages (gallery,
 * collections, deck). Keeps the "which generations exist / which is live"
 * logic in one place so the pages don't drift.
 *
 * Exposes a global `CardGenerations`.
 */
(function (root) {
    'use strict';

    // Generations that actually have cards, ordered by config `number`
    // (generations found only on cards sort last, defensively).
    function list(cards, rawConfig) {
        const byName = {};
        const configGens = (rawConfig && Array.isArray(rawConfig.generations)) ? rawConfig.generations : [];
        configGens.forEach((g, i) => {
            if (!g || g.name == null) return;
            byName[g.name] = {
                name: g.name,
                number: (typeof g.number === 'number') ? g.number : i,
                start_block: (g.start_block != null ? g.start_block : null),
                end_block: (g.end_block != null ? g.end_block : null)
            };
        });
        const present = {};
        (cards || []).forEach(c => {
            if (!c || !c.generation) return;
            present[c.generation] = true;
            if (!byName[c.generation]) {
                byName[c.generation] = { name: c.generation, number: Number.MAX_SAFE_INTEGER, start_block: null, end_block: null };
            }
        });
        return Object.keys(byName).map(n => byName[n]).filter(g => present[g.name]).sort((a, b) => a.number - b.number);
    }

    function windowIncludes(g, block) {
        if (g.start_block != null && block < g.start_block) return false;
        if (g.end_block != null && block > g.end_block) return false;
        return true;
    }

    // The generation whose inclusive [start, end] window contains `block`
    // (null bound = unbounded, matching card-resolver semantics). Prefers the
    // newest started generation; otherwise the newest by number.
    function live(gens, block) {
        if (!gens || !gens.length) return null;
        if (block != null) {
            const started = gens.filter(g => windowIncludes(g, block));
            if (started.length) return started[started.length - 1];
        }
        return gens[gens.length - 1];
    }

    // Resolve a promise or give up after `ms`, so a slow/offline node never
    // stalls a page. The losing promise is swallowed.
    function withTimeout(promise, ms) {
        promise.catch(function () {});
        return Promise.race([
            promise,
            new Promise(function (resolve) { setTimeout(function () { resolve(undefined); }, ms || 4000); })
        ]);
    }

    // Populate `select` with an optional "All Generations" option followed by the
    // generations. `opts.includeAll` may be true (always), false, or 'auto' (only
    // when more than one generation). Provisional default = newest generation.
    function fill(select, gens, opts) {
        opts = opts || {};
        if (!select) return;
        select.innerHTML = '';
        const count = gens ? gens.length : 0;
        const wantAll = (opts.includeAll === 'auto') ? (count > 1) : !!opts.includeAll;
        if (wantAll) {
            const allOpt = document.createElement('option');
            allOpt.value = '';
            allOpt.textContent = opts.allLabel || 'All Generations';
            select.appendChild(allOpt);
        }
        if (!count) {
            if (wantAll) { select.value = ''; return; }
            select.style.display = 'none';
            return;
        }
        gens.forEach(g => {
            const o = document.createElement('option');
            o.value = g.name;
            o.textContent = g.name;
            select.appendChild(o);
        });
        select.value = gens[gens.length - 1].name;
    }

    // Load config if needed, populate `select` with the generations that have
    // started distributing, and default to the live one.
    // Returns the selected generation name ('' = all, null = none).
    async function resolveLive(api, select, opts) {
        opts = opts || {};
        try {
            if (api.cardsConfig.length === 0) await api.loadConfig();
            const gens = list(api.cardsConfig, api.rawConfig);
            if (!gens.length) { fill(select, [], opts); return opts.includeAll ? '' : null; }

            // Only show generations whose distribution has started. A null
            // start_block is unbounded (always active); a finite start_block must
            // be at/behind the current chain head. If the head can't be read, show
            // everything rather than hide something we can't verify.
            let block = null;
            try { block = await withTimeout(api.getCurrentBlock(), opts.timeoutMs || 4000); } catch (e) { block = null; }
            const visible = (block == null) ? gens : gens.filter(g => g.start_block == null || g.start_block <= block);

            fill(select, visible, opts);
            if (!visible.length) return (opts.includeAll === true) ? '' : null;
            const g = live(visible, block);
            if (g && select) select.value = g.name;
            return (g && g.name) || (select && select.value) || '';
        } catch (e) {
            console.error('CardGenerations.resolveLive failed:', e);
            return null;
        }
    }

    // The non-empty option values currently in `select` (the visible
    // generations). Returns null when there are none.
    function menuGenerationNames(select) {
        if (!select) return null;
        const names = [];
        for (let i = 0; i < select.options.length; i++) {
            const v = select.options[i].value;
            if (v) names.push(v);
        }
        return names.length ? names : null;
    }

    root.CardGenerations = { list: list, live: live, fill: fill, withTimeout: withTimeout, resolveLive: resolveLive, menuGenerationNames: menuGenerationNames };
})(typeof self !== 'undefined' ? self : this);
