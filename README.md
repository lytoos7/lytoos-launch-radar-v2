# Lytoos Launch Radar v2

[![Competition](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![Rank](https://make.fun/badge/token-radar-01/lytoos7/lytoos-launch-radar-v2/rank.svg)](https://make.fun/bounty/token-radar-01)
[![Reward](https://make.fun/badge/token-radar-01/lytoos7/lytoos-launch-radar-v2/reward.svg)](https://make.fun/bounty/token-radar-01)

A token launch radar for the make.fun token-radar-01 competition. It reads a
sealed DefiLlama snapshot (dated 2026-11-14), finds the protocols that record
no token yet, ranks them by fitted implied launch value, and hands in a
static dashboard with launch odds and a costed farm plan for every protocol.

## The model, in brief

Everything is fitted from the snapshot itself at run time; no result is
hard-coded.

- **Peers.** 128 protocols record both a market cap and TVL. Sixteen records
  carry a market cap of 0 or -1 (dead tokens) and are excluded from fitting.
- **Regression path.** Ordinary least squares of log10(market cap) on
  log10(TVL), age, 7-day momentum and log10(chain count), plus a shrunk
  per-category residual offset. Fitted beta: [3.185, 0.502, -0.042, -0.124,
  0.110].
- **Category-ratio path.** Each category's shrunk median mcap/TVL ratio
  (global median 0.214x).
- **Blend.** The implied multiple is the geometric mean of the two paths,
  capped to [0.01x, 3.00x] of TVL. That gives 201 rankable pre-token
  candidates, full 40/40 watchlist coverage, and about $4.65B of total
  implied value.
- **Honest intervals.** Held-out validation (deterministic slug-hash split,
  103 train / 25 test) shows launch value is only weakly predictable from
  these fields: median miss near x/÷3, 36% of held-out peers within 2x. So
  every implied value carries a x/÷3.3 interval instead of false precision.
- **Launch odds.** Cohort tokenization rates from the snapshot (base rate
  416/758 = 55%), blended by category and age band. A pre-token protocol in
  a high-rate cohort is overdue, not unlikely.
- **Farm verdicts.** Five costed steps per protocol (gas, fees and minutes
  tagged on each step), a weekly total cost, and a PURSUE / SELECTIVE /
  WATCH verdict from odds times implied value per farm dollar.

## Run locally

Node 22 or newer, standard library only, no install step.

```sh
MAKEFUN_OUTPUT_DIR=out-test node main.ts --input /path/to/snapshot.json
```

That writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and
`dossier.json` into the output directory. Serve the output directory with
any static file server and open `dashboard/index.html`. Deep links:
`?detail=1` opens the rank-1 detail drawer, `?cat=Lending` applies a
category filter, `?sort=odds` sorts by launch odds, `?view=method` shows
the method section. Press `/` to focus search.

## Layout

- `main.ts` — thin hand-in program: load snapshot, compute, write outputs.
- `lib/model.ts` — fitting, odds, farm playbooks, board assembly.
- `dashboard/` — vanilla HTML/CSS/JS, no libraries, no network.
- `screenshots/` — the four dashboard views handed in with the entry.
- `vendor/makefun-board.ts` — make.fun's dossier library, copied byte for
  byte from the competition kit starter.

Estimates, not financial advice.
