// Helper: format a UTC ISO timestamp as GMT string
function formatGMT(timestamp) {
    const d = new Date(timestamp + 'Z');
    if (isNaN(d.getTime())) return '';
    const parts = Intl.DateTimeFormat('en-GB', {
        timeZone: 'GMT', hour12: false,
        year: 'numeric', month: 'short', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).formatToParts(d);
    const get = (t) => (parts.find(x => x.type === t) || {}).value || '';
    return get('day') + ' ' + get('month') + ' ' + get('year') + ' ' + get('hour') + ':' + get('minute') + ':' + get('second') + ' GMT';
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
function slugify(str) {
    return String(str == null ? '' : str).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// The "2026Q4" batch of cards that launched at this block (card_id 71-118).
// The Collections page groups them into the "Christmas Cards" collection.
const CHRISTMAS_LAUNCH_BLOCK = 112493991;

document.addEventListener('DOMContentLoaded', async () => {
    const form = document.getElementById('collections-form');
    const accountInput = document.getElementById('account-input');
    const timeFilter = document.getElementById('time-filter');
    const loading = document.getElementById('loading');
    const content = document.getElementById('collections-content');
    const loadingStatus = document.getElementById('loading-status');
    const loadingProgress = document.getElementById('loading-progress');
    const loadingError = document.getElementById('loading-error');
    const loadingSpinner = document.querySelector('#loading .spinner');
    const streakSection = document.getElementById('streak-section');
    const rarityContainer = document.getElementById('rarity-collections');
    const classContainer = document.getElementById('class-collections');
    const deckContainer = document.getElementById('deck-collection');
    const christmasCollection = document.getElementById('christmas-collection');
    const generationSelect = document.getElementById('collection-generation');

    renderDifficultyDashboard();

    let lastAccount = '';
    let collOwnedMap = {};

    function onCollectionDownload(btn) {
        const label = btn.getAttribute('data-coll-label');
        const owned = collOwnedMap[label] || [];
        if (!owned.length) return;
        const baseName = 'animalCards-' + lastAccount + '-' + slugify(label);
        const orig = btn.textContent;
        btn.disabled = true;
        CardExport.downloadCollectedCards(owned, baseName, function (done, total) {
            btn.textContent = 'Preparing ' + done + '/' + total + '...';
        }).catch(function (err) {
            console.error('animalCards export failed:', err);
            if (typeof alert === 'function') alert('Export failed: ' + ((err && err.message) || err));
        }).then(function () {
            btn.disabled = false;
            btn.textContent = orig;
        });
    }

    [rarityContainer, classContainer, deckContainer, christmasCollection].forEach(function (container) {
        container.addEventListener('click', function (e) {
            const btn = e.target && e.target.closest ? e.target.closest('[data-coll-download]') : null;
            if (!btn) return;
            onCollectionDownload(btn);
        });
    });

    // --- Build the deck for one generation from cards-config.json ---
    // genName: the generation to show (null/'' = no generation filter).
    function buildDeck(cards, genName) {
        const deck = new Map();
        const byRarity = new Map();
        const byClass = new Map();
        const rarities = ['Common', 'Rare', 'Epic', 'Legendary', 'Mythic'];
        rarities.forEach(r => byRarity.set(r, []));
        const classes = Object.keys(api.classWeightsObj).sort((a, b) => a.localeCompare(b));
        classes.forEach(c => byClass.set(c, []));

        for (const card of cards) {
            if (genName && card.generation !== genName) continue;
            if (card.is_generic) continue;
            if (!card.rarity || !card.class) continue;
            // Key by card_id so each card stays distinct.
            deck.set(card.card_id, card);
        }

        for (const card of deck.values()) {
            if (byRarity.has(card.rarity)) byRarity.get(card.rarity).push(card);
            if (byClass.has(card.class)) byClass.get(card.class).push(card);
        }

        return { deck, byRarity, byClass };
    }

    // Owned state from the most recent search (so the generation switcher can
    // re-render without re-scanning the chain).
    let lastOwned = null;

    // --- Generation switcher (shared logic in generations.js) ---
    async function initGenerationSelect() {
        await CardGenerations.resolveLive(api, document.getElementById('collection-generation'), { includeAll: 'auto' });
    }
    function renderCollectionCard(label, totalCards, ownedIds, allCardsInSet, fillClass) {
        const ownedSerials = lastOwned.ownedSerials;
        const ownedMaleIds = lastOwned.ownedMaleIds;
        const ownedFemaleIds = lastOwned.ownedFemaleIds;
        const collectedByCardId = lastOwned.collectedByCardId;
        const owned = allCardsInSet.filter(c => ownedIds.has(c.card_id));
        collOwnedMap[label] = owned.map(function (c) { return collectedByCardId.get(c.card_id); }).filter(Boolean);
        const pct = totalCards > 0 ? Math.round(owned.length / totalCards * 100) : 0;

        // Total physical cards owned in this set (counting duplicate copies).
        const ownedTotal = owned.reduce((sum, c) => sum + (ownedSerials.get(c.card_id) || []).length, 0);

        // Sex breakdown: only species with distinct sexes count toward the
        // Male/Female targets (unsexed/sex-changing species never get a label).
        const sexed = allCardsInSet.filter(c => cardIsSexed(c));
        const maleOwned = sexed.filter(c => ownedMaleIds.has(c.card_id));
        const femaleOwned = sexed.filter(c => ownedFemaleIds.has(c.card_id));
        const malePct = sexed.length > 0 ? Math.round(maleOwned.length / sexed.length * 100) : 0;
        const femalePct = sexed.length > 0 ? Math.round(femaleOwned.length / sexed.length * 100) : 0;

        // Sex-status table: one row per card, owned first, then missing.
        const cell = (held, applicable) => applicable
            ? (held ? '<span class="sex-yes">✓</span>' : '<span class="sex-no">✗</span>')
            : '<span class="sex-na">—</span>';
        const gensInSet = new Set(allCardsInSet.map(c => c.generation).filter(Boolean));
        const showGeneration = gensInSet.size > 1;
        const rowHtml = (c) => {
            const isOwned = ownedIds.has(c.card_id);
            const sexable = cardIsSexed(c);
            const genTag = (showGeneration && c.generation)
                ? ' <span style="color:var(--text-secondary);font-size:0.72rem;">(' + c.generation + ')</span>'
                : '';
            return '<tr class="' + (isOwned ? '' : 'sex-row-missing') + '">' +
                '<td class="sex-species">' + c.species + genTag + '</td>' +
                '<td>' + cell(isOwned, true) + '</td>' +
                '<td>' + cell(ownedMaleIds.has(c.card_id), sexable) + '</td>' +
                '<td>' + cell(ownedFemaleIds.has(c.card_id), sexable) + '</td>' +
            '</tr>';
        };
        const missing = allCardsInSet.filter(c => !ownedIds.has(c.card_id));
        const ordered = owned.concat(missing);
        const tableHtml = ordered.length > 0
            ? '<table class="coll-sex-table"><thead><tr>' +
                '<th>Species</th><th title="Any copy owned">Any</th>' +
                '<th title="A male copy is owned">♂ Male</th><th title="A female copy is owned">♀ Female</th>' +
              '</tr></thead><tbody>' + ordered.map(rowHtml).join('') + '</tbody></table>'
            : '<span style="color:var(--text-secondary);font-style:italic;">No cards in this collection</span>';

        const toggleHtml = '<details class="coll-details">' +
            '<summary>Show cards ▼</summary>' +
            tableHtml + '</details>';

        // Male/Female mini progress bars (only when the set has sexed cards).
        const sexBars = sexed.length > 0
            ? '<div class="coll-card-sub" style="margin-top:0.6rem;">♂ Males: ' + maleOwned.length + ' / ' + sexed.length + ' (' + malePct + '%)</div>' +
              '<div class="coll-progress-bar-bg"><div class="coll-progress-bar-fill" style="width:' + malePct + '%;background:#3b82f6;"></div></div>' +
              '<div class="coll-card-sub" style="margin-top:0.6rem;">♀ Females: ' + femaleOwned.length + ' / ' + sexed.length + ' (' + femalePct + '%)</div>' +
              '<div class="coll-progress-bar-bg"><div class="coll-progress-bar-fill" style="width:' + femalePct + '%;background:#ec4899;"></div></div>'
            : '';

        return '<div class="coll-card">' +
            '<div class="coll-card-header"><span>' + label + '</span>' +
            '<span style="display:inline-flex;align-items:center;gap:0.6rem;">' +
            '<span style="font-size:0.9rem;">' + owned.length + ' / ' + totalCards + '</span>' +
            '<span style="font-size:0.9rem;color:var(--text-secondary);">' + ownedTotal + ' total</span>' +
            (owned.length > 0 ? '<button type="button" class="card-download-btn" data-coll-download data-coll-label="' + label + '">Download (' + owned.length + ')</button>' : '') +
            '</span></div>' +
            '<div class="coll-card-sub">' + pct + '% complete</div>' +
            '<div class="coll-progress-bar-bg"><div class="coll-progress-bar-fill ' + fillClass + '" style="width:' + pct + '%;"></div></div>' +
            sexBars +
            toggleHtml + '</div>';
    }

    // Render the deck / rarity / class collections for one generation.
    function renderCollections(genName) {
        if (!lastOwned) return;
        // "All Generations" = only generations currently visible in the switcher.
        let sourceCards = api.cardsConfig;
        if (!genName) {
            const visible = CardGenerations.menuGenerationNames(generationSelect);
            if (visible) sourceCards = api.cardsConfig.filter(c => visible.indexOf(c.generation) !== -1);
        }
        const { deck, byRarity, byClass } = buildDeck(sourceCards, genName || null);
        collOwnedMap = {};
        const allDeckCards = Array.from(deck.values());
        // Scoped "Cards collected" counts for the selected generation.
        let scopedUnique = 0, scopedTotal = 0;
        for (const c of allDeckCards) {
            const serials = lastOwned.ownedSerials.get(c.card_id);
            if (serials) { scopedUnique++; scopedTotal += serials.length; }
        }
        const countsEl = document.getElementById('collection-counts');
        if (countsEl) {
            countsEl.innerHTML = (genName || 'All Generations') + ' — Cards collected: <strong>' + scopedTotal + '</strong> total &middot; <strong>' + scopedUnique + '</strong> unique';
        }
        // Christmas Cards — the batch that launched at block #112493991. Follows
        // the generation filter like every other collection on the page.
        if (christmasCollection) {
            const christmasCards = allDeckCards.filter(c => c.start_block === CHRISTMAS_LAUNCH_BLOCK);
            christmasCollection.innerHTML = christmasCards.length
                ? renderCollectionCard('Christmas Cards', christmasCards.length, lastOwned.ownedCardIds, christmasCards, 'fill-Christmas')
                : '<div class="coll-empty">No Christmas cards in this generation.</div>';
        }
        deckContainer.innerHTML = renderCollectionCard('All Cards', allDeckCards.length, lastOwned.ownedCardIds, allDeckCards, 'fill-Deck');

        const rarities = ['Common', 'Rare', 'Epic', 'Legendary', 'Mythic'];
        rarityContainer.innerHTML = '';
        for (const r of rarities) {
            const cardsInRarity = byRarity.get(r) || [];
            if (cardsInRarity.length === 0) continue;
            rarityContainer.innerHTML += renderCollectionCard(r, cardsInRarity.length, lastOwned.ownedCardIds, cardsInRarity, 'fill-' + r);
        }

        const classOrder = Object.keys(api.classWeightsObj).sort((a, b) => a.localeCompare(b));
        classContainer.innerHTML = '';
        for (const cls of classOrder) {
            const cardsInClass = byClass.get(cls) || [];
            if (cardsInClass.length === 0) continue;
            const fillKey = 'fill-' + cls.replace(/[^a-zA-Z]/g, '');
            classContainer.innerHTML += renderCollectionCard(cls, cardsInClass.length, lastOwned.ownedCardIds, cardsInClass, fillKey);
        }

        if (rarityContainer.children.length === 0 && classContainer.children.length === 0) {
            rarityContainer.innerHTML = '<div class="coll-empty">No cards found in the current deck for this account.</div>';
        }
    }

    if (generationSelect) {
        generationSelect.addEventListener('change', function () { renderCollections(this.value); });
    }
    initGenerationSelect();

form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const account = accountInput.value.trim().toLowerCase();
        if (!account) return;
        lastAccount = account;

        loading.style.display = 'flex';
        content.style.display = 'none';

        // Reset the loader out of any previous error/run so a retry shows
        // fresh progress instead of instantly re-displaying the old failure.
        loadingError.style.display = 'none';
        loadingSpinner.style.display = '';
        loadingStatus.style.display = '';
        loadingProgress.style.display = '';
        loadingStatus.textContent = 'Scanning blockchain for collected cards...';
        loadingProgress.textContent = '';

        try {
            if (api.cardsConfig.length === 0) await api.loadConfig();

            const accounts = await api.getAccounts([account]);
            const createdMs = accounts && accounts[0] ? new Date(accounts[0].created + 'Z').getTime() : 0;
            const timeConstraint = parseInt(timeFilter.value, 10);
            const searchLengthDays = (ms) => ms ? Math.max(1, Math.round(ms / 86400000)) : Infinity;
            let earliestTimeMs = timeConstraint ? Date.now() - timeConstraint : 0;
            if (createdMs > earliestTimeMs) earliestTimeMs = createdMs;

            loadingStatus.textContent = 'Fetching burn history...';
            loadingProgress.textContent = '';
            let lastMonthShown = null;
            const history = await api.getAccountHistory('null', timeConstraint, earliestTimeMs, (count, ts) => {
                if (!ts) { loadingProgress.textContent = 'Scanned ' + count.toLocaleString() + ' history ops'; return; }
                const monthKey = ts.slice(0, 7);
                if (monthKey !== lastMonthShown) {
                    lastMonthShown = monthKey;
                    loadingProgress.textContent = 'Scanned ' + count.toLocaleString() + ' history ops \u2014 back to ' + formatGMT(ts);
                }
            });

            // allBurns: every burn in scope (for award derivation).
            // transfers: the account's own burns (for the streak/titles) PLUS inbound gifts
            //   (burns by anyone whose minted card is owned by this account). Outbound gifts
            //   are dropped from the owned sets later via the owner check. `own` marks the
            //   account's own burns so the streak only counts titles the account actually won.
            // Built in two passes so gift recipients can be existence-checked (option 3).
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
                rawBurns.push({ from, amount: val, unit: asset, memo: op[1].memo, block: item.block, trx_id: item.trx_id, trx_in_block: item.trx_in_block, timestamp: item.timestamp });
                if (typeof Ownership !== 'undefined' && Ownership.parseMemoIntent) {
                    const intent = Ownership.parseMemoIntent(op[1].memo);
                    if (intent && intent.type === 'gift') giftRecipients.add(intent.account);
                }
            }

            // Block-anchored existence check (option 3): a gift to an account that did not
            // exist at the burn block falls back to the burner.
            const recipientCreated = {};
            if (giftRecipients.size && typeof api.getAccounts === 'function') {
                try {
                    const accts = await api.getAccounts([...giftRecipients]);
                    for (const a of (accts || [])) if (a && a.name) recipientCreated[a.name] = a.created;
                } catch (e) { /* on failure treat recipients as non-existent */ }
            }

            const transfers = [];
            for (const b of rawBurns) {
                const owner = (typeof Ownership !== 'undefined' && Ownership.resolveMintOwnerAt)
                    ? Ownership.resolveMintOwnerAt(b.from, b.memo, b.block, api.rawConfig, b.timestamp, recipientCreated)
                    : b.from;
                const isOwn = (b.from === account);
                if (isOwn || owner === account) {
                    transfers.push({ from: b.from, own: isOwn, amount: b.amount, unit: b.unit, memo: b.memo, block: b.block, trx_id: b.trx_id, trx_in_block: b.trx_in_block, timestamp: b.timestamp });
                }
            }
            const burnWinners = CardResolver.findBurnWinners(allBurns);

            // The account's own burns, grouped by block (one card per burn).
            const transfersByBlock = {};
            for (const t of transfers) {
                (transfersByBlock[t.block] = transfersByBlock[t.block] || []).push(t);
            }
            const awardBlocks = Object.keys(transfersByBlock).map(Number).sort((a, b) => b - a);
            let processed = 0;
            loadingStatus.textContent = 'Resolving your burn cards...';
            loadingProgress.textContent = 'Checked 0 of ' + awardBlocks.length.toLocaleString() + ' burn blocks';

            const wonCards = [];

            async function processBlock(blockNum) {
                const myBurns = transfersByBlock[blockNum] || [];
                const found = [];

                // The engine decides who receives a card and who is downgraded, per the
                // config's award_mode.
                const awards = CardResolver.deriveBurnAwards(
                    myBurns.map(t => ({
                        account: (typeof Ownership !== 'undefined' && Ownership.resolveMintOwnerAt)
                            ? Ownership.resolveMintOwnerAt(t.from, t.memo, blockNum, api.rawConfig, t.timestamp, recipientCreated)
                            : t.from,
                        block: blockNum, asset: t.unit, amount: t.amount, trxId: t.trx_id, trxInBlock: t.trx_in_block
                    })),
                    { mode: getAwardMode() },
                    burnWinners
                );

                // Authoritative block timestamp fetched only when this account receives a
                // *full* card here; otherwise the +3s fallback is used.
                let blockTimestamp = null;
                if (awards.some(a => a.isWin)) {
                    try {
                        const block = await api.getBlock(blockNum);
                        if (block && block.timestamp) blockTimestamp = block.timestamp;
                    } catch (e) {}
                }

                const fallbackTimestamp = (slotTs) =>
                    new Date(new Date(slotTs + 'Z').getTime() + 3000).toISOString().slice(0, 19);

                const tsByTrx = {};
                const ownByTrx = {};
                for (const t of myBurns) { tsByTrx[t.trx_id] = t.timestamp; ownByTrx[t.trx_id] = !!t.own; }

                for (const a of awards) {
                    const resolved = await api.resolveCardForBlock(a.serial, a.trxId, { winningBurnAmount: a.amount, downgrade: a.downgrade });
                    found.push({
                        account: a.account, status: resolved.status, className: resolved.className,
                        rarity: resolved.rarity, card: resolved.card, block: blockNum,
                        trx_id: a.trxId, serial: a.displaySerial, won: a.isWin, own: ownByTrx[a.trxId],
                        timestamp: blockTimestamp || fallbackTimestamp(tsByTrx[a.trxId])
                    });
                }
                return found;
            }
            const tickingProcessBlock = async (blockNum) => {
                const result = await processBlock(blockNum);
                processed++;
                loadingProgress.textContent = 'Checked ' + processed.toLocaleString() + ' of ' + awardBlocks.length.toLocaleString() + ' burn blocks';
                return result;
            };

            const perBlockCards = await mapWithConcurrency(awardBlocks, 4, tickingProcessBlock);
            for (const cards of perBlockCards) {
                for (const c of cards) wonCards.push(c);
            }

            // --- Deck is built per generation at render time (see renderCollections) ---

            const ownedCardIds = new Set();
            const ownedSerials = new Map();
            for (const m of wonCards) {
                if (m.account !== account) continue; // gifted away: no longer owned by this account
                if (m.status === 'released' && m.card) {
                    ownedCardIds.add(m.card.card_id);
                    if (!ownedSerials.has(m.card.card_id)) ownedSerials.set(m.card.card_id, []);
                    ownedSerials.get(m.card.card_id).push(m.serial);
                }
            }

            // Which card_ids the account holds at least one Male / Female copy of.
            // (Sex comes from the owning serial's block parity: odd block -> Male, even block -> Female.)
            const ownedMaleIds = new Set();
            const ownedFemaleIds = new Set();
            for (const [cardId, serials] of ownedSerials) {
                for (const serial of serials) {
                    const sex = (typeof sexFromSerial === 'function') ? sexFromSerial(serial) : null;
                    if (sex === 'Male') ownedMaleIds.add(cardId);
                    else if (sex === 'Female') ownedFemaleIds.add(cardId);
                }
            }

            // Total individual cards owned (with duplicates) vs. distinct cards.
            const totalCards = Array.from(ownedSerials.values()).reduce((sum, serials) => sum + serials.length, 0);
            const uniqueCards = ownedCardIds.size;

            // Per-card collected info (owner + serials) for the collections download.
            const collectedByCardId = new Map();
            for (const m of wonCards) {
                if (m.account !== account) continue; // gifted away: not in this account's collection
                if (m.status === 'released' && m.card) {
                    if (!collectedByCardId.has(m.card.card_id)) {
                        collectedByCardId.set(m.card.card_id, { card: m.card, account: m.account, serials: [], timestamp: m.timestamp, trx_id: m.trx_id });
                    }
                    collectedByCardId.get(m.card.card_id).serials.push(m.serial);
                }
            }

            // --- Streak calculation (unique top-burner wins only) ---
            const winDays = new Set();
            for (const m of wonCards) {
                if (!m.won || !m.own) continue;
                const d = new Date(m.timestamp + 'Z');
                if (!isNaN(d.getTime())) {
                    winDays.add(d.toISOString().slice(0, 10));
                }
            }

            function computeStreak(daySet) {
                const now = new Date();
                const today = now.toISOString().slice(0, 10);
                const yesterday = new Date(now);
                yesterday.setUTCDate(yesterday.getUTCDate() - 1);
                const yesterdayStr = yesterday.toISOString().slice(0, 10);

                let startDay;
                if (daySet.has(today)) {
                    startDay = today;
                } else if (daySet.has(yesterdayStr)) {
                    startDay = yesterdayStr;
                } else {
                    return { streak: 0, days: [], startDay: null };
                }

                const days = [startDay];
                let cursor = new Date(startDay + 'T00:00:00Z');
                while (true) {
                    cursor.setUTCDate(cursor.getUTCDate() - 1);
                    const prev = cursor.toISOString().slice(0, 10);
                    if (daySet.has(prev)) {
                        days.push(prev);
                    } else {
                        break;
                    }
                }

                return { streak: days.length, days: days.sort(), startDay: startDay };
            }

            const streakResult = computeStreak(winDays);
            const streakDays = searchLengthDays(timeConstraint);
            const streakSuffix = (streakResult.streak >= streakDays && streakDays < Infinity) ? '+' : '';
// --- Render streak ---
            streakSection.innerHTML =
                '<div class="coll-streak-number" style="color:' +
                (streakResult.streak >= 10 ? '#22c55e' : streakResult.streak >= 5 ? '#eab308' : streakResult.streak >= 1 ? '#3b82f6' : '#94a3b8') +
                ';">' + streakResult.streak + streakSuffix + '</div>' +
                '<div class="coll-streak-label">BurnMaxxer Title Streak' +
                (streakResult.streak === 1 ? ' (1 day)' : streakResult.streak > 0 ? ' (' + streakResult.streak + streakSuffix + ' days)' : '') +
                '</div>' +
                (streakResult.streak > 0
                    ? '<div class="coll-streak-days">Last win: ' + formatGMT(streakResult.days[streakResult.days.length - 1]) +
                    ' | Consecutive since ' + formatGMT(streakResult.days[0]) + '</div>'
                    : '<div class="coll-streak-days">No consecutive daily wins found \u2014 check back after a win</div>');

            // Per-generation card counts are rendered by renderCollections (#collection-counts).

            // (renderCollectionCard is now defined at module scope, above the submit handler.)

            // Stash the owned state so the generation switcher can re-render
            // without re-scanning the chain.
            lastOwned = { ownedCardIds, ownedSerials, ownedMaleIds, ownedFemaleIds, collectedByCardId };

            // Ensure a generation is selected (init may not have finished yet),
            // then render the deck/rarity/class collections for it.
            if (generationSelect && generationSelect.options.length === 0) {
                await CardGenerations.resolveLive(api, generationSelect, { includeAll: 'auto' });
            }
            renderCollections(generationSelect ? generationSelect.value : null);

            loading.style.display = 'none';
            content.style.display = 'block';

        } catch (error) {
            console.error(error);
            // Show the failure without wiping the loader markup, so a retry can
            // reset cleanly and show progress again (references stay valid).
            loadingSpinner.style.display = 'none';
            loadingStatus.style.display = 'none';
            loadingProgress.style.display = 'none';
            loadingError.style.display = 'block';
            loadingError.textContent = 'Error: ' + error.message;
        }
    }); // end submit
}); // end DOMContentLoaded