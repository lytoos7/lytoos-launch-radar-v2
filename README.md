# Lytoos Launch Radar v2

[![Competition](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![Rank](https://make.fun/badge/token-radar-01/lytoos7/lytoos-launch-radar-v2/rank.svg)](https://make.fun/bounty/token-radar-01)
[![Reward](https://make.fun/badge/token-radar-01/lytoos7/lytoos-launch-radar-v2/reward.svg)](https://make.fun/bounty/token-radar-01)

A deterministic, zero-dependency Node 22 TypeScript entry for the `token-radar-01` competition. Given a sealed DefiLlama protocol snapshot, it fits an empirical launch-valuation and tokenization-odds model at runtime, ranks every eligible pre-token protocol by implied launch value, generates 5-step weekly farming playbooks with explicit cost budgets, and emits a static dark-radar web dashboard plus a `makefun/dossier/v1` hand-in bundle.

## What It Does

- **Scans the sealed DefiLlama snapshot** (758 protocols as of `2026-11-14`) and excludes 16 dead-token records (`mcap_usd` of `0` or `-1`) before fitting on the remaining 128 live tokenized peers.
- **Ranks 201 eligible pre-token protocols** (`TVL >= $5M`, excluding CEXs, bridges, liquid staking/restaking, wrapped/staked names, versioned V2/V3 clones, and CEX-prefixed entries) while asserting 100% coverage of the 40-slug watchlist.
- **Produces a static, offline dashboard** (`dashboard/index.html`, `app.css`, `app.js`, powered by generated `data.js`) with search (`/` shortcut), category/chain/verdict filters, `"Most overdue"` odds sorting, a slide-over detail drawer with peer comparables and valuation breakdown bars, and a full methodology/validation audit section.

## Model Summary (`radar-3`, fitted at runtime)

1. **OLS Log-Linear Regression** of `log10(mcap_usd)` on `[1, log10(tvl_usd), age_years, momentum, log10(chain_count)]` solved via Gaussian elimination on normal equations (`age_years` imputed to peer median `2.738y`; `momentum` = `change_7d` clamped to `[-0.6, +1.5]`). Fitted coefficients on the `2026-11-14` snapshot:
   - `beta = [3.1852, 0.5023, -0.0419, -0.1244, 0.1105]`
2. **Shrunk Category Offsets & Ratios**:
   - Categories with `n >= 3` peers receive a residual offset `median(residual) * n / (n + 4)`; sparse categories receive `0`.
   - Every category receives a shrunk MCap/TVL ratio `(cat_median * n + global_median * 4) / (n + 4)` anchored to the global peer median (`0.2138x`).
3. **50/50 Log-Blend Multiple**:
   - Geometric midpoint between the shrunk category ratio and the OLS+offset implied multiple, clamped to `[0.01x, 3.0x]`, producing `implied_value_usd = round(tvl_usd * multiple)` with deterministic tie-breaking and strictly non-increasing whole-dollar ranks.
4. **Honest Held-Out Validation** (`BigInt(sha256(slug)) % 5 === 0` -> 100 train / 28 test):
   - Blend test median `|log10 error| = 0.6947` -> multiplicative uncertainty interval `x/÷4.95`
   - Within-2x hit rate: `21.4%` | Out-of-sample `R² (log10)`: `-0.2153`
   - Tokenomics (FDV/float, unlocks, narrative demand) are absent from the snapshot, so uncertainty intervals and empirical launch odds are treated as primary decision outputs rather than point-estimate false precision.
5. **Cohort Launch Odds & Triage Verdicts**:
   - Empirical tokenization rate across all `TVL >= $5M` protocols (base rate `54.9%`), combining `55%` category rate (`n >= 10`, else base) + `45%` age-band rate (`<1y`, `1-2y`, `>=2y`) + TVL scale tilt (`+10%` / `+5%` / `0%` / `-5%`), clamped to `[3%, 95%]`.
   - Calibrated triage gates separate the board into `PURSUE` (9), `SELECTIVE` (54), and `WATCH` (138).

## Running Locally

Requires Node 22+ (no `npm install`, no third-party packages, no network access):

```bash
MAKEFUN_OUTPUT_DIR=out-test node main.ts --input /path/to/snapshot.json
```

On Windows PowerShell:

```powershell
$env:MAKEFUN_OUTPUT_DIR = "out-test"
node main.ts --input C:\Users\Lenovo\makefun\token-radar-01-kit\input\snapshot.json
```

Outputs written into `MAKEFUN_OUTPUT_DIR`:

- `board.json` — ranked board contract (`{"rows": [...]}`)
- `data.js` — `window.RADAR_DATA` payload for the dashboard
- `dashboard/` — static HTML/CSS/JS dashboard copy (under 60 KB combined, zero external assets)
- `screenshots/` — four `1440x900` views (`1-board.png`, `2-detail.png`, `3-filtered.png`, `4-method.png`), each under 512 KiB
- `dossier.json` — canonical `makefun/dossier/v1` bundle generated last via `vendor/makefun-board.ts`

## Verification

Running `main.ts` twice against the same snapshot into separate directories produces byte-for-byte identical outputs across `board.json`, `data.js`, `dashboard/`, `screenshots/`, and `dossier.json`.
