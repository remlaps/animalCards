# Changelog

All notable changes to animalCards are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed
- Non-winner (loser/tie) cards now show a unique display serial
  `block.asset.trxInBlock` (e.g. `112354000.0.3`) instead of the shared
  `block.asset`; the unique winner keeps `block.asset`. The draw
  (species/rarity/generation) is unchanged, so existing cards resolve identically.
- Landing-page hero greeting reworded to "Verifiable Collectibles on the Steem
  Blockchain" and the subtitle now says "collect" instead of "earn", so the copy
  no longer implies the cards (whose images are stored off-chain) are immutable.
- Site-wide terminology: user-facing copy and docs now describe cards as
  "collected" rather than "earned" (meta/OG/Twitter descriptions, loading text,
  card-export helpers, and docs).
- README corrected to the released 2026Q4 (Retrocene) values: activation block
  `112493991` (replacing the old `110611473` test placeholder), the full batch
  range #71–#118, and the 2026Q4 table marked as a representative sample.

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
