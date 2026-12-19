# ADR 0006 — Generation selection on display pages

**Status:** Accepted — implemented 2026-12-18
**Date:** 2026-12-18

## Context
Cards are grouped into named generations (`generations[]` in `cards-config.json`, with
`start_block`/`end_block` windows). A generation's cards may already exist in the catalogue
before that generation is "live" (e.g. the Paleocene set was staged while Retrocene was still
being distributed). The display pages need to (a) show one generation at a time, (b) default to
the generation currently live on-chain, and (c) avoid presenting an era before it has started.
The pages also serve different roles: Gallery/Collections/Deck are *browsing* views of the deck
and a collection; Portfolio Search is a *filter* over a specific account's resolved wins.

## Decision

**Live default.** The default generation is the one whose window contains the current chain head
(`start_block <= head <= end_block`, a null bound meaning unbounded — matching `card-resolver.js`).
If the head cannot be read (RPC failure), fall back to the newest generation.

**Hide un-started generations.** A generation appears in a switcher only once its distribution has
started: `start_block == null` (unbounded) or `start_block <= head`. A finite *future*
`start_block` hides it. Ended generations stay visible (they were distributed and remain browsable).

**Per-generation switchers (Gallery, Collections, Deck).** These default to the live generation and
offer an **"All Generations"** option **only when more than one generation is visible** (i.e. more
than one has started); when just one era is visible the option is hidden so the menu isn't
redundant. "All Generations" means the union of the *visible* (started) generations — an un-started
era is never included. On the Deck (a slot × class grid) the "All Generations" view shows each
generation's card stacked in its slot.

**Cross-generation copies are distinct cards.** The same species in different generations is a
different card — separate rows in the Search summary and separate entries in the unique view and
the Leaderboard "Cards Won" pivot.

**Portfolio Search keeps an explicit "All Generations" filter.** Search is a filter form
(Species / Class / Rarity / Generation), so its Generation control follows the same pattern as the
other filters and defaults to "All Generations". This is deliberate and differs from the
per-generation switchers above.

**Generics per generation.** Each class has a generic placeholder card **per generation**. The
resolver picks the generic whose generation window contains the winning block, so a Paleocene-era
loser/tie/empty-slot falls back to the Paleocene generic (and a Retrocene-era one to the Retrocene
generic).

**Shared implementation.** `generations.js` exposes `window.CardGenerations`
(`list`, `live`, `fill`, `resolveLive`) so the three switchers share one definition of which
generations exist, which is live, and which have started.

## Consequences
- Consistent, chain-truth default across Gallery / Collections / Deck.
- A staged-but-unlaunched era never appears in the UI until its `start_block` is reached.
- Gallery/Collections/Deck offer "All Generations" only when more than one era is visible; Search
  is always filterable (including "All").
- Generation logic is centralized, so the pages cannot drift.
- Era boundaries are config values; changing them retires/starts eras without code changes. The
  final Retrocene/Paleocene boundaries are tracked on the `retrocene-launch` branch.

## Open questions
- Should a not-yet-started era show a "launches at block N" hint instead of being fully absent?
