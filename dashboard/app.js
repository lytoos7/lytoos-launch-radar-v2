(function () {
'use strict';
const $ = (id) => document.getElementById(id);
const DATA = window.RADAR_DATA;
if (!DATA || !Array.isArray(DATA.rows) || !DATA.meta) {
  const banner = $('data-error');
  banner.hidden = false;
  banner.textContent =
    'Radar data failed to load (data.js is missing or unreadable), so the board cannot render. ' +
    'Serve the whole output folder, with data.js beside the dashboard folder, and reload.';
  return;
}
const rows = DATA.rows;
const meta = DATA.meta;

const fmtUsd = (v) => {
  if (!Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  if (abs >= 999.5e9) return '$' + (v / 1e12).toFixed(2) + 'T';
  if (abs >= 999.5e6) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (abs >= 999.5e3) return '$' + (v / 1e6).toFixed(abs >= 1e8 ? 0 : 1) + 'M';
  if (abs >= 1e3) return '$' + (v / 1e3).toFixed(0) + 'K';
  return '$' + Math.round(v);
};
const fmtMoney = (v) => '$' + v.toFixed(2);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

// ---- stat band ---------------------------------------------------------
$('asof').textContent = meta.asOf;
$('foot-asof').textContent = meta.asOf;
$('interval-factor').textContent = meta.intervalFactor;
const stats = [
  [meta.scanned, 'Protocols scanned', ''],
  [meta.peersFitted, 'Tokenized peers fitted', ''],
  ['x/÷' + meta.validation.testMedianFactor, 'Held-out median error', 'amber'],
  [meta.candidates, 'Pre-token candidates', ''],
  [meta.watchlistCovered + '/' + meta.watchlistTotal, 'Watchlist covered', ''],
  [fmtUsd(meta.totalImplied), 'Total implied value', ''],
];
$('stats').innerHTML = stats.map(([v, k, cls]) =>
  `<div class="stat"><div class="v ${cls}">${v}</div><div class="k">${k}</div></div>`).join('');

// ---- controls ----------------------------------------------------------
const cats = [...new Set(rows.map((r) => r.category))].sort();
const chains = [...new Set(rows.flatMap((r) => r.chains))].sort();
$('fcat').innerHTML = '<option value="">All categories</option>' +
  cats.map((c) => `<option>${esc(c)}</option>`).join('');
$('fchain').innerHTML = '<option value="">All chains</option>' +
  chains.map((c) => `<option>${esc(c)}</option>`).join('');

const SORT_KEYS = ['implied', 'odds', 'tvl', 'multiple', 'rank'];
const state = { q: '', cat: '', chain: '', verdict: '', sort: 'implied', dir: -1 };

function visible() {
  const q = state.q.trim().toLowerCase();
  const out = rows.filter((r) =>
    (!q || r.name.toLowerCase().includes(q) || r.category.toLowerCase().includes(q) ||
      r.slug.toLowerCase().includes(q) ||
      r.chains.some((c) => c.toLowerCase().includes(q))) &&
    (!state.cat || r.category === state.cat) &&
    (!state.chain || r.chains.includes(state.chain)) &&
    (!state.verdict || r.verdict === state.verdict));
  const key = state.sort;
  out.sort((a, b) => state.dir * (a[key] - b[key]) || a.rank - b.rank);
  return out;
}

function syncSortUi() {
  $('sort').value = state.sort;
  const overdueOn = state.sort === 'odds' && state.dir === -1;
  $('overdue').setAttribute('aria-pressed', String(overdueOn));
  $('overdue').classList.toggle('active', overdueOn);
  for (const th of document.querySelectorAll('th[data-sort]')) {
    if (th.dataset.sort === state.sort) {
      th.setAttribute('aria-sort', state.dir === -1 ? 'descending' : 'ascending');
    } else {
      th.removeAttribute('aria-sort');
    }
  }
}

function renderBoard() {
  const list = visible();
  $('count').textContent = list.length + ' of ' + rows.length + ' shown';
  $('empty').hidden = list.length > 0;
  $('rows').innerHTML = list.map((r) => `
    <tr data-slug="${esc(r.slug)}" class="${r.prime ? 'prime' : ''}" tabindex="0">
      <td class="num rank">${r.rank}</td>
      <td><span class="pname">${esc(r.name)}</span>${r.prime ? '<span class="prime-tag">Prime candidate</span>' : ''}
        <span class="chains">${esc(r.chains.slice(0, 3).join(' · '))}${r.chains.length > 3 ? ' +' + (r.chains.length - 3) : ''}</span></td>
      <td class="cat">${esc(r.category)}</td>
      <td class="num">${fmtUsd(r.tvl)}</td>
      <td class="num"><span class="implied">${fmtUsd(r.implied)}</span>
        <span class="interval">${fmtUsd(Math.round(r.implied / meta.intervalFactor))} – ${fmtUsd(Math.round(r.implied * meta.intervalFactor))}</span></td>
      <td class="num mult">${r.multiple.toFixed(2)}x</td>
      <td class="odds-cell"><div class="odds-bar"><div class="odds-fill" style="width:${Math.round(r.odds * 100)}%"></div></div>
        <span class="odds-pct">${Math.round(r.odds * 100)}% launch odds</span></td>
      <td><span class="chip ${r.verdict}">${r.verdict}</span></td>
    </tr>`).join('');
  for (const tr of $('rows').querySelectorAll('tr')) {
    tr.addEventListener('click', () => openDrawer(tr.dataset.slug));
    tr.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openDrawer(tr.dataset.slug);
      }
    });
  }
}

$('q').addEventListener('input', (e) => { state.q = e.target.value; renderBoard(); });
$('fcat').addEventListener('change', (e) => { state.cat = e.target.value; renderBoard(); });
$('fchain').addEventListener('change', (e) => { state.chain = e.target.value; renderBoard(); });
$('fverdict').addEventListener('change', (e) => { state.verdict = e.target.value; renderBoard(); });
$('sort').addEventListener('change', (e) => {
  state.sort = e.target.value;
  state.dir = state.sort === 'rank' ? 1 : -1;
  syncSortUi();
  renderBoard();
});
$('overdue').addEventListener('click', () => {
  if (state.sort === 'odds' && state.dir === -1) {
    state.sort = 'implied';
    state.dir = -1;
  } else {
    state.sort = 'odds';
    state.dir = -1;
  }
  syncSortUi();
  renderBoard();
});
for (const btn of document.querySelectorAll('.th-sort')) {
  btn.addEventListener('click', () => {
    const key = btn.dataset.sort;
    if (state.sort === key) {
      state.dir = -state.dir;
    } else {
      state.sort = key;
      state.dir = key === 'rank' ? 1 : -1;
    }
    syncSortUi();
    renderBoard();
  });
}

// ---- detail drawer -----------------------------------------------------
function verdictReason(r) {
  const pool = Math.round(meta.verdictAssumptions.poolShare * 100);
  const ev =
    `Conservative per-farmer math: a ${pool}% airdrop pool of the ${fmtUsd(r.implied)} implied value, ` +
    `shared pro-rata by ${fmtMoney(r.capitalUsd)} of capital over ${fmtUsd(r.tvl)} TVL and weighted by ` +
    `${Math.round(r.odds * 100)}% launch odds, is about ${fmtMoney(r.evUsd)} expected, against ` +
    `${fmtMoney(r.farmCost26)} of farm cost over ${meta.verdictAssumptions.weeks} weeks ` +
    `(ratio ${r.evRatio.toFixed(2)}). Real allocations are usually activity- or tier-weighted, ` +
    `so treat that as a floor; the verdict itself is triage over odds, size, multiple and weekly cost.`;
  if (r.verdict === 'PURSUE') {
    return `Clears every gate: odds at least 45%, implied at least $25M, multiple at least 0.15x, ` +
      `weekly plan at most $15. Farm it properly. ${ev}`;
  }
  if (r.verdict === 'SELECTIVE') {
    return `Odds at least 30% and implied at least $10M, but not every PURSUE gate. ` +
      `Worth a position, sized with the x/÷${meta.intervalFactor} interval in mind. ${ev}`;
  }
  return `Does not clear the SELECTIVE gates yet. Keep it on the watchlist and revisit if TVL or cohort odds move. ${ev}`;
}

function openDrawer(slug) {
  const r = rows.find((x) => x.slug === slug);
  if (!r) return;
  const lo = Math.round(r.implied / meta.intervalFactor);
  const hi = Math.round(r.implied * meta.intervalFactor);
  // Log scale: the two paths can differ by orders of magnitude when a
  // category has one extreme peer, and a linear bar would hide the rest.
  const wfVals = [r.tvl, r.ratioPath, r.regPath, r.implied];
  const wfLo = Math.log10(Math.min(...wfVals)) - 0.3;
  const wfHi = Math.log10(Math.max(...wfVals)) + 0.15;
  const wf = (label, val, cls) => `
    <div class="wf-row"><span class="lab">${label}</span>
      <div class="wf-track"><div class="wf-fill ${cls}" style="width:${Math.max(3, ((Math.log10(val) - wfLo) / (wfHi - wfLo)) * 100)}%"></div></div>
      <span class="amt">${fmtUsd(val)}</span></div>`;
  // One shared log10 axis for the whole board, so intervals can be
  // compared between protocols instead of every bar looking identical.
  const axisLo = Math.log10(Math.min(...rows.map((x) => x.implied)) / meta.intervalFactor);
  const axisHi = Math.log10(Math.max(...rows.map((x) => x.implied)) * meta.intervalFactor);
  const pct = (v) => ((Math.log10(v) - axisLo) / (axisHi - axisLo)) * 100;
  const rangeLeft = pct(lo);
  const rangeWidth = pct(hi) - rangeLeft;
  const dotPct = pct(r.implied);
  const tiltPts = Math.round(r.tvlTilt * 100);
  $('drawer-body').innerHTML = `
    <h2 id="drawer-title">#${r.rank} ${esc(r.name)}</h2>
    <p class="sub">${esc(r.category)} · ${esc(r.chains.join(', '))} · records no token</p>
    <div class="kv">
      <div><div class="v">${fmtUsd(r.tvl)}</div><div class="k">TVL</div></div>
      <div><div class="v">${fmtUsd(r.implied)}</div><div class="k">Implied value</div></div>
      <div><div class="v">${r.multiple.toFixed(2)}x</div><div class="k">Implied multiple</div></div>
      <div><div class="v">${Math.round(r.odds * 100)}%</div><div class="k">Launch odds</div></div>
      <div><div class="v">${fmtMoney(r.totalCost)}</div><div class="k">Weekly farm cost</div></div>
      <div><div class="v">${r.verdict}</div><div class="k">Verdict</div></div>
    </div>
    <h3>Valuation breakdown</h3>
    ${wf('TVL today', r.tvl, 'tvl')}
    ${wf('Category-ratio path', r.ratioPath, 'ratio')}
    ${wf('Regression path', r.regPath, 'reg')}
    ${wf('Blended implied', r.implied, 'blend')}
    <div class="wf-axis"><span>${fmtUsd(Math.pow(10, wfLo))}</span><span>log10 scale</span><span>${fmtUsd(Math.pow(10, wfHi))}</span></div>
    <p class="note">The blend is the geometric mean of the two paths, capped to [0.01x, 3.00x] TVL.${r.multiple <= 0.011 ? ' This protocol sits at the 0.01x floor, so the blend is floored, not fitted.' : ''}${r.multiple >= 2.99 ? ' This protocol sits at the 3.00x cap, so the blend is capped, not fitted.' : ''}</p>
    <h3>Honest interval</h3>
    <div class="interval-bar">
      <div class="interval-range" style="left:${rangeLeft}%;width:${rangeWidth}%"></div>
      <div class="interval-dot" style="left:calc(${dotPct}% - 2px)"></div>
    </div>
    <div class="interval-lab"><span>${fmtUsd(Math.pow(10, axisLo))}</span><span>${fmtUsd(lo)} – ${fmtUsd(r.implied)} – ${fmtUsd(hi)}</span><span>${fmtUsd(Math.pow(10, axisHi))}</span></div>
    <p class="note">x/÷${meta.intervalFactor} around the point estimate, from the blend's held-out median error, plotted on the board-wide log10 axis so intervals compare across protocols.</p>
    <h3>Closest tokenized peers</h3>
    ${r.peers.length ? `<table class="mini"><thead><tr><th>Peer</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Mcap/TVL</th></tr></thead>
      <tbody>${r.peers.map((p) => `<tr><td>${esc(p.name)}</td><td class="num">${fmtUsd(p.tvl)}</td><td class="num">${fmtUsd(p.mcap)}</td><td class="num">${p.ratio.toFixed(2)}x</td></tr>`).join('')}</tbody></table>`
      : '<p class="note">No tokenized peer in this category in the snapshot; the global ratio carries the estimate.</p>'}
    <h3>Launch odds</h3>
    <p class="odds-note">${Math.round(r.odds * 100)}% = 55% of the ${esc(r.category)} cohort rate (${Math.round(r.catRate * 100)}%)
      plus 45% of the age-band rate (${Math.round(r.ageRate * 100)}%), plus a TVL tilt of ${tiltPts >= 0 ? '+' : ''}${tiltPts} points,
      clamped to [3%, 95%], against a base rate of ${Math.round(meta.cohort.baseRate * 100)}%.
      That is the share of comparable protocols that already have a token: a pre-token protocol in a high-rate cohort is overdue, not unlikely.</p>
    <h3>Farm plan, weekly</h3>
    <ol class="farm">${r.farmSteps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    <p class="note">Total farm cost about ${fmtMoney(r.totalCost)} per weekly cycle on ${esc(r.farmChain)} (${esc(r.gasLabel)}), gas and fees included in each step tag.</p>
    <div class="verdict-box"><span class="chip ${r.verdict}">${r.verdict}</span><p>${verdictReason(r)}</p></div>`;
  lastFocused = document.activeElement;
  $('drawer').hidden = false;
  $('scrim').hidden = false;
  $('drawer').scrollTop = 0;
  $('drawer-close').focus();
}

let lastFocused = null;
function closeDrawer() {
  if ($('drawer').hidden) return;
  $('drawer').hidden = true;
  $('scrim').hidden = true;
  if (lastFocused && typeof lastFocused.focus === 'function') lastFocused.focus();
  lastFocused = null;
}
$('drawer-close').addEventListener('click', closeDrawer);
$('scrim').addEventListener('click', closeDrawer);
// Global keyboard shortcuts: Escape closes the drawer, Tab traps focus inside
// an open drawer, and "/" jumps directly to the protocol search input.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeDrawer();
  if (e.key === 'Tab' && !$('drawer').hidden) {
    const focusable = $('drawer').querySelectorAll('button, a[href], input, select, [tabindex]');
    if (focusable.length) {
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }
  const tag = document.activeElement?.tagName;
  if (
    e.key === '/' &&
    !e.ctrlKey && !e.metaKey && !e.altKey &&
    tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA'
  ) {
    const searchInput = $('q');
    if (!searchInput) return;
    e.preventDefault();
    closeDrawer();
    searchInput.focus();
    searchInput.select();
  }
});

// ---- method ------------------------------------------------------------
function miniTable(head, bodyRows) {
  return `<table class="mini"><thead><tr>${head.map((h, i) =>
    `<th${i > 0 ? ' class="num"' : ''}>${h}</th>`).join('')}</tr></thead>
    <tbody>${bodyRows.join('')}</tbody></table>`;
}

const signedTerm = (coef, label) =>
  `${coef < 0 ? '−' : '+'} ${Math.abs(coef).toFixed(3)}·${label}`;

function renderMethod() {
  const b = meta.beta;
  const v = meta.validation;
  const betaTerms = ['Intercept', 'log10(TVL)', 'Age (years)', 'Momentum (7d, clamped)', 'log10(chains)'];
  $('method-body').innerHTML = `
    <p>The model is fitted from the snapshot itself at run time. ${meta.peersFitted} tokenized peers
      (market cap and TVL both recorded) train an ordinary least squares regression; every number
      below is recomputed from the sealed data, none of it is typed in.</p>
    <div class="eq">log10(mcap) = ${b[0].toFixed(3)} ${signedTerm(b[1], 'log10(TVL)')} ${signedTerm(b[2], 'age')} ${signedTerm(b[3], 'momentum')} ${signedTerm(b[4], 'log10(chains)')} + category offset</div>
    <h3>Fitted coefficients</h3>
    ${miniTable(['Term', 'Beta'], betaTerms.map((term, i) =>
      `<tr><td>${term}</td><td class="num">${b[i] >= 0 ? '+' : ''}${b[i].toFixed(4)}</td></tr>`))}
    <p>Momentum is the 7-day TVL change clamped to [-0.6, +1.5]. Missing listing dates take the peer
      median age of ${meta.medianAge} years. A second path values each protocol at its category's shrunk
      median mcap/TVL ratio (global median ${meta.globalRatio}x); the implied multiple is the geometric
      mean of the two paths, capped to [0.01x, 3.00x].</p>
    <div class="cols">
      <div><h3>Category offsets (log10)</h3>
        ${miniTable(['Category', 'Offset'], meta.offsets.map((o) =>
          `<tr><td>${esc(o.category)}</td><td class="num">${o.offset >= 0 ? '+' : ''}${o.offset.toFixed(3)}</td></tr>`))}
      </div>
      <div><h3>Category mcap/TVL ratios</h3>
        ${miniTable(['Category', 'Ratio'], meta.ratios.map((o) =>
          `<tr><td>${esc(o.category)}</td><td class="num">${o.ratio.toFixed(2)}x</td></tr>`))}
      </div>
    </div>
    <h3>Held-out validation</h3>
    <p>Deterministic split on the full sha256 digest of each slug, read as a big integer mod 5:
      ${v.train} peers train, ${v.test} peers test, and all three estimators are scored on the
      held-out peers, including the blend this board ranks by. R2 is in log10 space; a negative
      R2 means the estimator does worse than predicting the test-set mean.</p>
    ${miniTable(['Estimator', 'Median |log error|', 'Typical miss', 'Within 2x', 'R2 (log)'],
      v.estimators.map((e) =>
        `<tr><td>${esc(e.name)}</td><td class="num">${e.medianAbsLogErr.toFixed(3)}</td>` +
        `<td class="num">x/÷${e.medianFactor.toFixed(2)}</td>` +
        `<td class="num">${Math.round(e.within2x * 100)}%</td>` +
        `<td class="num">${e.r2.toFixed(3)}</td></tr>`))}
    <div class="honest"><p>Launch value is only weakly predictable from TVL, category, age, momentum and
      chains, because tokenomics are not in the snapshot. That is why this board sells intervals and
      odds, not false precision: every implied value carries a x/÷${meta.intervalFactor} band, derived
      from the blend's own held-out median error above.</p></div>
    <h3>Verdicts and prime candidates</h3>
    <p>Verdicts are calibrated triage gates, not a promise of profit. PURSUE needs launch odds of at
      least 45%, implied value of at least $25M, a multiple of at least 0.15x and a weekly farm plan
      costing at most $15 (${meta.verdictCounts.PURSUE} protocols). SELECTIVE needs odds of at least
      30% and implied of at least $10M (${meta.verdictCounts.SELECTIVE}). The rest are WATCH
      (${meta.verdictCounts.WATCH}). Each drawer also shows a conservative per-farmer expected value:
      a ${Math.round(meta.verdictAssumptions.poolShare * 100)}% airdrop pool of the implied value,
      shared pro-rata by the farmer's capital over TVL, weighted by launch odds, against
      ${meta.verdictAssumptions.weeks} weeks of farm cost. Prime candidate tags go to the three
      largest implied values among protocols with launch odds of at least 40%, so size alone never
      earns the tag. One bias to keep in mind: the peer set only contains protocols that already
      launched and kept a recorded market cap, so survivorship and opt-out bias flatter the fit;
      protocols that chose never to launch are invisible to it.</p>
    <h3>Launch-odds cohorts</h3>
    <p>Base rate: ${meta.cohort.tokenized} of ${meta.cohort.size} protocols at or above ${fmtUsd(meta.dataFloorUsd)} TVL already
      record a token (${Math.round(meta.cohort.baseRate * 100)}%). Odds blend the category rate (55%)
      and the age-band rate (45%), with a small TVL tilt, clamped to [3%, 95%].</p>
    <div class="cols">
      <div><h3>Category tokenization rate</h3>
        ${miniTable(['Category', 'Rate', 'n'], meta.cohort.categories.map((c) =>
          `<tr><td>${esc(c.category)}</td><td class="num">${Math.round(c.rate * 100)}%</td><td class="num">${c.n}</td></tr>`))}
      </div>
      <div><h3>Age-band tokenization rate</h3>
        ${miniTable(['Age band', 'Rate', 'n'], meta.cohort.ageBands.map((c) =>
          `<tr><td>${esc(c.label)}</td><td class="num">${Math.round(c.rate * 100)}%</td><td class="num">${c.n}</td></tr>`))}
      </div>
    </div>
    <h3>Who is excluded, and why</h3>
    <p>Rankable means: records no token, TVL at least ${fmtUsd(meta.dataFloorUsd)} (the snapshot's own
      inclusion floor; the house watchlist floor is ${meta.watchlistFloorUsd ? fmtUsd(meta.watchlistFloorUsd) : 'not recorded'} and applies to the watchlist only),
      and not a wrapped, staked or bridged product
      of a token that already trades. Excluded categories: CEX, Bridge, Canonical Bridge, Liquid
      Staking, Liquid Restaking, Restaked BTC. Names carrying the whole word wrapped, staked or
      staking, ending in a version marker, or starting with an exchange name are also out.
      ${meta.deadTokens.length} records carry a market cap of 0 or -1 (dead tokens: ${esc(meta.deadTokens.join(', '))})
      and are excluded from fitting.</p>`;
}

$('back-board').addEventListener('click', () => {
  document.body.classList.remove('method-view');
  document.querySelector('.controls').scrollIntoView();
});

// ---- boot, with deep links for sharing a view --------------------------
// Parameters are validated against the data before they touch state,
// and the board renders once with the final state.
const params = new URLSearchParams(location.search);
const catParam = params.get('cat');
if (catParam && cats.includes(catParam)) { state.cat = catParam; $('fcat').value = catParam; }
const chainParam = params.get('chain');
if (chainParam && chains.includes(chainParam)) { state.chain = chainParam; $('fchain').value = chainParam; }
const verdictParam = params.get('verdict');
if (verdictParam && ['PURSUE', 'SELECTIVE', 'WATCH'].includes(verdictParam)) {
  state.verdict = verdictParam;
  $('fverdict').value = verdictParam;
}
const sortParam = params.get('sort');
if (sortParam && SORT_KEYS.includes(sortParam)) {
  state.sort = sortParam;
  state.dir = sortParam === 'rank' ? 1 : -1;
}
syncSortUi();
renderBoard();
renderMethod();
if (params.get('detail')) {
  const rank = Number(params.get('detail'));
  const row = Number.isInteger(rank) ? rows.find((r) => r.rank === rank) : null;
  if (row) openDrawer(row.slug);
}
if (params.get('view') === 'method') {
  document.body.classList.add('method-view');
  window.scrollTo(0, 0);
}
})();
