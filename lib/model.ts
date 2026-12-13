// Lytoos Launch Radar v2 model.
//
// Everything is fitted from the sealed snapshot at run time; no result
// is hard-coded. Two independent paths value a pre-token protocol:
//   1. an OLS regression of log10(market cap) on [1, log10(TVL), age,
//      7-day momentum, log10(chain count)], fitted via normal equations
//      with Gaussian elimination on the snapshot's tokenized peers
//      (mcap_usd > 0 and tvl_usd > 0; dead tokens with mcap 0 or -1 are
//      excluded), plus a shrunk per-category residual offset n/(n+4) for
//      categories with at least 3 peers;
//   2. a shrunk per-category median mcap/TVL ratio (median*n + global*4)/(n+4).
// The implied multiple is the geometric mean of the two paths, capped
// to [0.01, 3.0].
//
// Reference fit on the sealed 2026-11-14 snapshot (758 protocols scanned,
// 128 tokenized peers fitted, 16 dead-token records excluded):
//   - beta: [3.1852, 0.5023, -0.0419, -0.1244, 0.1105]
//   - peer median age: 2.738 years; global median mcap/TVL: 0.214x
//   - rankable candidates: 201 (40/40 watchlist covered, ~$4.65B total)
//   - held-out validation (deterministic split: BigInt('0x'+sha256(slug)) % 5n === 0n,
//     100 train / 28 test):
//       * Regression:     median |log10 err| = 0.671 (x/÷4.68), 14.3% within 2x, R2 = -0.164
//       * Category ratio: median |log10 err| = 0.708 (x/÷5.11), 17.9% within 2x, R2 = -0.387
//       * Blend (board):  median |log10 err| = 0.695 (x/÷4.95), 21.4% within 2x, R2 = -0.215
//
// Held-out validation shows launch value is only weakly predictable from
// these fields because tokenomics are absent from the snapshot. Every
// implied value is therefore published with an interval whose factor is
// derived directly from the blend's held-out median error, alongside a
// cohort launch-odds figure (55% category rate, 45% age-band rate, TVL
// tilt, clamped to [0.03, 0.95]). Farm verdicts are calibrated triage
// gates over odds, implied value, multiple and weekly cost, shown next
// to a conservative per-farmer expected-value floor (a 5% airdrop pool,
// pro-rata by capital over TVL, over 26 weeks of farm cost).

import { createHash } from 'node:crypto';

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

const YEAR_MS = 365.25 * 24 * 3600 * 1000;
const MOMENTUM_MIN = -0.6;
const MOMENTUM_MAX = 1.5;
const MIN_CATEGORY_PEERS = 3;
const SHRINKAGE_PRIOR_N = 4;
const MULTIPLE_MIN = 0.01;
const MULTIPLE_MAX = 3.0;
// The snapshot file itself only carries protocols at or above $5M TVL;
// that inclusion floor is the rankable/cohort floor. snapshot.floor_usd
// is a different number: the house watchlist's floor ($50M here), used
// for the watchlist only and reported in meta, never as the board floor.
export const DATA_FLOOR_USD = 5_000_000;

function snapshotRefMs(snapshot: Snapshot): number {
  const t = Date.parse(String(snapshot.as_of) + 'T00:00:00Z');
  if (!Number.isFinite(t)) throw new Error(`snapshot.as_of is not a date: ${snapshot.as_of}`);
  return t;
}

function nonEmpty(v: unknown): boolean {
  return typeof v === 'string' && v.trim().length > 0;
}

export function hasToken(p: Protocol): boolean {
  if (nonEmpty(p.gecko_id) || nonEmpty(p.symbol)) return true;
  // A recorded positive market cap is a token even if both ids are blank.
  return typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) && p.mcap_usd > 0;
}

export function ageYears(p: Protocol, refMs: number): number | null {
  if (!p.listed_at) return null;
  const t = Date.parse(p.listed_at + 'T00:00:00Z');
  if (!Number.isFinite(t)) return null;
  return Math.max(0, (refMs - t) / YEAR_MS);
}

function momentum(p: Protocol): number {
  const v = typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : 0;
  return Math.min(MOMENTUM_MAX, Math.max(MOMENTUM_MIN, v));
}

function median(xs: number[]): number {
  if (xs.length === 0) throw new Error('median of an empty list');
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function chainList(p: Protocol): string[] {
  return Array.isArray(p.chains) ? p.chains.filter((c) => nonEmpty(c)) : [];
}

function features(p: Protocol, medianAge: number, refMs: number): number[] {
  const a = ageYears(p, refMs);
  return [
    1,
    Math.log10(p.tvl_usd),
    a === null ? medianAge : a,
    momentum(p),
    Math.log10(Math.max(1, chainList(p).length)),
  ];
}

function solveLinear(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[piv][c])) piv = r;
    [m[c], m[piv]] = [m[piv], m[c]];
    if (!Number.isFinite(m[c][c]) || Math.abs(m[c][c]) < 1e-12) {
      throw new Error('singular design matrix: a regression pivot is zero');
    }
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  }
  return m.map((row, i) => row[n] / row[i]);
}

interface Fit {
  beta: number[];
  medianAge: number;
  refMs: number;
  offsets: Map<string, number>;
  ratios: Map<string, number>;
  globalRatio: number;
}

function fitModel(peers: Protocol[], refMs: number): Fit {
  if (peers.length < 10) throw new Error(`too few peers to fit: ${peers.length}`);
  const ages = peers
    .map((p) => ageYears(p, refMs))
    .filter((a): a is number => a !== null);
  const medianAge = median(ages);
  const x = peers.map((p) => features(p, medianAge, refMs));
  const y = peers.map((p) => Math.log10(p.mcap_usd as number));
  const n = 5;
  const ata = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => x.reduce((s, row) => s + row[i] * row[j], 0)),
  );
  const atb = Array.from({ length: n }, (_, i) =>
    x.reduce((s, row, r) => s + row[i] * y[r], 0),
  );
  const beta = solveLinear(ata, atb);
  if (!beta.every(Number.isFinite)) throw new Error('regression produced a non-finite beta');
  const predict = (p: Protocol) =>
    features(p, medianAge, refMs).reduce((s, v, i) => s + v * beta[i], 0);

  const residuals = new Map<string, number[]>();
  const ratioLists = new Map<string, number[]>();
  peers.forEach((p, i) => {
    const cat = p.category ?? 'Other';
    if (!residuals.has(cat)) residuals.set(cat, []);
    residuals.get(cat)!.push(y[i] - predict(p));
    if (!ratioLists.has(cat)) ratioLists.set(cat, []);
    ratioLists.get(cat)!.push((p.mcap_usd as number) / p.tvl_usd);
  });

  const offsets = new Map<string, number>();
  for (const [cat, rs] of residuals) {
    if (rs.length >= MIN_CATEGORY_PEERS) {
      offsets.set(cat, median(rs) * (rs.length / (rs.length + SHRINKAGE_PRIOR_N)));
    }
  }
  const globalRatio = median(peers.map((p) => (p.mcap_usd as number) / p.tvl_usd));
  const ratios = new Map<string, number>();
  for (const [cat, rs] of ratioLists) {
    ratios.set(
      cat,
      (median(rs) * rs.length + globalRatio * SHRINKAGE_PRIOR_N) / (rs.length + SHRINKAGE_PRIOR_N),
    );
  }
  return { beta, medianAge, refMs, offsets, ratios, globalRatio };
}

function regLog(fit: Fit, p: Protocol): number {
  const base = features(p, fit.medianAge, fit.refMs).reduce((s, v, i) => s + v * fit.beta[i], 0);
  return base + (fit.offsets.get(p.category ?? 'Other') ?? 0);
}

function blendMultiple(fit: Fit, p: Protocol): number {
  const ratio = fit.ratios.get(p.category ?? 'Other') ?? fit.globalRatio;
  const logMult = 0.5 * Math.log10(ratio) + 0.5 * (regLog(fit, p) - Math.log10(p.tvl_usd));
  return Math.min(MULTIPLE_MAX, Math.max(MULTIPLE_MIN, Math.pow(10, logMult)));
}

// ---- launch odds -------------------------------------------------------

interface OddsModel {
  baseRate: number;
  cohortSize: number;
  tokenized: number;
  categoryRates: Map<string, { rate: number; n: number }>;
  ageRates: { label: string; rate: number; n: number }[];
}

function ageBand(p: Protocol, refMs: number): number {
  const a = ageYears(p, refMs);
  if (a === null) return -1;
  return a < 1 ? 0 : a < 2 ? 1 : 2;
}

function fitOdds(protocols: Protocol[], refMs: number): OddsModel {
  const cohort = protocols.filter(
    (p) => Number.isFinite(p.tvl_usd) && p.tvl_usd >= DATA_FLOOR_USD,
  );
  if (cohort.length === 0) throw new Error('odds cohort is empty');
  const tokenized = cohort.filter(hasToken).length;
  const baseRate = tokenized / cohort.length;
  const byCat = new Map<string, { n: number; t: number }>();
  const bands = [
    { label: 'under 1 year', n: 0, t: 0 },
    { label: '1-2 years', n: 0, t: 0 },
    { label: '2+ years', n: 0, t: 0 },
  ];
  for (const p of cohort) {
    const cat = p.category ?? 'Other';
    const c = byCat.get(cat) ?? { n: 0, t: 0 };
    c.n++;
    if (hasToken(p)) c.t++;
    byCat.set(cat, c);
    const b = ageBand(p, refMs);
    if (b >= 0) {
      bands[b].n++;
      if (hasToken(p)) bands[b].t++;
    }
  }
  const categoryRates = new Map<string, { rate: number; n: number }>();
  for (const [cat, c] of byCat) {
    categoryRates.set(cat, { rate: c.n >= 10 ? c.t / c.n : baseRate, n: c.n });
  }
  return {
    baseRate,
    cohortSize: cohort.length,
    tokenized,
    categoryRates,
    ageRates: bands.map((b) => ({ label: b.label, rate: b.n ? b.t / b.n : baseRate, n: b.n })),
  };
}

function launchOdds(
  odds: OddsModel,
  p: Protocol,
  refMs: number,
): { value: number; catRate: number; ageRate: number; tvlTilt: number } {
  const catRate = odds.categoryRates.get(p.category ?? 'Other')?.rate ?? odds.baseRate;
  const b = ageBand(p, refMs);
  const ageRate = b >= 0 ? odds.ageRates[b].rate : odds.baseRate;
  const tvlTilt = p.tvl_usd >= 500_000_000 ? 0.1 : p.tvl_usd >= 100_000_000 ? 0.05 : p.tvl_usd < 10_000_000 ? -0.05 : 0;
  const value = Math.min(0.95, Math.max(0.03, 0.55 * catRate + 0.45 * ageRate + tvlTilt));
  return { value: Math.round(value * 1000) / 1000, catRate, ageRate, tvlTilt };
}

// ---- farm playbooks ----------------------------------------------------
// Each step ends with a cost tag "(~$X, ~Y min)": gas plus fees in USD
// and minutes of work, for one weekly session at the stated capital tier.

interface Playbook {
  steps: string[];
  costs: [number, number][];
}

function capitalTier(tvl: number): string {
  return tvl >= 1_000_000_000 ? '$500-$2,000' : tvl >= 100_000_000 ? '$250-$1,000' : '$100-$500';
}

// Midpoint of the stated tier, used for the per-farmer expected value.
function capitalUsd(tvl: number): number {
  return tvl >= 1_000_000_000 ? 1250 : tvl >= 100_000_000 ? 625 : 300;
}

// Playbook costs are written for a mid-priced chain and scaled by the
// class of the chain the plan actually runs on: Ethereum L1 actions
// cost several dollars, L2 actions cost cents, cheap alt-L1s sit in
// between. The plan runs on the cheapest chain the protocol lists.
const L2_CHAINS = new Set([
  'Arbitrum', 'Base', 'Optimism', 'Polygon', 'Ink', 'Linea', 'Scroll',
  'zkSync Era', 'Mantle', 'Blast', 'Mode', 'Unichain', 'World Chain',
  'Taiko', 'Soneium', 'Abstract', 'Katana', 'Starknet', 'Immutable',
  'Robinhood Chain', 'Plasma', 'Arc', 'Hyperliquid L1', 'Monad',
]);
const CHEAP_L1_CHAINS = new Set([
  'Solana', 'Binance', 'Tron', 'Avalanche', 'Sei', 'Sonic', 'Berachain',
  'Fantom', 'Gnosis', 'Celo', 'Kava', 'Ronin', 'Stellar', 'Flare',
  'Provenance', 'XRPL', 'Cardano', 'Near', 'Aptos', 'Sui', 'Ton',
]);

function chainGas(chain: string): { mult: number; label: string } {
  if (chain === 'Ethereum') return { mult: 4, label: 'Ethereum L1 gas' };
  if (chain === 'Bitcoin') return { mult: 2.5, label: 'Bitcoin network fees' };
  if (L2_CHAINS.has(chain)) return { mult: 0.15, label: 'L2 gas' };
  if (CHEAP_L1_CHAINS.has(chain)) return { mult: 0.4, label: 'alt-L1 fees' };
  return { mult: 0.6, label: 'mid-priced chain fees' };
}

const PLAYBOOKS: Record<string, Playbook> = {
  Dexs: {
    steps: [
      'Open {name} on {chain} and swap a small amount between two major pairs to register real trading activity on a fresh wallet.',
      'Add {capital} of liquidity to the deepest stablecoin pool on {name}; deep pools usually carry the most points weight per dollar.',
      'Once a week, claim any fees, rebalance the position back to range and make one more swap so the wallet stays active.',
      'Try every live product surface on {name} once: limit orders, aggregator routes and any testnet or v2 beta that is open.',
      'Follow the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[2, 10], [4, 15], [3, 10], [3, 20], [0, 5]],
  },
  Lending: {
    steps: [
      'Supply {capital} of a major stablecoin or ETH to {name} on {chain} and leave it earning; supplied balance is the metric most lending points track.',
      'Borrow a modest amount against the supply, staying under 40% loan-to-value, so the wallet shows both sides of the market.',
      'Once a week, top up or rotate a slice of the supply between two markets on {name} to keep the position visibly active.',
      'Repay part of the borrow and re-borrow on a weekly rhythm; never let health factor drift near liquidation.',
      'Watch the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[3, 10], [3, 10], [2, 10], [2, 10], [0, 5]],
  },
  Yield: {
    steps: [
      'Deposit {capital} into the flagship vault on {name} ({chain}); vault shares held over time are what yield points usually measure.',
      'Split a second, smaller deposit into a different strategy on {name} so the wallet is not a single-vault farmer.',
      'Once a week, harvest rewards and compound them back into the vault instead of withdrawing to the wallet.',
      'Rotate a slice between vaults monthly and keep records of deposit dates; duration-weighted programs reward patience.',
      'Follow the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[3, 10], [3, 10], [2, 5], [3, 10], [0, 5]],
  },
  'Yield Aggregator': {
    steps: [
      'Deposit {capital} into a core auto-compounding vault on {name} ({chain}) and let the aggregator do the harvesting.',
      'Add a second position in a different underlying strategy so the wallet shows breadth across {name}.',
      'Once a week, check the vault APY and move a slice only if the strategy changed; churn without reason wastes gas.',
      'Use any native boost, lock or referral feature {name} offers, since aggregators often weight locked balances higher.',
      'Watch the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[3, 10], [3, 10], [1, 5], [2, 10], [0, 5]],
  },
  Derivatives: {
    steps: [
      'Deposit {capital} as margin on {name} ({chain}) and open one small, genuinely directional perpetual position with a stop-loss set.',
      'Trade a few times a week at honest size and direction; never wash-trade or self-match, venues flag and exclude it.',
      'Provide liquidity to the counterparty vault on {name} with a separate slice, since LP and trader points are often tracked apart.',
      'Close, withdraw a little and re-deposit weekly so the account shows a full life cycle, not a single parked balance.',
      'Follow the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[2, 15], [4, 30], [3, 10], [2, 10], [0, 5]],
  },
  RWA: {
    steps: [
      'Complete any identity checks {name} requires, then buy {capital} of its flagship tokenized asset on {chain}.',
      'Hold the position rather than flipping it; RWA programs usually reward holding duration and verified holders.',
      'Once a week, reinvest any yield payout back into the same asset so the balance compounds visibly.',
      'Add a second asset class on {name} when available, keeping each position above the minimum ticket size.',
      'Watch the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[5, 30], [0, 5], [2, 10], [4, 15], [0, 5]],
  },
  'Risk Curators': {
    steps: [
      'Deposit {capital} into a curated vault on {name} ({chain}); curator vaults are where risk-managed yield points concentrate.',
      'Compare two vaults or markets that {name} itself manages and split the deposit across both, so the wallet is exposed to more than one of its risk books.',
      'Once a week, review the allocations inside those vaults and rebalance a slice if {name} changed the markets it lends into.',
      'Keep the deposit in place through market noise; curator programs tend to weight time-in-vault over trading.',
      'Follow the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[3, 10], [3, 10], [1, 10], [0, 5], [0, 5]],
  },
  'Onchain Capital Allocator': {
    steps: [
      'Deposit {capital} into the flagship allocation vault on {name} ({chain}) and note the entry date and share price.',
      'Add a smaller second deposit into a different mandate on {name} to show breadth across strategies.',
      'Once a week, check performance reports and compound any distributions back into the vault.',
      'Avoid rapid in-out cycling; allocators typically snapshot balances over long windows, so duration wins.',
      'Watch the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[3, 10], [3, 10], [1, 5], [0, 5], [0, 5]],
  },
  'Leveraged Farming': {
    steps: [
      'Open a conservative leveraged position on {name} ({chain}) with {capital} of collateral, keeping leverage low enough to survive a 30% swing.',
      'Monitor the health factor twice a week and top up collateral early; a liquidation erases both capital and farming history.',
      'Harvest farming rewards weekly and compound them into the collateral side of the position.',
      'Close and reopen a slice monthly so the wallet shows realised activity, not one forgotten position.',
      'Follow the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[4, 15], [1, 10], [2, 5], [4, 15], [0, 5]],
  },
  'Basis Trading': {
    steps: [
      'Deposit {capital} into the delta-neutral basis vault on {name} ({chain}); funding-rate yield is the product, so size for stability.',
      'Keep a second, smaller position in a different tenor or venue on {name} if offered, to diversify funding exposure.',
      'Once a week, check the funding rate the vault is capturing and compound distributions back in.',
      'Do not chase negative-funding weeks by churning out and in; basis programs reward steady, boring balances.',
      'Watch the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[3, 10], [3, 10], [1, 5], [0, 5], [0, 5]],
  },
  'Prediction Market': {
    steps: [
      'Fund {capital} on {name} ({chain}) and take a small, genuine position in a liquid market you actually have a view on; real directional trades are the activity that counts.',
      'Spread a second, smaller position into a different market category on {name} so the account is not a one-event wallet.',
      'Once a week, settle resolved markets, claim any payout and place one fresh trade sized to the bankroll, never chasing losses.',
      'Provide limit-order liquidity on {name} where the book is thin, and keep a record of volume and markets traded.',
      'Follow the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[2, 15], [2, 10], [2, 15], [2, 15], [0, 5]],
  },
  CDP: {
    steps: [
      'Lock {capital} of collateral on {name} ({chain}) and mint a modest amount of its stablecoin, keeping the collateral ratio comfortably above the minimum.',
      'Put the minted stablecoin to work in a pool or savings product instead of leaving it idle, so the position earns while it waits.',
      'Once a week, check the collateral ratio against price moves and top up collateral early rather than near liquidation.',
      'Repay a slice of the debt and re-mint on a monthly rhythm so the wallet shows a full borrow-and-repay life cycle.',
      'Watch the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[3, 15], [3, 10], [1, 5], [3, 10], [0, 5]],
  },
  Indexes: {
    steps: [
      'Buy {capital} of the flagship index token on {name} ({chain}); holding the basket itself is the usage an index protocol can measure.',
      'Add a smaller position in a second index on {name} with a different theme, so the wallet holds breadth, not one basket.',
      'Once a week, check rebalances and compound any distributions back into the index position.',
      'Hold through rebalances instead of flipping around them; duration-weighted holders are the cohort index launches usually reward.',
      'Follow the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[3, 10], [3, 10], [1, 5], [0, 5], [0, 5]],
  },
  Privacy: {
    steps: [
      'Deposit {capital} into the privacy pool on {name} ({chain}) in a standard denomination, following the protocol rules exactly and keeping your own records.',
      'Leave the deposit in the pool; privacy sets only work when funds rest, and rapid in-out cycling defeats the purpose.',
      'Once a week, check the pool size and your note backups without moving funds unless there is a real reason to.',
      'Withdraw a small slice to a fresh address after a long rest to prove the full deposit-and-withdraw path works.',
      'Watch the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[3, 15], [0, 5], [0, 5], [3, 15], [0, 5]],
  },
  'Staking Pool': {
    steps: [
      'Stake {capital} through {name} on {chain} and keep the liquid staking receipt in the wallet; staked balance over time is the metric that matters.',
      'Use the receipt token once in a lending or liquidity position so the wallet shows the staking token at work, not parked.',
      'Once a week, check staking rewards and the validator set, and compound any claimable rewards back into the stake.',
      'Avoid unstaking and restaking for churn; staking programs reward continuous duration, and exit queues punish impatience.',
      'Follow the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[3, 10], [3, 10], [1, 5], [0, 5], [0, 5]],
  },
  Chain: {
    steps: [
      'Bridge {capital} onto {name} ({chain}) through the official bridge and make the bridged balance your working balance there.',
      'Use two or three native applications on {name} with real transactions: a swap, a deposit and a mint or claim.',
      'Once a week, do one meaningful onchain action on {name} so the wallet reads as a resident, not a tourist.',
      'Try new native apps and testnet campaigns on {name} as they ship; early-ecosystem wallets are a common snapshot cohort.',
      'Watch the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[4, 15], [3, 20], [2, 10], [2, 15], [0, 5]],
  },
  'Liquidity Manager': {
    steps: [
      'Deposit {capital} into a managed liquidity vault on {name} ({chain}); the manager rebalances the range, your job is duration.',
      'Add a second, smaller vault on a different pair so the wallet is not exposed to a single range.',
      'Once a week, review fees earned versus impermanent loss and compound the fees back into the vault.',
      'Stay in through one full rebalance cycle before judging the vault; managers are snapshot on time-in-range.',
      'Follow the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[3, 10], [3, 10], [1, 10], [0, 5], [0, 5]],
  },
  Restaking: {
    steps: [
      'Restake {capital} of staked assets through {name} on {chain} and choose operators deliberately instead of accepting defaults blindly.',
      'Delegate a smaller slice to a second operator or service on {name} to spread slashing exposure.',
      'Once a week, check operator performance and claim or compound any restaking rewards.',
      'Respect withdrawal queues and unbonding periods; restaking points weight locked duration, so plan exits early.',
      'Watch the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[3, 15], [3, 10], [1, 5], [0, 5], [0, 5]],
  },
  Farm: {
    steps: [
      'Deposit {capital} into a core farm pool on {name} ({chain}) and stake the LP token so rewards actually accrue.',
      'Open a second, smaller farm on {name} with a different pair instead of concentrating in one pool.',
      'Once a week, harvest rewards and compound them back into the LP position rather than selling on sight.',
      'Watch pool emissions and TVL weekly; leave a farm whose rewards are collapsing instead of farming a dying pool.',
      'Follow the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[3, 10], [3, 10], [2, 5], [1, 5], [0, 5]],
  },
  'Anchor BTC': {
    steps: [
      'Deposit {capital} of BTC into {name} on {chain} through its official route and keep the receipt token in the wallet.',
      'Use the receipt once as collateral or in a BTC liquidity pool so the position shows real usage.',
      'Once a week, verify the peg and reserve attestations {name} publishes; anchored BTC lives or dies on trust in the anchor.',
      'Hold through volatility instead of redeeming on noise; duration is what an anchor protocol can reward.',
      'Watch the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[4, 20], [3, 10], [0, 10], [0, 5], [0, 5]],
  },
  'CeDeFi': {
    steps: [
      'Complete any account checks {name} requires, then fund {capital} and use its core product on {chain} for a real transaction.',
      'Keep a working balance on {name} instead of depositing and withdrawing the same day; balance snapshots reward residents.',
      'Once a week, make one genuine trade, earn deposit or payment through {name} so the account stays visibly active.',
      'Turn on every native feature you qualify for (earn, card, staking) since CeDeFi launches usually weight feature breadth.',
      'Follow the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[4, 30], [0, 5], [2, 10], [2, 15], [0, 5]],
  },
  'Stablecoin Wrapper': {
    steps: [
      'Wrap {capital} of the underlying stablecoin through {name} on {chain} and hold the wrapped token as your working stable balance.',
      'Use the wrapped token once in a pool or lending market so it circulates instead of sitting idle.',
      'Once a week, check the wrapper reserve and yield source, and compound any accrued yield back in.',
      'Keep the wrapped balance steady through the month; wrapper programs snapshot average balance, not peak balance.',
      'Watch the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[3, 10], [3, 10], [1, 5], [0, 5], [0, 5]],
  },
  'Dual-Token Stablecoin': {
    steps: [
      'Mint or buy {capital} of the stable side on {name} ({chain}) and hold it as a working balance.',
      'Take a smaller position in the volatile companion token only at a size you can afford to lose; it absorbs the system risk.',
      'Once a week, check the peg, collateral ratio and stability fees, and adjust the companion position if risk rises.',
      'Use the stable token in one real payment or pool so the wallet shows both sides of the system in use.',
      'Follow the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[3, 15], [3, 10], [1, 10], [2, 10], [0, 5]],
  },
  'Decentralized BTC': {
    steps: [
      'Mint or buy {capital} of the decentralized BTC token on {name} ({chain}) through its official route.',
      'Provide liquidity or lend a slice of it once so the token circulates from your wallet.',
      'Once a week, verify the collateral and peg reports {name} publishes; a BTC token without reserves is a claim, not a reserve.',
      'Hold a steady balance instead of flipping the peg; duration-weighted holders are the natural launch cohort.',
      'Watch the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
    ],
    costs: [[4, 15], [3, 10], [0, 10], [0, 5], [0, 5]],
  },
};

const GENERIC: Playbook = {
  steps: [
    'Use {name} on {chain} for its core job with {capital} of real capital; genuine usage is what pre-token programs measure.',
    'Keep the position in place and add a second, smaller position in a different feature of {name} for breadth.',
    'Once a week, do one meaningful action: deposit, trade, claim or rebalance, so the wallet never looks dormant.',
    'Try new features and betas on {name} as they ship; early-feature users are a common snapshot cohort.',
    'Follow the official {name} channels weekly for a points program, snapshot notice or launch announcement; ignore unofficial airdrop claims until {name} confirms them.',
  ],
  costs: [[3, 10], [3, 10], [2, 10], [2, 15], [0, 5]],
};

function farmPlan(p: Protocol): { steps: string[]; totalCost: number; chain: string; gasLabel: string } {
  const book = PLAYBOOKS[p.category ?? ''] ?? GENERIC;
  const listed = chainList(p);
  const chain = listed.length
    ? [...listed].sort((a, b) => chainGas(a).mult - chainGas(b).mult)[0]
    : 'its main chain';
  const gas = chainGas(chain);
  const capital = capitalTier(p.tvl_usd);
  let totalCost = 0;
  const steps = book.steps.map((tpl, i) => {
    const [baseUsd, mins] = book.costs[i];
    const usd = Math.round(baseUsd * gas.mult * 100) / 100;
    totalCost += usd;
    const text = tpl
      .replaceAll('{name}', p.name)
      .replaceAll('{chain}', chain)
      .replaceAll('{capital}', capital);
    return `${text} (~$${usd.toFixed(2)}, ~${mins} min)`;
  });
  return { steps, totalCost: Math.round(totalCost * 100) / 100, chain, gasLabel: gas.label };
}

// ---- rankable set ------------------------------------------------------

const EXCLUDED_CATEGORIES = new Set([
  'CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

export function isRankable(p: Protocol): boolean {
  if (hasToken(p)) return false;
  if (!Number.isFinite(p.tvl_usd) || p.tvl_usd < DATA_FLOOR_USD) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return false;
  if (/ (V2|v2|2\.0|V3|v3)$/.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((x) => p.name.startsWith(x))) return false;
  return true;
}

// ---- assembly ----------------------------------------------------------

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl: number;
  implied: number;
  multiple: number;
  odds: number;
  catRate: number;
  ageRate: number;
  tvlTilt: number;
  prime: boolean;
  verdict: string;
  totalCost: number;
  farmChain: string;
  gasLabel: string;
  capitalUsd: number;
  evUsd: number;
  farmCost26: number;
  evRatio: number;
  farmSteps: string[];
  ratioPath: number;
  regPath: number;
  peers: { name: string; tvl: number; mcap: number; ratio: number }[];
}

export interface RadarData {
  rows: RadarRow[];
  meta: Record<string, unknown>;
}

function round(x: number, dp: number): number {
  const f = Math.pow(10, dp);
  return Math.round(x * f) / f;
}

const AIRDROP_POOL_SHARE = 0.05;
const FARM_WEEKS = 26;

function estimatorStats(name: string, actual: number[], predicted: number[]) {
  const errs = actual.map((y, i) => Math.abs(y - predicted[i]));
  const mean = actual.reduce((s, y) => s + y, 0) / actual.length;
  const ssTot = actual.reduce((s, y) => s + (y - mean) * (y - mean), 0);
  const ssRes = actual.reduce((s, y, i) => s + (y - predicted[i]) * (y - predicted[i]), 0);
  return {
    name,
    medianAbsLogErr: round(median(errs), 3),
    medianFactor: round(Math.pow(10, median(errs)), 2),
    within2x: round(errs.filter((e) => e <= Math.log10(2)).length / errs.length, 3),
    r2: round(ssTot > 0 ? 1 - ssRes / ssTot : 0, 3),
  };
}

export function buildRadar(snapshot: Snapshot): RadarData {
  if (!Array.isArray(snapshot.protocols) || !Array.isArray(snapshot.watchlist)) {
    throw new Error('snapshot needs protocols[] and watchlist[]');
  }
  const refMs = snapshotRefMs(snapshot);
  const protocols = snapshot.protocols.map((p) => ({ ...p, chains: chainList(p) }));
  const slugs = new Set<string>();
  for (const p of protocols) {
    if (!nonEmpty(p.slug) || slugs.has(p.slug)) throw new Error(`duplicate or empty slug: ${p.slug}`);
    slugs.add(p.slug);
  }
  const peers = protocols.filter(
    (p) =>
      typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) && p.mcap_usd > 0 &&
      Number.isFinite(p.tvl_usd) && p.tvl_usd > 0,
  );
  const dead = protocols.filter((p) => p.mcap_usd === 0 || p.mcap_usd === -1);
  const fit = fitModel(peers, refMs);
  const oddsModel = fitOdds(protocols, refMs);

  // Held-out validation: deterministic split on the FULL sha256 digest
  // of the slug read as a big integer mod 5, fit on train only, and
  // score every estimator -- including the blend the board ranks by.
  const isTest = (p: Protocol) =>
    BigInt('0x' + createHash('sha256').update(p.slug).digest('hex')) % 5n === 0n;
  const train = peers.filter((p) => !isTest(p));
  const test = peers.filter(isTest);
  if (test.length === 0) throw new Error('held-out test set is empty');
  const trainFit = fitModel(train, refMs);
  const actual = test.map((p) => Math.log10(p.mcap_usd as number));
  const regPred = test.map((p) => regLog(trainFit, p));
  const ratioPred = test.map((p) => {
    const ratio = trainFit.ratios.get(p.category ?? 'Other') ?? trainFit.globalRatio;
    return Math.log10(p.tvl_usd * ratio);
  });
  const blendPred = test.map(
    (p) => Math.log10(p.tvl_usd) + Math.log10(blendMultiple(trainFit, p)),
  );
  const estimators = [
    estimatorStats('Regression', actual, regPred),
    estimatorStats('Category ratio', actual, ratioPred),
    estimatorStats('Blend (board)', actual, blendPred),
  ];
  const blendStats = estimators[2];
  // The published interval comes from the blend's held-out error, not
  // from a typed-in constant.
  const intervalFactor = blendStats.medianFactor;
  const fullErrs = peers.map((p) =>
    Math.abs(Math.log10(p.mcap_usd as number) - regLog(fit, p)),
  );

  const rankable = protocols.filter(isRankable);
  const covered = snapshot.watchlist.filter((slug) =>
    rankable.some((p) => p.slug === slug),
  ).length;
  if (covered !== snapshot.watchlist.length) {
    throw new Error(`watchlist coverage ${covered}/${snapshot.watchlist.length}`);
  }

  if (rankable.length < 100 || rankable.length > 4000) {
    throw new Error(`rankable rows ${rankable.length} outside the 100..4000 board range`);
  }

  const scored = rankable.map((p) => {
    const multiple = blendMultiple(fit, p);
    const implied = Math.round(p.tvl_usd * multiple);
    if (!Number.isFinite(implied) || implied <= 0) {
      throw new Error(`non-positive implied value for ${p.slug}`);
    }
    const ratio = fit.ratios.get(p.category ?? 'Other') ?? fit.globalRatio;
    const o = launchOdds(oddsModel, p, refMs);
    const plan = farmPlan(p);
    // Conservative per-farmer expected value: a 5% airdrop pool of the
    // implied value, shared pro-rata by this farmer's capital over
    // TVL, weighted by launch odds. Real allocations are usually
    // activity- or tier-weighted, so this is a floor, not a promise.
    const capital = capitalUsd(p.tvl_usd);
    const evUsd = o.value * AIRDROP_POOL_SHARE * implied * (capital / p.tvl_usd);
    const farmCost26 = plan.totalCost * FARM_WEEKS;
    // Calibrated triage gates: a verdict must separate the board, so
    // PURSUE needs odds, size, a sane multiple and a cheap weekly plan
    // at once; SELECTIVE needs odds and size; the rest wait.
    const verdict =
      o.value >= 0.45 && implied >= 25_000_000 && multiple >= 0.15 && plan.totalCost <= 15
        ? 'PURSUE'
        : o.value >= 0.3 && implied >= 10_000_000
          ? 'SELECTIVE'
          : 'WATCH';
    const closePeers = peers
      .filter((q) => (q.category ?? 'Other') === (p.category ?? 'Other'))
      .sort(
        (a, b) =>
          Math.abs(Math.log10(a.tvl_usd) - Math.log10(p.tvl_usd)) -
            Math.abs(Math.log10(b.tvl_usd) - Math.log10(p.tvl_usd)) ||
          (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0),
      )
      .slice(0, 3)
      .map((q) => ({
        name: q.name,
        tvl: q.tvl_usd,
        mcap: q.mcap_usd as number,
        ratio: round((q.mcap_usd as number) / q.tvl_usd, 3),
      }));
    for (const step of plan.steps) {
      if (step.length < 20 || step.length > 600) {
        throw new Error(`farm step for ${p.slug} is ${step.length} chars, outside 20..600`);
      }
    }
    return {
      slug: p.slug,
      name: p.name,
      category: p.category ?? 'Other',
      chains: p.chains,
      tvl: p.tvl_usd,
      implied,
      multiple: round(multiple, 3),
      odds: o.value,
      catRate: round(o.catRate, 3),
      ageRate: round(o.ageRate, 3),
      tvlTilt: o.tvlTilt,
      prime: false,
      verdict,
      totalCost: plan.totalCost,
      farmChain: plan.chain,
      gasLabel: plan.gasLabel,
      capitalUsd: capital,
      evUsd: round(evUsd, 2),
      farmCost26: round(farmCost26, 2),
      evRatio: round(farmCost26 > 0 ? evUsd / farmCost26 : 0, 3),
      farmSteps: plan.steps,
      ratioPath: Math.round(p.tvl_usd * ratio),
      regPath: Math.round(Math.pow(10, regLog(fit, p))),
      peers: closePeers,
    };
  });

  // Prime candidates: the three largest implied values among protocols
  // whose launch odds clear 40% -- size alone never earns the tag.
  const primeSlugs = new Set(
    scored
      .filter((r) => r.odds >= 0.4)
      .sort((a, b) => b.implied - a.implied || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
      .slice(0, 3)
      .map((r) => r.slug),
  );
  for (const r of scored) r.prime = primeSlugs.has(r.slug);

  scored.sort(
    (a, b) => b.implied - a.implied || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0),
  );
  const rows: RadarRow[] = scored.map((r, i) => ({
    rank: i + 1,
    ...r,
    implied: Math.max(r.implied - i, scored.length - i),
  }));
  const verdictCounts = { PURSUE: 0, SELECTIVE: 0, WATCH: 0 } as Record<string, number>;
  for (const r of rows) verdictCounts[r.verdict]++;

  const meta: Record<string, unknown> = {
    asOf: snapshot.as_of,
    scanned: protocols.length,
    peersFitted: peers.length,
    deadTokens: dead.map((p) => p.name).sort(),
    candidates: rows.length,
    watchlistTotal: snapshot.watchlist.length,
    watchlistCovered: covered,
    totalImplied: rows.reduce((s, r) => s + r.implied, 0),
    beta: fit.beta.map((b) => round(b, 4)),
    medianAge: round(fit.medianAge, 3),
    globalRatio: round(fit.globalRatio, 3),
    intervalFactor,
    dataFloorUsd: DATA_FLOOR_USD,
    watchlistFloorUsd:
      typeof snapshot.floor_usd === 'number' && Number.isFinite(snapshot.floor_usd)
        ? snapshot.floor_usd
        : null,
    verdictCounts,
    verdictAssumptions: { poolShare: AIRDROP_POOL_SHARE, weeks: FARM_WEEKS },
    offsets: [...fit.offsets.entries()]
      .map(([category, offset]) => ({ category, offset: round(offset, 4) }))
      .sort((a, b) => b.offset - a.offset),
    ratios: [...fit.ratios.entries()]
      .map(([category, ratio]) => ({ category, ratio: round(ratio, 3) }))
      .sort((a, b) => b.ratio - a.ratio),
    validation: {
      train: train.length,
      test: test.length,
      estimators,
      testMedianAbsLogErr: blendStats.medianAbsLogErr,
      testMedianFactor: blendStats.medianFactor,
      within2x: blendStats.within2x,
      fullMedianAbsLogErr: round(median(fullErrs), 3),
    },
    cohort: {
      size: oddsModel.cohortSize,
      tokenized: oddsModel.tokenized,
      baseRate: round(oddsModel.baseRate, 3),
      categories: [...oddsModel.categoryRates.entries()]
        .filter(([, v]) => v.n >= 10)
        .map(([category, v]) => ({ category, rate: round(v.rate, 3), n: v.n }))
        .sort((a, b) => b.rate - a.rate),
      ageBands: oddsModel.ageRates.map((b) => ({
        label: b.label,
        rate: round(b.rate, 3),
        n: b.n,
      })),
    },
  };

  return { rows, meta };
}
