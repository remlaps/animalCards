/**
 * ownership.js
 *
 * History-free pieces of the on-chain transfer/burn memo protocol.
 *
 * A card is minted by a `transfer` to `null` (a burn). Its collector/owner is
 * normally the burner, but a recognized `ac` directive in the transfer memo can
 * re-attribute the newly minted card (a "gift"), and — once the full
 * ownership/transfer layer is implemented — transfer or burn existing cards.
 *
 * This module implements ONLY the history-free components:
 *   - parseMemoIntent(memo)                   grammar for `ac` directives
 *   - isCommandActive(command, block, config) per-command activation window
 *   - resolveMintOwner(burner, memo, block, config)
 *                                             owner of a freshly minted card
 * (Transfer/burn of existing cards need an ownership registry and are deferred.)
 *
 * Activation is per command: config.transfer_protocol.commands[name] =
 * { start_block, end_block } (inclusive). An undeclared command is inactive.
 * Roll out a new command by declaring it with a future start_block; retire one
 * with an end_block. (transfer_protocol.schema is a declarative grammar
 * version — the grammar itself stays append-only/back-compatible.)
 *
 * Directive grammar (case-insensitive, whitespace-separated after `ac`; the
 * account name is lowercased):
 *   ac @alice              -> gift      (the new card belongs to @alice)
 *   ac @alice 1234.0       -> transfer  (existing card -> @alice; deferred)
 *   ac burn 1234.0         -> burn      (destroy existing card; deferred)
 * Anything else is not a directive and is treated as an ordinary burn.
 *
 * UMD module: browser global `Ownership`, Node via `require('./ownership.js')`.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        // Node / CommonJS
        module.exports = factory();
    } else {
        // Browser — expose a global
        root.Ownership = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    // Steem account names: start with a letter, 3-16 chars of [a-z0-9.-].
    var ACCOUNT_RE = /^[a-z][a-z0-9.-]{2,15}$/;
    // Card display serial: "<block>.<asset>" or "<block>.<asset>.<trxInBlock>".
    var SERIAL_RE = /^\d+\.\d+(\.\d+)?$/;

    // Parse an `ac` memo directive. Returns { type, account, serial } or null.
    //   type: 'gift' | 'transfer' | 'burn'
    function parseMemoIntent(memo) {
        if (typeof memo !== 'string') return null;
        var text = memo.trim().toLowerCase();
        if (!text) return null;
        var parts = text.split(/\s+/);
        if (parts[0] !== 'ac') return null;

        // ac @name  -> gift
        if (parts.length === 2 && parts[1].charAt(0) === '@') {
            var g = parts[1].slice(1);
            if (ACCOUNT_RE.test(g)) return { type: 'gift', account: g, serial: null };
            return null;
        }
        // ac @name SERIAL  -> transfer
        if (parts.length === 3 && parts[1].charAt(0) === '@') {
            var t = parts[1].slice(1);
            if (ACCOUNT_RE.test(t) && SERIAL_RE.test(parts[2])) {
                return { type: 'transfer', account: t, serial: parts[2] };
            }
            return null;
        }
        // ac burn SERIAL  -> burn
        if (parts.length === 3 && parts[1] === 'burn') {
            if (SERIAL_RE.test(parts[2])) return { type: 'burn', account: null, serial: parts[2] };
            return null;
        }
        return null;
    }

    // True when a given command is active at `block`, per
    // config.transfer_protocol.commands[command]: { start_block, end_block }
    // (inclusive; start_block null = from the beginning, end_block null = forever).
    // An undeclared command (or missing transfer_protocol) is inactive.
    function isCommandActive(command, block, config) {
        var tp = (config && config.transfer_protocol) || null;
        if (!tp || !tp.commands) return false;
        var win = tp.commands[command];
        if (!win) return false;
        if (win.start_block != null && block < win.start_block) return false;
        if (win.end_block != null && block > win.end_block) return false;
        return true;
    }

    // Owner of a freshly minted card: the burner, or the gift account when the
    // memo is a gift directive and the `gift` command is active at `block`.
    // Transfer/burn directives (deferred) and unrecognized memos fall through.
    function resolveMintOwner(burner, memo, block, config) {
        var intent = parseMemoIntent(memo);
        if (intent && intent.type === 'gift' && isCommandActive('gift', block, config)) {
            return intent.account;
        }
        return burner;
    }

    // True when an account created at `createdIso` existed at burn time
    // `burnTimestampIso` (both UTC "YYYY-MM-DDTHH:MM:SS" strings). A missing or
    // unparseable value is treated as "did not exist".
    function existedAt(createdIso, burnTimestampIso) {
        if (!createdIso || !burnTimestampIso) return false;
        var c = Date.parse(String(createdIso) + 'Z');
        var b = Date.parse(String(burnTimestampIso) + 'Z');
        if (isNaN(c) || isNaN(b)) return false;
        return c <= b;
    }

    // Like resolveMintOwner, but a gift is honored only if the recipient account
    // existed at the burn block (block-anchored existence check). `recipientCreated`
    // maps accountName -> ISO `created` string for accounts that exist; a missing
    // entry, or a recipient created after the burn, falls back to the burner.
    function resolveMintOwnerAt(burner, memo, block, config, burnTimestampIso, recipientCreated) {
        var owner = resolveMintOwner(burner, memo, block, config);
        if (owner !== burner) {
            var created = recipientCreated ? recipientCreated[owner] : null;
            if (!existedAt(created, burnTimestampIso)) return burner;
        }
        return owner;
    }

    return {
        parseMemoIntent: parseMemoIntent,
        isCommandActive: isCommandActive,
        resolveMintOwner: resolveMintOwner,
        existedAt: existedAt,
        resolveMintOwnerAt: resolveMintOwnerAt
    };
}));
