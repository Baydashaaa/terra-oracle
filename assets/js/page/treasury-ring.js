// Treasury ring: the TVL donut and the four composition tiles react to each
// other. Hover (or focus, or tap) a tile or an arc and that part of the ring
// lifts, the rest dims, the centre switches to its share and amount, and the
// tile shows what it is made of. The outer thin ring shows every wallet and
// contract inside the four groups.
// Visual only: reads the figures treasury.js wrote, writes nothing others read.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var NS = 'http://www.w3.org/2000/svg';

  var GROUPS = [
    { k: 'wallets', n: 'Treasury wallets', parts: [
      ['Protocol Treasury', 't-oracle-bal'], ['REP Rewards', 't-rewards-bal'], ['Reserve', 't-reserve-bal'],
      ['Liquidity', 't-liquidity-bal'], ['Development', 't-dev-bal']] },
    { k: 'pools', n: 'Prize pools', parts: [
      ['Daily Draw', 't-draw-bal'], ['Weekly Draw', 't-weekly-bal'], ['Circuit', 't-circuit-bal']] },
    { k: 'house', n: 'Rounds house', parts: [['House capital', 'tr-house'], ['Fees for treasury', 'tr-fees']] },
    { k: 'buyback', n: 'TCO buyback', parts: [['Buyback wallet', 't-tco-buy']] },
  ];
  var R1 = 84, R2 = 104, C1 = 2 * Math.PI * R1, C2 = 2 * Math.PI * R2;

  function num(id) {
    var el = $(id); if (!el) return 0;
    var m = String(el.textContent).replace(/,/g, '').match(/(-?[\d.]+)\s*([KMB])?/i);
    if (!m) return 0;
    var v = parseFloat(m[1]) * ({ K: 1e3, M: 1e6, B: 1e9 }[(m[2] || '').toUpperCase()] || 1);
    return isFinite(v) && v > 0 ? v : 0;
  }
  function fmt(n) {
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(Math.round(n));
  }
  function pct(f) { return f > 0 && f < 0.01 ? '<1%' : Math.round(f * 100) + '%'; }

  var data = null, sig = '', focusK = null, focusP = null, pinned = null;

  function read() {
    var total = 0;
    var groups = GROUPS.map(function (g) {
      var parts = g.parts.map(function (p) { return { n: p[0], v: num(p[1]) }; })
        .filter(function (p) { return p.v > 0; })
        .sort(function (a, b) { return b.v - a.v; });
      var v = parts.reduce(function (s, p) { return s + p.v; }, 0);
      total += v;
      return { k: g.k, n: g.n, v: v, parts: parts };
    });
    return { total: total, groups: groups };
  }

  function arc(r, c, start, len, gap, cls, k, i) {
    var vis = Math.max(1.2, len - gap);
    var el = document.createElementNS(NS, 'circle');
    el.setAttribute('cx', 100); el.setAttribute('cy', 100); el.setAttribute('r', r);
    el.setAttribute('class', cls);
    el.setAttribute('data-k', k);
    if (i !== undefined) el.setAttribute('data-i', i);
    el.setAttribute('stroke-dasharray', vis.toFixed(2) + ' ' + (c - vis).toFixed(2));
    el.setAttribute('stroke-dashoffset', (-start).toFixed(2));
    return el;
  }

  function draw() {
    var svg = $('trv-ring'); if (!svg || !data || !(data.total > 0)) return;
    var segs = svg.querySelector('.trv-ring-segs'), glow = svg.querySelector('.trv-ring-glow'),
        parts = svg.querySelector('.trv-ring-parts');
    segs.textContent = ''; glow.textContent = ''; parts.textContent = '';
    var off1 = 0, off2 = 0;
    data.groups.forEach(function (g) {
      var len = g.v / data.total * C1;
      if (len > 0) {
        segs.appendChild(arc(R1, C1, off1, len, 3, 'trv-arc', g.k));
        glow.appendChild(arc(R1, C1, off1, len, 3, 'trv-arc', g.k));
      }
      off1 += len;
      g.parts.forEach(function (p, i) {
        var l2 = p.v / data.total * C2;
        if (l2 > 0) parts.appendChild(arc(R2, C2, off2, l2, 2.5, 'trv-part', g.k, i));
        off2 += l2;
      });
    });
    svg.classList.remove('drawn'); void svg.getBoundingClientRect(); svg.classList.add('drawn');
    fillParts();
    paint();
  }

  // Breakdown text inside each tile, shown on hover
  function fillParts() {
    data.groups.forEach(function (g) {
      var el = document.querySelector('#trv-comp a[data-k="' + g.k + '"] .trv-ct-parts');
      if (!el) return;
      el.innerHTML = g.parts.length ? g.parts.map(function (p) {
        return '<i><span>' + p.n + '</span><b>' + fmt(p.v) + '</b></i>';
      }).join('') : '<i><span>Nothing here yet</span></i>';
    });
  }

  function paint() {
    var main = document.querySelector('#page-treasury .trv-tvl-main');
    var svg = $('trv-ring'), tvl = document.querySelector('#page-treasury .trv-tvl');
    if (!main || !svg || !data) return;
    var k = focusK || pinned;
    main.classList.toggle('is-focus', !!k);
    tvl.classList.toggle('is-focus', !!k);
    svg.querySelectorAll('.trv-arc,.trv-part').forEach(function (a) {
      var on = !k || a.getAttribute('data-k') === k;
      a.classList.toggle('dim', !on);
      a.classList.toggle('hot', !!k && on && (a.classList.contains('trv-arc') ||
        focusP === null || +a.getAttribute('data-i') === focusP));
    });
    document.querySelectorAll('#trv-comp a').forEach(function (t) {
      t.classList.toggle('on', t.getAttribute('data-k') === k);
      t.classList.toggle('off', !!k && t.getAttribute('data-k') !== k);
    });
    if (!k) return;
    var g = data.groups.filter(function (x) { return x.k === k; })[0];
    if (!g) return;
    var f = main.querySelector('.trv-focus');
    var p = focusP !== null && g.parts[focusP] ? g.parts[focusP] : null;
    var v = p ? p.v : g.v;
    f.setAttribute('data-k', k);
    f.querySelector('b').textContent = pct(data.total > 0 ? v / data.total : 0);
    f.querySelector('span').textContent = fmt(v) + ' LUNC';
    f.querySelector('em').textContent = p ? p.n : g.n;
  }

  function setFocus(k, i) {
    focusK = k; focusP = (i === undefined || i === null) ? null : i;
    paint();
  }

  function bind() {
    var svg = $('trv-ring');
    if (!svg || svg.dataset.bound) return;
    svg.dataset.bound = '1';
    svg.addEventListener('mouseover', function (e) {
      var a = e.target.closest('.trv-arc,.trv-part'); if (!a) return;
      setFocus(a.getAttribute('data-k'), a.classList.contains('trv-part') ? +a.getAttribute('data-i') : null);
    });
    svg.addEventListener('mouseleave', function () { setFocus(null); });
    svg.addEventListener('click', function (e) {
      var a = e.target.closest('.trv-arc,.trv-part'); if (!a) return;
      var k = a.getAttribute('data-k');
      pinned = pinned === k ? null : k;   // tap on touch screens pins a group
      paint();
    });
    document.querySelectorAll('#trv-comp a').forEach(function (t) {
      var k = t.getAttribute('data-k');
      t.addEventListener('mouseenter', function () { setFocus(k); });
      t.addEventListener('mouseleave', function () { setFocus(null); });
      t.addEventListener('focus', function () { setFocus(k); });
      t.addEventListener('blur', function () { setFocus(null); });
    });
  }

  function tick() {
    if (!$('trv-ring')) return;
    bind();
    data = read();
    var s = data.groups.map(function (g) {
      return g.parts.map(function (p) { return Math.round(p.v / (data.total || 1) * 2000); }).join('.');
    }).join('|');
    if (s !== sig) { sig = s; draw(); }
  }

  // The chart's tooltip sits above the plot and was clipped by the card:
  // keep it inside the plot horizontally (vertical placement is in CSS).
  function clampTip() {
    var plot = $('tvc-plot'), tip = $('tvc-tip');
    if (!plot || !tip || plot.dataset.clamp) return;
    plot.dataset.clamp = '1';
    plot.addEventListener('mousemove', function () {
      requestAnimationFrame(function () {
        var w = (tip.parentElement || plot).clientWidth, tw = tip.offsetWidth, x = parseFloat(tip.style.left) || 0;
        var c = Math.max(tw / 2 + 4, Math.min(w - tw / 2 - 4, x));
        tip.style.left = c + 'px';
      });
    });
  }

  function start() {
    tick(); setInterval(function () { tick(); clampTip(); }, 1000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
