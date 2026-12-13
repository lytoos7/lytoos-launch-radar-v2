(function () {
  'use strict';

  const data = window.RADAR_DATA;
  if (!data || !data.meta || !Array.isArray(data.rows)) {
    const tbody = document.getElementById('board-tbody');
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="8" class="empty-row">RADAR_DATA not loaded. Run node main.ts to generate data.js.</td></tr>';
    }
    return;
  }

  const meta = data.meta;
  const allRows = data.rows;
  const PAGE_SIZE = 50;

  const state = {
    search: '',
    category: '',
    chain: '',
    verdict: '',
    sort: 'implied',
    overdueMode: false,
    showAll: false,
    page: 1,
    selectedSlug: null,
  };

  const els = {
    modelBadge: document.getElementById('model-badge'),
    snapshotDate: document.getElementById('snapshot-date'),
    statScanned: document.getElementById('stat-scanned'),
    statDeadSub: document.getElementById('stat-dead-sub'),
    statPeers: document.getElementById('stat-peers'),
    statError: document.getElementById('stat-error'),
    statCandidates: document.getElementById('stat-candidates'),
    statVerdictSub: document.getElementById('stat-verdict-sub'),
    statWatchlist: document.getElementById('stat-watchlist'),
    statTotalImplied: document.getElementById('stat-total-implied'),
    statTotalTvl: document.getElementById('stat-total-tvl'),
    searchInput: document.getElementById('search-input'),
    categorySelect: document.getElementById('category-select'),
    chainSelect: document.getElementById('chain-select'),
    verdictSelect: document.getElementById('verdict-select'),
    sortSelect: document.getElementById('sort-select'),
    overdueBtn: document.getElementById('overdue-btn'),
    resetBtn: document.getElementById('reset-btn'),
    resultCount: document.getElementById('result-count'),
    prevPageBtn: document.getElementById('prev-page-btn'),
    nextPageBtn: document.getElementById('next-page-btn'),
    pageIndicator: document.getElementById('page-indicator'),
    showAllBtn: document.getElementById('show-all-btn'),
    tbody: document.getElementById('board-tbody'),
    drawerBackdrop: document.getElementById('drawer-backdrop'),
    drawer: document.getElementById('detail-drawer'),
    drawerBadges: document.getElementById('drawer-badges'),
    drawerName: document.getElementById('drawer-name'),
    drawerMeta: document.getElementById('drawer-meta'),
    drawerBody: document.getElementById('drawer-body'),
    drawerClose: document.getElementById('drawer-close'),
  };

  function esc(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtUsd(v) {
    if (!Number.isFinite(v)) return '--';
    const sign = v < 0 ? '-' : '';
    const abs = Math.abs(v);
    if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
    if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(0)}K`;
    return `${sign}$${Math.round(abs)}`;
  }

  function fmtPct(v, decimals) {
    const d = decimals === undefined ? 1 : decimals;
    return `${(v * 100).toFixed(d)}%`;
  }

  function fmtSigned(v, decimals) {
    const d = decimals === undefined ? 3 : decimals;
    return `${v >= 0 ? '+' : ''}${v.toFixed(d)}`;
  }

  function oddsClass(odds) {
    if (odds >= 0.55) return 'odds-high';
    if (odds >= 0.35) return 'odds-mid';
    return 'odds-low';
  }

  function renderHeaderAndStats() {
    els.modelBadge.textContent = `MODEL ${meta.modelName}`;
    els.snapshotDate.textContent = meta.asOf;
    els.statScanned.textContent = String(meta.counts.scanned);
    els.statDeadSub.textContent = `${meta.counts.deadTokens} dead tokens excluded`;
    els.statPeers.textContent = String(meta.counts.peers);
    els.statError.textContent = `x/\u00f7${meta.intervalFactor.toFixed(2)}`;
    els.statCandidates.textContent = String(meta.counts.candidates);
    const vc = meta.counts.verdicts;
    els.statVerdictSub.textContent = `${vc.PURSUE} pursue \u00b7 ${vc.SELECTIVE} selective \u00b7 ${vc.WATCH} watch`;
    els.statWatchlist.textContent = `${meta.counts.watchlistCovered}/${meta.counts.watchlistTotal}`;
    els.statTotalImplied.textContent = fmtUsd(meta.totals.impliedUsd);
    els.statTotalTvl.textContent = `On ${fmtUsd(meta.totals.tvlUsd)} aggregate TVL`;
    const guideIntervalKey = document.getElementById('guide-interval-key');
    if (guideIntervalKey) {
      guideIntervalKey.textContent = `Interval (x/\u00f7${meta.intervalFactor.toFixed(2)})`;
    }
  }

  function populateFilters() {
    const catCounts = new Map();
    const chainCounts = new Map();
    for (const r of allRows) {
      catCounts.set(r.category, (catCounts.get(r.category) || 0) + 1);
      for (const ch of r.chains) {
        chainCounts.set(ch, (chainCounts.get(ch) || 0) + 1);
      }
    }

    const cats = [...catCounts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    for (const [cat, count] of cats) {
      const opt = document.createElement('option');
      opt.value = cat;
      opt.textContent = `${cat} (${count})`;
      els.categorySelect.appendChild(opt);
    }

    const chains = [...chainCounts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    for (const [ch, count] of chains) {
      const opt = document.createElement('option');
      opt.value = ch;
      opt.textContent = `${ch} (${count})`;
      els.chainSelect.appendChild(opt);
    }
  }

  function getFilteredRows() {
    const q = state.search.trim().toLowerCase();
    const out = allRows.filter((r) => {
      if (state.category && r.category !== state.category) return false;
      if (state.chain && !r.chains.includes(state.chain)) return false;
      if (state.verdict && r.verdict !== state.verdict) return false;
      if (q) {
        const hay = `${r.name} ${r.slug} ${r.category} ${r.chains.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    out.sort((a, b) => {
      if (state.sort === 'odds') {
        if (b.odds !== a.odds) return b.odds - a.odds;
        return a.rank - b.rank;
      }
      if (state.sort === 'tvl') {
        if (b.tvl !== a.tvl) return b.tvl - a.tvl;
        return a.rank - b.rank;
      }
      return a.rank - b.rank;
    });

    return out;
  }

  function renderBoard() {
    const filtered = getFilteredRows();
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (state.page > totalPages) state.page = totalPages;

    const start = state.showAll ? 0 : (state.page - 1) * PAGE_SIZE;
    const slice = state.showAll ? filtered : filtered.slice(start, start + PAGE_SIZE);

    const endNum = total === 0 ? 0 : start + slice.length;
    const startNum = total === 0 ? 0 : start + 1;
    els.resultCount.textContent = `Showing ${startNum}-${endNum} of ${total} matching (${allRows.length} ranked)`;

    els.pageIndicator.textContent = state.showAll ? `All ${total}` : `Page ${state.page} / ${totalPages}`;
    els.prevPageBtn.disabled = state.showAll || state.page <= 1;
    els.nextPageBtn.disabled = state.showAll || state.page >= totalPages;
    els.showAllBtn.textContent = state.showAll ? 'Paginate (50)' : `Show all (${total})`;
    els.overdueBtn.classList.toggle('active', state.overdueMode);
    els.overdueBtn.textContent = state.overdueMode ? 'Most overdue \u2713' : 'Most overdue';
    els.overdueBtn.setAttribute('aria-pressed', state.overdueMode ? 'true' : 'false');

    if (slice.length === 0) {
      els.tbody.innerHTML = '<tr><td colspan="8" class="empty-row">No protocols match the current filters.</td></tr>';
      return;
    }

    const factorText = `x/\u00f7${meta.intervalFactor.toFixed(2)}`;
    const html = slice.map((r) => {
      const isPrime = r.rank <= 3;
      const isSelected = r.slug === state.selectedSlug;
      const rowClasses = [isPrime ? 'row-prime' : '', isSelected ? 'row-selected' : ''].filter(Boolean).join(' ');
      const extraChains = r.chains.length > 1 ? ` +${r.chains.length - 1}` : '';
      const deltaStr = r.change7d === null
        ? '7d n/a'
        : `<span class="${r.change7d >= 0 ? 'delta-pos' : 'delta-neg'}">${r.change7d >= 0 ? '+' : ''}${r.change7d.toFixed(1)}% 7d</span>`;
      const oddsWidth = Math.round(r.odds * 100);

      return `<tr data-slug="${esc(r.slug)}" class="${rowClasses}">
        <td class="col-rank">
          <div class="rank-cell">
            <span class="rank-num mono">#${r.rank}</span>
            ${isPrime ? '<span class="prime-tag">prime candidate</span>' : ''}
          </div>
        </td>
        <td>
          <div class="proto-name-row">
            <span>${esc(r.name)}</span>
            ${r.watchlist ? '<span class="wl-tag" title="Snapshot watchlist">WL</span>' : ''}
          </div>
          <div class="proto-sub">${esc(r.chains[0] || 'Multi')}${extraChains}${r.ageYears !== null ? ` \u00b7 ${r.ageYears.toFixed(1)}y` : ''}</div>
        </td>
        <td><span class="cat-pill">${esc(r.category)}</span></td>
        <td class="col-num mono">
          <span class="val-primary">${fmtUsd(r.tvl)}</span>
          <span class="val-sub">${deltaStr}</span>
        </td>
        <td class="col-num mono">
          <span class="val-implied">${fmtUsd(r.implied)}</span>
          <span class="val-sub">(${factorText})</span>
        </td>
        <td class="col-num mono">${r.multiple.toFixed(2)}x</td>
        <td class="col-odds">
          <div class="odds-cell">
            <div class="odds-track"><div class="odds-fill ${oddsClass(r.odds)}" style="width:${oddsWidth}%"></div></div>
            <span class="odds-pct mono">${fmtPct(r.odds, 1)}</span>
          </div>
        </td>
        <td class="col-verdict"><span class="verdict-chip verdict-${esc(r.verdict)}">${esc(r.verdict)}</span></td>
      </tr>`;
    }).join('');

    els.tbody.innerHTML = html;
  }

  function splitStepCostTag(step) {
    const match = step.match(/(\(~\$\d+,\s*~\d+\s*min\))$/);
    if (!match) return { body: step, tag: '' };
    return {
      body: step.slice(0, match.index).trim(),
      tag: match[1],
    };
  }

  function openDrawer(slug) {
    const row = allRows.find((r) => r.slug === slug);
    if (!row) return;
    state.selectedSlug = slug;
    renderBoard();

    const badges = [
      `<span class="badge badge-model">RANK #${row.rank}</span>`,
      `<span class="verdict-chip verdict-${esc(row.verdict)}">${esc(row.verdict)}</span>`,
    ];
    if (row.rank <= 3) badges.push('<span class="prime-tag">prime candidate</span>');
    if (row.watchlist) badges.push('<span class="wl-tag">WATCHLIST</span>');
    els.drawerBadges.innerHTML = badges.join('');

    els.drawerName.textContent = row.name;
    const ageText = row.ageYears !== null ? `Listed ${row.listedAt} (${row.ageYears.toFixed(2)}y, band ${row.ageBand})` : 'Listed date unknown';
    els.drawerMeta.textContent = `${row.category} \u00b7 ${row.chains.join(', ')} \u00b7 ${ageText}`;

    const lowBound = row.implied / meta.intervalFactor;
    const highBound = row.implied * meta.intervalFactor;

    const maxBar = Math.max(row.tvl, row.catPathValue, row.regPathValue, row.implied, 1);
    const barPct = (v) => Math.max(4, Math.min(100, Math.round((Math.log10(Math.max(v, 1)) / Math.log10(maxBar)) * 100)));

    const peersHtml = row.peers.length === 0
      ? '<p class="panel-note">No tokenized peers in this category within the 128-peer fit set. Valuation leans on the global MCap/TVL median and OLS regression.</p>'
      : `<table class="mini-table">
          <thead>
            <tr>
              <th>Tokenized Peer</th>
              <th class="col-num">TVL</th>
              <th class="col-num">MCap</th>
              <th class="col-num">MCap/TVL</th>
            </tr>
          </thead>
          <tbody>
            ${row.peers.map((p) => `<tr>
              <td>${esc(p.name)}</td>
              <td class="col-num mono">${fmtUsd(p.tvl)}</td>
              <td class="col-num mono">${fmtUsd(p.mcap)}</td>
              <td class="col-num mono">${p.ratio.toFixed(2)}x</td>
            </tr>`).join('')}
          </tbody>
        </table>`;

    const stepsHtml = row.farmSteps.map((step, i) => {
      const parsed = splitStepCostTag(step);
      return `<li class="step-item">
        <input type="checkbox" id="step-chk-${i}">
        <label for="step-chk-${i}">
          <span>${esc(parsed.body)}</span>
          ${parsed.tag ? `<span class="step-cost-tag">${esc(parsed.tag)}</span>` : ''}
        </label>
      </li>`;
    }).join('');

    els.drawerBody.innerHTML = `
      <div class="drawer-kpi-grid">
        <div class="kpi-box">
          <span class="k-label">TVL</span>
          <span class="k-val mono">${fmtUsd(row.tvl)}</span>
        </div>
        <div class="kpi-box">
          <span class="k-label">Implied Value</span>
          <span class="k-val mono" style="color:var(--green)">${fmtUsd(row.implied)}</span>
        </div>
        <div class="kpi-box">
          <span class="k-label">Blend Multiple</span>
          <span class="k-val mono">${row.multiple.toFixed(3)}x</span>
        </div>
        <div class="kpi-box">
          <span class="k-label">Launch Odds</span>
          <span class="k-val mono" style="color:var(--amber)">${fmtPct(row.odds, 1)}</span>
        </div>
      </div>

      <section class="drawer-section">
        <h3>Valuation Breakdown (Log-Scaled Comparison)</h3>
        <div class="bar-row">
          <div class="bar-label-line">
            <span>Reported TVL Baseline</span>
            <span class="mono">${fmtUsd(row.tvl)}</span>
          </div>
          <div class="bar-track"><div class="bar-fill bar-tvl" style="width:${barPct(row.tvl)}%"></div></div>
        </div>
        <div class="bar-row">
          <div class="bar-label-line">
            <span>Category-Ratio Path (${row.catRatio.toFixed(3)}x shrunk)</span>
            <span class="mono">${fmtUsd(row.catPathValue)}</span>
          </div>
          <div class="bar-track"><div class="bar-fill bar-cat" style="width:${barPct(row.catPathValue)}%"></div></div>
        </div>
        <div class="bar-row">
          <div class="bar-label-line">
            <span>OLS Regression Path (offset ${fmtSigned(row.catOffset, 3)})</span>
            <span class="mono">${fmtUsd(row.regPathValue)}</span>
          </div>
          <div class="bar-track"><div class="bar-fill bar-reg" style="width:${barPct(row.regPathValue)}%"></div></div>
        </div>
        <div class="bar-row">
          <div class="bar-label-line">
            <strong>50/50 Blended Result (clamped 0.01x-3.0x)</strong>
            <strong class="mono" style="color:var(--green)">${fmtUsd(row.implied)}</strong>
          </div>
          <div class="bar-track"><div class="bar-fill bar-blend" style="width:${barPct(row.implied)}%"></div></div>
        </div>
      </section>

      <section class="drawer-section">
        <h3>Uncertainty Interval (x/\u00f7${meta.intervalFactor.toFixed(2)} Held-Out Median Error)</h3>
        <div class="interval-visual">
          <div class="interval-track"><span class="interval-center"></span></div>
          <div class="interval-labels mono">
            <span>Low: ${fmtUsd(lowBound)}</span>
            <strong style="color:var(--green)">Point: ${fmtUsd(row.implied)}</strong>
            <span>High: ${fmtUsd(highBound)}</span>
          </div>
        </div>
      </section>

      <section class="drawer-section">
        <h3>Closest Tokenized Peers in ${esc(row.category)} (by TVL)</h3>
        ${peersHtml}
      </section>

      <section class="drawer-section">
        <h3>Launch Odds Panel</h3>
        <div class="odds-breakdown-grid">
          <div class="odds-part">
            <span class="k-label">Category Rate (55%)</span>
            <span class="mono" style="font-weight:700">${fmtPct(row.catRate, 1)}</span>
            <span class="val-sub">${row.catRateFallback ? `Fallback base (n=${row.catRateCount} < 10)` : `Cohort n=${row.catRateCount}`}</span>
          </div>
          <div class="odds-part">
            <span class="k-label">Age Band Rate (45%)</span>
            <span class="mono" style="font-weight:700">${fmtPct(row.ageRate, 1)}</span>
            <span class="val-sub">Band: ${esc(row.ageBand)}</span>
          </div>
          <div class="odds-part">
            <span class="k-label">TVL Scale Tilt</span>
            <span class="mono" style="font-weight:700">${fmtSigned(row.tvlTilt * 100, 0)}%</span>
            <span class="val-sub">Final: ${fmtPct(row.odds, 1)}</span>
          </div>
        </div>
      </section>

      <section class="drawer-section">
        <h3>5-Step Weekly Farming Playbook (${esc(row.capitalTier)} tier)</h3>
        <ul class="step-list">${stepsHtml}</ul>
        <div class="ev-summary mono">
          <span>Weekly cost: <strong>$${row.totalCost}/wk</strong> (~${row.totalMinutes} min)</span>
          <span>26w spend: <strong>$${row.cost26wUsd}</strong></span>
          <span>Pro-rata EV floor (5% pool, $${row.capitalMidUsd}): <strong>${fmtUsd(row.evFloorUsd)}</strong></span>
        </div>
      </section>

      <div class="verdict-box">
        <span class="verdict-chip verdict-${esc(row.verdict)}">${esc(row.verdict)}</span>
        <p>${esc(row.verdictReason)}</p>
      </div>
    `;

    els.drawerBackdrop.hidden = false;
    els.drawer.classList.add('open');
    els.drawer.setAttribute('aria-hidden', 'false');
  }

  function closeDrawer() {
    state.selectedSlug = null;
    els.drawer.classList.remove('open');
    els.drawer.setAttribute('aria-hidden', 'true');
    els.drawerBackdrop.hidden = true;
    renderBoard();
  }

  function renderMethodSection() {
    const b = meta.beta;
    const eq = `log10(MCap) = ${b[0].toFixed(3)} ${b[1] >= 0 ? '+' : '-'} ${Math.abs(b[1]).toFixed(3)}*log10(TVL) ${b[2] >= 0 ? '+' : '-'} ${Math.abs(b[2]).toFixed(3)}*Age ${b[3] >= 0 ? '+' : '-'} ${Math.abs(b[3]).toFixed(3)}*Mom ${b[4] >= 0 ? '+' : '-'} ${Math.abs(b[4]).toFixed(3)}*log10(Chains) + offset_cat`;
    document.getElementById('equation-box').textContent = eq;

    const defs = [
      'Model intercept',
      'Base-10 log of protocol TVL (USD)',
      `Years since listing (null imputed to peer median ${meta.peerMedianAge.toFixed(2)}y)`,
      '7-day TVL momentum clamped to [-0.6, +1.5], null = 0',
      'Base-10 log of active chain count (min 1)',
    ];
    document.getElementById('beta-tbody').innerHTML = meta.betaLabels.map((label, i) => `<tr>
      <td>${esc(label)}</td>
      <td class="col-num mono">${fmtSigned(b[i], 4)}</td>
      <td style="color:var(--text-muted)">${esc(defs[i])}</td>
    </tr>`).join('');

    document.getElementById('blend-note').textContent =
      `Ranking multiple blends 50% log10(shrunk category MCap/TVL, global median ${meta.globalRatio.toFixed(3)}x) + 50% log10(OLS implied multiple), clamped to [0.01x, 3.0x].`;

    document.getElementById('method-split-tag').textContent =
      `${meta.validation.trainCount} train / ${meta.validation.testCount} test (${meta.validation.splitRule})`;

    document.getElementById('validation-tbody').innerHTML = meta.validation.estimators.map((e) => `
      <tr class="${e.key === 'blend' ? 'row-highlight' : ''}">
        <td>${esc(e.label)}</td>
        <td class="col-num mono">${e.medianAbsLogErr.toFixed(3)}</td>
        <td class="col-num mono">x/\u00f7${e.intervalFactor.toFixed(2)}</td>
        <td class="col-num mono">${fmtPct(e.within2x, 1)}</td>
        <td class="col-num mono">${fmtSigned(e.r2, 3)}</td>
      </tr>
    `).join('');

    document.getElementById('offsets-tbody').innerHTML = meta.offsets.map((o) => `<tr>
      <td>${esc(o.category)}</td>
      <td class="col-num mono">${o.peerCount}</td>
      <td class="col-num mono">${fmtSigned(o.medianResidual, 3)}</td>
      <td class="col-num mono">${fmtSigned(o.offset, 3)}</td>
      <td class="col-num mono">${o.shrunkRatio.toFixed(3)}x</td>
    </tr>`).join('');

    const cr = meta.cohortRates;
    document.getElementById('cohort-base-note').textContent =
      `Base cohort rate: ${cr.cohortTokenized}/${cr.cohortCount} (${fmtPct(cr.baseRate, 1)}) of protocols with TVL >= $5M carry a token. Categories with <10 protocols fall back to base rate.`;

    document.getElementById('age-cohort-tbody').innerHTML = cr.ageBands.map((a) => `<tr>
      <td class="mono">${esc(a.band)}</td>
      <td class="col-num mono">${a.tokenized} / ${a.total}</td>
      <td class="col-num mono">${fmtPct(a.rate, 1)}</td>
    </tr>`).join('');

    document.getElementById('cat-cohort-tbody').innerHTML = cr.categories.filter((c) => !c.usesFallback).map((c) => `<tr>
      <td>${esc(c.category)}</td>
      <td class="col-num mono">${c.tokenized}/${c.total}</td>
      <td class="col-num mono">${fmtPct(c.rate, 1)}</td>
    </tr>`).join('');

    const ex = meta.exclusions;
    document.getElementById('exclusion-grid').innerHTML = `
      <div class="exclusion-card">
        <h4>Peer Fitting Exclusions</h4>
        <p>Peers require live MCap &gt; 0 and TVL &gt; 0 (${meta.counts.peers} protocols). Exactly <strong>${ex.deadTokenCount} dead-token records</strong> carrying MCap of 0 or -1 are excluded from fitting.</p>
      </div>
      <div class="exclusion-card">
        <h4>Candidate Filter Rules</h4>
        <p>No token (gecko_id and symbol null), TVL &ge; $5M, excluding categories (${esc(ex.excludedCategories.join(', '))}), whole words (${esc(ex.excludedNameWords.join(', '))}), version suffixes (${esc(ex.excludedVersionSuffixes.join(', '))}), and CEX prefixes (${esc(ex.excludedPrefixes.join(', '))}).</p>
      </div>
      <div class="exclusion-card">
        <h4>Calibrated Triage Gates</h4>
        <p><strong>PURSUE:</strong> odds &ge; 45%, implied &ge; $25M, multiple &ge; 0.15x, cost &le; $15/wk. <strong>SELECTIVE:</strong> odds &ge; 30%, implied &ge; $10M. <strong>WATCH:</strong> all other candidates.</p>
      </div>
    `;
  }

  function bindEvents() {
    els.searchInput.addEventListener('input', () => {
      state.search = els.searchInput.value;
      state.page = 1;
      renderBoard();
    });

    els.categorySelect.addEventListener('change', () => {
      state.category = els.categorySelect.value;
      state.page = 1;
      renderBoard();
    });

    els.chainSelect.addEventListener('change', () => {
      state.chain = els.chainSelect.value;
      state.page = 1;
      renderBoard();
    });

    els.verdictSelect.addEventListener('change', () => {
      state.verdict = els.verdictSelect.value;
      state.page = 1;
      renderBoard();
    });

    els.sortSelect.addEventListener('change', () => {
      state.sort = els.sortSelect.value;
      state.overdueMode = state.sort === 'odds';
      state.page = 1;
      renderBoard();
    });

    els.overdueBtn.addEventListener('click', () => {
      if (state.overdueMode) {
        state.overdueMode = false;
        state.sort = 'implied';
        els.sortSelect.value = 'implied';
      } else {
        state.overdueMode = true;
        state.sort = 'odds';
        els.sortSelect.value = 'odds';
      }
      state.page = 1;
      renderBoard();
    });

    els.resetBtn.addEventListener('click', () => {
      state.search = '';
      state.category = '';
      state.chain = '';
      state.verdict = '';
      state.sort = 'implied';
      state.overdueMode = false;
      state.page = 1;
      els.searchInput.value = '';
      els.categorySelect.value = '';
      els.chainSelect.value = '';
      els.verdictSelect.value = '';
      els.sortSelect.value = 'implied';
      renderBoard();
    });

    els.prevPageBtn.addEventListener('click', () => {
      if (state.page > 1) {
        state.page -= 1;
        renderBoard();
      }
    });

    els.nextPageBtn.addEventListener('click', () => {
      state.page += 1;
      renderBoard();
    });

    els.showAllBtn.addEventListener('click', () => {
      state.showAll = !state.showAll;
      state.page = 1;
      renderBoard();
    });

    els.tbody.addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-slug]');
      if (!tr) return;
      openDrawer(tr.getAttribute('data-slug'));
    });

    els.drawerClose.addEventListener('click', closeDrawer);
    els.drawerBackdrop.addEventListener('click', closeDrawer);

    document.addEventListener('keydown', (e) => {
      const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
      const isEditable = tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable);

      if (e.key === '/' && !isEditable && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        els.searchInput.focus();
        els.searchInput.select();
        return;
      }

      if (e.key === 'Escape') {
        if (state.selectedSlug !== null) {
          closeDrawer();
        } else if (document.activeElement === els.searchInput && els.searchInput.value) {
          els.searchInput.value = '';
          state.search = '';
          state.page = 1;
          renderBoard();
        }
        return;
      }

      if (state.selectedSlug !== null && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && !isEditable) {
        const list = getFilteredRows();
        const curIdx = list.findIndex((r) => r.slug === state.selectedSlug);
        if (curIdx === -1) return;
        const nextIdx = e.key === 'ArrowDown' ? curIdx + 1 : curIdx - 1;
        if (nextIdx >= 0 && nextIdx < list.length) {
          e.preventDefault();
          openDrawer(list[nextIdx].slug);
        }
      }
    });
  }

  renderHeaderAndStats();
  populateFilters();
  renderMethodSection();
  bindEvents();
  renderBoard();
})();
