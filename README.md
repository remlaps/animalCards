# Animal Cards — BurnMax Card Distribution

A blockchain-based leaderboard and portfolio search for wildlife cards collected through
BurnMaxxing. Winners are derived deterministically from block hashes and their
rewards are resolved to a card defined in `cards-config.json`.

## Project Files

| File | Purpose |
|------|---------|
| `index.html` | Landing page |
| `search.html` / `search.js` | Look up an account's collected cards |
| `leaderboard.html` / `leaderboard.js` | Top burners and the cards they won |
| `collections.html` / `collections.js` | Account collections — BurnMaxxer streak, rarity sets, and class sets |
| `blockchain-api.js` | STEEM API wrapper + network methods; delegates card resolution to `card-resolver.js` |
| `card-resolver.js` | **The deterministic card-resolution algorithm** — single source of truth shared by the browser (`blockchain-api.js`) and the `resolve-card.js` CLI |
| `image-chksum.js` | **Image checksum primitive** — SHA-256 digest + match check used to pin each card's image; shared by the browser image loader (`blockchain-api.js`) and the test suite |
| `cards-config.json` | **The card catalogue — the only file you edit to add/change cards** |
| `validate-cards.js` | Config sanity checker — run `node validate-cards.js` before changing cards |
| `chksum-cards.js` | Image-integrity tool — pins each card's image `chksum` (SHA-256 of the image bytes). Run `node chksum-cards.js [--generation <name>]` to populate, `--check` to verify |
| `resolve-card.js` | CLI to verify block/card assignments — run `node resolve-card.js <blockNumber>` |
| `difficulty.js` | **RABD (rarity-adjusted burn difficulty)** — computes per-rarity minimum burns & cascade thresholds. Shared by the browser (`blockchain-api.js`) and `resolve-card.js` |
| `style.css` | Shared styling |
| `vaas.js` / `vaas.css` | Drop-in VAAS (Visibility as a Service) ticker — a themeable widget that rotates `@null` burn posts and promo/broadcast transfers. |

## Visibility as a Service (VAAS)

Every page mounts the shared, themeable **VAAS** widget (developed separately in the
[`vaas`](https://github.com/remlaps/vaas) repo). It polls the Steem chain in real time and rotates between
two kinds of content:

- **Null-beneficiary posts** — posts whose `comment_options` route a cut to the
  `null` account (authors "burning" a portion of rewards), shown only when the
  author passes quality gates (rep > 45, followers > 20, median follower rep > 35).
- **Promotional transfers / vanity broadcasts** — transfers to `null` with a
  non-blank memo, age-weighted and SBD-normalized to STEEM.

Selection uses a weighted, age-decayed random draw (weight halves ~every hour,
items expire after ~1 day), rotates the displayed item on a ~90 s wall-clock
cadence, and the border heat-scale reflects the burn percentage. All three pages
mount the widget with `scope: 'origin'` so they share one persisted widget state
— the ticker stays consistent when you navigate between Home, Leaderboard, and
Portfolio Search. The widget adopts animalCards' glass design tokens via a small
`theme` override passed to `VAAS.init()`. See the `vaas` repo's `README.md` for
the full API and theming guide.


## How Cards Are Distributed (the short version)

For every winning block+asset a `serial` (e.g. `1234.0` for STEEM, `1234.1` for SBD)
is hashed with the block hash to produce a deterministic integer. (When several burns
share a block+asset, the unique top burner keeps this `block.asset` serial; each
non-winner's **display** serial appends its transaction index, e.g. `1234.0.3`, so
loser serials are unique and visibly marked. The draw still uses `block.asset`.) The
algorithm then:

1. **Picks a class** from `class_weights` (must sum to 100).
2. **Picks a rarity slot from a fixed pool** shared by every class. The slot counts
   come from `slot_layouts` in `cards-config.json`. The entry with the highest
   `block` that is ≤ the winning block applies, so layouts are **append-only**:
   | Rarity | Slots @ block 0 | Slots @ 2026Q4 (block 112493991) |
   |--------|-----------------|----------------------------------|
   | Common | 8 | 12 |
   | Rare | 3 | 5 |
   | Epic | 2 | 4 |
   | Legendary | 2 | 4 |
   | Mythic | 1 | 3 |
   | **Total** | **16** | **28** |

   Each slot is then **weighted by its rarity's multiplier** (`Common` 16,
   `Rare` 8, `Epic` 4, `Legendary` 2, `Mythic` 1). A Common slot is chosen 16×
   as often as a Mythic slot and 2× as often as a Rare slot. Total weight =
   8·16 + 3·8 + 2·4 + 2·2 + 1·1 = **165** for the block-0 layout, and
   12·16 + 5·8 + 4·4 + 4·2 + 3·1 = **259** for the 2026Q4 layout. This is the
   **second dimension of scarcity**: more species exist at lower rarities (the
   slot counts), *and* lower-rarity slots are more likely to be chosen (the
   weighting).

3. **Picks the card** that fills the chosen slot at the winning block. Each card
   declares the rarity slot it occupies (`slot`) and the block window during which it
   is awarded (`start_block`/`end_block`, both inclusive; omit for "always active").
   If no card is active for that slot at the winning block, the class's generic card
   wins. An empty slot keeps its rarity's weight, so unfilled generations keep feeding
   the generic card until a card is added.

Because `slot` is the **stable identity** (not `card_id`), a species can be "replaced"
by a new generation that reuses the same `slot` for a later block window — the old card
is **never deleted**, so owners who won it keep it forever.

Rarity is shown on the site as derived from the slot position.

---

## Rarity-Adjusted Burn Difficulty (RABD)

RABD lets each rarity be independently **gated by a minimum burn threshold**, so scarce
cards stay scarce. When the winning burn is below its rarity's minimum, the award
**cascades** down to the next rarity whose minimum it clears — a winner always gets
*something* that matches what they paid. Only when the burn clears **no** rarity's
minimum is the result a permanent generic. Combined this is the answer to the
"too many cards from BurnMaxxing titles" problem: instead of every block+asset
minting freely, each rarity has its own demand-tuned threshold.

Everything is deterministic and fully computable from the chain:

- **`rarity_difficulty` config** — an optional block in `cards-config.json`. When
  absent, or when `enabled_block` is `null`, minimum gating is **off** and nothing
  changes (fully backward compatible). Set `enabled_block` to a future block to
  switch it on from that block **forward** — cards already issued are never touched.
- **Base minimums** — each rarity has `base_min_burn_steem` and `base_min_burn_sbd` floors
  (the never-below minimum burn for cards of this rarity), set once in the root
  `rarities` config. Below them you cannot hold that rarity. After activation
  these are **immutable**.
  The minimum burn values must be **non-decreasing** from Common to Mythic for each
  asset: Common ≤ Rare ≤ Epic ≤ Legendary ≤ Mythic. Equal values across tiers are
  allowed. Setting a lower tier higher than an upper tier causes nonsensical cascade
  results — the validator (`validate-cards.js`) rejects non-monotonic configs as errors.
  All five rarities (`Common`, `Rare`, `Epic`, `Legendary`, `Mythic`) must be declared in
  `rarities`, each with **both** `base_min_burn_steem` and `base_min_burn_sbd`; an omitted
  tier or asset would default to a 0 floor in the resolver while escaping the monotonicity
  check, so the validator rejects a config that leaves any tier or asset out.
- **Schedule `base_min_burns`** — the schedule can raise a rarity's tiered floor
  for both assets via per-rarity `base_min_burns_steem` and `base_min_burns_sbd`,
  falling back to the root values. Once activated, this is the **only** per-rarity
  tuning knob. Append-only after activation — always add new milestones, never
edit past ones.
  The **effective** minimums at any block (milestone values merged with root
  defaults) must also be non-decreasing across rarity tiers.
- **Cascading slot** — when an award drops to a lower rarity, its slot within that
  rarity = `globalSlotPick % bandWidth` (deterministic; equals the original
  within-band slot for the resolved rarity).

The **effective minimum** for a rarity at a block is:

```
scheduleFloor(conf, rarity, blockNum)
```

where `scheduleFloor` returns the most recent schedule milestone's
`base_min_burns_steem[rarity]` / `base_min_burns_sbd[rarity]`, falling back to
root `rarities[rarity].base_min_burn_steem` / `base_min_burn_sbd`.
Returns 0 when `enabled_block` is null or the block is before it.

### Generic card reasons

A generic card now carries a `generic_reason` so the UI can tell the two kinds apart:

| `generic_reason` | Meaning |
|------------------|---------|
| `unreleased` | A species WILL fill this slot eventually — the card is a placeholder. |
| `below_minimum` | The burn cleared no rarity's minimum — a species card is NOT on the horizon. Burn more to collect one. |

---

## Verifying Block/Card Assignments (CLI)

`node resolve-card.js <blockNumber>` reports the **slot**, **species**, and
**rarity** connected to a block. A block number alone isn't enough to determine
the card — the deterministic hash also depends on the winning burn's transaction
id (used as the "block hash") and the asset (STEEM `.0` / SBD `.1`). The tool
therefore either:

- **Auto-fetches** that block's burn winners from the Steem chain (no extra
  arguments needed), or
- resolves **locally** when you pass the winner's transaction id with
  `--trx-id <txid>` (optionally `--asset STEEM|SBD`, which defaults to STEEM).
  Add `--amount <number>` to apply the RABD minimum gates when resolving
  locally; without it, the local resolution is uncapped (no difficulty applied).

Examples:

```sh
node resolve-card.js 108735091                     # auto-fetch, both assets
node resolve-card.js 108735091 --asset SBD         # auto-fetch, SBD only
node resolve-card.js 108486823 --trx-id <txid>     # local, STEEM (no network)
node resolve-card.js 108486823 --trx-id <txid> --json   # JSON output
node resolve-card.js 109400012 --trx-id <txid> --amount 0.02 --asset SBD   # local, SBD (RABD applied)
```

Both the CLI and the site (`blockchain-api.js`) use the same `card-resolver.js`
module, so they always agree. Auto-fetch paginates the `null` account history
backward, so very old blocks may be slow.

---

## Maintaining `cards-config.json`

### Config structure

```jsonc
{
  "class_weights": {
    "Bird": 34,
    "Fish, Mollusk & Crustacean": 16,
    "Mammal": 34,
    "Reptile & Amphibian": 16
    // MUST sum to 100
  },
  "beneficiaries": {
    // Suggested photographer beneficiary % by rarity (used for the tooltip on photo credits)
    "Common": 1,
    "Rare": 2,
    "Epic": 4,
    "Legendary": 8,
    "Mythic": 16
  },
  "rarity_difficulty": {
    // Optional minimum-burn gating. enabled_block null = off (backward compatible).
    "enabled_block": null,
    "schedule": [
  { "block": 400000000, "base_min_burns_steem": { "Rare": 0.002, "Epic": 0.004, "Legendary": 0.008, "Mythic": 0.016 }, "base_min_burns_sbd": { "Rare": 0.002, "Epic": 0.004, "Legendary": 0.008, "Mythic": 0.016 } }
],
    "rarities": {
      "Common":    { "base_min_burn_steem": 0.001, "base_min_burn_sbd": 0.001 },
      "Rare":      { "base_min_burn_steem": 0.001, "base_min_burn_sbd": 0.001 },
      "Epic":      { "base_min_burn_steem": 0.001, "base_min_burn_sbd": 0.001 },
      "Legendary": { "base_min_burn_steem": 0.001, "base_min_burn_sbd": 0.001 },
      "Mythic":    { "base_min_burn_steem": 0.001, "base_min_burn_sbd": 0.001 }
    }
  },
  "cards": [
    {
      "card_id": 7,          // unique, never changed after release
      "species": "Turkey Vulture",
      "class": "Bird",
      "rarity": "Common",    // Common | Rare | Epic | Legendary | Mythic | Generic
      "slot": 0,             // 0-based index within this rarity's slot band (0..11 Common in 2026Q4)
      "start_block": null,   // inclusive; null = active from the beginning
      "end_block": null,     // inclusive; null = active forever
      "image_url": "https://...png",
      "chksum": "<64-char lowercase hex SHA-256 of the image bytes>",  // pins the displayed image
      "is_generic": true,    // only for the per-class generic placeholder cards
      "generation": "unstable-test",
      "photo_credit": "remlaps"
    }
  ]
}
```

The optional `beneficiaries` object maps each rarity to a suggested photographer
beneficiary percentage. It is used to build the tooltip shown on card photo credits
(saying e.g. "1% for common species, …"). To change the suggested percentages, edit
this one map — no code changes needed.

### Card fields

| Field | Required | Notes |
|-------|----------|-------|
| `card_id` | ✅ | Unique integer. Never change or reuse it after a card is released. |
| `species` | ✅ | Display name. |
| `class` | ✅ | Must match one of the keys in `class_weights`. |
| `rarity` | ✅ | One of `Common`, `Rare`, `Epic`, `Legendary`, `Mythic`, or `Generic`. |
| `slot` | ✅ (non-generic) | 0-based index within the rarity's slot band, where the band width comes from the active generation's `slot_layouts` entry (block 0: Common 0–7, Rare 0–2, Epic 0–1, Legendary 0–1, Mythic 0; 2026Q4: Common 0–11, Rare 0–4, Epic 0–3, Legendary 0–3, Mythic 0–2). The **stable identity** a card occupies. |
| `start_block` | ⬜ | First awardable block (inclusive). Omit/null = active from the beginning. |
| `end_block` | ⬜ | Last awardable block (inclusive). Omit/null = active forever. |
| `image_url` | ✅ | Card image. |
| `chksum` | ⬜ | SHA-256 (lowercase hex) of the image bytes at `image_url`. Pins the *image* so the hosting URL can change without changing what's displayed. Populate per generation with `node chksum-cards.js --generation <name>`. |
| `generation` | ✅ | Release batch label (e.g. `gen-1`, `gen-2`). |
| `photo_credit` | ✅ | Photographer credit. |
| `is_generic` | only on generic cards | `true` for the per-class placeholder card. |

### How the slot-to-card mapping works

A card's **`slot`** is its stable identity — the 0-based position within its rarity's
fixed slot band for its generation's layout (block 0: Common 0–7, Rare 0–2, Epic 0–1,
Legendary 0–1, Mythic 0; 2026Q4: Common 0–11, Rare 0–4, Epic 0–3, Legendary 0–3,
Mythic 0–2). At a given
block, the slot resolves to the card whose `[start_block, end_block]` window contains
that block. Current Bird **Common** cards:

| Common slot | Card | Window |
|-------------|------|--------|
| 0 | Turkey Vulture | forever |
| 1 | American Robin | forever |
| 2 | Red-tailed Hawk | forever |
| 3 | Gray Catbird | forever |
| 4 | Northern Cardinal | forever |
| 5 | Blue Jay | forever |
| 6 | White-breasted Nuthatch | forever |
| 7 | Black Vulture | forever |
| 8 | House Sparrow | block ≥ 112493991 |
| 9 | Northern Mockingbird | block ≥ 112493991 |
| 10 | European Starling | block ≥ 112493991 |
| 11 | European Goldfinch | block ≥ 112493991 |

Every slot — filled or empty — carries the same per-slot weight **within its rarity**
(e.g. every Common slot is weight 16). Changing one card's window never touches
other slots, so unrelated past winners are undisturbed.

### Current batch: 2026Q4 (cards #71–#118)

Every card in this batch carries `start_block: 112493991` and uses the 2026Q4
layout (28 slots). Slots are per-rarity and shared
across classes, so two classes may occupy the same slot number.

| Rarity | 2026Q4 cards (class slot) |
|--------|---------------------------|
| Common | House Sparrow (Bird 8), Northern Mockingbird (Bird 9), European Starling (Bird 10), European Goldfinch (Bird 11) |
| Rare | Grizzly Bear (Mammal 3), European Turtle Dove (Bird 3), European Roller (Bird 4) |
| Epic | Chilean Flamingo (Bird 2), Atlantic Puffin (Bird 3) |
| Legendary | Andean Condor (Bird 2), Black Crowned Crane (Bird 3) |
| Mythic | Harpy Eagle (Bird 1), Giant Panda (Mammal 1), Northern Bald Ibis (Bird 2) |

> Sample shown — the full 2026Q4 (Retrocene) batch is cards #71–#118.

The 2026Q4 layout raised Legendary from 3 to 4 slots and Mythic from 2 to 3 slots so
that Legendary slot 3 and Mythic slot 2 became addressable; Common (12), Rare (5), and
Epic (4) already had room. Update the activation block in the `slot_layouts` entry
**and** in every card's `start_block` together — they must stay in sync.

### Adding a new species (fills an empty slot)

Give it the next unused `card_id` and a `slot` that is currently empty in its rarity.
It only *fills a previously empty slot*, leaving every existing card's `slot` and
window untouched.

### Replacing a species (new generation, same slot)

**Never delete the old card.** Add a successor with the **same `rarity` + `slot`**, a
new `card_id`, and a **contiguous** window that starts right after the old one ends:

```jsonc
{ "card_id": 8,  "species": "American Robin", "slot": 1, "start_block": null, "end_block": 26672700 },
{ "card_id": 20, "species": "Say's Phoebe",   "slot": 1, "start_block": 26672701 }
```

Blocks ≤ 26,672,700 → Robin (owners keep it forever); blocks ≥ 26,672,701 → Say's
Phoebe. Run `node validate-cards.js` to catch overlapping or gapped windows for a slot.

### Editing a card's display fields

You may freely change `species`, `image_url`, `generation`, `photo_credit` — these do
**not** affect determinism. Because `image_url` is checksum-pinned (see *Image integrity*),
changing it is safe only while the bytes served still hash to the card's `chksum`; to
change the actual picture you must update `chksum` too (an intentional act). Do **not**
change a released card's `card_id`, `class`, `rarity`, or `slot` (that remaps what past
winning blocks resolve to), and do **not** narrow an existing window.

#### Male/Female designation (`reproduction`)

Each collected card is labeled **Male** or **Female** from its serial: the block number's
parity decides (odd block → Male, even → Female), ignoring the `.0`/`.1` asset suffix
(and any non-winner transaction-index suffix on the display serial).
The optional `reproduction` field on a species card controls this:

| Value | Meaning |
| --- | --- |
| *(absent)* or `"sexed"` | dioecious — gets a Male/Female label (this is the default) |
| `"unsexed"` | hermaphrodite / no distinct sexes — no label |
| `"sex-changing"` | sex-changing (direction unspecified) — no label |
| `"sex-changing-m2f"` | male→female (protandrous) — no label |
| `"sex-changing-f2m"` | female→male (protogynous) — no label |

Leave the field **out** for the normal case; `"sexed"` is accepted but not required.
`validate-cards.js` rejects any other value.

### Image integrity (`chksum`)

Each card can pin the **content** of its image with a `chksum`: the SHA-256
(lowercase hex) of the exact bytes served at `image_url`. The site verifies every
downloaded or cached image against this value before displaying it, so:

- **The hosting URL can change freely** (move to another host, or re-upload the same
  file) — the card still renders as long as the bytes match.
- **The displayed image cannot change** — if different bytes are served at the URL the
  image is refused (and any stale cache entry is evicted).

Cards without a `chksum` keep the original, unverified behavior. Populate a
generation's checksums with:

```sh
node chksum-cards.js                      # Retrocene (default)
node chksum-cards.js --generation Paleocene
node chksum-cards.js --check              # re-fetch and verify stored values
```

The Retrocene set is finalized and pinned; newer generations (e.g. Paleocene) may be
left unpinned while their photos are still being finalized — `validate-cards.js`
reports those as an aggregated warning per generation.

### Generic cards

Each class should have **one** generic placeholder card **per generation**
(`is_generic: true`, `rarity: "Generic"`, `generation: "<era>"`). It is returned whenever a
selected slot has no card active at the winning block for that block's generation. The
rarity shown for it on the site is the slot's rarity.

---

## ⚠️ CRITICAL — Determinism Warning

The deterministic mapping is driven by each card's **`slot` + block window**, not by
`card_id` ordering. The following change the card awarded for a past block and are
**permanently forbidden** once a card is released:

- ❌ Change a released card's `card_id`, `class`, `rarity`, or `slot`.
- ❌ Reuse a released card's `card_id` for a different card.
- ❌ Delete a card entirely — it removes what past winners hold.
- ❌ Narrow a card's window so a block it already resolved to moves to another card.

**Safe ways to evolve the catalogue:**

- Add a new species into a currently-empty `slot` of its rarity, with the next unused
  `card_id`.
- Replace a species with a new generation: keep the old card intact, add a successor
  with the same `rarity` + `slot` and a contiguous window that starts after the old
  one's `end_block`. Run `node validate-cards.js` to confirm the windows are clean.

---

### Rarity-adjusted difficulty (RABD) — immutability rules

Once `rarity_difficulty.enabled_block` is set and that block has passed, every field that
feeds the effective-minimum formula affects **past and future** lookups retroactively
(the site resolves any block with the *current* config). Treat it like a released card's
`slot`/`rarity`:

| ❌ Forbidden after activation | ✅ Safe |
|------------------------------|--------|
| Change any `rarities.*.base_min_burn_steem` or `base_min_burn_sbd` | Append schedule milestones with `block > enabled_block` |
| Edit/remove a `schedule` entry whose `block` has passed | |
| Reorder an existing `schedule` entry | |

`validate-cards.js` warns when an active `enabled_block` is present, reminding you to
only append future milestones.

---

## Validating the config

Run `node validate-cards.js` from the repo root after *any* change to
`cards-config.json`. It checks that `class_weights` sum to 100, `card_id`s are unique,
rarities are valid, `slot`s are inside their rarity band, and no two cards share a
`class + rarity + slot` with overlapping or non-contiguous generation windows. It also
validates any image `chksum` values (64-char lowercase hex SHA-256) and that cards
sharing an `image_url` agree on their checksum, warning (per generation) about cards
whose image has no `chksum` yet. It exits non-zero on structural errors, making it easy
to drop into CI.

## Rules of thumb

- `class_weights` must always sum to **100**.
- Give every new card a **fresh, monotonically increasing `card_id`**.
- Keep **one generic placeholder per class per generation**.
- Each non-generic card needs a `slot` inside its rarity's band and an unambiguous
  block window.
- **Never delete a card** and never remap a released card's `class`/`rarity`/`slot`/
  `card_id`.
- **Run `node validate-cards.js` after every change** to `cards-config.json`.
- Rarity values are case-sensitive: `Common`, `Rare`, `Epic`, `Legendary`, `Mythic`, `Generic`.
- A rarity can never exceed its slot band from the active `slot_layouts` entry (block 0:
  8 Common, 3 Rare, 2 Epic, 2 Legendary, 1 Mythic; 2026Q4: 12 Common, 5 Rare, 4 Epic,
  4 Legendary, 3 Mythic) **per generation**. Later generations may re-fill the same slots.
- `rarity_difficulty` is **optional**; leave `enabled_block` null to keep it off. Set it
  to a future block to enable RABD from that block forward — past cards are untouched.
