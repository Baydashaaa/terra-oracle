// Treasury v3: the TVL composition bar, section totals, gauges and the small
// currency unit on big figures. Visual only - reads the text treasury.js
// already wrote and the shared draw schedule; writes nothing other code reads.
// Replaces treasury-vaults.js, which targeted the old tre-* markup.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var DAY = 864e5, WEEK = 7 * DAY;

  // "85.4K LUNC" -> 85400. Dash, "Error" and empty -> NaN.
  function num(id) {
    var el = $(id); if (!el) return NaN;
    var m = String(el.textContent).replace(/,/g, '').match(/(-?[\d.]+)\s*([KMB])?/i);
    if (!m) return NaN;
    return parseFloat(m[1]) * ({ K: 1e3, M: 1e6, B: 1e9 }[(m[2] || '').toUpperCase()] || 1);
  }
  function sum(ids) {
    var t = 0, any = false;
    ids.forEach(function (id) { var v = num(id); if (isFinite(v)) { t += v; any = true; } });
    return any ? t : NaN;
  }
  function fmt(n) {
    if (!isFinite(n)) return '-';
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(Math.round(n));
  }
  function setText(el, t) { if (el && el.textContent !== t) el.textContent = t; }
  function setFig(el, t) {
    if (!el) return;
    var html = t === '-' ? '-' : t + ' <span class="trv-u">LUNC</span>';
    if (el.innerHTML !== html) el.innerHTML = html;
  }

  // "77.6K LUNC" -> "77.6K " + <span class="trv-u">LUNC</span>
  function splitUnit(el) {
    if (!el || el.querySelector('.trv-u')) return;
    var m = String(el.textContent).trim().match(/^(.+?)\s+(LUNC|USTC|TCO)$/);
    if (!m) return;
    el.textContent = '';
    el.appendChild(document.createTextNode(m[1] + ' '));
    var u = document.createElement('span'); u.className = 'trv-u'; u.textContent = m[2];
    el.appendChild(u);
  }
  function watchUnit(id) {
    var el = $(id); if (!el || el.dataset.trvUnit) return;
    el.dataset.trvUnit = '1'; splitUnit(el);
    new MutationObserver(function () { splitUnit(el); })
      .observe(el, { childList: true, characterData: true, subtree: true });
  }

  function gauge(key, label, frac) {
    var g = document.querySelector('#page-treasury .trv-gauge[data-g="' + key + '"]');
    if (!g) return;
    var f = Math.max(0, Math.min(1, isFinite(frac) ? frac : 0));
    setText(g.querySelector('b'), label);
    g.querySelector('.trv-track > i').style.width = (f * 100).toFixed(1) + '%';
  }

  // Donut of where the TVL sits. Arcs are circles with a dash pattern,
  // rotated to start at 12 o'clock; a small gap separates the segments.
  var RING_KEYS = ['wallets', 'pools', 'house', 'buyback'];
  var RING_C = 2 * Math.PI * 84;
  var ringSig = '';
  function ring(pg, g, total) {
    var svg = pg.querySelector('#trv-ring'); if (!svg || !(total > 0)) return;
    var sig = RING_KEYS.map(function (k) { return Math.round((g[k] || 0) / total * 1000); }).join(',');
    if (sig === ringSig) return;
    ringSig = sig;
    var segs = svg.querySelector('.trv-ring-segs'), glow = svg.querySelector('.trv-ring-glow');
    var html = '', off = 0, gap = 3;
    RING_KEYS.forEach(function (k) {
      var len = Math.max(0, (g[k] || 0) / total * RING_C);
      if (len <= 0) return;
      var vis = Math.max(1.5, len - gap);
      html += '<circle class="trv-arc" data-k="' + k + '" cx="100" cy="100" r="84" ' +
        'stroke-dasharray="' + vis.toFixed(2) + ' ' + (RING_C - vis).toFixed(2) + '" ' +
        'stroke-dashoffset="' + (-off).toFixed(2) + '"/>';
      off += len;
    });
    segs.innerHTML = html; glow.innerHTML = html;
    svg.classList.remove('drawn'); void svg.getBoundingClientRect(); svg.classList.add('drawn');
  }

  function tick() {
    var pg = $('page-treasury');
    if (!pg || !pg.classList.contains('trv')) return;

    // Groups mirror the TVL total in treasury.js: escrow is players' money
    // and is not part of it, so it is not in the bar either.
    var g = {
      wallets: sum(['t-oracle-bal', 't-rewards-bal', 't-reserve-bal', 't-liquidity-bal', 't-dev-bal']),
      pools:   sum(['t-draw-bal', 't-weekly-bal', 't-circuit-bal']),
      house:   sum(['tr-house', 'tr-fees']),
      buyback: sum(['t-tco-buy']),
    };
    if (!isFinite(g.buyback)) g.buyback = 0;   // "-" there means nothing waiting
    var total = 0;
    Object.keys(g).forEach(function (k) { if (isFinite(g[k])) total += g[k]; });

    ring(pg, g, total);
    Object.keys(g).forEach(function (k) {
      var v = g[k], share = total > 0 && isFinite(v) ? v / total : 0;
      var row = pg.querySelector('#trv-comp a[data-k="' + k + '"]');
      if (row) row.style.setProperty('--p', share.toFixed(4));
      if (row) {
        setText(row.querySelector('b'), isFinite(v) ? fmt(v) + ' LUNC' : '-');
        setText(row.querySelector('em'), total > 0 && isFinite(v)
          ? (share > 0 && share < 0.01 ? '<1%' : Math.round(share * 100) + '%') : '-');
      }
      setFig(pg.querySelector('.trv-sec-sum[data-sum="' + k + '"]'), isFinite(v) ? fmt(v) : '-');
    });

    var tvl = num('t-total-tvl'), tre = num('t-oracle-bal');
    var share = tvl > 0 && tre >= 0 ? tre / tvl : NaN;
    gauge('share', isFinite(share) ? Math.round(share * 100) + '%' : '-', share);

    var S = window.DRAW_SCHEDULE;
    if (S && typeof S.msToNext === 'function') {
      var d = 1 - S.msToNext('daily') / DAY, w = 1 - S.msToNext('weekly') / WEEK;
      gauge('daily', Math.round(d * 100) + '%', d);
      gauge('weekly', Math.round(w * 100) + '%', w);
    }

    var z = String(($('t-circuit-zones') || {}).textContent || '').match(/(\d+)\s*\/\s*(\d+)/);
    gauge('board', z ? z[1] + ' / ' + z[2] : '-', z ? +z[1] / +z[2] : 0);
  }

  function start() {
    ['t-total-tvl', 't-oracle-bal', 't-draw-bal', 't-weekly-bal', 't-circuit-bal']
      .forEach(watchUnit);
    tick();
    setInterval(tick, 1000);
    // Legend rows jump to their section without touching the SPA router
    document.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('#page-treasury .trv-comp a');
      if (!a) return;
      var t = document.querySelector(a.getAttribute('href'));
      if (!t) return;
      e.preventDefault();
      t.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
