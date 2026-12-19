# ADR 0007 — On-chain card claims as a singly-linked custom_json list

**Status:** Proposed
**Date:** 2026-12-18

## Context
Players can already *derive* which cards they own from burn history. To "claim" a card is to
register that ownership explicitly and on-chain, in a form that can later anchor trades
(ADR 0005) without trusting any single database. Steem exposes no card-specific ledger, so a
claim must be a plain signed `custom_json`.

Two hard constraints drive the design:
1. Account-history results are not stable between API endpoints (ordering / pruning), so a
   claim cannot rely on array indexes or RPC-specific sequence numbers.
2. Ownership is a *derived* fact (ADR 0004), so a claim is only meaningful if a reader can
   independently verify that its signer actually earned the card.

## Decision
- A **claim** is a `custom_json` op `id: "animalcards_claim"`, signed by the claimant's
  **posting** authority (`required_posting_auths`), with a versioned payload:

  ```jsonc
  { "v": 1, "action": "claim_card", "card_id": 42, "serial": "112104513.0",
    "prev": { "block_number": 110000000, "tx_index": 2 } }   // null for the first claim
  ```

- Claims form a **singly-linked list**: each claim's `prev` points to the *previous* claim's
  **block number + transaction index** (its authoritative on-chain location), not to an
  account-history sequence. The head is the newest claim; the list is walked by following
  `prev` pointers via `get_block`/`trx_num`.
- **Owner-only + claim-once are enforced on read.** A reader re-derives ownership
  permissionlessly (`fetchBlockBurns` + `deriveBurnAwards` under `award_mode`) and rejects any
  claim whose signer is not a derived owner of its serial, keeping only the earliest valid
  claim per serial.
- Broadcasting uses **Steem Keychain** (posting key). Keychain returns only the tx id — the
  reference block it signs with is *not* the inclusion block — so the authoritative block/tx
  location is re-read from account history (`waitForClaim`), never taken from the broadcast
  callback.

## Consequences
- The linked list is portable across API endpoints because every pointer is a block + tx index.
- A forged claim (wrong signer, or a serial the signer never won) is *provably invalid* to any
  honest reader, matching ADR 0004's "only the derived owner may claim."
- Verification cost is O(burns in each claimed block) — acceptable for small claim counts; a
  reference indexer (ADR 0005) would make it O(1) but is out of scope.

## Open questions / known limitations
- **Client-side only.** A malicious *modified client* can skip verification; full trust needs a
  trusted verifier/indexer (tail of ADR 0005).
- **Card-instance identity is still `serial` only** — ADR 0003's proposed
  `tokenId = SHA-256(serial:seed)` is not yet stored, so duplicate burns of the same asset in
  one block are not distinguishable by the claim. Tracked by ADR 0003.
- Raw posting-key signing (no Keychain) is not implemented.
- Equal-top-burner ties have no unique owner and are conservatively not claimable.