'use strict';
const DATA = window.RADAR_DATA;
const rows = DATA.rows;
const meta = DATA.meta;
const $ = (id) => document.getElementById(id);

const fmtUsd = (v) => {
  if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(v >= 1e8 ? 0 : 1) + 'M';
  if (v >= 1e3) return '$' + (v / 1e3).toFixed(0) + 'K';
  return '$' + v;
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

// ---- stat band ---------------------------------------------------------
$('asof').textContent = meta.asOf;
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

const state = { q: '', cat: '', chain: '', verdict: '', sort: 'implied' };

function visible() {
  const q = state.q.trim().toLowerCase();
  const out = rows.filter((r) =>
    (!q || r.name.toLowerCase().includes(q)) &&
    (!state.cat || r.category === state.cat) &&
    (!state.chain || r.chains.includes(state.chain)) &&
    (!state.verdict || r.verdict === state.verdict));
  const key = state.sort;
  out.sort((a, b) => b[key] - a[key] || a.rank - b.rank);
  return out;
}

function renderBoard() {
  const list = visible();
  $('count').textContent = list.length + ' of ' + rows.length + ' shown';
  $('empty').hidden = list.length > 0;
  $('rows').innerHTML = list.map((r) => `
    <tr data-slug="${esc(r.slug)}" class="${r.rank <= 3 ? 'prime' : ''}" tabindex="0">
      <td class="num rank">${r.rank}</td>
      <td><span class="pname">${esc(r.name)}</span>${r.rank <= 3 ? '<span class="prime-tag">Prime candidate</span>' : ''}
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
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') openDrawer(tr.dataset.slug); });
  }
}

$('q').addEventListener('input', (e) => { state.q = e.target.value; renderBoard(); });
$('fcat').addEventListener('change', (e) => { state.cat = e.target.value; renderBoard(); });
$('fchain').addEventListener('change', (e) => { state.chain = e.target.value; renderBoard(); });
$('fverdict').addEventListener('change', (e) => { state.verdict = e.target.value; renderBoard(); });
$('sort').addEventListener('change', (e) => { state.sort = e.target.value; renderBoard(); });
$('overdue').addEventListener('click', () => {
  state.sort = 'odds';
  $('sort').value = 'odds';
  renderBoard();
});

// ---- detail drawer -----------------------------------------------------
function verdictReason(r) {
  const score = Math.round((r.odds * r.implied) / Math.max(r.totalCost, 1));
  if (r.verdict === 'PURSUE') {
    return `Expected value per farm dollar scores ${score.toLocaleString('en-US')}. ` +
      `${Math.round(r.odds * 100)}% launch odds on ${fmtUsd(r.implied)} implied, for about $${r.totalCost} of weekly farm cost. Farm it properly.`;
  }
  if (r.verdict === 'SELECTIVE') {
    return `Score ${score.toLocaleString('en-US')} per farm dollar. Worth a position, sized with the x/÷${meta.intervalFactor} interval in mind.`;
  }
  return `Score ${score.toLocaleString('en-US')} per farm dollar. Keep it on the watchlist and revisit if TVL or cohort odds move.`;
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
  const dotPct = ((Math.log10(r.implied) - Math.log10(lo)) /
    (Math.log10(hi) - Math.log10(lo))) * 100;
  $('drawer-body').innerHTML = `
    <h2>#${r.rank} ${esc(r.name)}</h2>
    <p class="sub">${esc(r.category)} · ${esc(r.chains.join(', '))} · records no token</p>
    <div class="kv">
      <div><div class="v">${fmtUsd(r.tvl)}</div><div class="k">TVL</div></div>
      <div><div class="v">${fmtUsd(r.implied)}</div><div class="k">Implied value</div></div>
      <div><div class="v">${r.multiple.toFixed(2)}x</div><div class="k">Implied multiple</div></div>
      <div><div class="v">${Math.round(r.odds * 100)}%</div><div class="k">Launch odds</div></div>
      <div><div class="v">$${r.totalCost}</div><div class="k">Weekly farm cost</div></div>
      <div><div class="v">${r.verdict}</div><div class="k">Verdict</div></div>
    </div>
    <h3>Valuation breakdown</h3>
    ${wf('TVL today', r.tvl, 'tvl')}
    ${wf('Category-ratio path', r.ratioPath, 'ratio')}
    ${wf('Regression path', r.regPath, 'reg')}
    ${wf('Blended implied', r.implied, 'blend')}
    <p class="note">The blend is the geometric mean of the two paths, capped at 3.00x TVL.</p>
    <h3>Honest interval</h3>
    <div class="interval-bar">
      <div class="interval-range" style="left:0;width:100%"></div>
      <div class="interval-dot" style="left:calc(${dotPct}% - 2px)"></div>
    </div>
    <div class="interval-lab"><span>${fmtUsd(lo)}</span><span>${fmtUsd(r.implied)}</span><span>${fmtUsd(hi)}</span></div>
    <p class="note">x/÷${meta.intervalFactor} around the point estimate, from the fitted model's median peer error.</p>
    <h3>Closest tokenized peers</h3>
    ${r.peers.length ? `<table class="mini"><thead><tr><th>Peer</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Mcap/TVL</th></tr></thead>
      <tbody>${r.peers.map((p) => `<tr><td>${esc(p.name)}</td><td class="num">${fmtUsd(p.tvl)}</td><td class="num">${fmtUsd(p.mcap)}</td><td class="num">${p.ratio.toFixed(2)}x</td></tr>`).join('')}</tbody></table>`
      : '<p class="note">No tokenized peer in this category in the snapshot; the global ratio carries the estimate.</p>'}
    <h3>Launch odds</h3>
    <p class="odds-note">${Math.round(r.odds * 100)}% from a ${esc(r.category)} cohort rate of ${Math.round(r.catRate * 100)}%
      and an age-band rate of ${Math.round(r.ageRate * 100)}%, against a base rate of ${Math.round(meta.cohort.baseRate * 100)}%.
      That is the share of comparable protocols that already have a token: a pre-token protocol in a high-rate cohort is overdue, not unlikely.</p>
    <h3>Farm plan, weekly</h3>
    <ol class="farm">${r.farmSteps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    <p class="note">Total farm cost about $${r.totalCost} per weekly cycle, gas and fees included in each step tag.</p>
    <div class="verdict-box"><span class="chip ${r.verdict}">${r.verdict}</span><p>${verdictReason(r)}</p></div>`;
  $('drawer').hidden = false;
  $('scrim').hidden = false;
  $('drawer').scrollTop = 0;
}

function closeDrawer() {
  $('drawer').hidden = true;
  $('scrim').hidden = true;
}
$('drawer-close').addEventListener('click', closeDrawer);
$('scrim').addEventListener('click', closeDrawer);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeDrawer();
  const tag = document.activeElement?.tagName;
  if (e.key === '/' && tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA') {
    e.preventDefault();
    $('q').focus();
  }
});

// ---- method ------------------------------------------------------------
function miniTable(head, bodyRows) {
  return `<table class="mini"><thead><tr>${head.map((h, i) =>
    `<th${i > 0 ? ' class="num"' : ''}>${h}</th>`).join('')}</tr></thead>
    <tbody>${bodyRows.join('')}</tbody></table>`;
}

function renderMethod() {
  const b = meta.beta;
  const v = meta.validation;
  $('method-body').innerHTML = `
    <p>The model is fitted from the snapshot itself at run time. ${meta.peersFitted} tokenized peers
      (market cap and TVL both recorded) train an ordinary least squares regression; every number
      below is recomputed from the sealed data, none of it is typed in.</p>
    <div class="eq">log10(mcap) = ${b[0].toFixed(3)} + ${b[1].toFixed(3)}·log10(TVL) ${b[2] < 0 ? '−' : '+'} ${Math.abs(b[2]).toFixed(3)}·age ${b[3] < 0 ? '−' : '+'} ${Math.abs(b[3]).toFixed(3)}·momentum + ${b[4].toFixed(3)}·log10(chains) + category offset</div>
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
    <p>Deterministic split by slug hash: ${v.train} peers train, ${v.test} peers test. On the held-out
      peers the regression's median absolute log error is ${v.testMedianAbsLogErr} (a typical miss of
      x/÷${v.testMedianFactor}), and ${Math.round(v.within2x * 100)}% land within 2x of the real market cap.
      The pure category-ratio model is worse (median log error ${v.ratioMedianAbsLogErr}).</p>
    <div class="honest"><p>Launch value is only weakly predictable from TVL, category, age, momentum and
      chains, because tokenomics are not in the snapshot. That is why this board sells intervals and
      odds, not false precision: every implied value carries a x/÷${meta.intervalFactor} band.</p></div>
    <h3>Launch-odds cohorts</h3>
    <p>Base rate: ${meta.cohort.tokenized} of ${meta.cohort.size} protocols at or above $5M TVL already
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
    <p>Rankable means: records no token, TVL at least $5M, and not a wrapped, staked or bridged product
      of a token that already trades. Excluded categories: CEX, Bridge, Canonical Bridge, Liquid
      Staking, Liquid Restaking, Restaked BTC. Names carrying the whole word wrapped, staked or
      staking, ending in a version marker, or starting with an exchange name are also out.
      ${meta.deadTokens.length} records carry a market cap of 0 or -1 (dead tokens: ${esc(meta.deadTokens.join(', '))})
      and are excluded from fitting.</p>`;
}

// ---- boot, with deep links for sharing a view --------------------------
renderBoard();
renderMethod();
const params = new URLSearchParams(location.search);
if (params.get('cat')) { state.cat = params.get('cat'); $('fcat').value = state.cat; renderBoard(); }
if (params.get('sort')) { state.sort = params.get('sort'); $('sort').value = state.sort; renderBoard(); }
if (params.get('detail')) {
  const rank = Number(params.get('detail')) || 1;
  const row = rows.find((r) => r.rank === rank);
  if (row) openDrawer(row.slug);
}
if (params.get('view') === 'method') {
  document.body.classList.add('method-view');
  window.scrollTo(0, 0);
}
