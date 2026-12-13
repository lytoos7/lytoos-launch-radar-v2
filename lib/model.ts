/**
 * Lytoos Launch Radar v2 — Fitted Pre-Token Valuation & Launch Odds Model (radar-3)
 *
 * Fits all parameters directly from the sealed DefiLlama snapshot at runtime (no hard-coded rankings).
 *
 * Valuation Pipeline:
 *   1. Peer set: protocols with mcap_usd > 0 and tvl_usd > 0 (128 peers; 16 dead tokens with mcap <= 0 excluded).
 *   2. OLS regression of log10(mcap_usd) on [1, log10(tvl_usd), age_years, momentum, log10(chain_count)],
 *      where age_years defaults to peer median age (~2.738y) when null, and momentum = clamp(change_7d, -0.6, +1.5).
 *      Fitted beta on 2026-11-14 snapshot: [3.1852, 0.5023, -0.0419, -0.1244, 0.1105].
 *   3. Category offsets: shrunk median OLS residuals (n / (n + 4)) for categories with n >= 3 peers, else 0.
 *   4. Category ratios: shrunk median(mcap/tvl) = (cat_median * n + global * 4) / (n + 4), global ~ 0.2138.
 *   5. Blended multiple: 10^(0.5 * log10(cat_ratio) + 0.5 * (reg_log - log10(tvl))), clamped to [0.01, 3.0].
 *
 * Held-Out Validation (deterministic split: BigInt(sha256(slug)) % 5 === 0 -> 100 train / 28 test):
 *   - Blend test median |log10 error|: 0.6947 (multiplicative uncertainty interval x/÷4.95)
 *   - Blend within-2x accuracy: 21.4% | Blend out-of-sample R^2 (log10): -0.2153
 *
 * Cohort Launch Odds (TVL >= $5M cohort, base rate 0.549):
 *   - clamp(0.55 * categoryRate + 0.45 * ageBandRate + tvlTilt, 0.03, 0.95)
 */
import { createHash } from 'node:crypto';

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface SnapshotData {
  as_of?: string;
  source?: string;
  floor_usd?: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
}

export interface PeerComparable {
  slug: string;
  name: string;
  tvl: number;
  mcap: number;
  ratio: number;
}

export type VerdictTier = 'PURSUE' | 'SELECTIVE' | 'WATCH';

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl: number;
  change7d: number | null;
  ageYears: number | null;
  ageBand: '<1y' | '1-2y' | '>=2y' | 'unknown';
  listedAt: string | null;
  watchlist: boolean;
  implied: number;
  multiple: number;
  catPathValue: number;
  regPathValue: number;
  catRatio: number;
  catOffset: number;
  odds: number;
  catRate: number;
  catRateCount: number;
  catRateFallback: boolean;
  ageRate: number;
  tvlTilt: number;
  verdict: VerdictTier;
  verdictReason: string;
  totalCost: number;
  totalMinutes: number;
  capitalTier: string;
  capitalMidUsd: number;
  grossEvUsd: number;
  cost26wUsd: number;
  evFloorUsd: number;
  farmSteps: string[];
  peers: PeerComparable[];
}

export interface CategoryOffsetRow {
  category: string;
  peerCount: number;
  medianResidual: number;
  offset: number;
  shrunkRatio: number;
}

export interface EstimatorMetrics {
  key: 'regression' | 'category_ratio' | 'blend';
  label: string;
  medianAbsLogErr: number;
  intervalFactor: number;
  within2x: number;
  r2: number;
}

export interface RadarMeta {
  modelName: string;
  asOf: string;
  counts: {
    scanned: number;
    peers: number;
    deadTokens: number;
    cohortTotal: number;
    cohortTokenized: number;
    candidates: number;
    watchlistTotal: number;
    watchlistCovered: number;
    verdicts: Record<VerdictTier, number>;
  };
  beta: number[];
  betaLabels: string[];
  peerMedianAge: number;
  globalRatio: number;
  intervalFactor: number;
  totals: {
    impliedUsd: number;
    tvlUsd: number;
    medianMultiple: number;
    medianOdds: number;
  };
  offsets: CategoryOffsetRow[];
  validation: {
    trainCount: number;
    testCount: number;
    splitRule: string;
    estimators: EstimatorMetrics[];
  };
  cohortRates: {
    baseRate: number;
    cohortCount: number;
    cohortTokenized: number;
    ageBands: Array<{ band: string; total: number; tokenized: number; rate: number }>;
    categories: Array<{ category: string; total: number; tokenized: number; rate: number; usesFallback: boolean }>;
  };
  exclusions: {
    minTvlUsd: number;
    excludedCategories: string[];
    excludedNameWords: string[];
    excludedVersionSuffixes: string[];
    excludedPrefixes: string[];
    deadTokenCount: number;
  };
}

export interface ModelOutput {
  board: { rows: BoardRow[] };
  radarData: {
    meta: RadarMeta;
    rows: RadarRow[];
  };
}

const DEFAULT_AS_OF = '2026-11-14';
const MS_PER_YEAR = 365.25 * 86_400 * 1000;
const MIN_RANKABLE_TVL = 5_000_000;

const EXCLUDED_CATEGORIES = new Set<string>([
  'CEX',
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
]);

const EXCLUDED_WORD_RE = /\b(?:wrapped|staked|staking)\b/i;
const EXCLUDED_VERSION_RE = / (?:V2|v2|2\.0|V3|v3)$/;
const EXCLUDED_PREFIXES = [
  'Binance',
  'Coinbase',
  'Bybit',
  'Kraken',
  'Bitget',
  'OKX',
  'Bitfinex',
  'Gemini',
];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function roundTo(v: number, decimals: number): number {
  const f = Math.pow(10, decimals);
  return Math.round(v * f) / f;
}

function cmpCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : 0.5 * (sorted[mid - 1]! + sorted[mid]!);
}

function hasToken(p: SnapshotProtocol): boolean {
  return p.gecko_id !== null || p.symbol !== null;
}

function parseRefMs(asOf: string): number {
  const ms = Date.parse(`${asOf}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : Date.parse(`${DEFAULT_AS_OF}T00:00:00Z`);
}

function computeAgeYears(listedAt: string | null, refMs: number): number | null {
  if (!listedAt) return null;
  const listedMs = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(listedMs)) return null;
  return Math.max(0, (refMs - listedMs) / MS_PER_YEAR);
}

function ageBandOf(age: number | null): '<1y' | '1-2y' | '>=2y' | 'unknown' {
  if (age === null) return 'unknown';
  if (age < 1) return '<1y';
  if (age < 2) return '1-2y';
  return '>=2y';
}

function computeMomentum(change7d: number | null): number {
  if (change7d === null || !Number.isFinite(change7d)) return 0;
  return clamp(change7d, -0.6, 1.5);
}

function chainCountOf(p: SnapshotProtocol): number {
  return Math.max(1, Array.isArray(p.chains) ? p.chains.length : 1);
}

function featureRow(p: SnapshotProtocol, refMs: number, fallbackAge: number): number[] {
  const age = computeAgeYears(p.listed_at, refMs);
  return [
    1,
    Math.log10(p.tvl_usd),
    age === null ? fallbackAge : age,
    computeMomentum(p.change_7d),
    Math.log10(chainCountOf(p)),
  ];
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

function solveLinearSystem(matrix: number[][], rhs: number[]): number[] {
  const n = rhs.length;
  const aug = matrix.map((row, i) => [...row, rhs[i]!]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(aug[col]![col]!);
    for (let r = col + 1; r < n; r++) {
      const candidate = Math.abs(aug[r]![col]!);
      if (candidate > pivotAbs) {
        pivotAbs = candidate;
        pivotRow = r;
      }
    }
    if (pivotAbs < 1e-12) {
      throw new Error(`Singular normal equations matrix at column ${col}`);
    }
    if (pivotRow !== col) {
      const tmp = aug[col]!;
      aug[col] = aug[pivotRow]!;
      aug[pivotRow] = tmp;
    }

    const pivot = aug[col]![col]!;
    for (let c = col; c <= n; c++) aug[col]![c]! /= pivot;

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = aug[r]![col]!;
      if (factor === 0) continue;
      for (let c = col; c <= n; c++) {
        aug[r]![c]! -= factor * aug[col]![c]!;
      }
    }
  }

  return aug.map((row) => row[n]!);
}

function fitOls(X: number[][], y: number[]): number[] {
  const p = X[0]!.length;
  const xtx = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const xty = new Array<number>(p).fill(0);

  for (let i = 0; i < X.length; i++) {
    const row = X[i]!;
    const yi = y[i]!;
    for (let j = 0; j < p; j++) {
      const rj = row[j]!;
      xty[j]! += rj * yi;
      for (let k = j; k < p; k++) {
        xtx[j]![k]! += rj * row[k]!;
      }
    }
  }
  for (let j = 0; j < p; j++) {
    for (let k = 0; k < j; k++) {
      xtx[j]![k] = xtx[k]![j]!;
    }
  }
  return solveLinearSystem(xtx, xty);
}

interface FittedParams {
  beta: number[];
  peerMedianAge: number;
  globalRatio: number;
  offsets: Map<string, { peerCount: number; medianResidual: number; offset: number }>;
  ratios: Map<string, number>;
}

function fitValuationModel(peers: SnapshotProtocol[], refMs: number): FittedParams {
  const nonNullAges = peers
    .map((p) => computeAgeYears(p.listed_at, refMs))
    .filter((a): a is number => a !== null);
  const peerMedianAge = median(nonNullAges);

  const X = peers.map((p) => featureRow(p, refMs, peerMedianAge));
  const y = peers.map((p) => Math.log10(p.mcap_usd!));
  const beta = fitOls(X, y);

  const residualsByCat = new Map<string, number[]>();
  const ratiosByCat = new Map<string, number[]>();
  const allRatios: number[] = [];

  for (let i = 0; i < peers.length; i++) {
    const p = peers[i]!;
    const pred = dot(beta, X[i]!);
    const resid = y[i]! - pred;
    const ratio = p.mcap_usd! / p.tvl_usd;
    allRatios.push(ratio);

    const catRes = residualsByCat.get(p.category) ?? [];
    catRes.push(resid);
    residualsByCat.set(p.category, catRes);

    const catRat = ratiosByCat.get(p.category) ?? [];
    catRat.push(ratio);
    ratiosByCat.set(p.category, catRat);
  }

  const globalRatio = median(allRatios);

  const offsets = new Map<string, { peerCount: number; medianResidual: number; offset: number }>();
  for (const [cat, resList] of residualsByCat.entries()) {
    const n = resList.length;
    const medRes = median(resList);
    if (n >= 3) {
      offsets.set(cat, {
        peerCount: n,
        medianResidual: medRes,
        offset: medRes * (n / (n + 4)),
      });
    }
  }

  const ratios = new Map<string, number>();
  for (const [cat, ratList] of ratiosByCat.entries()) {
    const n = ratList.length;
    const medRat = median(ratList);
    ratios.set(cat, (medRat * n + globalRatio * 4) / (n + 4));
  }

  return { beta, peerMedianAge, globalRatio, offsets, ratios };
}

function predictProtocol(p: SnapshotProtocol, params: FittedParams, refMs: number): {
  regLog: number;
  catRatio: number;
  catOffset: number;
  multiple: number;
  implied: number;
  catPathValue: number;
  regPathValue: number;
} {
  const feats = featureRow(p, refMs, params.peerMedianAge);
  const catOffset = params.offsets.get(p.category)?.offset ?? 0;
  const catRatio = params.ratios.get(p.category) ?? params.globalRatio;
  const regLog = dot(params.beta, feats) + catOffset;
  const logTvl = Math.log10(p.tvl_usd);
  const blendLogMult = 0.5 * Math.log10(catRatio) + 0.5 * (regLog - logTvl);
  const multiple = clamp(Math.pow(10, blendLogMult), 0.01, 3.0);
  const implied = Math.round(p.tvl_usd * multiple);
  const catPathValue = Math.round(p.tvl_usd * catRatio);
  const regPathValue = Math.round(Math.pow(10, regLog));
  return { regLog, catRatio, catOffset, multiple, implied, catPathValue, regPathValue };
}

function isHeldOutSlug(slug: string): boolean {
  const hex = createHash('sha256').update(slug, 'utf8').digest('hex');
  return BigInt(`0x${hex}`) % 5n === 0n;
}

function evaluateEstimator(
  key: 'regression' | 'category_ratio' | 'blend',
  label: string,
  actualLogs: number[],
  predLogs: number[],
): EstimatorMetrics {
  const absErrors = actualLogs.map((a, i) => Math.abs(a - predLogs[i]!));
  const medErr = median(absErrors);
  const within2xThreshold = Math.log10(2);
  const withinCount = absErrors.filter((e) => e <= within2xThreshold).length;

  const meanActual = actualLogs.reduce((s, v) => s + v, 0) / actualLogs.length;
  let ssRes = 0;
  let ssTot = 0;
  for (let i = 0; i < actualLogs.length; i++) {
    const diff = actualLogs[i]! - predLogs[i]!;
    ssRes += diff * diff;
    const dev = actualLogs[i]! - meanActual;
    ssTot += dev * dev;
  }
  const r2 = ssTot > 0 ? 1 - ssRes / ssTot : 0;

  return {
    key,
    label,
    medianAbsLogErr: roundTo(medErr, 4),
    intervalFactor: roundTo(Math.pow(10, medErr), 2),
    within2x: roundTo(withinCount / actualLogs.length, 4),
    r2: roundTo(r2, 4),
  };
}

function runHeldOutValidation(peers: SnapshotProtocol[], refMs: number): {
  trainCount: number;
  testCount: number;
  splitRule: string;
  estimators: EstimatorMetrics[];
  rawBlendIntervalFactor: number;
} {
  const train: SnapshotProtocol[] = [];
  const test: SnapshotProtocol[] = [];
  for (const p of peers) {
    if (isHeldOutSlug(p.slug)) test.push(p);
    else train.push(p);
  }

  const fitted = fitValuationModel(train, refMs);
  const actualLogs: number[] = [];
  const regLogs: number[] = [];
  const catLogs: number[] = [];
  const blendLogs: number[] = [];

  for (const p of test) {
    const pred = predictProtocol(p, fitted, refMs);
    actualLogs.push(Math.log10(p.mcap_usd!));
    regLogs.push(pred.regLog);
    catLogs.push(Math.log10(p.tvl_usd * pred.catRatio));
    blendLogs.push(Math.log10(p.tvl_usd * pred.multiple));
  }

  const regMetrics = evaluateEstimator('regression', 'OLS Regression (+ category offsets)', actualLogs, regLogs);
  const catMetrics = evaluateEstimator('category_ratio', 'Category Ratio (shrunk MCap/TVL)', actualLogs, catLogs);
  const blendMetrics = evaluateEstimator('blend', '50/50 Log-Blend (ranking estimator)', actualLogs, blendLogs);

  const blendAbsErrors = actualLogs.map((a, i) => Math.abs(a - blendLogs[i]!));
  const rawBlendIntervalFactor = Math.pow(10, median(blendAbsErrors));

  return {
    trainCount: train.length,
    testCount: test.length,
    splitRule: 'BigInt(sha256(slug)) % 5 === 0 -> test',
    estimators: [regMetrics, catMetrics, blendMetrics],
    rawBlendIntervalFactor,
  };
}

function isRankable(p: SnapshotProtocol): boolean {
  if (hasToken(p)) return false;
  if (!(typeof p.tvl_usd === 'number' && Number.isFinite(p.tvl_usd) && p.tvl_usd >= MIN_RANKABLE_TVL)) return false;
  if (EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (EXCLUDED_WORD_RE.test(p.name)) return false;
  if (EXCLUDED_VERSION_RE.test(p.name)) return false;
  for (const prefix of EXCLUDED_PREFIXES) {
    if (p.name.startsWith(prefix)) return false;
  }
  return true;
}

interface CohortStats {
  baseRate: number;
  cohortCount: number;
  cohortTokenized: number;
  catMap: Map<string, { total: number; tokenized: number; rate: number; usesFallback: boolean }>;
  ageMap: Map<string, { total: number; tokenized: number; rate: number }>;
}

function computeCohortStats(protocols: SnapshotProtocol[], refMs: number): CohortStats {
  const cohort = protocols.filter((p) => typeof p.tvl_usd === 'number' && p.tvl_usd >= MIN_RANKABLE_TVL);
  const cohortTokenized = cohort.filter((p) => hasToken(p)).length;
  const baseRate = cohort.length > 0 ? cohortTokenized / cohort.length : 0.5;

  const catCounts = new Map<string, { total: number; tokenized: number }>();
  const ageCounts = new Map<string, { total: number; tokenized: number }>([
    ['<1y', { total: 0, tokenized: 0 }],
    ['1-2y', { total: 0, tokenized: 0 }],
    ['>=2y', { total: 0, tokenized: 0 }],
  ]);

  for (const p of cohort) {
    const tok = hasToken(p) ? 1 : 0;
    const c = catCounts.get(p.category) ?? { total: 0, tokenized: 0 };
    c.total += 1;
    c.tokenized += tok;
    catCounts.set(p.category, c);

    const band = ageBandOf(computeAgeYears(p.listed_at, refMs));
    if (band !== 'unknown') {
      const a = ageCounts.get(band)!;
      a.total += 1;
      a.tokenized += tok;
    }
  }

  const catMap = new Map<string, { total: number; tokenized: number; rate: number; usesFallback: boolean }>();
  for (const [cat, stats] of catCounts.entries()) {
    const usesFallback = stats.total < 10;
    const rate = usesFallback ? baseRate : stats.tokenized / stats.total;
    catMap.set(cat, { ...stats, rate, usesFallback });
  }

  const ageMap = new Map<string, { total: number; tokenized: number; rate: number }>();
  for (const [band, stats] of ageCounts.entries()) {
    const rate = stats.total > 0 ? stats.tokenized / stats.total : baseRate;
    ageMap.set(band, { ...stats, rate });
  }

  return {
    baseRate,
    cohortCount: cohort.length,
    cohortTokenized,
    catMap,
    ageMap,
  };
}

interface PlaybookSpec {
  costs: [number, number, number, number, number];
  minutes: [number, number, number, number, number];
  build: (name: string, chain: string, tier: string) => [string, string, string, string, string];
}

function capitalTierFor(tvl: number): { label: string; midUsd: number } {
  if (tvl >= 1_000_000_000) return { label: '$500-$2,000', midUsd: 1250 };
  if (tvl >= 100_000_000) return { label: '$250-$1,000', midUsd: 625 };
  return { label: '$100-$500', midUsd: 300 };
}

function buildCategoryPlaybook(category: string, firstChain: string): PlaybookSpec {
  const ethBump = firstChain === 'Ethereum' ? 1 : 0;

  switch (category) {
    case 'Dexs':
      return {
        costs: [3 + ethBump, 4 + ethBump, 3 + ethBump, 2, 0],
        minutes: [10, 15, 10, 10, 5],
        build: (name, chain, tier) => [
          `Bridge ${tier} into ${chain} and execute two genuine spot swaps on ${name} across liquid pairs to establish organic weekly routing activity`,
          `Seed a concentrated or full-range liquidity position of ${tier} on ${name} (${chain}) in a major pool and let fees accrue for at least one full week`,
          `Return weekly to ${name} on ${chain} to rebalance out-of-range liquidity and execute one natural spot swap rather than churning empty volume`,
          `Claim accrued LP fees on ${name} (${chain}) every week and log realized slippage versus gas so net weekly cost stays strictly controlled`,
          `Check ${name} official documentation, governance forum, and community channels each week for confirmed points seasons or token launch notices`,
        ],
      };

    case 'Lending':
      return {
        costs: [2 + ethBump, 3 + ethBump, 2 + ethBump, 1, 0],
        minutes: [10, 12, 10, 8, 5],
        build: (name, chain, tier) => [
          `Supply ${tier} of blue-chip collateral or stablecoins into a core ${name} market on ${chain} and hold continuously across weekly snapshots`,
          `Optionally borrow 20-35% LTV of a correlated asset on ${name} (${chain}) to register two-sided market usage while maintaining a wide health factor`,
          `Review utilization, borrow APR, and collateral health on ${name} (${chain}) once each week, repaying debt promptly if borrow rates spike`,
          `Add or top up a small weekly deposit on ${name} (${chain}) and track net interest earned against gas spend in a personal farming ledger`,
          `Monitor ${name} official announcements, governance forum, and points dashboard weekly for snapshot schedules or token distribution updates`,
        ],
      };

    case 'Yield':
      return {
        costs: [2 + ethBump, 3 + ethBump, 2 + ethBump, 1, 0],
        minutes: [10, 12, 10, 8, 5],
        build: (name, chain, tier) => [
          `Deposit ${tier} into a flagship yield vault or fixed-rate maturity pool on ${name} (${chain}) with audited contracts and deep exit liquidity`,
          `Hold the ${name} yield receipt token across consecutive weekly epochs on ${chain} instead of rotating daily and burning execution fees`,
          `Inspect weekly APY decay, underlying strategy venues, and withdrawal queues on ${name} (${chain}) before rolling into the next epoch`,
          `Harvest or auto-compound earned yield on ${name} (${chain}) on a weekly cadence whenever accrued rewards clearly exceed transaction gas`,
          `Follow ${name} official channels, docs, and governance forum weekly to catch points multipliers, partner campaigns, or token announcements`,
        ],
      };

    case 'Yield Aggregator':
      return {
        costs: [2 + ethBump, 2 + ethBump, 2 + ethBump, 1, 0],
        minutes: [10, 10, 10, 8, 5],
        build: (name, chain, tier) => [
          `Allocate ${tier} across one or two audited auto-compounding vaults on ${name} (${chain}) backed by liquid blue-chip or stablecoin strategies`,
          `Keep your ${name} vault shares staked continuously on ${chain} for multiple weekly cycles so time-weighted balance snapshots accumulate cleanly`,
          `Audit vault fee splits, harvest frequency, and underlying pool liquidity on ${name} (${chain}) every week to avoid illiquid tail strategies`,
          `Perform one disciplined weekly position check or top-up on ${name} (${chain}), keeping gas outlays minimal relative to deposited principal`,
          `Check ${name} official channels, governance forum, and points trackers weekly for fee-rebate programs or upcoming token eligibility criteria`,
        ],
      };

    case 'Derivatives':
      return {
        costs: [4 + ethBump, 5 + ethBump, 4 + ethBump, 2, 0],
        minutes: [12, 15, 12, 10, 5],
        build: (name, chain, tier) => [
          `Deposit ${tier} of margin collateral into ${name} on ${chain} using isolated margin and strict stop limits on liquid BTC or ETH markets`,
          `Trade modest directional or hedged perpetual positions weekly on ${name} (${chain}) — never wash-trade or spam self-offsetting fills`,
          `If ${name} offers a liquidity vault on ${chain}, allocate part of ${tier} passively and hold across weekly settlement cycles to earn real fees`,
          `Track weekly funding payments, taker fees, and realized PnL on ${name} (${chain}) so trading drag stays tightly bounded under your budget`,
          `Verify ${name} official channels, governance forum, and points rules weekly for authentic trader rewards and token generation announcements`,
        ],
      };

    case 'RWA':
      return {
        costs: [4 + ethBump, 4 + ethBump, 4 + ethBump, 3, 0],
        minutes: [15, 12, 10, 10, 5],
        build: (name, chain, tier) => [
          `Confirm jurisdiction eligibility and mint or acquire ${tier} of the core tokenized asset issued by ${name} on ${chain} via official rails`,
          `Hold the ${name} RWA token in a non-custodial wallet on ${chain} across consecutive weekly snapshots to establish durable holder tenure`,
          `Where supported, deploy your ${name} RWA token on ${chain} into an audited DeFi collateral or liquidity integration on a weekly check-in`,
          `Verify weekly net yield, redemption spreads, and reserve attestations for ${name} (${chain}) so mint and exit friction stays predictable`,
          `Track ${name} official channels, governance forum, and institutional notices weekly for loyalty points programs or governance token launches`,
        ],
      };

    case 'Risk Curators':
      return {
        costs: [2 + ethBump, 3 + ethBump, 2 + ethBump, 2, 0],
        minutes: [10, 12, 10, 8, 5],
        build: (name, chain, tier) => [
          `Deposit ${tier} into a flagship lending vault curated by ${name} on ${chain}, selecting liquid stablecoin or ETH collateral markets`,
          `Maintain your ${name} curated vault balance on ${chain} continuously across weekly snapshots to accumulate time-weighted curator participation`,
          `Review ${name}'s weekly market allocation caps, collateral whitelist changes, and utilization levels on ${chain} before adjusting exposure`,
          `Claim or monitor secondary incentive emissions linked to ${name} vaults on ${chain} once per week while avoiding unnecessary deposit churn`,
          `Follow ${name} official channels, risk reports, and governance forum weekly for curated-vault points campaigns or token launch news`,
        ],
      };

    case 'Onchain Capital Allocator':
      return {
        costs: [3 + ethBump, 3 + ethBump, 3 + ethBump, 2, 0],
        minutes: [10, 12, 10, 10, 5],
        build: (name, chain, tier) => [
          `Allocate ${tier} into a primary onchain strategy vault managed by ${name} on ${chain} after reviewing its redemption window and fee terms`,
          `Hold the ${name} strategy receipt token on ${chain} across consecutive weekly epochs so share duration registers in allocator snapshots`,
          `Check weekly NAV reporting, underlying protocol exposures, and liquidity buffers on ${name} (${chain}) to confirm disciplined risk posture`,
          `Reconcile weekly management fees and accrued yield from ${name} (${chain}) against transaction costs, rebalancing only when allocations drift`,
          `Check ${name} official channels, allocator updates, and governance forum weekly for points incentives or governance token announcements`,
        ],
      };

    case 'Leveraged Farming':
      return {
        costs: [4 + ethBump, 5 + ethBump, 4 + ethBump, 3, 0],
        minutes: [12, 15, 12, 10, 5],
        build: (name, chain, tier) => [
          `Open a conservative 1.5x-2x leveraged position with ${tier} on ${name} (${chain}) using correlated assets to minimize liquidation risk`,
          `Keep the ${name} leveraged vault active across weekly epochs on ${chain} rather than opening high-leverage short bursts that bleed fees`,
          `Inspect weekly borrow rates, liquidation price, and pool rewards on ${name} (${chain}), deleveraging immediately if net spread turns negative`,
          `Harvest farming rewards and trim excess debt on ${name} (${chain}) on a weekly schedule while logging gas and borrow cost per cycle`,
          `Monitor ${name} official channels, docs, and governance forum weekly for leveraged-LP points boosts or confirmed token launch schedules`,
        ],
      };

    case 'Basis Trading':
      return {
        costs: [4 + ethBump, 5 + ethBump, 4 + ethBump, 3, 0],
        minutes: [12, 15, 12, 10, 5],
        build: (name, chain, tier) => [
          `Mint or deposit ${tier} into the core delta-neutral basis product on ${name} (${chain}) and confirm current funding regime before sizing`,
          `Stake the ${name} basis-yield receipt token on ${chain} across consecutive weekly epochs to capture both funding yield and tenure snapshots`,
          `Audit weekly perp funding rates, insurance fund coverage, and redemption cooldowns on ${name} (${chain}) to verify neutral hedge health`,
          `Log weekly net APY versus entry and exit slippage on ${name} (${chain}), keeping position adjustments to at most one planned weekly action`,
          `Follow ${name} official channels, transparency dashboards, and governance forum weekly for points multipliers or token launch updates`,
        ],
      };

    default:
      return {
        costs: [2 + ethBump, 3 + ethBump, 2 + ethBump, 2, 0],
        minutes: [10, 12, 10, 8, 5],
        build: (name, chain, tier) => [
          `Deploy ${tier} into the primary audited contract or market of ${name} on ${chain} to establish a verifiable onchain footprint`,
          `Maintain active principal or recurring genuine usage on ${name} (${chain}) across consecutive weekly snapshots rather than one-off dust txs`,
          `Perform one purposeful weekly interaction on ${name} (${chain}) — deposit, claim, or rebalance — while keeping gas overhead disciplined`,
          `Review TVL stability, contract permissions, and net weekly cost on ${name} (${chain}) every week to protect principal during farming`,
          `Check ${name} official channels, documentation, and governance forum weekly for verified points programs or token launch announcements`,
        ],
      };
  }
}

function generateFarmSteps(p: SnapshotProtocol): {
  steps: string[];
  totalCost: number;
  totalMinutes: number;
  capitalTier: string;
  capitalMidUsd: number;
} {
  const firstChain = p.chains[0] ?? 'Ethereum';
  const { label: tier, midUsd } = capitalTierFor(p.tvl_usd);
  const spec = buildCategoryPlaybook(p.category, firstChain);
  const rawSteps = spec.build(p.name, firstChain, tier);

  const steps = rawSteps.map((text, idx) => {
    const cost = spec.costs[idx]!;
    const mins = spec.minutes[idx]!;
    const tag = `(~$${cost}, ~${mins} min)`;
    let full = `${text} ${tag}`;
    if (full.length > 300) {
      const maxPrefix = 300 - tag.length - 1;
      full = `${text.slice(0, maxPrefix).trimEnd()} ${tag}`;
    }
    if (full.length < 60 || full.length > 300) {
      throw new Error(`Farm step length out of 60..300 bounds (${full.length}) for ${p.slug}: ${full}`);
    }
    if (!/\(~\$\d+, ~\d+ min\)$/.test(full)) {
      throw new Error(`Farm step missing valid cost tag for ${p.slug}: ${full}`);
    }
    return full;
  });

  const totalCost = spec.costs.reduce((s, v) => s + v, 0);
  const totalMinutes = spec.minutes.reduce((s, v) => s + v, 0);

  return { steps, totalCost, totalMinutes, capitalTier: tier, capitalMidUsd: midUsd };
}

function formatCompactUsd(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
  return `$${v.toFixed(0)}`;
}

function classifyVerdict(
  odds: number,
  implied: number,
  multiple: number,
  totalCost: number,
): { verdict: VerdictTier; reason: string } {
  if (odds >= 0.45 && implied >= 25_000_000 && multiple >= 0.15 && totalCost <= 15) {
    return {
      verdict: 'PURSUE',
      reason: `Passes all triage gates: ${(odds * 100).toFixed(1)}% odds, ${formatCompactUsd(implied)} implied, ${multiple.toFixed(2)}x multiple, $${totalCost}/wk cost.`,
    };
  }
  if (odds >= 0.3 && implied >= 10_000_000) {
    const misses: string[] = [];
    if (odds < 0.45) misses.push(`odds ${(odds * 100).toFixed(1)}% < 45%`);
    if (implied < 25_000_000) misses.push(`implied ${formatCompactUsd(implied)} < $25M`);
    if (multiple < 0.15) misses.push(`multiple ${multiple.toFixed(2)}x < 0.15x`);
    if (totalCost > 15) misses.push(`weekly cost $${totalCost} > $15`);
    return {
      verdict: 'SELECTIVE',
      reason: `Clears selective floor; held from PURSUE by ${misses.join(', ')}.`,
    };
  }
  const gaps: string[] = [];
  if (odds < 0.3) gaps.push(`odds ${(odds * 100).toFixed(1)}% < 30%`);
  if (implied < 10_000_000) gaps.push(`implied ${formatCompactUsd(implied)} < $10M`);
  return {
    verdict: 'WATCH',
    reason: `Below selective threshold: ${gaps.join(' and ')}.`,
  };
}

function findClosestPeers(p: SnapshotProtocol, peersByCat: Map<string, SnapshotProtocol[]>): PeerComparable[] {
  const sameCat = peersByCat.get(p.category) ?? [];
  const logTvl = Math.log10(p.tvl_usd);
  return [...sameCat]
    .sort((a, b) => {
      const da = Math.abs(Math.log10(a.tvl_usd) - logTvl);
      const db = Math.abs(Math.log10(b.tvl_usd) - logTvl);
      if (da !== db) return da - db;
      return cmpCodeUnit(a.slug, b.slug);
    })
    .slice(0, 3)
    .map((peer) => ({
      slug: peer.slug,
      name: peer.name,
      tvl: Math.round(peer.tvl_usd),
      mcap: Math.round(peer.mcap_usd!),
      ratio: roundTo(peer.mcap_usd! / peer.tvl_usd, 3),
    }));
}

export function runModel(snapshot: SnapshotData): ModelOutput {
  const asOf = snapshot.as_of ?? DEFAULT_AS_OF;
  const refMs = parseRefMs(asOf);
  const protocols = snapshot.protocols;
  const watchlistSet = new Set(snapshot.watchlist ?? []);

  const deadTokens = protocols.filter(
    (p) => typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) && p.mcap_usd <= 0,
  );
  const peers = protocols.filter(
    (p) =>
      typeof p.mcap_usd === 'number' &&
      Number.isFinite(p.mcap_usd) &&
      p.mcap_usd > 0 &&
      typeof p.tvl_usd === 'number' &&
      Number.isFinite(p.tvl_usd) &&
      p.tvl_usd > 0,
  );

  if (peers.length === 0) {
    throw new Error('No valid tokenized peers found in snapshot');
  }

  const fitted = fitValuationModel(peers, refMs);
  const validation = runHeldOutValidation(peers, refMs);
  const cohort = computeCohortStats(protocols, refMs);

  const peersByCat = new Map<string, SnapshotProtocol[]>();
  for (const peer of peers) {
    const arr = peersByCat.get(peer.category) ?? [];
    arr.push(peer);
    peersByCat.set(peer.category, arr);
  }

  const rankable = protocols.filter(isRankable);
  const rankableSlugs = new Set(rankable.map((p) => p.slug));
  const missingWatchlist = [...watchlistSet].filter((slug) => !rankableSlugs.has(slug));
  if (missingWatchlist.length > 0) {
    throw new Error(`Watchlist slugs missing from rankable set: ${missingWatchlist.join(', ')}`);
  }

  interface ScoredCandidate {
    protocol: SnapshotProtocol;
    rawImplied: number;
    multiple: number;
    catPathValue: number;
    regPathValue: number;
    catRatio: number;
    catOffset: number;
  }

  const scored: ScoredCandidate[] = rankable.map((protocol) => {
    const pred = predictProtocol(protocol, fitted, refMs);
    return {
      protocol,
      rawImplied: pred.implied,
      multiple: pred.multiple,
      catPathValue: pred.catPathValue,
      regPathValue: pred.regPathValue,
      catRatio: pred.catRatio,
      catOffset: pred.catOffset,
    };
  });

  scored.sort((a, b) => {
    if (b.rawImplied !== a.rawImplied) return b.rawImplied - a.rawImplied;
    return cmpCodeUnit(a.protocol.slug, b.protocol.slug);
  });

  const n = scored.length;
  const boardRows: BoardRow[] = [];
  const radarRows: RadarRow[] = [];
  const verdictCounts: Record<VerdictTier, number> = { PURSUE: 0, SELECTIVE: 0, WATCH: 0 };

  for (let idx = 0; idx < n; idx++) {
    const item = scored[idx]!;
    const p = item.protocol;
    const rank = idx + 1;
    const implied = Math.max(item.rawImplied - idx, n - idx);

    const ageYears = computeAgeYears(p.listed_at, refMs);
    const band = ageBandOf(ageYears);
    const catInfo = cohort.catMap.get(p.category);
    const catRate = catInfo ? catInfo.rate : cohort.baseRate;
    const catRateCount = catInfo ? catInfo.total : 0;
    const catRateFallback = catInfo ? catInfo.usesFallback : true;
    const ageRate = band === 'unknown' ? cohort.baseRate : (cohort.ageMap.get(band)?.rate ?? cohort.baseRate);

    let tvlTilt = 0;
    if (p.tvl_usd >= 500_000_000) tvlTilt = 0.1;
    else if (p.tvl_usd >= 100_000_000) tvlTilt = 0.05;
    else if (p.tvl_usd < 10_000_000) tvlTilt = -0.05;

    const odds = roundTo(clamp(0.55 * catRate + 0.45 * ageRate + tvlTilt, 0.03, 0.95), 3);
    const multipleRounded = roundTo(item.multiple, 3);
    const farm = generateFarmSteps(p);

    const grossEvUsd = roundTo(0.05 * implied * (farm.capitalMidUsd / p.tvl_usd) * odds, 2);
    const cost26wUsd = farm.totalCost * 26;
    const evFloorUsd = roundTo(grossEvUsd - cost26wUsd, 2);

    const { verdict, reason } = classifyVerdict(odds, implied, multipleRounded, farm.totalCost);
    verdictCounts[verdict] += 1;

    boardRows.push({
      slug: p.slug,
      name: p.name,
      rank,
      implied_value_usd: implied,
      farm_steps: farm.steps,
    });

    radarRows.push({
      rank,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: [...p.chains],
      tvl: Math.round(p.tvl_usd),
      change7d: p.change_7d === null ? null : roundTo(p.change_7d, 2),
      ageYears: ageYears === null ? null : roundTo(ageYears, 2),
      ageBand: band,
      listedAt: p.listed_at,
      watchlist: watchlistSet.has(p.slug),
      implied,
      multiple: multipleRounded,
      catPathValue: item.catPathValue,
      regPathValue: item.regPathValue,
      catRatio: roundTo(item.catRatio, 4),
      catOffset: roundTo(item.catOffset, 4),
      odds,
      catRate: roundTo(catRate, 3),
      catRateCount,
      catRateFallback,
      ageRate: roundTo(ageRate, 3),
      tvlTilt,
      verdict,
      verdictReason: reason,
      totalCost: farm.totalCost,
      totalMinutes: farm.totalMinutes,
      capitalTier: farm.capitalTier,
      capitalMidUsd: farm.capitalMidUsd,
      grossEvUsd,
      cost26wUsd,
      evFloorUsd,
      farmSteps: farm.steps,
      peers: findClosestPeers(p, peersByCat),
    });
  }

  // Contract invariant assertions for board.json
  if (boardRows.length < 100 || boardRows.length > 4000) {
    throw new Error(`Board row count ${boardRows.length} outside [100, 4000]`);
  }
  const seenSlugs = new Set<string>();
  for (let i = 0; i < boardRows.length; i++) {
    const r = boardRows[i]!;
    if (seenSlugs.has(r.slug)) throw new Error(`Duplicate slug in board output: ${r.slug}`);
    seenSlugs.add(r.slug);
    if (r.rank !== i + 1) throw new Error(`Rank discontinuity at index ${i}`);
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 1e14) {
      throw new Error(`Invalid implied_value_usd for ${r.slug}: ${r.implied_value_usd}`);
    }
    if (i > 0 && r.implied_value_usd > boardRows[i - 1]!.implied_value_usd) {
      throw new Error(`Non-increasing implied_value_usd violated at rank ${r.rank}`);
    }
    if (r.farm_steps.length !== 5) {
      throw new Error(`Expected 5 farm_steps for ${r.slug}, got ${r.farm_steps.length}`);
    }
  }

  const offsetsList: CategoryOffsetRow[] = [...fitted.offsets.entries()]
    .map(([category, info]) => ({
      category,
      peerCount: info.peerCount,
      medianResidual: roundTo(info.medianResidual, 4),
      offset: roundTo(info.offset, 4),
      shrunkRatio: roundTo(fitted.ratios.get(category) ?? fitted.globalRatio, 4),
    }))
    .sort((a, b) => {
      if (b.peerCount !== a.peerCount) return b.peerCount - a.peerCount;
      return cmpCodeUnit(a.category, b.category);
    });

  const cohortCategories = [...cohort.catMap.entries()]
    .map(([category, info]) => ({
      category,
      total: info.total,
      tokenized: info.tokenized,
      rate: roundTo(info.rate, 3),
      usesFallback: info.usesFallback,
    }))
    .sort((a, b) => {
      if (b.total !== a.total) return b.total - a.total;
      return cmpCodeUnit(a.category, b.category);
    });

  const cohortAgeBands = ['<1y', '1-2y', '>=2y'].map((band) => {
    const info = cohort.ageMap.get(band)!;
    return {
      band,
      total: info.total,
      tokenized: info.tokenized,
      rate: roundTo(info.rate, 3),
    };
  });

  const totalImpliedUsd = radarRows.reduce((s, r) => s + r.implied, 0);
  const totalTvlUsd = radarRows.reduce((s, r) => s + r.tvl, 0);

  const meta: RadarMeta = {
    modelName: 'radar-3 (fitted)',
    asOf,
    counts: {
      scanned: protocols.length,
      peers: peers.length,
      deadTokens: deadTokens.length,
      cohortTotal: cohort.cohortCount,
      cohortTokenized: cohort.cohortTokenized,
      candidates: radarRows.length,
      watchlistTotal: watchlistSet.size,
      watchlistCovered: watchlistSet.size - missingWatchlist.length,
      verdicts: verdictCounts,
    },
    beta: fitted.beta.map((b) => roundTo(b, 4)),
    betaLabels: ['Intercept', 'log10(TVL)', 'Age (years)', 'Momentum (7d)', 'log10(Chains)'],
    peerMedianAge: roundTo(fitted.peerMedianAge, 3),
    globalRatio: roundTo(fitted.globalRatio, 4),
    intervalFactor: roundTo(validation.rawBlendIntervalFactor, 2),
    totals: {
      impliedUsd: totalImpliedUsd,
      tvlUsd: totalTvlUsd,
      medianMultiple: roundTo(median(radarRows.map((r) => r.multiple)), 3),
      medianOdds: roundTo(median(radarRows.map((r) => r.odds)), 3),
    },
    offsets: offsetsList,
    validation: {
      trainCount: validation.trainCount,
      testCount: validation.testCount,
      splitRule: validation.splitRule,
      estimators: validation.estimators,
    },
    cohortRates: {
      baseRate: roundTo(cohort.baseRate, 3),
      cohortCount: cohort.cohortCount,
      cohortTokenized: cohort.cohortTokenized,
      ageBands: cohortAgeBands,
      categories: cohortCategories,
    },
    exclusions: {
      minTvlUsd: MIN_RANKABLE_TVL,
      excludedCategories: [...EXCLUDED_CATEGORIES].sort(cmpCodeUnit),
      excludedNameWords: ['wrapped', 'staked', 'staking'],
      excludedVersionSuffixes: ['V2', 'v2', '2.0', 'V3', 'v3'],
      excludedPrefixes: [...EXCLUDED_PREFIXES],
      deadTokenCount: deadTokens.length,
    },
  };

  return {
    board: { rows: boardRows },
    radarData: { meta, rows: radarRows },
  };
}
