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

// Per-card "Download PNG" button (added by card-export.js). Safely no-ops if the
// export engine failed to load for any reason.
function dlButton(u, account) {
    if (typeof CardExport === 'undefined' || !CardExport.downloadButton) return '';
    return CardExport.downloadButton(u.card, {
        kind: 'collected',
        account: account,
        serial: u.serials && u.serials[0],
        cls: u.card.class
    });
}

// Run an async fn over items with at most `concurrency` tasks in flight.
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
    const timeFilter = document.getElementById('time-filter');
    const loading = document.getElementById('loading');
    const loadingStatus = document.getElementById('loading-status');
    const loadingError = document.getElementById('loading-error');
    const loadingSpinner = document.querySelector('#loading .spinner');
    const content = document.getElementById('leaderboard-content');
    const tbody = document.getElementById('leaderboard-body');
    const cardsGrid = document.getElementById('recent-cards-grid');

    async function loadLeaderboard() {
        loading.style.display = 'flex';
        content.style.display = 'none';
        tbody.innerHTML = '';
        cardsGrid.innerHTML = '';

        // Reset the loader out of any previous error/run so a retry (e.g. a
        // timeframe change) shows fresh progress instead of a stale failure.
        loadingError.style.display = 'none';
        loadingSpinner.style.display = '';
        loadingStatus.style.display = '';
        loadingStatus.textContent = 'Scanning blockchain for recent burns...';

        // Clear any previous mobile card rows
        const existingMobileRows = document.querySelectorAll('.leaderboard-card-row');
        existingMobileRows.forEach(r => r.remove());

        const timeConstraint = parseInt(timeFilter.value, 10);

        try {
            // Ensure config is loaded
            if (api.cardsConfig.length === 0) {
                await api.loadConfig();
            }

            const history = await api.getAccountHistory('null', timeConstraint);

            const burners = {};
            const burnSTEEM = {};
            const burnSBD = {};
            const blocksData = {};
            const burns = []; // every STEEM/SBD burn in the window; each now yields a card
            const giftRecipients = new Set(); // recipients named in `ac @…` gift memos

            // Group history by block
            for (const item of history) {
                const op = item.op;
                if (op[0] === 'transfer' && op[1].to === 'null') {
                    const from = op[1].from;
                    const amountStr = op[1].amount;
                    const [amountValStr, asset] = amountStr.split(' ');
                    const val = parseFloat(amountValStr);

                    if (!burners[from]) burners[from] = 0;
                    burners[from] += val; // Total across all assets (used for ranking)
                    if (asset === 'STEEM') burnSTEEM[from] = (burnSTEEM[from] || 0) + val;
                    else if (asset === 'SBD') burnSBD[from] = (burnSBD[from] || 0) + val;

                    if (asset === 'STEEM' || asset === 'SBD') {
                        burns.push({
                            from,
                            account: from, // owner placeholder; resolved after the existence check below
                            memo: op[1].memo,
                            asset, amount: val, block: item.block, trxId: item.trx_id, trxInBlock: item.trx_in_block, timestamp: item.timestamp
                        });
                        if (typeof Ownership !== 'undefined' && Ownership.parseMemoIntent) {
                            const intent = Ownership.parseMemoIntent(op[1].memo);
                            if (intent && intent.type === 'gift') giftRecipients.add(intent.account);
                        }
                    }

                    if (!blocksData[item.block]) {
                        blocksData[item.block] = {
                            STEEM: { maxBurn: 0, winners: [] },
                            SBD: { maxBurn: 0, winners: [] },
                            timestamp: item.timestamp
                        };
                    }

                    if (val > blocksData[item.block][asset].maxBurn) {
                        blocksData[item.block][asset].maxBurn = val;
                        blocksData[item.block][asset].winners = [{ account: from, trx_id: item.trx_id }];
                    } else if (val === blocksData[item.block][asset].maxBurn && !blocksData[item.block][asset].winners.some(w => w.trx_id === item.trx_id)) {
                        // Exact tie for the top burn → both (all) tied accounts
                        // win a downgraded card.
                        blocksData[item.block][asset].winners.push({ account: from, trx_id: item.trx_id });
                    }
                }
            }

            // Block-anchored existence check (option 3): a gift is honored only if the
            // recipient existed at the burn block; otherwise the card stays with the burner.
            const recipientCreated = {};
            if (giftRecipients.size && typeof api.getAccounts === 'function') {
                try {
                    const accts = await api.getAccounts([...giftRecipients]);
                    for (const a of (accts || [])) if (a && a.name) recipientCreated[a.name] = a.created;
                } catch (e) { /* on failure treat recipients as non-existent */ }
            }
            for (const b of burns) {
                b.account = (typeof Ownership !== 'undefined' && Ownership.resolveMintOwnerAt)
                    ? Ownership.resolveMintOwnerAt(b.from, b.memo, b.block, api.rawConfig, b.timestamp, recipientCreated)
                    : b.from;
            }

            // Map each burn's trxId back to its burner (the owner may differ after a gift).
            const burnerByTrx = {};
            for (const b of burns) burnerByTrx[b.trxId] = b.from;

            // The award policy + winner determination live in the engine; here we
            // resolve each derived award and bucket it. Each mint carries BOTH:
            //   burner  - the account that made the burn (Titles, streak, Weighted, matrix)
            //   account - the owner (recipient after a gift; drives the Card Winners grid)
            const winsByAccount = {};    // burner -> top-burner wins (Titles + streak)
            const cardsByBurner = {};    // burner -> cards minted (Summary matrix + Weighted)
            const cardsByOwner = {};     // owner  -> cards owned  (Card Winners grid)
            const awards = CardResolver.deriveBurnAwards(burns, { mode: getAwardMode() });
            await mapWithConcurrency(awards, 8, async (a) => {
                const resolved = await api.resolveCardForBlock(a.serial, a.trxId, { winningBurnAmount: a.amount, downgrade: a.downgrade });
                const burner = burnerByTrx[a.trxId];
                const mint = {
                    account: a.account,          // owner (recipient after a gift)
                    burner: burner,              // the transferring/burning account
                    status: resolved.status,
                    className: resolved.className,
                    rarity: resolved.rarity,
                    card: resolved.card,
                    generic_reason: resolved.generic_reason || null,
                    block: a.block,
                    trx_id: a.trxId,
                    serial: a.displaySerial,
                    asset: a.asset,
                    won: a.isWin
                };
                if (a.isWin) {
                    if (!winsByAccount[burner]) winsByAccount[burner] = [];
                    winsByAccount[burner].push(mint);
                }
                if (!cardsByBurner[burner]) cardsByBurner[burner] = [];
                cardsByBurner[burner].push(mint);
                if (!cardsByOwner[mint.account]) cardsByOwner[mint.account] = [];
                cardsByOwner[mint.account].push(mint);
            });
// Weighted card total per account: each card won contributes its rarity's
            // weight (1 for Common, 2 for Rare, 4 for Epic, ... from cards-config.json).
            // Generic and not-yet-released ('none') cards also count, using their slot rarity.
            
            // Compute streaks per account from block timestamps.
            var winDaysByAccount = {};
            for (var acct in winsByAccount) {
                var days = new Set();
                var mints = winsByAccount[acct];
                for (var i = 0; i < mints.length; i++) {
                    var m = mints[i];
                    var bData = blocksData[m.block];
                    var ts = bData ? bData.timestamp : null;
                    if (ts) {
                        var d = new Date(ts + "Z");
                        if (!isNaN(d.getTime())) days.add(d.toISOString().slice(0, 10));
                    }
                }
                winDaysByAccount[acct] = days;
            }
            function searchLengthDays(ms) { return ms ? Math.max(1, Math.round(ms / 86400000)) : Infinity; }
            function computeStreak(daySet) {
                var now = new Date();
                var today = now.toISOString().slice(0, 10);
                var yesterday = new Date(now);
                yesterday.setUTCDate(yesterday.getUTCDate() - 1);
                var yesterdayStr = yesterday.toISOString().slice(0, 10);
                var startDay;
                if (daySet.has(today)) { startDay = today; }
                else if (daySet.has(yesterdayStr)) { startDay = yesterdayStr; }
                else { return { streak: 0, days: [], startDay: null }; }
                var days = [startDay];
                var cursor = new Date(startDay + "T00:00:00Z");
                while (true) {
                    cursor.setUTCDate(cursor.getUTCDate() - 1);
                    var prev = cursor.toISOString().slice(0, 10);
                    if (daySet.has(prev)) { days.push(prev); } else { break; }
                }
                return { streak: days.length, days: days.sort(), startDay: startDay };
            }
            var streakEntries = [];
            for (var acct in winDaysByAccount) {
                var result = computeStreak(winDaysByAccount[acct]);
                if (result.streak > 0) { streakEntries.push({ account: acct, streak: result.streak, days: result.days }); }
            }
            streakEntries.sort(function(a, b) { return b.streak - a.streak || a.account.localeCompare(b.account); });
            var topStreaks = streakEntries.slice(0, 10);
            var streakDays = searchLengthDays(timeConstraint);

const weightedTotalByAccount = {};
            // Weighted is BURNER-credited: sum the rarity weights of cards each burner minted.
            for (const [acct, mints] of Object.entries(cardsByBurner)) {
                let total = 0;
                for (const m of mints) {
                    total += api.beneficiaries[m.rarity] || 1;
                }
                weightedTotalByAccount[acct] = total;
            }

            // Sort by weighted total (descending), tie-break by burn amount.
            const sortedBurners = Object.entries(burners)
                .sort((a, b) => {
                    const aW = weightedTotalByAccount[a[0]] || 0;
                    const bW = weightedTotalByAccount[b[0]] || 0;
                    return (bW - aW) || (b[1] - a[1]);
                })
                .slice(0, 10); // Top 10

            // Group a list of mints into unique card entries (class|rarity|species|generation)
            // plus pending (unreleased) classes. Each entry records its serials and the distinct
            // burners that produced them (used for the Card Winners "Sent by" note).
            const groupCardsFor = (mints) => {
                const byCard = new Map();
                const pendingClasses = new Map();
                for (const m of (mints || [])) {
                    if (m.status === 'none') {
                        // No card issued for this class yet; record which class + rarity it would've been.
                        const pkey = `${m.className}|${m.rarity}`;
                        if (!pendingClasses.has(pkey)) pendingClasses.set(pkey, { className: m.className, rarity: m.rarity });
                        continue;
                    }
                    const rarity = m.status === 'generic' ? m.rarity : m.card.rarity;
                    // Different generations of the same species are distinct cards.
                    const key = `${m.card.class}|${rarity}|${m.card.species}|${m.card.generation || ''}`;
                    if (!byCard.has(key)) {
                        byCard.set(key, { card: m.card, rarity, generic_reason: m.generic_reason || null, serials: [], burners: [] });
                    }
                    const g = byCard.get(key);
                    g.serials.push(m.serial);
                    if (m.burner && g.burners.indexOf(m.burner) === -1) g.burners.push(m.burner);
                }
                return { uniqueCards: Array.from(byCard.values()), pendingClasses: Array.from(pendingClasses.values()) };
            };

            // Summary matrix + Weighted are BURNER-credited: group each top burner's MINTED
            // cards (cardsByBurner) regardless of who currently owns them.
            const uniqueCardsByAccount = {};
            const pendingClassesByAccount = {}; // account -> classes won but no card released yet
            for (const [account] of sortedBurners) {
                const grouped = groupCardsFor(cardsByBurner[account]);
                uniqueCardsByAccount[account] = grouped.uniqueCards;
                pendingClassesByAccount[account] = grouped.pendingClasses;
            }

            // Per-burner recipient note for the Summary "Cards Won" matrix: how many distinct
            // accounts hold this burner's minted cards (the burner counts if it kept any),
            // shown only when at least one card was gifted to someone else.
            const recipientNoteFor = (burner) => {
                const mints = cardsByBurner[burner] || [];
                const owners = new Set();
                let hasGift = false;
                for (const m of mints) {
                    owners.add(m.account);
                    if (m.account !== burner) hasGift = true;
                }
                if (!hasGift) return '';
                const n = owners.size;
                return `<div class="lb-recipients-note" style="color: var(--text-secondary); font-size: 0.78rem; margin-top: 0.4rem;">${n} unique recipient${n === 1 ? '' : 's'}</div>`;
            };

            // Build a flat row-data array for the sortable table.
            const rowData = sortedBurners.map(([account]) => ({
                account,
                titles: (winsByAccount[account] || []).length,
                weighted: weightedTotalByAccount[account] || 0,
                steem: (burnSTEEM[account] || 0),
                sbd: (burnSBD[account] || 0),
                cardsArr: uniqueCardsByAccount[account] || [],
                pendingArr: pendingClassesByAccount[account] || [],
                recipientNote: recipientNoteFor(account)
            }));

            // Sort state
            let sortKey = 'weighted';
            let sortDir = 'desc';

            const compareRows = (a, b) => {
                let val;
                if (sortKey === 'account') {
                    val = a.account.localeCompare(b.account);
                } else if (sortKey === 'cards') {
                    val = a.cardsArr.length - b.cardsArr.length;
                } else {
                    val = (a[sortKey] || 0) - (b[sortKey] || 0);
                }
                return sortDir === 'asc' ? val : -val;
            };

            // Compact "class (rows) x rarity (columns)" pivot for the Cards Won
            // column, with a totals row and column. Counts are distinct cards;
            // replaces the old per-card list that grew tall for prolific accounts.
            const LB_RARITY_AXIS = ['Common', 'Rare', 'Epic', 'Legendary', 'Mythic'];
            const renderPendingNote = (pendingClasses) => {
                if (!pendingClasses || pendingClasses.length === 0) return '';
                const parts = pendingClasses.map(c => c.rarity ? `${c.className} (${c.rarity})` : c.className);
                return `<div class="lb-pivot-pending">Pending (no card yet): ${parts.join(', ')}</div>`;
            };
            const renderCardPivot = (uniqueCards, pendingClasses) => {
                const matrix = new Map(); // class -> Map(rarity -> { d, t })
                for (const u of uniqueCards) {
                    const cls = u.card.class;
                    const rarity = u.rarity || u.card.rarity;
                    if (!matrix.has(cls)) matrix.set(cls, new Map());
                    const m = matrix.get(cls);
                    const cur = m.get(rarity) || { d: 0, t: 0 };
                    cur.d += 1; // distinct card (grouped by class+rarity+species)
                    cur.t += Array.isArray(u.serials) ? u.serials.length : 1; // copies won
                    m.set(rarity, cur);
                }
                const allClasses = (api.classOrder && api.classOrder.length)
                    ? api.classOrder.slice()
                    : Object.keys(api.classWeightsObj || {});
                if (uniqueCards.length === 0) {
                    return renderPendingNote(pendingClasses) || '<span style="color: var(--text-secondary)">No card won in timeframe</span>';
                }
                // Every class is a row, even those the account has no cards in.
                const rows = allClasses.slice();
                for (const cls of matrix.keys()) if (rows.indexOf(cls) === -1) rows.push(cls);
                // Every rarity is a column, even when empty for this account.
                const cols = LB_RARITY_AXIS.slice();
                for (const m of matrix.values()) for (const r of m.keys()) if (cols.indexOf(r) === -1) cols.push(r);
                const get = (cls, r) => { const m = matrix.get(cls); return (m && m.get(r)) || { d: 0, t: 0 }; };
                const cell = (o) => o.t === 0
                    ? '<span class="lb-pivot-zero">&middot;</span>'
                    : `<span class="lb-pivot-d">${o.d}</span><span class="lb-pivot-sep">/</span>${o.t}`;
                const sum = (items, pick) => items.reduce((acc, x) => { const o = pick(x); acc.d += o.d; acc.t += o.t; return acc; }, { d: 0, t: 0 });
                const rowSum = (cls) => sum(cols, (r) => get(cls, r));
                const colSum = (r) => sum(rows, (cls) => get(cls, r));
                const grand = sum(rows, (cls) => rowSum(cls));
                let html = '<table class="lb-pivot"><thead><tr><th class="lb-pivot-corner"></th>';
                for (const r of cols) html += `<th>${r}</th>`;
                html += '<th class="lb-pivot-total">Total</th></tr></thead><tbody>';
                for (const cls of rows) {
                    html += `<tr><th class="lb-pivot-rowhead">${cls}</th>`;
                    for (const r of cols) html += `<td>${cell(get(cls, r))}</td>`;
                    html += `<td class="lb-pivot-total">${cell(rowSum(cls))}</td></tr>`;
                }
                html += '</tbody><tfoot><tr><th class="lb-pivot-rowhead">Total</th>';
                for (const r of cols) html += `<td>${cell(colSum(r))}</td>`;
                html += `<td class="lb-pivot-total">${cell(grand)}</td></tr></tfoot></table>`;
                return '<div class="lb-pivot-scroll">' + html + '</div>' + renderPendingNote(pendingClasses);
            };
            const renderTable = () => {
                const sorted = [...rowData].sort(compareRows);

                // Update header arrows
                document.querySelectorAll('.leaderboard-table th.sortable').forEach(th => {
                    th.classList.remove('sort-active');
                    const txt = th.textContent.replace(/ [▲▼]$/, '');
                    th.textContent = txt;
                });
                const activeHeader = document.querySelector(`.leaderboard-table th[data-sort="${sortKey}"]`);
                if (activeHeader) {
                    activeHeader.classList.add('sort-active');
                    activeHeader.textContent += sortDir === 'asc' ? ' ▲' : ' ▼';
                }

                if (sorted.length === 0) {
                    tbody.innerHTML = '<tr><td colspan="7" style="text-align: center;">No BurnMaxxer titles won in this timeframe.</td></tr>';
                    document.querySelectorAll('.leaderboard-card-row').forEach(r => r.remove());
                    const mobileEmpty = document.createElement('div');
                    mobileEmpty.className = 'leaderboard-card-row';
                    mobileEmpty.innerHTML = '<p class="status-message" style="margin:0;">No BurnMaxxer titles won in this timeframe.</p>';
                    const tc = document.querySelector('.leaderboard-table-container');
                    if (tc && tc.parentNode) {
                        tc.parentNode.insertBefore(mobileEmpty, tc.nextSibling);
                    }
                    return;
                }

                tbody.innerHTML = '';
                document.querySelectorAll('.leaderboard-card-row').forEach(r => r.remove());
                sorted.forEach((row, index) => {
                    const account = row.account;
                    const uniqueCards = row.cardsArr;
                    const pendingClasses = row.pendingArr;

                    const tr = document.createElement('tr');
                    tr.innerHTML = `
                        <td class="rank-cell">#${index + 1}</td>
                        <td style="font-weight: 600;">@${account}</td>
                        <td style="font-weight: 600;">${row.titles}</td>
                        <td style="font-weight: 600;">${row.weighted}</td>
                        <td>${row.steem.toFixed(3)}</td>
                        <td>${row.sbd.toFixed(3)}</td>
                        <td class="lb-cards-cell">${renderCardPivot(uniqueCards, pendingClasses)}${row.recipientNote}</td>
                    `;
                    tbody.appendChild(tr);

                    const mobileRow = document.createElement('div');
                    mobileRow.className = 'leaderboard-card-row';
                    mobileRow.innerHTML = `
                        <div class="leaderboard-card-rank">#${index + 1}</div>
                        <div class="leaderboard-card-account">@${account}</div>
                        <div class="leaderboard-card-fields">
                            <div class="leaderboard-card-field">
                                <div class="leaderboard-card-field-label">Titles Won</div>
                                <div class="leaderboard-card-field-value">${row.titles}</div>
                            </div>
                            <div class="leaderboard-card-field">
                                <div class="leaderboard-card-field-label">Weighted</div>
                                <div class="leaderboard-card-field-value">${row.weighted}</div>
                            </div>
                            <div class="leaderboard-card-field">
                                <div class="leaderboard-card-field-label">Total STEEM</div>
                                <div class="leaderboard-card-field-value">${row.steem.toFixed(3)}</div>
                            </div>
                            <div class="leaderboard-card-field">
                                <div class="leaderboard-card-field-label">Total SBD</div>
                                <div class="leaderboard-card-field-value">${row.sbd.toFixed(3)}</div>
                            </div>
                            <div class="leaderboard-card-field">
                                <div class="leaderboard-card-field-label">Cards Won</div>
                                <div class="leaderboard-card-field-value">${uniqueCards.length + pendingClasses.length}</div>
                            </div>
                        </div>
                        <div class="leaderboard-cards-preview">
                            <div class="leaderboard-cards-preview-label">Cards Won</div>
                            ${renderCardPivot(uniqueCards, pendingClasses)}${row.recipientNote}
                        </div>
                    `;
                    const tc = document.querySelector('.leaderboard-table-container');
                    if (tc && tc.parentNode) {
                        tc.parentNode.insertBefore(mobileRow, tc.nextSibling);
                    }
                    // Lazy-load the freshly rendered thumbnail chips (visible
                    // ones immediately, the rest as the user scrolls).
                    if (window.__cardImgInit) window.__cardImgInit();
                });
            };

            // Initial render
            renderTable();

            // Attach click handlers to sortable headers
            document.querySelectorAll('.leaderboard-table th.sortable').forEach(th => {
                th.addEventListener('click', () => {
                    const key = th.dataset.sort;
                    if (sortKey === key) {
                        sortDir = sortDir === 'asc' ? 'desc' : 'asc';
                    } else {
                        sortKey = key;
                        sortDir = key === 'account' ? 'asc' : 'desc';
                    }
                    renderTable();
                });
            });

            // Card Winners — sections grouped by OWNER (current owner, not burner). Owners are
            // ordered by the weighted total of the cards they own (desc), then name (top 10).
            // A tile whose cards were sent by someone else shows a "Sent by @…" note.
            const ownerWeighted = {};
            for (const [owner, mints] of Object.entries(cardsByOwner)) {
                let total = 0;
                for (const m of mints) total += api.beneficiaries[m.rarity] || 1;
                ownerWeighted[owner] = total;
            }
            const ownerList = Object.keys(cardsByOwner).sort((a, b) =>
                (ownerWeighted[b] - ownerWeighted[a]) || a.localeCompare(b)
            ).slice(0, 10);

            if (ownerList.length === 0) {
                cardsGrid.innerHTML = '<p class="status-message">No card winners in this timeframe.</p>';
            } else {
                cardsGrid.innerHTML = ownerList.map((owner) => {
                    const uniqueCards = groupCardsFor(cardsByOwner[owner]).uniqueCards;
                    // Distinct non-owner senders across this owner's cards (shown once per section).
                    const senderSet = new Set();
                    for (const m of (cardsByOwner[owner] || [])) {
                        if (m.burner && m.burner !== owner) senderSet.add(m.burner);
                    }
                    const sentHtml = senderSet.size
                        ? `<p class="lb-sent-by" style="color: var(--text-secondary); font-size: 0.85rem; margin: -0.5rem 0 1rem;">Sent by ${Array.from(senderSet).map(s => '@' + s).join(', ')}</p>`
                        : '';
                    const cardsHtml = uniqueCards.length === 0
                        ? '<p class="status-message" style="grid-column: 1/-1;">No card won in this timeframe.</p>'
                        : uniqueCards.map(u => {
                            const qty = u.serials.length;
                            const countBadge = qty > 1 ? `<span class="card-count-badge">×${qty}</span>` : '';
                            const serialOrQty = qty > 1
                                ? `<span style="font-size:0.75rem;">Quantity: <strong style="color:var(--text-primary);">${qty}</strong></span>`
                                : `<span style="font-size:0.75rem;">Serial: <strong style="color:var(--text-primary);">${u.serials[0]}</strong></span>`;
                            const sexLabel = cardSexLabel(u.card, u.serials, getSexLabels());
                            const sexSpan = sexLabel ? `<span style="font-size:0.75rem; font-weight:600;">${sexLabel}</span>` : '';
                            return `
                            <div class="tribute-card" data-rarity="${u.rarity || u.card.rarity || ''}">
                                <div class="card-header">
                                    <div class="card-number">Card #${u.card.card_id}</div>
                                    <h3 class="card-species">${u.card.species}</h3>
                                    <div class="card-class">${u.card.class}</div>
                                    <div class="card-rarity">${u.rarity || u.card.rarity}</div>
                                </div>
                                ${cardImageTag(u.card, { badge: countBadge })}
                                <div class="card-content">
                                    ${u.card.is_generic ? `<p style="color: var(--text-secondary); font-size: 0.8rem; font-style: italic; margin-top: 0.25rem;">${u.generic_reason === 'below_minimum' ? 'The burn was below the minimum required for any species card this block, so no species card was issued.' : 'A specific species will be released in the future.'}</p>` : ''}
                                    <p class="card-attribution" title="${beneficiaryTip(api, u.rarity || u.card.rarity)}">Winner: @${owner} • Generation: ${u.card.generation} • Photo by ${u.card.photo_credit}</p>
                                    <div class="card-meta">
                                        ${serialOrQty}
                                        ${sexSpan}
                                        ${dlButton(u, owner)}
                                    </div>
                                </div>
                            </div>`;
                        }).join('');

                    return `
                        <div class="winner-section" style="margin-bottom: 2.5rem;">
                            <h4 class="winner-toggle" role="button" tabindex="0" aria-expanded="true" style="font-family: 'Outfit'; font-size: 1.25rem; margin-bottom: 1rem; display: flex; align-items: center; gap: 0.75rem;">
                                @${owner}
                                <span style="color: var(--text-secondary); font-size: 0.9rem;">
                                    ${(burnSTEEM[owner] || 0).toFixed(3)} STEEM • ${(burnSBD[owner] || 0).toFixed(3)} SBD
                                </span>
                                <span class="lb-chevron" aria-hidden="true"></span>
                            </h4>
                            ${sentHtml}
                            <div class="cards-grid">${cardsHtml}</div>
                        </div>`;
                }).join('');
            }

            ﻿

﻿


// Render streaks grid
var streaksGrid = document.getElementById('streaks-grid');
if (streaksGrid) {
  if (topStreaks.length === 0) {
    streaksGrid.innerHTML = '<p class="status-message" style="grid-column: 1/-1;">No streaks found in this timeframe.</p>';
  } else {
    streaksGrid.innerHTML = topStreaks.map(function(e) {
      var display = e.streak >= streakDays ? e.streak + '+' : String(e.streak);
      var color = e.streak >= 10 ? '#22c55e' : e.streak >= 5 ? '#eab308' : '#3b82f6';
      return '<div style="background:var(--glass-bg);backdrop-filter:blur(12px);border:1px solid var(--glass-border);border-radius:12px;padding:0.75rem 1rem;text-align:center;box-shadow:var(--glass-shadow);">' +
        '<div style="font-family:Outfit,sans-serif;font-size:1.75rem;font-weight:800;line-height:1;color:' + color + ';">' + display + '</div>' +
        '<div style="font-size:0.82rem;color:var(--text-secondary);margin-top:0.25rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">@' + e.account + '</div>' +
        '</div>';
    }).join('');
  }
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
            loadingError.style.display = 'block';
            loadingError.textContent = `Error loading leaderboard data: ${error.message}`;
        }
    }

    // Collapsible summary table (expand/collapse the section and its mobile rows).
    const summaryToggle = document.getElementById('summary-table-toggle');
    const summarySection = document.getElementById('summary-section');
    if (summaryToggle && summarySection) {
        const chevron = summaryToggle.querySelector('.lb-chevron');
        const applySummaryState = () => {
            const collapsed = summarySection.classList.contains('collapsed');
            summaryToggle.setAttribute('aria-expanded', String(!collapsed));
            if (chevron) chevron.textContent = collapsed ? '\u25B8' : '\u25BE';
        };
        summaryToggle.addEventListener('click', () => {
            summarySection.classList.toggle('collapsed');
            applySummaryState();
        });
        summaryToggle.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); summaryToggle.click(); }
        });
        applySummaryState();
    }
    // Collapsible Card Winners accounts (delegated so it survives re-renders).
    cardsGrid.addEventListener('click', (e) => {
        const toggle = e.target.closest && e.target.closest('.winner-toggle');
        if (!toggle) return;
        const section = toggle.closest('.winner-section');
        if (!section) return;
        const collapsed = section.classList.toggle('collapsed');
        toggle.setAttribute('aria-expanded', String(!collapsed));
    });
    cardsGrid.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const toggle = e.target.closest && e.target.closest('.winner-toggle');
        if (!toggle) return;
        e.preventDefault();
        toggle.click();
    });
    // Surface Steem RPC retry state so a busy/slow node doesn't look frozen.
    // callSteem retries transient errors with backoff and calls this hook.
    const DEFAULT_STATUS = 'Scanning blockchain for recent burns...';
    api.onRetry = (info) => {
        if (!info || !loadingStatus) return;
        if (info.phase === 'retrying') {
            const why = info.reason === 'busy' ? 'Steem node busy'
                      : info.reason === 'timeout' ? 'Steem node not responding'
                      : 'Steem node error';
            loadingStatus.textContent = `${why} — retrying (attempt ${info.retry}/${info.retries})…`;
        } else if (info.phase === 'recovered') {
            loadingStatus.textContent = DEFAULT_STATUS;
        } else if (info.phase === 'failed') {
            loadingStatus.textContent = 'Steem node unavailable.';
        }
    };

    timeFilter.addEventListener('change', loadLeaderboard);
    renderDifficultyDashboard();
    loadLeaderboard();
});
