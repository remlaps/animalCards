/**
 * image-chksum.js
 *
 * Shared SHA-256 image-integrity primitive for animalCards.
 *
 * A card pins the SHA-256 of its image bytes (`card.chksum`). The runtime image
 * loader (blockchain-api.js) hashes every downloaded or cached image and refuses
 * any whose digest does not match the pinned value. This module IS that digest
 * + comparison — extracted so the browser and the Node test suite exercise the
 * exact same code (nothing to keep in sync / no drift), mirroring how
 * card-resolver.js is shared.
 *
 * UMD: loads as a plain <script> (global `ImageChksum`) and via
 * `require('./image-chksum')` in Node. Only the SHA-256 primitive differs:
 *   - browser: crypto.subtle.digest('SHA-256', bytes)
 *   - Node:    require('crypto').createHash('sha256').update(bytes)
 *
 * API (all async, return Promises):
 *   sha256Hex(input)            -> lowercase hex SHA-256 of input
 *   matches(input, expectedHex) -> true when input hashes to expectedHex, or
 *                                  when expectedHex is empty/absent (nothing
 *                                  pinned); false on mismatch (reject)
 *   `input` may be a Blob/Response-like (has .arrayBuffer()), an ArrayBuffer,
 *   or a Uint8Array / Buffer / typed-array view.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        // Node / CommonJS
        module.exports = factory(require('crypto'));
    } else {
        // Browser — expose a global
        root.ImageChksum = factory(null);
    }
}(typeof self !== 'undefined' ? self : this, function (nodeCrypto) {

    function bytesToHex(u8) {
        var hex = '';
        for (var i = 0; i < u8.length; i++) {
            hex += ('0' + u8[i].toString(16)).slice(-2);
        }
        return hex;
    }

    // Normalise the supported input types to a Uint8Array.
    async function toBytes(input) {
        if (input == null) throw new Error('image-chksum: missing input');
        if (typeof input.arrayBuffer === 'function') {          // Blob / Response-like
            return new Uint8Array(await input.arrayBuffer());
        }
        if (input instanceof Uint8Array) return input;          // Buffer & Uint8Array
        if (typeof ArrayBuffer !== 'undefined' && input instanceof ArrayBuffer) {
            return new Uint8Array(input);
        }
        if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(input)) {
            return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
        }
        throw new Error('image-chksum: unsupported input type');
    }

    async function sha256Hex(input) {
        var bytes = await toBytes(input);
        if (nodeCrypto) {
            return nodeCrypto.createHash('sha256').update(bytes).digest('hex');
        }
        if (typeof crypto === 'undefined' || !crypto.subtle) {
            throw new Error('image-chksum: crypto.subtle unavailable');
        }
        var digest = await crypto.subtle.digest('SHA-256', bytes);
        return bytesToHex(new Uint8Array(digest));
    }

    // True when `input` hashes to `expectedHex`. An absent expected checksum
    // means "nothing pinned" -> true. A wrong expected value -> false (reject).
    async function matches(input, expectedHex) {
        if (!expectedHex) return true;
        var expected = String(expectedHex).toLowerCase();
        var got = await sha256Hex(input);
        return got === expected;
    }

    return { sha256Hex: sha256Hex, matches: matches };
}));
