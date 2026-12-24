// Number of concurrent block-verification requests. Kept modest so we parallelize
// without overloading the Steem API node.
const BLOCK_CONCURRENCY = 4;

// Cap on individual-card rendering: an all-accounts / all-time search can resolve
// tens of thousands of burns, and building a DOM node (plus image) per individual
// card freezes the page. Beyond this threshold the grid falls back to the collapsed
// "Unique Cards" view only.
const MAX_INDIVIDUAL_CARDS = 5000;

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

// Group resolved card mints into summary rows keyed by class + species + rarity +
// generation. Includes placeholders ('none') and generic cards (broken out by
// their individual slot rarity). Shared by the per-account and all-accounts
// summaries so both produce an identical table.
function buildSummaryRows(mints) {
    const map = new Map();
    for (const m of mints) {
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
        if (!map.has(key)) {
            map.set(key, { label, cls, rarity, generation, count: 0 });
        }
        map.get(key).count++;
    }
    return Array.from(map.values());
}

// Sortable summary-table configuration + rarity ordering (shared by the
// per-account and all-accounts summaries so both render an identical table).
const SUMMARY_COLUMNS = [
    { key: 'label', label: 'Species', type: 'string' },
    { key: 'cls', label: 'Class', type: 'string' },
    { key: 'generation', label: 'Generation', type: 'string' },
    { key: 'rarity', label: 'Rarity', type: 'rarity' },
    { key: 'count', label: 'Count', type: 'number' }
];
const SUMMARY_RARITY_RANK = { Common: 0, Rare: 1, Epic: 2, Legendary: 3, Mythic: 4 };

// Render the summary table into `container`, with click-to-sort headers. `rows`
// are { label, cls, generation, rarity, count } rows from buildSummaryRows().
function renderSummaryTable(container, rows) {
    let sortKey = 'rarity';
    let sortDir = 'desc';

    const compare = (a, b) => {
        const col = SUMMARY_COLUMNS.find(c => c.key === sortKey);
        let val;
        if (col.type === 'rarity') {
            val = (SUMMARY_RARITY_RANK[a[sortKey]] ?? -1) - (SUMMARY_RARITY_RANK[b[sortKey]] ?? -1);
        } else if (col.type === 'number') {
            val = a[sortKey] - b[sortKey];
        } else {
            val = String(a[sortKey] ?? '').localeCompare(String(b[sortKey] ?? ''));
        }
        return sortDir === 'asc' ? val : -val;
    };

    const draw = () => {
        const list = rows || [];
        const totalCards = list.reduce((sum, r) => sum + r.count, 0);
        const sorted = [...list].sort((a, b) => {
            const v = compare(a, b);
            if (v !== 0) return v;
            return (SUMMARY_RARITY_RANK[b.rarity] ?? -1) - (SUMMARY_RARITY_RANK[a.rarity] ?? -1) || b.count - a.count;
        });
        const arrow = sortDir === 'asc' ? ' ▲' : ' ▼';
        container.innerHTML = `
                <div style="overflow-x: auto;">
                    <table style="width: 100%; border-collapse: collapse; font-size: 0.9rem;">
                        <thead>
                            <tr style="text-align: left; border-bottom: 2px solid var(--text-secondary, #888);">
                                ${SUMMARY_COLUMNS.map(col => `
                                    <th data-sort="${col.key}" style="padding: 0.5rem 0.75rem; cursor: pointer; user-select: none; ${col.key === 'count' ? 'text-align: right;' : ''}">
                                        ${col.label}${sortKey === col.key ? arrow : ''}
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
        container.querySelectorAll('th[data-sort]').forEach(th => {
            th.addEventListener('click', () => {
                const key = th.dataset.sort;
                if (sortKey === key) {
                    sortDir = sortDir === 'asc' ? 'desc' : 'asc';
                } else {
                    sortKey = key;
                    sortDir = (key === 'rarity' || key === 'count') ? 'desc' : 'asc';
                }
                draw();
            });
        });
    };
    draw();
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
    const summaryLabel = document.getElementById('portfolio-summary-label');
    const summaryMeta = document.getElementById('portfolio-summary-meta');
    const scopeAllAccounts = document.getElementById('scope-all-accounts');
    const viewLimitNote = document.getElementById('view-limit-note');

    // Single "All accounts" toggle: when on, the username is optional and the page
    // shows the site-wide summary. The field stays visible so a name can still be
    // entered for a later this-account search.
    const applyScopeUI = () => {
        if (accountInput) accountInput.required = !(scopeAllAccounts && scopeAllAccounts.checked);
    };
    if (scopeAllAccounts) scopeAllAccounts.addEventListener('change', applyScopeUI);
    applyScopeUI();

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

    // Surface Steem RPC retry state in the loader so a busy/slow node doesn't
    // look like a frozen page (callSteem retries transient errors with backoff).
    api.onRetry = (info) => {
        if (!info || !loadingProgress) return;
        if (info.phase === 'retrying') {
            const why = info.reason === 'busy' ? 'Steem node busy'
                      : info.reason === 'timeout' ? 'Steem node not responding'
                      : 'Steem node error';
            loadingProgress.textContent = `${why} — retrying (attempt ${info.retry}/${info.retries})…`;
        } else if (info.phase === 'recovered') {
            loadingProgress.textContent = 'Steem node recovered — continuing…';
        } else if (info.phase === 'failed') {
            loadingProgress.textContent = 'Steem node unavailable.';
        }
    };

    renderDifficultyDashboard();

    searchForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        
        const rawAccount = accountInput.value.trim().toLowerCase();
        const timeConstraint = parseInt(timeFilter.value, 10);
        const allAccounts = !!(scopeAllAccounts && scopeAllAccounts.checked);
        const account = allAccounts ? null : rawAccount;

        // "All accounts" needs no username; single-account search requires one.
        if (!allAccounts && !rawAccount) return;
        lastAccount = allAccounts ? 'all-accounts' : rawAccount;
        
        loading.style.display = 'flex';
        content.style.display = 'none';
        grid.style.display = '';
        grid.innerHTML = '';
        header.style.display = '';
        stats.style.display = '';

        // Reset the loader out of any previous error/run so a retry shows
        // fresh progress instead of instantly re-displaying the old failure.
        loadingError.style.display = 'none';
        loadingSpinner.style.display = '';
        loadingStatus.style.display = '';
        loadingProgress.style.display = '';
        loadingStatus.textContent = 'Scanning blockchain for collected cards...';
        loadingProgress.textContent = '';

        try {
            if (api.cardsConfig.length === 0) {
                await api.loadConfig();
            }

            // Single-account mode caps the scan at the account's creation time;
            // "all accounts" scans the full selected timeframe.
            let earliestTimeMs = timeConstraint ? Date.now() - timeConstraint : 0;
            if (!allAccounts) {
                const accounts = await api.getAccounts([account]);
                const createdMs = accounts && accounts[0] ? new Date(accounts[0].created + "Z").getTime() : 0;
                if (createdMs > earliestTimeMs) earliestTimeMs = createdMs;
            }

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

            // Track three burn sets (built in two passes so gift recipients can be
            // existence-checked with one batched get_accounts call):
            //   ownBurns  - the searched account's own burns (drives the stats line)
            //   transfers - the burns to resolve into this view's cards: in single-account
            //               mode, every burn whose minted card is owned by the account, so
            //               outbound gifts drop out and inbound gifts (anyone -> ac @account)
            //               are included; in all-accounts mode, every burn in scope
            //   allBurns  - every burn in scope (for global winner derivation)
            // The mint owner comes from Ownership.resolveMintOwnerAt (gift + existence + window).
            const rawBurns = [];
            const allBurns = [];
            const giftRecipients = new Set();
            for (const item of history) {
                const op = item.op;
                if (op[0] !== 'transfer' || op[1].to !== 'null') continue;
                const from = op[1].from;
                const [valStr, asset] = op[1].amount.split(' ');
                const val = parseFloat(valStr);
                if (asset !== 'STEEM' && asset !== 'SBD') continue;

                allBurns.push({ account: from, block: item.block, asset, amount: val, trxId: item.trx_id, trxInBlock: item.trx_in_block });
                rawBurns.push({
                    from,
                    to: op[1].to,
                    amount: val,
                    unit: asset,
                    memo: op[1].memo,
                    block: item.block,
                    trx_id: item.trx_id,
                    trx_in_block: item.trx_in_block,
                    timestamp: item.timestamp
                });
                if (typeof Ownership !== 'undefined' && Ownership.parseMemoIntent) {
                    const intent = Ownership.parseMemoIntent(op[1].memo);
                    if (intent && intent.type === 'gift') giftRecipients.add(intent.account);
                }
            }

            // Block-anchored existence check for gift recipients (one batched call; none for
            // ordinary traffic). A gift to an account that did not exist at the burn block
            // falls back to the burner.
            const recipientCreated = {};
            if (giftRecipients.size && typeof api.getAccounts === 'function') {
                try {
                    const accts = await api.getAccounts([...giftRecipients]);
                    for (const a of (accts || [])) if (a && a.name) recipientCreated[a.name] = a.created;
                } catch (e) { /* on failure treat recipients as non-existent */ }
            }

            const transfers = [];
            const ownBurns = [];
            for (const b of rawBurns) {
                const owner = (typeof Ownership !== 'undefined' && Ownership.resolveMintOwnerAt)
                    ? Ownership.resolveMintOwnerAt(b.from, b.memo, b.block, api.rawConfig, b.timestamp, recipientCreated)
                    : b.from;
                if (allAccounts || b.from === account) ownBurns.push(b);
                if (allAccounts || owner === account) transfers.push(b);
            }
            const burnWinners = CardResolver.findBurnWinners(allBurns);

            // 3) Compute the account's totals. Award derivation (who receives a card and
            //    who is downgraded) happens per block below, via the engine's
            //    deriveBurnAwards() driven by config's award_mode.
            const totalSteem = ownBurns.reduce((s, t) => s + (t.unit === 'STEEM' ? t.amount : 0), 0);
            const totalSbd = ownBurns.reduce((s, t) => s + (t.unit === 'SBD' ? t.amount : 0), 0);
            const burnTransactionCount = ownBurns.length;

            // The account's own burns, grouped by block (one card per burn).
            const transfersByBlock = {};
            for (const t of transfers) {
                (transfersByBlock[t.block] = transfersByBlock[t.block] || []).push(t);
            }
            const awardBlocks = Object.keys(transfersByBlock).map(Number).sort((a, b) => b - a); // Newest first

            let processed = 0;
            loadingStatus.textContent = allAccounts ? 'Resolving burn cards...' : 'Resolving your burn cards...';
            loadingProgress.textContent = `Checked 0 of ${awardBlocks.length.toLocaleString()} burn blocks`;

            async function processBlock(blockNum) {
                const myBurns = transfersByBlock[blockNum] || [];
                const found = [];

                // The engine decides who receives a card and who is downgraded, per the
                // config's award_mode.
                const awards = CardResolver.deriveBurnAwards(
                    myBurns.map(t => ({
                        account: (typeof Ownership !== 'undefined' && Ownership.resolveMintOwner)
                            ? Ownership.resolveMintOwner(t.from, t.memo, blockNum, api.rawConfig)
                            : t.from,
                        block: blockNum, asset: t.unit, amount: t.amount, trxId: t.trx_id, trxInBlock: t.trx_in_block
                    })),
                    { mode: getAwardMode() },
                    burnWinners
                );

                // Fetch the block header once (authoritative timestamp) only when this
                // account receives a *full* card here; otherwise fall back to the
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
                        account: a.account,
                        status: resolved.status,
                        className: resolved.className,
                        rarity: resolved.rarity,
                        card: resolved.card,
                        generic_reason: resolved.generic_reason || null,
                        block: blockNum,
                        trx_id: a.trxId,
                        serial: a.displaySerial,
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

            header.textContent = allAccounts ? 'Collected Cards — All Accounts' : `Portfolio for @${account}`;
            const cardsCollected = wonCards.filter(m => m.status !== 'none').length;
            stats.innerHTML = `Burned${allAccounts ? ' (all accounts)' : ''}: <strong>${totalSteem.toFixed(3)} STEEM</strong>, <strong>${totalSbd.toFixed(3)} SBD</strong> in <strong>${burnTransactionCount}</strong> transaction${burnTransactionCount === 1 ? '' : 's'} | Cards Collected: <strong>${cardsCollected}</strong>`;

            // Build the account summary (identical table renderer shared with the
            // all-accounts view). The generation filter is applied at render time.
            const accountSummaryRows = buildSummaryRows(wonCards);
            const renderAccountSummary = () => {
                const rows = state.generation
                    ? accountSummaryRows.filter(r => r.generation === state.generation)
                    : accountSummaryRows;
                renderSummaryTable(summaryContainer, rows);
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
            // Number of individual cards the "All Cards" view would render. Above the
            // cap, force the collapsed "Unique Cards" view to keep the page responsive.
            const totalCardCount = displayCards.length;
            const forceUnique = totalCardCount > MAX_INDIVIDUAL_CARDS;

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
                view: forceUnique ? 'unique' : (activeViewBtn ? activeViewBtn.dataset.view : 'all'),
                species: '', cls: '', rarity: '', generation: '',
                sortKey: 'serial', sortDir: 'desc'
            };

            // Over the individual-card cap: hide the All Cards button, activate the
            // Unique Cards view, and explain why individual cards aren't shown.
            if (forceUnique) {
                const allViewBtn = viewToggle.querySelector('.view-btn[data-view="all"]');
                if (allViewBtn) { allViewBtn.disabled = true; allViewBtn.style.display = 'none'; }
                viewToggle.querySelectorAll('.view-btn').forEach(b => b.classList.toggle('active', b.dataset.view === 'unique'));
                if (viewLimitNote) {
                    viewLimitNote.style.display = '';
                    viewLimitNote.textContent = `${totalCardCount.toLocaleString()} cards collected — individual cards are hidden to keep the page responsive; showing Unique Cards only.`;
                }
            }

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

            // Parse a card's serial ("BLOCK.SUFFIX[.TXN]") into sortable numeric parts.
            const serialParts = (serial) => {
                const parts = String(serial ?? '').split('.');
                const block = parseInt(parts[0], 10);
                const suffix = parseInt(parts[1], 10);
                const txn = parseInt(parts[2], 10);
                return {
                    block: isNaN(block) ? 0 : block,
                    suffix: isNaN(suffix) ? 0 : suffix,
                    txn: isNaN(txn) ? 0 : txn
                };
            };

            // Compare two cards by the current sort key. Used for both the all-cards
            // view and (via item attributes) the unique view. Count is a group-level
            // value, so it is handled separately in renderGrid.
            const compareItems = (a, b) => {
                let val;
                if (state.sortKey === 'serial') {
                    const pa = serialParts(a.serial);
                    const pb = serialParts(b.serial);
                    val = (pa.block - pb.block) || (pa.suffix - pb.suffix) || (pa.txn - pb.txn);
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
                ? CardExport.downloadButton(c, { kind: 'collected' })
                : '';


            const renderCardEl = (c, count, serials) => {
                const cardEl = document.createElement('div');
                cardEl.className = 'tribute-card';
                cardEl.setAttribute('data-rarity', c.rarity || '');
                if (typeof CardExport !== 'undefined' && CardExport.collectedFilename) {
                    cardEl.setAttribute('data-export-filename', CardExport.collectedFilename(c));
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
                            <div class="card-header">
                                <h3 class="card-species pending-card-species">Card Not Released Yet</h3>
                                <div class="card-class">${c.cls}</div>
                                ${c.rarity ? `<div class="card-rarity">${c.rarity}</div>` : ''}
                            </div>
                            <div class="card-image-container pending-card-image">
                                <span class="pending-icon">✦</span>
                            </div>
                            <div class="card-content">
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
                            <div class="card-header">
                                ${c.card_id != null ? `<div class="card-number">Card #${c.card_id}</div>` : ''}
                                <h3 class="card-species">${c.species}</h3>
                                <div class="card-class">${c.cls}</div>
                                <div class="card-rarity">${c.rarity}</div>
                            </div>
                            ${cardImageTag(c, { badge: showCount ? `<span class="card-count-badge">×${count}</span>` : '' })}
                            <div class="card-content">
                                ${c.is_generic ? `<p style="color: var(--text-secondary); font-size: 0.8rem; font-style: italic; margin-top: 0.25rem;">${c.generic_reason === 'below_minimum' ? 'The burn was below the minimum required for any species card this block, so no species card was issued.' : 'A specific species will be released in the future.'}</p>` : ''}
                                <p class="card-attribution" title="${beneficiaryTip(api, c.rarity)}">Winner: @${c.account} • Generation: ${c.generation} • Photo by ${c.photo_credit}</p>
                                <div class="card-meta">
                                    ${countSpan}
                                    ${sexSpan}
                                    ${showCount ? '' : serialSpan}
                                    ${showCount ? '' : timeSpan}
                                    ${verifyBadge(c)}
                                    ${dlButton(c)}
                                </div>
                            </div>`;
                }
                return cardEl;
            };

            const renderGrid = () => {
                if (forceUnique) state.view = 'unique';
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
                                if (!best || p.block < best.block
                                    || (p.block === best.block && p.suffix < best.suffix)
                                    || (p.block === best.block && p.suffix === best.suffix && p.txn < best.txn)) best = p;
                            }
                            g._serial = best || { block: 0, suffix: 0, txn: 0 };
                        });
                        groupList.sort((a, b) => dir * ((a._serial.block - b._serial.block) || (a._serial.suffix - b._serial.suffix) || (a._serial.txn - b._serial.txn)));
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
                if (forceUnique && btn.dataset.view === 'all') return;
                state.view = btn.dataset.view;
                viewToggle.querySelectorAll('.view-btn').forEach(b => b.classList.toggle('active', b === btn));

                // Serial sort works in both views now; keep the serial option visible.
                serialSortOption.hidden = false;
                renderGrid();
            });
            filterSpecies.addEventListener('change', () => { state.species = filterSpecies.value; renderGrid(); });
            filterClass.addEventListener('change', () => { state.cls = filterClass.value; renderGrid(); });
            filterRarity.addEventListener('change', () => { state.rarity = filterRarity.value; renderGrid(); });
            filterGeneration.addEventListener('change', () => { state.generation = filterGeneration.value; renderGrid(); renderAccountSummary(); });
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
            const uniqueAccounts = new Set(wonCards.map(m => m.account)).size;
            if (summaryLabel) summaryLabel.textContent = allAccounts ? 'Collected Cards Summary — All Accounts' : 'Collected Cards Summary';
            if (summaryMeta) {
                if (allAccounts) {
                    summaryMeta.style.display = '';
                    summaryMeta.textContent = `${uniqueAccounts.toLocaleString()} unique account${uniqueAccounts === 1 ? '' : 's'} collected cards in this timeframe`;
                } else {
                    summaryMeta.style.display = 'none';
                    summaryMeta.textContent = '';
                }
            }

            if (wonCards.length === 0) {
                summaryContainer.innerHTML = '';
                grid.innerHTML = `<p class="status-message" style="grid-column: 1/-1;">No cards found ${allAccounts ? 'in the selected timeframe' : 'for this account in the selected timeframe'}.</p>`;
                viewToggle.style.display = 'none';
                searchFilters.style.display = 'none';
                if (downloadAllBtn) downloadAllBtn.textContent = 'Download all';
            } else {
                viewToggle.style.display = 'flex';
                searchFilters.style.display = 'flex';
                renderGrid();
                renderAccountSummary();
            }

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
            loadingError.textContent = `Error searching ${allAccounts ? 'all accounts' : 'account'}: ${error.message}`;
        }
    });
});
