// Number of concurrent block-verification requests. Kept modest so we parallelize
// without overloading the Steem API node.
const BLOCK_CONCURRENCY = 4;

// Build the "please support the photographer" tooltip text from the beneficiaries
// map (loaded from cards-config.json into api.beneficiaries).
function beneficiaryTip(api, rarity) {
    const beneficiaries = (api && api.beneficiaries) || {};
    const pct = beneficiaries[rarity] || 1;
    const parts = [];
    for (const [name, percent] of Object.entries(beneficiaries)) {
        parts.push(`${percent}% for ${name.toLowerCase()} species`);
    }
    const list = parts.join(', ');
    return `If you blog about this card, please consider setting a beneficiary for the photographer: ${list}. (This card: ${rarity || 'Unknown'} — ${pct}%)`;
}
// Format a UTC ISO timestamp as a human-readable GMT string (always shown in GMT).
function formatGMT(timestamp) {
    const d = new Date(timestamp + 'Z');
    if (isNaN(d.getTime())) return '';
    const parts = Intl.DateTimeFormat('en-GB', {
        timeZone: 'GMT', hour12: false,
        year: 'numeric', month: 'short', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).formatToParts(d);
    const get = (t) => (parts.find(x => x.type === t) || {}).value || '';
    return `${get('day')} ${get('month')} ${get('year')} ${get('hour')}:${get('minute')}:${get('second')} GMT`;
}

// Run an async fn over items with at most `concurrency` tasks in flight at once.
async function mapWithConcurrency(items, concurrency, fn) {
    const results = new Array(items.length);
    let next = 0;
    async function worker() {
        while (next < items.length) {
            const i = next++;
            results[i] = await fn(items[i], i);
        }
    }
    const n = Math.max(1, Math.min(concurrency, items.length));
    await Promise.all(Array.from({ length: n }, () => worker()));
    return results;
}

document.addEventListener('DOMContentLoaded', async () => {
    const searchForm = document.getElementById('search-form');
    const accountInput = document.getElementById('account-input');
    const timeFilter = document.getElementById('time-filter');
    const loading = document.getElementById('loading');
    const content = document.getElementById('search-content');
    const header = document.getElementById('portfolio-header');
    const stats = document.getElementById('portfolio-stats');
    const summaryContainer = document.getElementById('portfolio-summary');
    const grid = document.getElementById('portfolio-grid');
    const loadingStatus = document.getElementById('loading-status');
    const loadingProgress = document.getElementById('loading-progress');
    const loadingError = document.getElementById('loading-error');
    const loadingSpinner = document.querySelector('#loading .spinner');

    let lastAccount = '';
    const downloadAllBtn = document.getElementById('download-all');
    if (downloadAllBtn) {
        downloadAllBtn.addEventListener('click', function () {
            const nodes = grid.querySelectorAll('.tribute-card');
            if (!nodes.length) return;
            if (typeof CardExport === 'undefined' || !CardExport.downloadAll) {
                if (typeof alert === 'function') alert('Export engine is not loaded.');
                return;
            }
            const baseName = 'animalCards-' + (lastAccount || 'results');
            const label = downloadAllBtn.textContent;
            downloadAllBtn.disabled = true;
            CardExport.downloadAll(nodes, baseName, function (done, total) {
                downloadAllBtn.textContent = 'Preparing ' + done + '/' + total + '...';
            }).catch(function (err) {
                console.error(err);
                if (typeof alert === 'function') alert('Export failed: ' + ((err && err.message) || err));
            }).then(function () {
                downloadAllBtn.disabled = false;
                downloadAllBtn.textContent = label;
            });
        });
    }

    // Default to the user's input if coming from another page with a query param? Optional.

    renderDifficultyDashboard();

    searchForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        
        const account = accountInput.value.trim().toLowerCase();
        if (!account) return;
        lastAccount = account;

        const timeConstraint = parseInt(timeFilter.value, 10);
        
        loading.style.display = 'flex';
        content.style.display = 'none';
        grid.innerHTML = '';

        // Reset the loader out of any previous error/run so a retry shows
        // fresh progress instead of instantly re-displaying the old failure.
        loadingError.style.display = 'none';
        loadingSpinner.style.display = '';
        loadingStatus.style.display = '';
        loadingProgress.style.display = '';
        loadingStatus.textContent = 'Scanning blockchain for earned cards...';
        loadingProgress.textContent = '';

        try {
            if (api.cardsConfig.length === 0) {
                await api.loadConfig();
            }

            // Fetch the account's creation time so we never scan further back than
            // the account could have existed. Older of the two bounds wins.
            const accounts = await api.getAccounts([account]);
            const createdMs = accounts && accounts[0] ? new Date(accounts[0].created + "Z").getTime() : 0;

            let earliestTimeMs = timeConstraint ? Date.now() - timeConstraint : 0;
            if (createdMs > earliestTimeMs) earliestTimeMs = createdMs;

            // 1) Fetch the null-account history once. Each history item natively carries its
            //    block number and transaction id, so we skip SDS block estimation and
            //    per-block verification entirely — the same approach the leaderboard
            //    uses. This is much faster for long time ranges.
            loadingStatus.textContent = 'Fetching burn history...';
            loadingProgress.textContent = '';
            let lastMonthShown = null;
            const history = await api.getAccountHistory('null', timeConstraint, earliestTimeMs, (count, ts) => {
                if (!ts) {
                    // No timestamp yet (e.g. nothing scanned so far) — just show the count.
                    loadingProgress.textContent = `Scanned ${count.toLocaleString()} history ops`;
                    return;
                }
                // Redisplay only once per calendar month the scan frontier crosses.
                const monthKey = ts.slice(0, 7); // "YYYY-MM" from the raw timestamp
                if (monthKey !== lastMonthShown) {
                    lastMonthShown = monthKey;
                    loadingProgress.textContent = `Scanned ${count.toLocaleString()} history ops — back to ${formatGMT(ts)}`;
                }
            });

            // Track the searched account's own transfers (for the stats line) and every
            // burn in scope (for award derivation). The award *policy* — who earns a
            // card and who is downgraded — lives in the engine (card-resolver.js).
            const transfers = [];
            const allBurns = [];
            for (const item of history) {
                const op = item.op;
                if (op[0] !== 'transfer' || op[1].to !== 'null') continue;
                const from = op[1].from;
                const [valStr, asset] = op[1].amount.split(' ');
                const val = parseFloat(valStr);
                if (asset !== 'STEEM' && asset !== 'SBD') continue;

                allBurns.push({ account: from, block: item.block, asset, amount: val, trxId: item.trx_id });

                // Record the searched account's own burns for the stats line.
                if (from === account) {
                    transfers.push({
                        from,
                        to: op[1].to,
                        amount: val,
                        unit: asset,
                        memo: op[1].memo,
                        block: item.block,
                        trx_id: item.trx_id,
                        timestamp: item.timestamp
                    });
                }
            }
            const burnWinners = CardResolver.findBurnWinners(allBurns);

            // 3) Compute the account's totals. Award derivation (who earns a card and
            //    who is downgraded) happens per block below, via the engine's
            //    deriveBurnAwards() driven by config's award_mode.
            const totalSteem = transfers.reduce((s, t) => s + (t.unit === 'STEEM' ? t.amount : 0), 0);
            const totalSbd = transfers.reduce((s, t) => s + (t.unit === 'SBD' ? t.amount : 0), 0);
            const burnTransactionCount = transfers.length;

            // The account's own burns, grouped by block (one card per burn).
            const transfersByBlock = {};
            for (const t of transfers) {
                (transfersByBlock[t.block] = transfersByBlock[t.block] || []).push(t);
            }
            const awardBlocks = Object.keys(transfersByBlock).map(Number).sort((a, b) => b - a); // Newest first

            let processed = 0;
            loadingStatus.textContent = 'Resolving your burn cards...';
            loadingProgress.textContent = `Checked 0 of ${awardBlocks.length.toLocaleString()} burn blocks`;

            async function processBlock(blockNum) {
                const myBurns = transfersByBlock[blockNum] || [];
                const found = [];

                // The engine decides who earns a card and who is downgraded, per the
                // config's award_mode.
                const awards = CardResolver.deriveBurnAwards(
                    myBurns.map(t => ({ account: account, block: blockNum, asset: t.unit, amount: t.amount, trxId: t.trx_id })),
                    { mode: getAwardMode() },
                    burnWinners
                );

                // Fetch the block header once (authoritative timestamp) only when this
                // account earned a *full* card here; otherwise fall back to the
                // account-history timestamp (+3s correction below).
                let blockTimestamp = null;
                if (awards.some(a => a.isWin)) {
                    try {
                        const block = await api.getBlock(blockNum);
                        if (block && block.timestamp) blockTimestamp = block.timestamp;
                    } catch (e) {
                        // Fall through to the account-history timestamp (+3s correction).
                    }
                }

                // Fallback: history timestamps are consistently 3s behind block time.
                const fallbackTimestamp = (slotTs) =>
                    new Date(new Date(slotTs + 'Z').getTime() + 3000).toISOString().slice(0, 19);

                const tsByTrx = {};
                for (const t of myBurns) tsByTrx[t.trx_id] = t.timestamp;

                for (const a of awards) {
                    const resolved = await api.resolveCardForBlock(a.serial, a.trxId, { winningBurnAmount: a.amount, downgrade: a.downgrade });
                    found.push({
                        account: account,
                        status: resolved.status,
                        className: resolved.className,
                        rarity: resolved.rarity,
                        card: resolved.card,
                        generic_reason: resolved.generic_reason || null,
                        block: blockNum,
                        trx_id: a.trxId,
                        serial: a.serial,
                        won: a.isWin,
                        timestamp: blockTimestamp || fallbackTimestamp(tsByTrx[a.trxId])
                    });
                }

                return found;
            }

            // Update the progress counter as each block finishes processing.
            const tickingProcessBlock = async (blockNum) => {
                const result = await processBlock(blockNum);
                processed++;
                loadingProgress.textContent = `Checked ${processed.toLocaleString()} of ${awardBlocks.length.toLocaleString()} burn blocks`;
                return result;
            };

            const perBlockCards = await mapWithConcurrency(awardBlocks, BLOCK_CONCURRENCY, tickingProcessBlock);
            const wonCards = perBlockCards.flat();

            header.textContent = `Portfolio for @${account}`;
            const cardsCollected = wonCards.filter(m => m.status !== 'none').length;
            stats.innerHTML = `Burned: <strong>${totalSteem.toFixed(3)} STEEM</strong>, <strong>${totalSbd.toFixed(3)} SBD</strong> in <strong>${burnTransactionCount}</strong> transaction${burnTransactionCount === 1 ? '' : 's'} | Cards Collected: <strong>${cardsCollected}</strong>`;

            // Build summary breakout by species & rarity (includes placeholders & generic cards).
            // Generic cards are broken out by their individual slot rarity, so a
            // "Generic Bird" that won Common, Rare, and Mythic slots shows as 3 rows.
            const rarityRank = { Common: 0, Rare: 1, Epic: 2, Legendary: 3, Mythic: 4 };
            const summaryMap = new Map();
            for (const m of wonCards) {
                let label, cls, rarity, generation;
                if (m.status === 'none') {
                    // Placeholder — no card released yet for this class/rarity slot.
                    label = `${m.className} — placeholder`;
                    cls = m.className;
                    rarity = m.rarity;
                    generation = '';
                } else {
                    label = m.card.species;
                    cls = m.card.class;
                    rarity = m.status === 'generic' ? m.rarity : m.card.rarity;
                    generation = m.card.generation || '';
                }
                // Different generations of the same species are distinct cards.
                const key = `${cls}|${label}|${rarity}|${generation}`;
                if (!summaryMap.has(key)) {
                    summaryMap.set(key, { label, cls, rarity, generation, count: 0 });
                }
                summaryMap.get(key).count++;
            }
            const summaryRows = Array.from(summaryMap.values());

            // Sortable column configuration.
            const summaryColumns = [
                { key: 'label', label: 'Species', type: 'string' },
                { key: 'cls', label: 'Class', type: 'string' },
                { key: 'generation', label: 'Generation', type: 'string' },
                { key: 'rarity', label: 'Rarity', type: 'rarity' },
                { key: 'count', label: 'Count', type: 'number' }
            ];
            let summarySortKey = 'rarity';
            let summarySortDir = 'desc';

            const compareSummary = (a, b, key, dir) => {
                const col = summaryColumns.find(c => c.key === key);
                let val;
                if (col.type === 'rarity') {
                    val = (rarityRank[a[key]] ?? -1) - (rarityRank[b[key]] ?? -1);
                } else if (col.type === 'number') {
                    val = a[key] - b[key];
                } else {
                    val = String(a[key] ?? '').localeCompare(String(b[key] ?? ''));
                }
                return dir === 'asc' ? val : -val;
            };

            const renderSummary = () => {
                // Respect the generation filter (species/class/rarity stay grid-only).
                const visibleRows = state.generation ? summaryRows.filter(r => r.generation === state.generation) : summaryRows;
                const totalCards = visibleRows.reduce((sum, r) => sum + r.count, 0);
                const sorted = [...visibleRows].sort((a, b) => {
                    const v = compareSummary(a, b, summarySortKey, summarySortDir);
                    if (v !== 0) return v;
                    // Stable tie-break: rarity desc, then count desc.
                    return (rarityRank[b.rarity] ?? -1) - (rarityRank[a.rarity] ?? -1) || b.count - a.count;
                });
                const arrow = summarySortDir === 'asc' ? ' ▲' : ' ▼';
                summaryContainer.innerHTML = `
                <div style="overflow-x: auto;">
                    <table style="width: 100%; border-collapse: collapse; font-size: 0.9rem;">
                        <thead>
                            <tr style="text-align: left; border-bottom: 2px solid var(--text-secondary, #888);">
                                ${summaryColumns.map(col => `
                                    <th data-sort="${col.key}" style="padding: 0.5rem 0.75rem; cursor: pointer; user-select: none; ${col.key === 'count' ? 'text-align: right;' : ''}">
                                        ${col.label}${summarySortKey === col.key ? arrow : ''}
                                    </th>`).join('')}
                            </tr>
                        </thead>
                        <tbody>
                            ${sorted.map(r => `
                                <tr style="border-bottom: 1px solid var(--border-color, rgba(128,128,128,0.15));">
                                    <td style="padding: 0.5rem 0.75rem; font-weight: 600;">${r.label}</td>
                                    <td style="padding: 0.5rem 0.75rem;">${r.cls}</td>
                                    <td style="padding: 0.5rem 0.75rem;">${r.generation || ''}</td>
                                    <td style="padding: 0.5rem 0.75rem;">${r.rarity || ''}</td>
                                    <td style="padding: 0.5rem 0.75rem; text-align: right;">${r.count}</td>
                                </tr>`).join('')}
                            <tr style="border-top: 2px solid var(--text-secondary, #888); font-weight: 700;">
                                <td style="padding: 0.5rem 0.75rem;" colspan="4">Total</td>
                                <td style="padding: 0.5rem 0.75rem; text-align: right;">${totalCards}</td>
                            </tr>
                        </tbody>
                    </table>
                </div>`;
                summaryContainer.querySelectorAll('th[data-sort]').forEach(th => {
                    th.addEventListener('click', () => {
                        const key = th.dataset.sort;
                        if (summarySortKey === key) {
                            summarySortDir = summarySortDir === 'asc' ? 'desc' : 'asc';
                        } else {
                            summarySortKey = key;
                            summarySortDir = (key === 'rarity' || key === 'count') ? 'desc' : 'asc';
                        }
                        renderSummary();
                    });
                });
            };

// --- Grid view: toggle (all/unique), filters, and sort ---
            const classRank = {};
            api.classOrder.forEach((cls, i) => { classRank[cls] = i; });
            const rarityRankAll = { Generic: -1, Common: 0, Rare: 1, Epic: 2, Legendary: 3, Mythic: 4 };

            // Normalize each won card into a renderable item.
            const normalizeCard = (m) => {
                if (m.status === 'none') {
                    return { isPlaceholder: true, species: `${m.className} — placeholder`, cls: m.className, rarity: m.rarity || '', image_url: null, is_generic: false, generation: '', photo_credit: '', account: m.account, serial: m.serial, timestamp: m.timestamp, trx_id: m.trx_id, generic_reason: m.generic_reason || null, card_id: null };
                }
                const rarity = m.status === 'generic' ? (m.rarity || m.card.rarity) : m.card.rarity;
                return { isPlaceholder: false, species: m.card.species, cls: m.card.class, rarity, image_url: m.card.image_url, is_generic: m.card.is_generic, reproduction: m.card.reproduction, generation: m.card.generation, photo_credit: m.card.photo_credit, account: m.account, serial: m.serial, timestamp: m.timestamp, trx_id: m.trx_id, generic_reason: m.generic_reason || null, card_id: m.card.card_id };
            };
            const displayCards = wonCards.map(normalizeCard);

            // ---- Card claiming ----------------------------------------------------
            // Claim status is loaded in the BACKGROUND (see the non-blocking loader
            // near the end of this submit handler) so it never delays showing the
            // resolved cards. The grid renders first with every card unclaimed, then
            // badges flip to "Claimed" once the chain has been read off-chain.
            const claimedSerials = new Set();

            const searchFilters = document.getElementById('search-filters');
            const viewToggle = document.getElementById('view-toggle');
            const filterSpecies = document.getElementById('filter-species');
            const filterClass = document.getElementById('filter-class');
            const filterRarity = document.getElementById('filter-rarity');
            const filterGeneration = document.getElementById('filter-generation');
            const sortBy = document.getElementById('sort-by');
            const sortDirBtn = document.getElementById('sort-dir');
            const clearFiltersBtn = document.getElementById('clear-filters');
            const serialSortOption = document.getElementById('sort-option-serial');

            // Restore the active view from the DOM so a re-submit doesn't reset
            // the grid while the button still shows "Unique Cards" highlighted.
            const activeViewBtn = viewToggle.querySelector('.view-btn.active');
            const state = {
                view: activeViewBtn ? activeViewBtn.dataset.view : 'all',
                species: '', cls: '', rarity: '', generation: '',
                sortKey: 'serial', sortDir: 'desc'
            };

            // Serial sort is available in both the all-cards and unique views, so
            // there is no special-casing to apply when restoring the active view.

            // Populate filter dropdowns from the cards actually present.
            // When rankMap is provided (e.g. { Common:0, Rare:1, … }), options sort
            // by that rank instead of alphabetically.
            const fillSelect = (select, values, rankMap) => {
                const allLabel = select.getAttribute('data-all-label') || 'All';
                select.innerHTML = `<option value="">${allLabel}</option>`;
                const sorter = rankMap
                    ? (a, b) => (rankMap[a] ?? 999) - (rankMap[b] ?? 999) || String(a).localeCompare(String(b))
                    : (a, b) => String(a).localeCompare(String(b));
                [...new Set(values)].sort(sorter).forEach(v => {
                    const o = document.createElement('option');
                    o.value = v; o.textContent = v; select.appendChild(o);
                });
            };
            fillSelect(filterSpecies, displayCards.map(c => c.species));
            fillSelect(filterClass, displayCards.map(c => c.cls));
            fillSelect(filterRarity, displayCards.map(c => c.rarity), rarityRankAll);
            fillSelect(filterGeneration, displayCards.map(c => c.generation).filter(Boolean));

            const getFilteredCards = () => displayCards.filter(c =>
                (!state.species || c.species === state.species) &&
                (!state.cls || c.cls === state.cls) &&
                (!state.rarity || c.rarity === state.rarity) &&
                (!state.generation || c.generation === state.generation));

            // Parse a card's serial ("BLOCK.SUFFIX") into sortable numeric parts.
            const serialParts = (serial) => {
                const s = String(serial ?? '');
                const dot = s.indexOf('.');
                const block = dot >= 0 ? parseInt(s.slice(0, dot), 10) : parseInt(s, 10);
                const suffix = dot >= 0 ? parseInt(s.slice(dot + 1), 10) : 0;
                return { block: isNaN(block) ? 0 : block, suffix: isNaN(suffix) ? 0 : suffix };
            };

            // Compare two cards by the current sort key. Used for both the all-cards
            // view and (via item attributes) the unique view. Count is a group-level
            // value, so it is handled separately in renderGrid.
            const compareItems = (a, b) => {
                let val;
                if (state.sortKey === 'serial') {
                    const pa = serialParts(a.serial);
                    const pb = serialParts(b.serial);
                    val = (pa.block - pb.block) || (pa.suffix - pb.suffix);
                } else if (state.sortKey === 'rarity') {
                    val = (rarityRankAll[a.rarity] ?? -1) - (rarityRankAll[b.rarity] ?? -1);
                } else if (state.sortKey === 'class') {
                    val = (classRank[a.cls] ?? 999) - (classRank[b.cls] ?? 999) || String(a.cls).localeCompare(String(b.cls));
                } else {
                    val = String(a.species ?? '').localeCompare(String(b.species ?? ''));
                }
                return val;
            };
            const sortCards = (arr) => [...arr].sort((a, b) => {
                const val = compareItems(a, b);
                return state.sortDir === 'asc' ? val : -val;
            });
const verifyBadge = (c) => `<span class="verify-badge" title="Hash: ${c.trx_id}">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>
                        Verified
                    </span>`;

            // Per-card "Download PNG" button (added by card-export.js). Safely
            // no-ops if the export engine failed to load for any reason.
            const dlButton = (c) => (typeof CardExport !== 'undefined' && CardExport.downloadButton)
                ? CardExport.downloadButton(c, { kind: 'earned' })
                : '';

            // ---- Claim helpers ----------------------------------------------------
            // Serials in `serials` that are not yet claimed on-chain.
            const unclaimed = (serials) => serials.filter(s => !claimedSerials.has(String(s)));

            // HTML for the claim control shown on a rendered card (or '' for
            // placeholders, which have no released card to register).
            const claimButtonHtml = (c, serials) => {
                if (c.isPlaceholder || c.card_id == null) return '';
                const pending = unclaimed(serials);
                if (pending.length === 0) {
                    return '<span class="claimed-badge card-export-ctl" title="Claimed on-chain">✓ Claimed</span>';
                }
                const label = pending.length === 1 ? 'Claim' : `Claim ×${pending.length}`;
                return `<button type="button" class="claim-btn card-export-ctl" data-claim title="Claim to @${c.account} via Steem Keychain">${label}</button>`;
            };

            // Claim a list of serials (all sharing `cardId`), chaining each new claim
            // to the previous one's block + transaction index. After each broadcast we
            // re-read the account's newest claim to learn the block/tx location, since
            // Keychain only reports the tx id. Returns the number of serials claimed.
            const claimSerials = async (cardId, serials) => {
                const pending = serials.filter(s => !claimedSerials.has(String(s)));
                if (pending.length === 0) return 0;

                if (!(await detectSteemKeychain())) {
                    throw new Error(KEYCHAIN_MISSING_MSG);
                }

                let prev = null;
                try {
                    const head = await api.getLatestClaimHead(account);
                    if (head) prev = { block_number: head.block_number, tx_index: head.tx_index };
                } catch (e) {
                    throw new Error('Could not read your claim history: ' + ((e && e.message) || e));
                }

                let claimed = 0;
                for (const serial of pending) {
                    // Refuse to broadcast a claim for a serial this account didn't
                    // actually earn (owner-only enforcement at write time). Fail
                    // closed: if ownership can't be verified, we don't claim.
                    let owner;
                    try {
                        owner = await api.isClaimOwner(account, serial);
                    } catch (e) {
                        throw new Error(`Could not verify ownership of serial ${serial}: ${(e && e.message) || e}`);
                    }
                    if (!owner) {
                        throw new Error(`Refusing to claim serial ${serial} — @${account} is not its derived owner.`);
                    }

                    const res = await api.broadcastClaim(account, { card_id: cardId, serial: String(serial), prev }, 'keychain');
                    // Wait for inclusion so the next link points at the real block/tx.
                    const node = await api.waitForClaim(account, res && res.tx_id);
                    if (node) prev = { block_number: node.block_number, tx_index: node.tx_index };
                    claimedSerials.add(String(serial));
                    claimed++;
                }
                return claimed;
            };


            const renderCardEl = (c, count, serials) => {
                const cardEl = document.createElement('div');
                cardEl.className = 'tribute-card';
                cardEl.setAttribute('data-rarity', c.rarity || '');
                if (typeof CardExport !== 'undefined' && CardExport.earnedFilename) {
                    cardEl.setAttribute('data-export-filename', CardExport.earnedFilename(c));
                }
                const showCount = count > 1;
                const serialSpan = showCount
                    ? `<span style="font-size:0.75rem;">Serials: ${serials.join(', ')}</span>`
                    : `<span style="font-size:0.75rem;">Serial: <strong style="color:var(--text-primary);">${c.serial}</strong></span>`;
                const timeSpan = `<span style="font-size:0.75rem;">${formatGMT(c.timestamp)}</span>`;
                const countSpan = showCount ? `<span style="font-size:0.75rem;">Quantity: <strong style="color:var(--text-primary);">${count}</strong></span>` : '';
                const sexLabel = cardSexLabel(c, serials, getSexLabels());
                const sexSpan = sexLabel ? `<span style="font-size:0.75rem; font-weight:600;">${sexLabel}</span>` : '';
                if (c.isPlaceholder) {
                    cardEl.innerHTML = `
                            <div class="card-image-container pending-card-image">
                                <span class="pending-icon">✦</span>
                            </div>
                            <div class="card-content">
                                <div class="card-class">${c.cls} • ${c.rarity || ''} • Awaiting Release</div>
                                <h3 class="card-species pending-card-species">Card Not Released Yet</h3>
                                <p class="card-attribution">Winner: @${c.account}</p>
                                <div class="card-meta">
                                    ${countSpan}
                                    ${showCount ? '' : serialSpan}
                                    ${showCount ? '' : timeSpan}
                                    ${verifyBadge(c)}
                                </div>
                            </div>`;
                } else {
                    cardEl.innerHTML = `
                            ${cardImageTag(c, { badge: showCount ? `<span class="card-count-badge">×${count}</span>` : '' })}
                            <div class="card-content">
                                <div class="card-class">${c.cls} • ${c.rarity}</div>
                                <h3 class="card-species">${c.species}</h3>
                                ${c.is_generic ? `<p style="color: var(--text-secondary); font-size: 0.8rem; font-style: italic; margin-top: 0.25rem;">${c.generic_reason === 'below_minimum' ? 'The burn was below the minimum required for any species card this block, so no species card was issued.' : 'A specific species will be released in the future.'}</p>` : ''}
                                <p class="card-attribution" title="${beneficiaryTip(api, c.rarity)}">Winner: @${c.account} • Generation: ${c.generation} • Photo by ${c.photo_credit}</p>
                                <div class="card-meta">
                                    ${countSpan}
                                    ${sexSpan}
                                    ${showCount ? '' : serialSpan}
                                    ${showCount ? '' : timeSpan}
                                    ${verifyBadge(c)}
                                    ${dlButton(c)}
                                    ${claimButtonHtml(c, serials)}
                                </div>
                            </div>`;
                }

                // Wire this card's claim button (placeholders have none).
                const claimBtn = cardEl.querySelector('.claim-btn');
                if (claimBtn) {
                    claimBtn.addEventListener('click', async () => {
                        if (claimBtn.disabled) return;
                        claimBtn.disabled = true;
                        try {
                            await claimSerials(c.card_id, serials);
                            renderGrid(); // refresh badges/buttons across the grid
                        } catch (err) {
                            console.error(err);
                            if (typeof alert === 'function') alert('Claim failed: ' + ((err && err.message) || err));
                            claimBtn.disabled = false;
                        }
                    });
                }
                return cardEl;
            };

            const renderGrid = () => {
                const filtered = getFilteredCards();
                grid.innerHTML = '';
                if (filtered.length === 0) {
                    grid.innerHTML = '<p class="status-message" style="grid-column: 1/-1;">No cards match the current filters.</p>';
                    return;
                }
                if (state.view === 'unique') {
                    // Collapse duplicate (class, species, rarity) into one card with a count.
                    const groups = new Map();
                    for (const c of filtered) {
                        // Different generations of the same species are distinct cards.
                        const key = `${c.cls}|${c.species}|${c.rarity}|${c.generation}`;
                        if (!groups.has(key)) groups.set(key, { item: c, serials: [] });
                        groups.get(key).serials.push(c.serial);
                    }
                    const groupList = Array.from(groups.values());
                    if (state.sortKey === 'count') {
                        // Sort by the number of copies (count) of each unique card.
                        const dir = state.sortDir === 'asc' ? 1 : -1;
                        groupList.sort((a, b) => dir * (a.serials.length - b.serials.length));
                    } else if (state.sortKey === 'serial') {
                        // Sort unique cards by their earliest serial (lowest block.suffix).
                        const dir = state.sortDir === 'asc' ? 1 : -1;
                        groupList.forEach(g => {
                            let best = null;
                            for (const s of g.serials) {
                                const p = serialParts(s);
                                if (!best || p.block < best.block || (p.block === best.block && p.suffix < best.suffix)) best = p;
                            }
                            g._serial = best || { block: 0, suffix: 0 };
                        });
                        groupList.sort((a, b) => dir * ((a._serial.block - b._serial.block) || (a._serial.suffix - b._serial.suffix)));
                    } else {
                        groupList.sort((a, b) => {
                            const val = compareItems(a.item, b.item);
                            return state.sortDir === 'asc' ? val : -val;
                        });
                    }
                    groupList.forEach(g => grid.appendChild(renderCardEl(g.item, g.serials.length, g.serials)));
                } else {
                    // All cards, each with its own serial number (newest first).
                    sortCards(filtered).forEach(c => grid.appendChild(renderCardEl(c, 1, [c.serial])));
                }
                // Start lazy-loading the freshly rendered cards: visible ones
                // load right away, off-screen ones load as they're scrolled to.
                if (window.__cardImgInit) window.__cardImgInit(grid);
                if (downloadAllBtn) {
                    const count = grid.querySelectorAll('.tribute-card').length;
                    downloadAllBtn.textContent = (state.view === 'unique' ? 'Download unique' : 'Download all') + ' (' + count + ')';
                }
            };

            viewToggle.addEventListener('click', (e) => {
                const btn = e.target.closest('button[data-view]');
                if (!btn) return;
                state.view = btn.dataset.view;
                viewToggle.querySelectorAll('.view-btn').forEach(b => b.classList.toggle('active', b === btn));

                // Serial sort works in both views now; keep the serial option visible.
                serialSortOption.hidden = false;
                renderGrid();
            });
            filterSpecies.addEventListener('change', () => { state.species = filterSpecies.value; renderGrid(); });
            filterClass.addEventListener('change', () => { state.cls = filterClass.value; renderGrid(); });
            filterRarity.addEventListener('change', () => { state.rarity = filterRarity.value; renderGrid(); });
            filterGeneration.addEventListener('change', () => { state.generation = filterGeneration.value; renderGrid(); renderSummary(); });
            sortBy.addEventListener('change', () => { state.sortKey = sortBy.value; renderGrid(); });
            sortDirBtn.addEventListener('click', () => {
                state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
                sortDirBtn.innerHTML = state.sortDir === 'asc' ? 'Sort ▲' : 'Sort ▼';
                renderGrid();
            });
            clearFiltersBtn.addEventListener('click', () => {
                state.species = '';
                state.cls = '';
                state.rarity = '';
                state.generation = '';
                filterSpecies.value = '';
                filterClass.value = '';
                filterRarity.value = '';
                filterGeneration.value = '';
                renderGrid();
            });

            // "Claim All" — claim every unclaimed non-placeholder card in this search.
            const claimAllBtn = document.getElementById('claim-all');
            if (claimAllBtn) {
                claimAllBtn.addEventListener('click', async () => {
                    const pendingCards = displayCards.filter(c => !c.isPlaceholder && c.card_id != null && unclaimed([c.serial]).length > 0);
                    const pendingCount = pendingCards.reduce((n, c) => n + unclaimed([c.serial]).length, 0);
                    if (pendingCount === 0) {
                        if (typeof alert === 'function') alert('No unclaimed cards to claim.');
                        return;
                    }
                    if (!(await detectSteemKeychain())) {
                        if (typeof alert === 'function') alert(KEYCHAIN_MISSING_MSG);
                        return;
                    }
                    if (typeof confirm === 'function' && !confirm(`Claim ${pendingCount} card(s) to @${account}? This broadcasts one transaction per card via Steem Keychain.`)) {
                        return;
                    }

                    const label = claimAllBtn.textContent;
                    claimAllBtn.disabled = true;
                    let done = 0;
                    try {
                        for (const c of pendingCards) {
                            done += await claimSerials(c.card_id, [c.serial]);
                            claimAllBtn.textContent = `Claimed ${done}/${pendingCount}...`;
                        }
                        if (typeof alert === 'function') alert(`Claimed ${done} card(s).`);
                    } catch (err) {
                        console.error(err);
                        if (typeof alert === 'function') alert('Claim All failed: ' + ((err && err.message) || err));
                    } finally {
                        claimAllBtn.disabled = false;
                        claimAllBtn.textContent = label;
                        renderGrid();
                    }
                });
            }
            renderSummary();

            if (wonCards.length === 0) {
                summaryContainer.innerHTML = '';
                grid.innerHTML = '<p class="status-message" style="grid-column: 1/-1;">No cards found for this account in the selected timeframe.</p>';
            } else {
                viewToggle.style.display = 'flex';
                searchFilters.style.display = 'flex';
                renderGrid();
            }

            // Load claim status in the background so the resolved-card grid never
            // waits on account-history scanning. When it finishes, mark each claimed
            // serial and re-render the badges (guarded against stale searches).
            (async () => {
                try {
                    const chain = await api.getClaimChain(account);
                    if (lastAccount !== account) return; // a newer search superseded this one
                    for (const node of chain) {
                        if (node && node.serial != null) claimedSerials.add(String(node.serial));
                    }
                    renderGrid();
                } catch (e) {
                    console.warn('Could not load claim history for @' + account, e);
                }
            })();

            loading.style.display = 'none';
            content.style.display = 'block';
            if (window.__cardImgInit) window.__cardImgInit();

        } catch (error) {
            console.error(error);
            // Show the failure without wiping the loader markup, so a retry can
            // reset cleanly and show progress again (references stay valid).
            loadingSpinner.style.display = 'none';
            loadingStatus.style.display = 'none';
            loadingProgress.style.display = 'none';
            loadingError.style.display = 'block';
            loadingError.textContent = `Error searching account: ${error.message}`;
        }
    });
});
