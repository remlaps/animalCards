# Changelog

All notable changes to animalCards are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.1.0] - 2026-12-29

### Added
- Image integrity: each card's `image_url` can now be pinned with a SHA-256
  `chksum` (digest of the exact image bytes). The site verifies every downloaded
  or cached image against it, refusing mismatches and evicting stale cache
  entries; cards without a `chksum` keep the previous unverified behavior. New
  `chksum-cards.js` tool computes/pins checksums (`--generation <name>` to target
  a generation, `--check` to re-fetch and verify), and `image-chksum.js` (UMD)
  exposes the shared `sha256Hex()` / `matches()` used by both the browser loader
  and the test suite. The 116-card Retrocene set is pinned; Paleocene is left
  unpinned while its photos are finalized.
- Gift command for the on-chain transfer-memo protocol (history-free slice). A
  burn (`transfer` to `null`) whose memo matches `ac @account` now credits the
  newly minted card to that account instead of the burner. New UMD module
  `ownership.js` parses the `ac` memo grammar (gift `ac @account`; transfer `ac
  @account <serial>` and burn `ac burn <serial>` are parsed but deferred),
  resolves the mint owner, and gates each command behind a block window from the
  new `transfer_protocol` config (`{ schema, commands: { <name>: { start_block,
  end_block } } }`). A gift is honored only if the recipient account existed at
  the burn block (block-anchored existence check); otherwise the card stays with
  the burner. `validate-cards.js` validates the block; `test-cards.js` covers
  parsing, windows, and the existence check.
- Portfolio Search "All accounts" option: a single checkbox searches every
  account for the selected timeframe, resolving all burns via the shared engine
  and showing the full card grid (filters, sort, All/Unique views), the summary
  table, and a unique-account count — in addition to the unchanged per-account
  search.
- "Christmas Cards" collection on the Collections page: tracks the 48 cards in
  the 2026Q4 batch (card_id 71–118, `start_block` 112493991) with the same
  owned/total, sex breakdown, and PNG download as the rarity/class collections.
  `collections.js` bumped to v13.

### Changed
- `blockchain-api.js` now threads `data-chksum` onto card images and delegates
  checksum matching to `window.ImageChksum`; every page loads `image-chksum.js`
  before `blockchain-api.js` (API version bumped to v47).
- Non-winner (loser/tie) cards now show a unique display serial
  `block.asset.trxInBlock` (e.g. `112354000.0.3`) instead of the shared
  `block.asset`; the unique winner keeps `block.asset`. The draw
  (species/rarity/generation) is unchanged, so existing cards resolve identically.
- Site-wide copy refers to cards as "collected" rather than "earned" (meta/OG/
  Twitter descriptions, loading text, card-export helpers, and docs), and the
  landing-page hero reads "Verifiable Collectibles on the Steem Blockchain" with
  a "collect" subtitle — so the copy no longer implies the cards (whose images
  are stored off-chain) are immutable.
- README corrected to the released 2026Q4 (Retrocene) values: activation block
  `112493991` (replacing the old `110611473` test placeholder), the full batch
  range #71–#118, and the 2026Q4 table marked as a representative sample.
- Gift-aware ownership across the site: a gift memo re-attributes the minted card
  to the recipient.
  - Portfolio Search ("this account") shows the cards the account owns — its own
    non-gifted burns plus inbound gifts — excluding outbound gifts; the burned
    totals still reflect the account's own burns.
  - Leaderboard stays burner-credited (Titles, Weighted, STEEM/SBD, and the Cards
    Won class×rarity matrix); each burner's matrix gains a per-row "N unique
    recipient(s)" note when it gifted cards away; the Card Winners grid is
    grouped by owner with a section-level "Sent by @…" note.
  - Collections owned sets include inbound gifts and exclude outbound gifts; the
    streak counts only the account's own top-burner wins.
  - `ownership.js` is loaded before `blockchain-api.js` on the Portfolio Search,
    Leaderboard, and Collections pages.
- Card rendering is unified on one shared `CardExport.renderCard(card, opts)` in
  `card-export.js` — used by Portfolio Search, the Leaderboard "Card Winners"
  grid, the Gallery, and collection PNG exports — so field placement is identical
  everywhere: card number, species, class, and rarity in the header (in that
  order); attribution above the meta row; meta chips in a fixed order. Callers
  only choose which fields to include. The Gallery's card number sits in the
  header (matching Search/Leaderboard) rather than the meta row, and exported
  collection cards match the on-screen cards (header, card number, shared image
  loader). `card-export.js` bumped to v17, `search.js` to v46, `leaderboard.js`
  to v35.
- Regenerated the social preview (`assets/animalcard-og-1200x630.png`) and the
  standalone Bald Eagle card image (`assets/animalcard-bird-bald-eagle.png`) to
  match the standardized card layout, using the Paleocene Bald Eagle (card #141)
  photo from the `preview` branch.

### Fixed
- Portfolio Search no longer leaves the previous search's filter toolbar and a
  stale "Download [unique] (N)" button count visible after a search returns no
  cards.
- Portfolio Search caps individual-card rendering at 5,000 cards: when a search
  resolves more than that (e.g. All accounts + All Time), the grid shows the
  collapsed Unique Cards view only, hides the All Cards button, and displays a
  note explaining why — preventing the page from freezing while rendering tens of
  thousands of cards.

## [1.0.0] - 2026-12-20

### Added
- 2026Q4 species batch (cards 71–118) with the 12/5/4/4/3 slot layout and the
  updated burn-minimum schedule, activating at block 112493991.
- Generations framework (Retrocene/Paleocene), with future generations
  (Eocene–Holocene) seeded with far-future start-block sentinels.
- Card number shown on leaderboard, portfolio-search, and gallery cards.
- Fixed-size, proportional PNG export for earned and gallery cards.
- Visible RPC retry state in the search/leaderboard loaders.

### Changed
- Card header reordered: species title, class, and rarity on separate lines
  above the photo, with reserved heights so photos align.
- Gallery cards widened to match portfolio-search card size.
- Paleocene generation gated behind a far-future start block so it stays
  hidden until its activation block is set.

### Fixed
- Stalled Steem RPC calls now time out and retry (with backoff) instead of
  hanging indefinitely.
