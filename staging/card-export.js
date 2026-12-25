/**
 * card-export.js
 *
 * Shared "Download as PNG" engine for animalCards.
 *
 * Cards are plain DOM elements (a wildlife photo + CSS chrome), so exporting one
 * to a blog-ready image means snapshotting the element with html-to-image
 * (vendored in vendor/html-to-image.js). This module exposes:
 *
 *   - renderCard(card, opts)    build a full card element — the single shared
 *                               renderer used by every surface (portfolio search,
 *                               leaderboard, gallery, collection exports) so the
 *                               layout and field placement never drift.
 *   - renderCollectedCard(entry) build a collected card from a resolved entry.
 *   - downloadButton(card, opts) HTML string for a per-card "PNG" button.
 *   - downloadNode(node, file)  capture a single card element to a PNG download.
 *   - downloadAll(nodes, base)  capture many cards and download them as a ZIP.
 *
 * Everything is additive and runs entirely client-side; it never touches the
 * card data or the deterministic resolution logic.
 */
(function (root) {
    'use strict';

    // Filename-safe slug: lowercase, non-alphanumerics collapse to a dash.
    function slug(s) {
        return String(s == null ? '' : s)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '');
    }

    function deckFilename(card) {
        return ['animalcard', card.class, card.species]
            .map(slug).filter(Boolean).join('-') + '.png';
    }

    function collectedFilename(card) {
        return ['animalcard', card.account, card.cls || card.class, card.species, card.serial]
            .map(slug).filter(Boolean).join('-') + '.png';
    }

    var DOWNLOAD_SVG =
        '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
        'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>' +
        '<polyline points="7 10 12 15 17 10"></polyline>' +
        '<line x1="12" y1="15" x2="12" y2="3"></line></svg>';

    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    // HTML for a compact "Download PNG" button. opts may override the filename
    // (opts.filename) or the collected-card context (opts.account/serial/cls).
    function downloadButton(card, opts) {
        opts = opts || {};
        var filename = opts.filename;
        if (!filename) {
            if (opts.kind === 'collected') {
                filename = collectedFilename({
                    account: opts.account != null ? opts.account : card.account,
                    cls: opts.cls != null ? opts.cls : (card.cls || card.class),
                    species: card.species,
                    serial: opts.serial != null ? opts.serial : card.serial
                });
            } else {
                filename = deckFilename(card);
            }
        }
        return '<button type="button" class="card-download-btn card-export-ctl" data-export ' +
            'data-filename="' + escapeHtml(filename) + '" title="Download as PNG">' +
            DOWNLOAD_SVG + '<span>PNG</span></button>';
    }
    // Make sure every card image in `node` has finished loading before capture.
    // The shared lazy loader (window.CardImages / __cardImgLazyLoad) sets img.src
    // and marks it `.loaded`; here we only wait for that to complete.
    function ensureImagesLoaded(node) {
        var imgs = Array.prototype.slice.call(node.querySelectorAll('img.card-image, img[data-src]'));
        var jobs = imgs.map(function (img) {
            if (img.getAttribute('data-src')) {
                // Force a direct load (the lazy loader only *observes* off-screen
                // images, which would leave below-the-fold cards blank on export).
                if (window.CardImages && window.CardImages.load) window.CardImages.load(img);
                else if (window.__cardImgLazyLoad) window.__cardImgLazyLoad(img);
            }
            return waitForImage(img);
        });
        return Promise.all(jobs);
    }

    // Wait until img is fully loaded (or has definitively failed), then bake it
    // into a data URL. Polls rather than using a fixed timeout so the shared
    // loader's own retry loop (exponential backoff up to 30s per attempt) gets
    // every chance to finish: a slow/hotlinked photo is never captured early.
    // The only give-up is a definitive failure (HTTP 404/410, which sets
    // dataset.state to 'error'); there is intentionally no time cap.
    function waitForImage(img) {
        return new Promise(function (resolve) {
            var finalize = function () {
                if (window.console) {
                    var s = img.currentSrc || img.src || img.getAttribute('src') || '';
                    if (img.dataset.state === 'error') console.warn('[animalCards-export] image failed (404/410):', String(s).slice(0, 60));
                    else console.log('[animalCards-export] image loaded:', String(s).slice(0, 60));
                }
                dataURLify(img).then(resolve, resolve);
            };
            var isLoaded = function () {
                return img.dataset.state === 'loaded' || (img.complete && img.naturalWidth > 0);
            };
            var isFailed = function () { return img.dataset.state === 'error'; };
            var tick = function () {
                if (isLoaded() || isFailed()) { finalize(); return; }
                setTimeout(tick, 200);
            };
            tick();
        });
    }

    // Draw a loaded image to a canvas and swap its src for an inline data URL so
    // html-to-image doesn't have to re-fetch the source (a blob:/remote URL that
    // can be slow, blocked, or revoked). Resolves regardless of outcome; on a
    // tainted canvas it leaves the original src in place.
    function dataURLify(img) {
        return new Promise(function (resolve) {
            var src = img.currentSrc || img.src || img.getAttribute('src') || '';
            if (!src || src.indexOf('data:') === 0) { resolve(); return; }
            var w = img.naturalWidth, h = img.naturalHeight;
            if (!w || !h) { resolve(); return; }
            var draw = function () {
                try {
                    var MAX = 1200;
                    var scale = Math.min(1, MAX / Math.max(w, h));
                    var canvas = document.createElement('canvas');
                    canvas.width = Math.max(1, Math.round(w * scale));
                    canvas.height = Math.max(1, Math.round(h * scale));
                    var ctx = canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                    img.src = canvas.toDataURL('image/png');
                    img.classList.add('loaded');
                    img.style.transition = 'none';
                    img.style.opacity = '1';
                    resolve();
                } catch (e) {
                    resolve();
                }
            };
            // Make sure the frame is fully decoded before drawing, so a still-
            // decoding image is never painted partially. If the bytes cannot be
            // decoded at all (corrupt/truncated), flag it and drop the source so
            // the export falls back to the placeholder instead of a broken image.
            var onUndecodable = function () {
                img.dataset.state = 'error';
                try { img.removeAttribute('src'); } catch (e) {}
                resolve();
            };
            if (typeof img.decode === 'function') img.decode().then(draw, onUndecodable);
            else draw();
        });
    }

    // Rarity → border colour + glow (kept in sync with style.css). Used to make
    // the exported PNG match the on-screen card regardless of how html-to-image
    // resolves styles.
    var RARITY_STYLE = {
        Common:    { color: '#64748b', glow: '' },
        Rare:      { color: '#3b82f6', glow: 'rgba(59, 130, 246, 0.45)' },
        Epic:      { color: '#8b5cf6', glow: 'rgba(139, 92, 246, 0.50)' },
        Legendary: { color: '#f59e0b', glow: 'rgba(245, 158, 11, 0.55)' },
        Mythic:    { color: '#ef4444', glow: 'rgba(239, 68, 68, 0.60)' },
        Generic:   { color: '#475569', glow: '' }
    };
    var EXPORT_BORDER_PX = 3;
    var EXPORT_GLOW = '0 0 16px ';
    var EXPORT_PAD_PX = 28;   // padding around the card so the glow isn't clipped
    // Canonical export geometry. Fixing the width means text always wraps at the
    // same point (the live card's width depends on the viewport / grid), and the
    // 4:3 photo box (matching the on-screen card) makes every photo the same size
    // and scale. The width is chosen so the WHOLE card's proportions match the
    // on-screen cards (4:3 photo, ~1.6:1 portrait card) instead of coming out
    // narrow and tall. A FIXED card height, together with the reserved line
    // heights in style.css, makes every exported PNG exactly the same size (no
    // card grows or clips); the height fits the tallest card (header + photo +
    // generic note + attribution + meta).
    var EXPORT_CARD_WIDTH = 480;
    var EXPORT_IMAGE_ASPECT = 4 / 3;  // standard photo box shape (matches style.css)
    var EXPORT_IMAGE_HEIGHT = Math.round((EXPORT_CARD_WIDTH - 2 * EXPORT_BORDER_PX) / EXPORT_IMAGE_ASPECT);
    var EXPORT_CARD_HEIGHT = 800;    // fixed card height (px) — identical for every export

    // Snapshot `node` to a PNG data URL. Captures an offscreen clone so the live
    // card is never mutated or reflowed. The clone gets an explicit border + glow
    // and a padded wrapper, producing a self-contained PNG with the rarity frame.
    function captureNode(node) {
        if (!window.htmlToImage) {
            return Promise.reject(new Error('html-to-image is not loaded'));
        }

        var rarity = node.getAttribute('data-rarity') || '';
        var rs = RARITY_STYLE[rarity] || { color: 'rgba(255, 255, 255, 0.12)', glow: '' };

        var clone = node.cloneNode(true);
        clone.classList.add('export-clone');
        clone.style.boxSizing = 'border-box';
        // Canonical fixed size. The width is fixed (the live card's width depends
        // on the viewport / grid) and the height is a hard height (not a minimum)
        // so every exported PNG is exactly the same dimensions; the reserved line
        // heights in style.css guarantee the content fits without clipping.
        clone.style.width = EXPORT_CARD_WIDTH + 'px';
        clone.style.height = EXPORT_CARD_HEIGHT + 'px';
        // Standard 4:3 photo box at the canonical width (matches style.css), so
        // every photo is cropped to the same size and scale.
        var imageBox = clone.querySelector('.card-image-container');
        if (imageBox) imageBox.style.height = EXPORT_IMAGE_HEIGHT + 'px';
        clone.style.background = 'linear-gradient(160deg, #1e293b 0%, #0f172a 100%)';
        clone.style.backdropFilter = 'none';
        clone.style.webkitBackdropFilter = 'none';
        clone.style.transform = 'none';
        clone.style.border = EXPORT_BORDER_PX + 'px solid ' + rs.color;
        clone.style.boxShadow = rs.glow ? (EXPORT_GLOW + rs.glow) : 'none';
        Array.prototype.slice.call(clone.querySelectorAll('.card-image')).forEach(function (img) {
            img.style.transform = 'none';
            img.style.transition = 'none';
            img.style.opacity = '1';
            // Drop images that never loaded (slow/failed) so html-to-image does not
            // try to embed an empty source and produce a corrupt PNG.
            var src = img.getAttribute('src') || img.currentSrc || '';
            if ((!src || img.dataset.state === 'error') && img.parentNode) {
                img.parentNode.removeChild(img);
                if (window.console) console.warn('[animalCards-export] dropped unusable image');
            } else if (window.console) {
                console.log('[animalCards-export] image src:', String(src).slice(0, 60));
            }
        });
        // The loading spinner / progress overlay should never appear in the export.
        Array.prototype.slice.call(clone.querySelectorAll('.card-image-status, .card-image-progress')).forEach(function (el) {
            if (el.parentNode) el.parentNode.removeChild(el);
        });

        // Padded wrapper: gives the glow room so it isn't clipped by the SVG bounds.
        var wrap = document.createElement('div');
        wrap.style.position = 'fixed';
        wrap.style.left = '-100000px';
        wrap.style.top = '0';
        wrap.style.padding = EXPORT_PAD_PX + 'px';
        wrap.appendChild(clone);
        document.body.appendChild(wrap);

        function cleanup() {
            if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
        }

        return window.htmlToImage.toPng(wrap, {
            pixelRatio: Math.max(window.devicePixelRatio || 1, 2),
            cacheBust: false,
            backgroundColor: '#0f172a',
            // The wrapper is parked off-screen to avoid flashing in the page, but
            // html-to-image copies that offset into the image — so reset the
            // position on the captured copy to render the card in-view.
            style: { position: 'static', left: '0px', top: '0px' },
            filter: function (n) {
                // Never draw the download control itself into the exported image.
                return !(n && n.classList && n.classList.contains('card-export-ctl'));
            }
        }).then(function (dataUrl) {
            cleanup();
            return dataUrl;
        }).catch(function (err) {
            cleanup();
            throw err;
        });
    }
    function downloadDataUrl(dataUrl, filename) {
        var a = document.createElement('a');
        a.href = dataUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
    }

    function downloadBlob(blob, filename) {
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
    }

    function downloadNode(node, filename) {
        return ensureImagesLoaded(node)
            .then(function () { return captureNode(node); })
            .then(function (dataUrl) { downloadDataUrl(dataUrl, filename); });
    }

    // Capture every card in `nodes` and download them as a single ZIP.
    function downloadAll(nodes, baseName, onProgress) {
        if (!window.JSZip) {
            return Promise.reject(new Error('JSZip is not loaded'));
        }
        var list = Array.prototype.slice.call(nodes);
        var zip = new window.JSZip();
        var chain = Promise.resolve();
        list.forEach(function (node, i) {
            chain = chain.then(function () {
                if (onProgress) onProgress(i + 1, list.length);
                var filename = node.getAttribute('data-export-filename') ||
                    (baseName + '-' + (i + 1) + '.png');
                return ensureImagesLoaded(node)
                    .then(function () { return captureNode(node); })
                    .then(function (dataUrl) {
                        zip.file(filename, dataUrl.split(',')[1] || '', { base64: true });
                    });
            });
        });
        return chain
            .then(function () { return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }); })
            .then(function (blob) { downloadBlob(blob, baseName + '.zip'); });
    }
    // Build a collected card (owner + serial/quantity) from a resolved entry:
    // { card, account, serials, timestamp, trx_id }. Goes through the shared
    // renderer so exported collected cards match the on-screen cards exactly.
    function renderCollectedCard(entry) {
        entry = entry || {};
        return renderCard(entry.card || {}, {
            context: 'collected',
            account: entry.account || '',
            serials: entry.serials || [],
            timestamp: entry.timestamp,
            trxId: entry.trx_id,
            meta: ['serial', 'sex', 'verify']
        });
    }

    // ---- Shared card renderer -------------------------------------------------
    // One function builds the full card DOM for every surface (portfolio search,
    // leaderboard, gallery, collection exports) so the layout can never drift.
    // Field placement is fixed everywhere:
    //   header : card number, species, class, rarity (in that order)
    //   image  : shared cardImageTag (fallback + spinner/progress + lazy loader)
    //   content: generic note (collected), attribution line
    //   meta   : chips in CARD_META_ORDER (serial/quantity, sex, time, verify, download)
    // Callers only choose which fields appear, via opts.meta / opts.context.

    // Canonical left-to-right meta order. Every surface shows a subset of these,
    // always in this order, so a given field always appears in the same spot.
    var CARD_META_ORDER = ['serial', 'sex', 'time', 'verify', 'download'];

    function verifyBadgeHtml(trxId) {
        var title = trxId ? ' title="Hash: ' + escapeHtml(trxId) + '"' : '';
        return '<span class="verify-badge"' + title + '>' +
            '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
            'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path>' +
            '<polyline points="22 4 12 14.01 9 11.01"></polyline></svg>' +
            'Verified</span>';
    }

    // Build the ordered meta chips for a card. `want` lists the meta ids to
    // include; they are always emitted in CARD_META_ORDER regardless of the
    // order requested, and each chip is omitted when its data is unavailable.
    function buildCardMeta(card, opts, ctx) {
        var want = ctx.want || [];
        function chip(id) {
            if (id === 'serial') {
                if (!ctx.count) return '';
                if (ctx.count > 1) {
                    return '<span style="font-size:0.75rem;">Quantity: <strong style="color:var(--text-primary);">' +
                        ctx.count + '</strong></span>';
                }
                return '<span style="font-size:0.75rem;">Serial: <strong style="color:var(--text-primary);">' +
                    escapeHtml(ctx.serial) + '</strong></span>';
            }
            if (id === 'sex') {
                var label = (typeof cardSexLabel === 'function')
                    ? cardSexLabel(card, ctx.serials, (typeof getSexLabels === 'function' ? getSexLabels() : null))
                    : '';
                return label ? '<span style="font-size:0.75rem; font-weight:600;">' + escapeHtml(label) + '</span>' : '';
            }
            if (id === 'time') {
                if (ctx.count > 1) return '';   // grouped copies: one timestamp would mislead
                var text = (typeof opts.timeText === 'string' && opts.timeText)
                    ? opts.timeText
                    : ((typeof formatGMT === 'function' && opts.timestamp) ? formatGMT(opts.timestamp) : '');
                return text ? '<span style="font-size:0.75rem;">' + escapeHtml(text) + '</span>' : '';
            }
            if (id === 'verify') {
                return verifyBadgeHtml(ctx.trxId);
            }
            if (id === 'download') {
                if (opts.download === false) return '';
                var kind = opts.downloadKind || (ctx.context === 'deck' ? 'deck' : 'collected');
                var dlOpts = { kind: kind };
                if (kind === 'collected') {
                    dlOpts.account = ctx.account;
                    dlOpts.serial = ctx.serial;
                    dlOpts.cls = ctx.cls;
                }
                return downloadButton(card, dlOpts);
            }
            return '';
        }
        var out = [];
        for (var i = 0; i < CARD_META_ORDER.length; i++) {
            var id = CARD_META_ORDER[i];
            if (want.indexOf(id) === -1) continue;
            var html = chip(id);
            if (html) out.push(html);
        }
        return out.join('');
    }

    // Build the full card element. See the field-placement note above.
    function renderCard(card, opts) {
        opts = opts || {};
        card = card || {};
        var context = opts.context || 'collected';
        var serials = Array.isArray(opts.serials)
            ? opts.serials.filter(function (s) { return !!s; })
            : (opts.serial ? [opts.serial] : []);
        var serial = opts.serial != null ? opts.serial : (serials[0] || '');
        var count = serials.length;
        var species = card.species || 'Card';
        var cls = card.class != null ? card.class : (card.cls || '');
        var cardId = card.card_id != null ? card.card_id : (card.cardId != null ? card.cardId : null);
        var rarity = opts.rarity != null ? opts.rarity : (card.rarity || '');
        var generation = card.generation || opts.generation || '';
        var photoCredit = card.photo_credit || opts.photo_credit || '';
        var account = opts.account != null ? opts.account : (card.account || '');
        var trxId = opts.trxId != null ? opts.trxId : (opts.trx_id != null ? opts.trx_id : card.trx_id);

        var el = document.createElement('div');
        el.className = 'tribute-card' + (opts.extraClass ? ' ' + opts.extraClass : '');
        el.setAttribute('data-rarity', rarity || '');

        var filename = opts.filename;
        if (!filename) {
            filename = (context === 'deck')
                ? deckFilename(card)
                : collectedFilename({ account: account, cls: cls, class: cls, species: species, serial: serial });
        }
        if (filename) el.setAttribute('data-export-filename', filename);

        var metaCtx = {
            context: context, cls: cls, serials: serials, serial: serial,
            count: count, account: account, trxId: trxId,
            want: opts.meta || (context === 'deck' ? ['download'] : ['serial', 'sex', 'time', 'verify', 'download'])
        };

        // ---- Pending / not-yet-released placeholder variant ----
        if (opts.isPlaceholder) {
            metaCtx.want = opts.meta || ['serial', 'time', 'verify'];
            var pMeta = buildCardMeta(card, opts, metaCtx);
            el.innerHTML =
                '<div class="card-header">' +
                    '<h3 class="card-species pending-card-species">Card Not Released Yet</h3>' +
                    '<div class="card-class">' + escapeHtml(cls) + '</div>' +
                    (rarity ? '<div class="card-rarity">' + escapeHtml(rarity) + '</div>' : '') +
                '</div>' +
                '<div class="card-image-container pending-card-image"><span class="pending-icon">\u2726</span></div>' +
                '<div class="card-content">' +
                    '<p class="card-attribution">Winner: @' + escapeHtml(account) + '</p>' +
                    (pMeta ? '<div class="card-meta">' + pMeta + '</div>' : '') +
                '</div>';
            return el;
        }

        // ---- Header (fixed order): card number, species, class, rarity ----
        var header = '<div class="card-header">' +
            (cardId != null ? '<div class="card-number">Card #' + escapeHtml(cardId) + '</div>' : '') +
            '<h3 class="card-species">' + escapeHtml(species) + '</h3>' +
            '<div class="card-class">' + escapeHtml(cls) + '</div>' +
            (rarity ? '<div class="card-rarity">' + escapeHtml(rarity) + '</div>' : '') +
        '</div>';

        // ---- Image (shared loader) + count badge when copies are grouped ----
        var badge = opts.badge != null
            ? opts.badge
            : (count > 1 ? '<span class="card-count-badge">&times;' + count + '</span>' : '');
        var image = (typeof cardImageTag === 'function') ? cardImageTag(card, { badge: badge }) : '';

        // ---- Content: generic note (collected), attribution, meta ----
        var isGeneric = !!card.is_generic;
        var genericReason = opts.generic_reason != null ? opts.generic_reason : card.generic_reason;
        var noteHtml = '';
        if (isGeneric && context !== 'deck') {
            noteHtml = '<p style="color: var(--text-secondary); font-size: 0.8rem; font-style: italic; margin-top: 0.25rem;">' +
                (genericReason === 'below_minimum'
                    ? 'The burn was below the minimum required for any species card this block, so no species card was issued.'
                    : 'A specific species will be released in the future.') +
            '</p>';
        }

        var attributionText;
        if (context === 'deck' && isGeneric) {
            attributionText = 'Generic placeholder';
        } else {
            var parts = [];
            if (context !== 'deck') parts.push('Winner: @' + escapeHtml(account));
            parts.push('Generation: ' + escapeHtml(generation || '\u2014'));
            parts.push('Photo by ' + escapeHtml(photoCredit || '\u2014'));
            attributionText = parts.join(' \u2022 ');
        }

        var attrTitle = opts.attributionTitle;
        if (attrTitle == null && context !== 'deck'
            && typeof beneficiaryTip === 'function' && typeof api !== 'undefined') {
            try { attrTitle = beneficiaryTip(api, rarity); } catch (e) { attrTitle = ''; }
        }
        var attribution = '<p class="card-attribution"' +
            (attrTitle ? ' title="' + escapeHtml(attrTitle) + '"' : '') + '>' +
            attributionText + '</p>';

        var metaHtml = buildCardMeta(card, opts, metaCtx);

        el.innerHTML =
            header + image +
            '<div class="card-content">' +
                noteHtml +
                attribution +
                (metaHtml ? '<div class="card-meta">' + metaHtml + '</div>' : '') +
            '</div>';
        return el;
    }

    // Render collected-card entries into a fixed-width offscreen container (so their
    // images load and lay out correctly), then download them as a single ZIP.
    function downloadCollectedCards(entries, baseName, onProgress) {
        if (!entries || !entries.length) return Promise.resolve();
        var container = document.createElement('div');
        container.style.position = 'fixed';
        container.style.left = '-100000px';
        container.style.top = '0';
        container.style.width = '300px';
        entries.forEach(function (entry) { container.appendChild(renderCollectedCard(entry)); });
        document.body.appendChild(container);

        function cleanup() {
            if (container.parentNode) container.parentNode.removeChild(container);
        }

        return downloadAll(container.querySelectorAll('.tribute-card'), baseName, onProgress)
            .then(function () { cleanup(); })
            .catch(function (err) { cleanup(); throw err; });
    }

    // One delegated click handler drives every "Download PNG" button on the page.
    function initDelegation() {
        document.addEventListener('click', function (e) {
            var btn = e.target && e.target.closest ? e.target.closest('[data-export]') : null;
            if (!btn) return;
            var card = btn.closest('.tribute-card');
            if (!card) return;
            var filename = btn.getAttribute('data-filename') ||
                card.getAttribute('data-export-filename') || 'animalcard.png';
            e.preventDefault();
            if (btn.disabled) return;
            btn.disabled = true;
            downloadNode(card, filename)
                .catch(function (err) {
                    console.error('animalCards export failed:', err);
                    if (typeof alert === 'function') {
                        alert('Export failed: ' + ((err && err.message) || err));
                    }
                })
                .then(function () { btn.disabled = false; });
        });
    }

    root.CardExport = {
        slug: slug,
        deckFilename: deckFilename,
        collectedFilename: collectedFilename,
        downloadButton: downloadButton,
        renderCard: renderCard,
        renderCollectedCard: renderCollectedCard,
        downloadNode: downloadNode,
        downloadAll: downloadAll,
        downloadCollectedCards: downloadCollectedCards,
        ensureImagesLoaded: ensureImagesLoaded,
        captureNode: captureNode,
        init: initDelegation
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initDelegation);
    } else {
        initDelegation();
    }
})(window);



