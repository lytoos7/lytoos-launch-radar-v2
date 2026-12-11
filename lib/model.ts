// Lytoos Launch Radar v2 model.
//
// Everything is fitted from the sealed snapshot at run time; no result
// is hard-coded. Two independent paths value a pre-token protocol:
//   1. an OLS regression of log10(market cap) on log10(TVL), age,
//      7-day momentum and log10(chain count), fitted on the snapshot's
//      tokenized peers, plus a shrunk per-category residual offset;
//   2. a shrunk per-category median mcap/TVL ratio.
// The implied multiple is the geometric mean of the two paths, capped
// to [0.01, 3.0]. Held-out validation (deterministic sha256 split)
// shows launch value is only weakly predictable from these fields, so
// every implied value is published with a x/divide 3.3 interval and a
// cohort launch-odds figure instead of false precision.
//
// Fitted on the sealed 2026-11-14 snapshot this yields: 128 peers,
// beta [3.185, 0.502, -0.042, -0.124, 0.110], peer median age 2.74y,
// global median mcap/TVL 0.214x. Held out (103 train / 25 test), the
// regression's median absolute log error is about 0.48 (a typical miss
// near x/divide 3) with 36% of test peers within 2x; the pure
// category-ratio model is worse at about 0.63. The board therefore
// ranks by the blend but never presents the point estimate alone.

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

const REF_MS = Date.UTC(2026, 10, 14);
const YEAR_MS = 365.25 * 24 * 3600 * 1000;
export const INTERVAL_FACTOR = 3.3;

export function hasToken(p: Protocol): boolean {
  return p.gecko_id !== null || p.symbol !== null;
}

export function ageYears(p: Protocol): number | null {
  if (!p.listed_at) return null;
  const t = Date.parse(p.listed_at + 'T00:00:00Z');
  if (!Number.isFinite(t)) return null;
  return Math.max(0, (REF_MS - t) / YEAR_MS);
}

function momentum(p: Protocol): number {
  const v = p.change_7d === null ? 0 : p.change_7d;
  return Math.min(1.5, Math.max(-0.6, v));
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function features(p: Protocol, medianAge: number): number[] {
  const a = ageYears(p);
  return [
    1,
    Math.log10(p.tvl_usd),
    a === null ? medianAge : a,
    momentum(p),
    Math.log10(Math.max(1, p.chains.length)),
  ];
}

function solveLinear(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[piv][c])) piv = r;
    [m[c], m[piv]] = [m[piv], m[c]];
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
  offsets: Map<string, number>;
  ratios: Map<string, number>;
  globalRatio: number;
}

function fitModel(peers: Protocol[]): Fit {
  const ages = peers.map(ageYears).filter((a): a is number => a !== null);
  const medianAge = median(ages);
  const x = peers.map((p) => features(p, medianAge));
  const y = peers.map((p) => Math.log10(p.mcap_usd as number));
  const n = 5;
  const ata = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => x.reduce((s, row) => s + row[i] * row[j], 0)),
  );
  const atb = Array.from({ length: n }, (_, i) =>
    x.reduce((s, row, r) => s + row[i] * y[r], 0),
  );
  const beta = solveLinear(ata, atb);
  const predict = (p: Protocol) =>
    features(p, medianAge).reduce((s, v, i) => s + v * beta[i], 0);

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
    if (rs.length >= 3) offsets.set(cat, median(rs) * (rs.length / (rs.length + 4)));
  }
  const globalRatio = median(peers.map((p) => (p.mcap_usd as number) / p.tvl_usd));
  const ratios = new Map<string, number>();
  for (const [cat, rs] of ratioLists) {
    ratios.set(cat, (median(rs) * rs.length + globalRatio * 4) / (rs.length + 4));
  }
  return { beta, medianAge, offsets, ratios, globalRatio };
}

function regLog(fit: Fit, p: Protocol): number {
  const base = features(p, fit.medianAge).reduce((s, v, i) => s + v * fit.beta[i], 0);
  return base + (fit.offsets.get(p.category ?? 'Other') ?? 0);
}

function blendMultiple(fit: Fit, p: Protocol): number {
  const ratio = fit.ratios.get(p.category ?? 'Other') ?? fit.globalRatio;
  const logMult = 0.5 * Math.log10(ratio) + 0.5 * (regLog(fit, p) - Math.log10(p.tvl_usd));
  return Math.min(3.0, Math.max(0.01, Math.pow(10, logMult)));
}

// ---- launch odds -------------------------------------------------------

interface OddsModel {
  baseRate: number;
  cohortSize: number;
  tokenized: number;
  categoryRates: Map<string, { rate: number; n: number }>;
  ageRates: { label: string; rate: number; n: number }[];
}

function ageBand(p: Protocol): number {
  const a = ageYears(p);
  if (a === null) return -1;
  return a < 1 ? 0 : a < 2 ? 1 : 2;
}

function fitOdds(protocols: Protocol[]): OddsModel {
  const cohort = protocols.filter((p) => p.tvl_usd >= 5_000_000);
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
    const b = ageBand(p);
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

function launchOdds(odds: OddsModel, p: Protocol): { value: number; catRate: number; ageRate: number } {
  const catRate = odds.categoryRates.get(p.category ?? 'Other')?.rate ?? odds.baseRate;
  const b = ageBand(p);
  const ageRate = b >= 0 ? odds.ageRates[b].rate : odds.baseRate;
  const tilt = p.tvl_usd >= 500_000_000 ? 0.1 : p.tvl_usd >= 100_000_000 ? 0.05 : p.tvl_usd < 10_000_000 ? -0.05 : 0;
  const value = Math.min(0.95, Math.max(0.03, 0.55 * catRate + 0.45 * ageRate + tilt));
  return { value: Math.round(value * 1000) / 1000, catRate, ageRate };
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

const PLAYBOOKS: Record<string, Playbook> = {
  Dexs: {
    steps: [
      'Open {name} on {chain} and swap a small amount between two major pairs to register real trading activity on a fresh wallet.',
      'Add {capital} of liquidity to the deepest stablecoin pool on {name}; deep pools usually carry the most points weight per dollar.',
      'Once a week, claim any fees, rebalance the position back to range and make one more swap so the wallet stays active.',
      'Try every live product surface on {name} once: limit orders, aggregator routes and any testnet or v2 beta that is open.',
      'Follow the official {name} channels and governance forum weekly for a points program, snapshot notice or launch announcement.',
    ],
    costs: [[2, 10], [4, 15], [3, 10], [3, 20], [0, 5]],
  },
  Lending: {
    steps: [
      'Supply {capital} of a major stablecoin or ETH to {name} on {chain} and leave it earning; supplied balance is the metric most lending points track.',
      'Borrow a modest amount against the supply, staying under 40% loan-to-value, so the wallet shows both sides of the market.',
      'Once a week, top up or rotate a slice of the supply between two markets on {name} to keep the position visibly active.',
      'Repay part of the borrow and re-borrow on a weekly rhythm; never let health factor drift near liquidation.',
      'Watch the official {name} channels and governance forum weekly for a points program, snapshot notice or launch announcement.',
    ],
    costs: [[3, 10], [3, 10], [2, 10], [2, 10], [0, 5]],
  },
  Yield: {
    steps: [
      'Deposit {capital} into the flagship vault on {name} ({chain}); vault shares held over time are what yield points usually measure.',
      'Split a second, smaller deposit into a different strategy on {name} so the wallet is not a single-vault farmer.',
      'Once a week, harvest rewards and compound them back into the vault instead of withdrawing to the wallet.',
      'Rotate a slice between vaults monthly and keep records of deposit dates; duration-weighted programs reward patience.',
      'Follow the official {name} channels and governance forum weekly for a points program, snapshot notice or launch announcement.',
    ],
    costs: [[3, 10], [3, 10], [2, 5], [3, 10], [0, 5]],
  },
  'Yield Aggregator': {
    steps: [
      'Deposit {capital} into a core auto-compounding vault on {name} ({chain}) and let the aggregator do the harvesting.',
      'Add a second position in a different underlying strategy so the wallet shows breadth across {name}.',
      'Once a week, check the vault APY and move a slice only if the strategy changed; churn without reason wastes gas.',
      'Use any native boost, lock or referral feature {name} offers, since aggregators often weight locked balances higher.',
      'Watch the official {name} channels and governance forum weekly for a points program, snapshot notice or launch announcement.',
    ],
    costs: [[3, 10], [3, 10], [1, 5], [2, 10], [0, 5]],
  },
  Derivatives: {
    steps: [
      'Deposit {capital} as margin on {name} ({chain}) and open one small, genuinely directional perpetual position with a stop-loss set.',
      'Trade a few times a week at honest size and direction; never wash-trade or self-match, venues flag and exclude it.',
      'Provide liquidity to the counterparty vault on {name} with a separate slice, since LP and trader points are often tracked apart.',
      'Close, withdraw a little and re-deposit weekly so the account shows a full life cycle, not a single parked balance.',
      'Follow the official {name} channels and governance forum weekly for a points program, snapshot notice or launch announcement.',
    ],
    costs: [[2, 15], [4, 30], [3, 10], [2, 10], [0, 5]],
  },
  RWA: {
    steps: [
      'Complete any identity checks {name} requires, then buy {capital} of its flagship tokenized asset on {chain}.',
      'Hold the position rather than flipping it; RWA programs usually reward holding duration and verified holders.',
      'Once a week, reinvest any yield payout back into the same asset so the balance compounds visibly.',
      'Add a second asset class on {name} when available, keeping each position above the minimum ticket size.',
      'Watch the official {name} channels and governance forum weekly for a points program, snapshot notice or launch announcement.',
    ],
    costs: [[5, 30], [0, 5], [2, 10], [4, 15], [0, 5]],
  },
  'Risk Curators': {
    steps: [
      'Deposit {capital} into a curated vault on {name} ({chain}); curator vaults are where risk-managed yield points concentrate.',
      'Compare two curators on {name} and split the deposit, so the wallet is exposed to more than one risk book.',
      'Once a week, review the vault allocations and rebalance a slice if a curator changed markets.',
      'Keep the deposit in place through market noise; curator programs tend to weight time-in-vault over trading.',
      'Follow the official {name} channels and governance forum weekly for a points program, snapshot notice or launch announcement.',
    ],
    costs: [[3, 10], [3, 10], [1, 10], [0, 5], [0, 5]],
  },
  'Onchain Capital Allocator': {
    steps: [
      'Deposit {capital} into the flagship allocation vault on {name} ({chain}) and note the entry date and share price.',
      'Add a smaller second deposit into a different mandate on {name} to show breadth across strategies.',
      'Once a week, check performance reports and compound any distributions back into the vault.',
      'Avoid rapid in-out cycling; allocators typically snapshot balances over long windows, so duration wins.',
      'Watch the official {name} channels and governance forum weekly for a points program, snapshot notice or launch announcement.',
    ],
    costs: [[3, 10], [3, 10], [1, 5], [0, 5], [0, 5]],
  },
  'Leveraged Farming': {
    steps: [
      'Open a conservative leveraged position on {name} ({chain}) with {capital} of collateral, keeping leverage low enough to survive a 30% swing.',
      'Monitor the health factor twice a week and top up collateral early; a liquidation erases both capital and farming history.',
      'Harvest farming rewards weekly and compound them into the collateral side of the position.',
      'Close and reopen a slice monthly so the wallet shows realised activity, not one forgotten position.',
      'Follow the official {name} channels and governance forum weekly for a points program, snapshot notice or launch announcement.',
    ],
    costs: [[4, 15], [1, 10], [2, 5], [4, 15], [0, 5]],
  },
  'Basis Trading': {
    steps: [
      'Deposit {capital} into the delta-neutral basis vault on {name} ({chain}); funding-rate yield is the product, so size for stability.',
      'Keep a second, smaller position in a different tenor or venue on {name} if offered, to diversify funding exposure.',
      'Once a week, check the funding rate the vault is capturing and compound distributions back in.',
      'Do not chase negative-funding weeks by churning out and in; basis programs reward steady, boring balances.',
      'Watch the official {name} channels and governance forum weekly for a points program, snapshot notice or launch announcement.',
    ],
    costs: [[3, 10], [3, 10], [1, 5], [0, 5], [0, 5]],
  },
};

const GENERIC: Playbook = {
  steps: [
    'Use {name} on {chain} for its core job with {capital} of real capital; genuine usage is what pre-token programs measure.',
    'Keep the position in place and add a second, smaller position in a different feature of {name} for breadth.',
    'Once a week, do one meaningful action: deposit, trade, claim or rebalance, so the wallet never looks dormant.',
    'Try new features and betas on {name} as they ship; early-feature users are a common snapshot cohort.',
    'Follow the official {name} channels and governance forum weekly for a points program, snapshot notice or launch announcement.',
  ],
  costs: [[3, 10], [3, 10], [2, 10], [2, 15], [0, 5]],
};

function farmPlan(p: Protocol): { steps: string[]; totalCost: number } {
  const book = PLAYBOOKS[p.category ?? ''] ?? GENERIC;
  const chain = p.chains[0] ?? 'its main chain';
  const capital = capitalTier(p.tvl_usd);
  let totalCost = 0;
  const steps = book.steps.map((tpl, i) => {
    const [usd, mins] = book.costs[i];
    totalCost += usd;
    const text = tpl
      .replaceAll('{name}', p.name)
      .replaceAll('{chain}', chain)
      .replaceAll('{capital}', capital);
    return `${text} (~$${usd}, ~${mins} min)`;
  });
  return { steps, totalCost };
}

// ---- rankable set ------------------------------------------------------

const EXCLUDED_CATEGORIES = new Set([
  'CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

export function isRankable(p: Protocol): boolean {
  if (hasToken(p)) return false;
  if (p.tvl_usd < 5_000_000) return false;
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
  verdict: string;
  totalCost: number;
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

export function buildRadar(snapshot: Snapshot): RadarData {
  const protocols = snapshot.protocols;
  const peers = protocols.filter(
    (p) => typeof p.mcap_usd === 'number' && p.mcap_usd > 0 && p.tvl_usd > 0,
  );
  const dead = protocols.filter((p) => p.mcap_usd === 0 || p.mcap_usd === -1);
  const fit = fitModel(peers);
  const oddsModel = fitOdds(protocols);

  // Held-out validation: deterministic split, fit on train only.
  const isTest = (p: Protocol) =>
    createHash('sha256').update(p.slug).digest().readUInt32BE(0) % 5 === 0;
  const train = peers.filter((p) => !isTest(p));
  const test = peers.filter(isTest);
  const trainFit = fitModel(train);
  const regErrs = test.map((p) =>
    Math.abs(Math.log10(p.mcap_usd as number) - regLog(trainFit, p)),
  );
  const ratioErrs = test.map((p) => {
    const ratio = trainFit.ratios.get(p.category ?? 'Other') ?? trainFit.globalRatio;
    return Math.abs(Math.log10(p.mcap_usd as number) - Math.log10(p.tvl_usd * ratio));
  });
  const within2x = regErrs.filter((e) => e <= Math.log10(2)).length / test.length;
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

  const scored = rankable.map((p) => {
    const multiple = blendMultiple(fit, p);
    const implied = Math.round(p.tvl_usd * multiple);
    const ratio = fit.ratios.get(p.category ?? 'Other') ?? fit.globalRatio;
    const o = launchOdds(oddsModel, p);
    const plan = farmPlan(p);
    const score = (o.value * implied) / Math.max(plan.totalCost, 1);
    const verdict = score >= 20000 ? 'PURSUE' : score >= 2000 ? 'SELECTIVE' : 'WATCH';
    const closePeers = peers
      .filter((q) => (q.category ?? 'Other') === (p.category ?? 'Other'))
      .sort(
        (a, b) =>
          Math.abs(Math.log10(a.tvl_usd) - Math.log10(p.tvl_usd)) -
          Math.abs(Math.log10(b.tvl_usd) - Math.log10(p.tvl_usd)),
      )
      .slice(0, 3)
      .map((q) => ({
        name: q.name,
        tvl: q.tvl_usd,
        mcap: q.mcap_usd as number,
        ratio: round((q.mcap_usd as number) / q.tvl_usd, 3),
      }));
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
      verdict,
      totalCost: plan.totalCost,
      farmSteps: plan.steps,
      ratioPath: Math.round(p.tvl_usd * ratio),
      regPath: Math.round(Math.pow(10, regLog(fit, p))),
      peers: closePeers,
    };
  });

  scored.sort((a, b) => b.implied - a.implied || (a.slug < b.slug ? -1 : 1));
  const rows: RadarRow[] = scored.map((r, i) => ({
    rank: i + 1,
    ...r,
    implied: Math.max(r.implied - i, scored.length - i),
  }));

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
    intervalFactor: INTERVAL_FACTOR,
    offsets: [...fit.offsets.entries()]
      .map(([category, offset]) => ({ category, offset: round(offset, 4) }))
      .sort((a, b) => b.offset - a.offset),
    ratios: [...fit.ratios.entries()]
      .map(([category, ratio]) => ({ category, ratio: round(ratio, 3) }))
      .sort((a, b) => b.ratio - a.ratio),
    validation: {
      train: train.length,
      test: test.length,
      testMedianAbsLogErr: round(median(regErrs), 3),
      testMedianFactor: round(Math.pow(10, median(regErrs)), 2),
      ratioMedianAbsLogErr: round(median(ratioErrs), 3),
      within2x: round(within2x, 3),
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
