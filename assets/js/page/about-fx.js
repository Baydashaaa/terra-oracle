// About: motion layer for the console redesign (about-console.css).
// Visual only. about-shell.js still writes the numbers and drives the loop;
// fx-mobile.js still builds the phone version of the flow from the same SVG.
//  - sections rise in once, their cards one after another
//  - live numbers count up when they arrive and are on screen
//  - flow: percentages become level pills at a fixed point of each curve,
//    and glowing dots run along every edge (paused while off screen)
//  - cards lean toward the cursor, the hero art drifts a little
(function () {
  'use strict';

  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var NS = 'http://www.w3.org/2000/svg';

  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return [].slice.call((r || document).querySelectorAll(s)); }

  function io(cb, opt) {
    if (!('IntersectionObserver' in window)) return null;
    return new IntersectionObserver(cb, opt || { threshold: 0.18 });
  }

  // ---------- reveal ----------
  function reveal(page) {
    var secs = $$(':scope > section', page);
    secs.forEach(function (s) {
      s.classList.add('ab-rv');
      $$('.ab-mod, .ab-card, .ab-stat, .ab-use, .lp-row', s).forEach(function (c, i) {
        c.style.setProperty('--i', i);
      });
    });
    if (reduced) { secs.forEach(function (s) { s.classList.add('in'); }); return; }
    var ob = io(function (es) {
      es.forEach(function (e) {
        if (e.isIntersecting) {
          var s = e.target;
          s.classList.add('in'); ob.unobserve(s);
          // once risen, drop the reveal classes: a leftover translate keeps
          // the text on its own GPU layer and it renders soft
          setTimeout(function () { s.classList.remove('ab-rv', 'in'); }, 1800);
        }
      });
    }, { threshold: 0.12 });
    if (!ob) { secs.forEach(function (s) { s.classList.add('in'); }); return; }
    secs.forEach(function (s) { ob.observe(s); });
  }

  // ---------- count-up ----------
  function countUp() {
    var ids = ['ab-questions', 'ab-players', 'ab-paid', 'ab-rounds'];
    var seen = {};
    function parse(t) {
      var m = /^([\d,]+(?:\.\d+)?)([KMB]?)$/.exec((t || '').trim());
      if (!m) return null;
      var raw = m[1].replace(/,/g, '');
      return { v: parseFloat(raw), dec: (raw.split('.')[1] || '').length, suf: m[2], comma: m[1].indexOf(',') > -1 };
    }
    function fmt(p, v) {
      var s = v.toFixed(p.dec);
      if (p.comma || (!p.suf && p.dec === 0)) s = Number(s).toLocaleString('en-US', { minimumFractionDigits: p.dec, maximumFractionDigits: p.dec });
      return s + p.suf;
    }
    function run(el, p) {
      if (reduced) return;
      var t0 = null, D = 1400, target = fmt(p, p.v);
      el.dataset.fxBusy = '1';
      function step(t) {
        if (t0 === null) t0 = t;
        var k = Math.min(1, (t - t0) / D), e = 1 - Math.pow(1 - k, 3);
        el.textContent = k < 1 ? fmt(p, p.v * e) : target;
        if (k < 1) requestAnimationFrame(step); else delete el.dataset.fxBusy;
      }
      requestAnimationFrame(step);
    }
    var vis = {};
    var ob = io(function (es) {
      es.forEach(function (e) {
        vis[e.target.id] = e.isIntersecting;
        if (e.isIntersecting) try_(e.target);
      });
    }, { threshold: 0.5 });
    function try_(el) {
      if (seen[el.id] || el.dataset.fxBusy) return;
      var p = parse(el.textContent);
      if (!p || !p.v) return;
      if (ob && !vis[el.id]) return;
      seen[el.id] = 1;
      run(el, p);
    }
    ids.forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      if (ob) ob.observe(el);
      new MutationObserver(function () { if (!el.dataset.fxBusy) try_(el); })
        .observe(el, { childList: true, characterData: true, subtree: true });
      try_(el);
    });
  }

  // ---------- flow ----------
  function flow() {
    var svg = $('#page-about .fx-wrap svg');
    if (!svg) return;
    var firstNode = $('.fx-node', svg);
    var layer = document.createElementNS(NS, 'g');
    layer.setAttribute('class', 'fx-dots');
    var labs = document.createElementNS(NS, 'g');
    labs.setAttribute('class', 'fx-labs');
    svg.insertBefore(layer, firstNode);
    svg.insertBefore(labs, firstNode);

    // percentage pills
    $$('textPath', svg).forEach(function (tp) {
      var id = (tp.getAttribute('href') || '').replace('#', '');
      var p = document.getElementById(id);
      if (!p || !p.getTotalLength) return;
      var at = parseFloat(tp.getAttribute('startOffset')) / 100;
      if (!isFinite(at)) at = 0.5;
      var len = p.getTotalLength();
      var pt = p.getPointAtLength(len * Math.min(0.92, at + 0.04));
      var col = p.getAttribute('stroke');
      var g = document.createElementNS(NS, 'g');
      g.setAttribute('class', 'fx-lab');
      var r = document.createElementNS(NS, 'rect');
      var t = document.createElementNS(NS, 'text');
      t.textContent = tp.textContent.replace(/\s+%/, '%');
      t.setAttribute('x', pt.x.toFixed(1));
      t.setAttribute('y', (pt.y + 4).toFixed(1));
      t.setAttribute('fill', col);
      g.appendChild(r); g.appendChild(t);
      labs.appendChild(g);
      // the page may still be hidden here, so measure by characters, not by layout
      var w = Math.max(32, t.textContent.length * 7.2 + 16);
      r.setAttribute('x', (pt.x - w / 2).toFixed(1));
      r.setAttribute('y', (pt.y - 9).toFixed(1));
      r.setAttribute('width', w);
      r.setAttribute('height', 18);
      r.setAttribute('rx', 9);
      r.setAttribute('stroke', col);
    });
    svg.classList.add('fx-labelled');

    if (reduced) return;

    // running dots
    $$('path[id^="fxe"]', svg).forEach(function (p, i) {
      var len = p.getTotalLength();
      var dur = Math.max(1.6, len / 110);
      var col = p.getAttribute('stroke');
      for (var k = 0; k < 2; k++) {
        var c = document.createElementNS(NS, 'circle');
        c.setAttribute('r', 3.2);
        c.setAttribute('fill', col);
        c.setAttribute('class', 'fx-dot');
        var am = document.createElementNS(NS, 'animateMotion');
        am.setAttribute('dur', dur.toFixed(2) + 's');
        am.setAttribute('repeatCount', 'indefinite');
        am.setAttribute('begin', (-(dur * k / 2) - (i % 5) * 0.37).toFixed(2) + 's');
        am.setAttribute('calcMode', 'linear');
        var mp = document.createElementNS(NS, 'mpath');
        mp.setAttribute('href', '#' + p.id);
        am.appendChild(mp);
        c.appendChild(am);
        layer.appendChild(c);
      }
    });

    // node hover: light its edges
    $$('.fx-node', svg).forEach(function (g) {
      var title = ($('.fx-t', g) || {}).textContent;
      g.addEventListener('mouseenter', function () { mark(title, true); });
      g.addEventListener('mouseleave', function () { mark(title, false); });
    });
    var nodes = $$('.fx-node', svg).map(function (g) {
      var b = $('.fx-box', g);
      return { t: $('.fx-t', g).textContent, x: +b.getAttribute('x'), y: +b.getAttribute('y'), w: +b.getAttribute('width'), h: +b.getAttribute('height') };
    });
    function ends(p) {
      if (p.dataset.from) return [p.dataset.from, p.dataset.to];
      var n = (p.getAttribute('d') || '').match(/-?\d+(\.\d+)?/g).map(Number);
      var x1 = n[0], y1 = n[1], x2 = n[n.length - 2], y2 = n[n.length - 1];
      function at(x, y) {
        for (var i = 0; i < nodes.length; i++) {
          var o = nodes[i];
          if ((Math.abs(o.x + o.w - x) < 3 || Math.abs(o.x - x) < 3) && y >= o.y - 2 && y <= o.y + o.h + 2) return o.t;
        }
        return '';
      }
      return [at(x1, y1), at(x2, y2)];
    }
    var map = $$('path[id^="fxe"]', svg).map(function (p) { return { p: p, e: ends(p) }; });
    function mark(t, on) {
      svg.classList.toggle('fx-focus', on);
      map.forEach(function (m) { m.p.classList.toggle('hot', on && (m.e[0] === t || m.e[1] === t)); });
      $$('.fx-node', svg).forEach(function (g) {
        var tt = $('.fx-t', g).textContent;
        var linked = tt === t || map.some(function (m) { return m.p.classList.contains('hot') && (m.e[0] === tt || m.e[1] === tt); });
        g.classList.toggle('hot', on && linked);
      });
    }

    // pause off screen
    var ob = io(function (es) {
      es.forEach(function (e) {
        try { e.isIntersecting ? svg.unpauseAnimations() : svg.pauseAnimations(); } catch (x) {}
      });
    }, { threshold: 0 });
    if (ob) ob.observe(svg);
  }

  // ---------- tilt + hero drift ----------
  function tilt() {
    if (reduced || !window.matchMedia('(hover:hover)').matches) return;
    $$('#page-about .ab-mod, #page-about .ab-card, #page-about .ab-stat').forEach(function (c) {
      c.addEventListener('pointermove', function (e) {
        var r = c.getBoundingClientRect();
        var x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
        c.style.setProperty('--ry', (x * 7).toFixed(2) + 'deg');
        c.style.setProperty('--rx', (-y * 7).toFixed(2) + 'deg');
      });
      c.addEventListener('pointerleave', function () {
        c.style.removeProperty('--rx'); c.style.removeProperty('--ry');
      });
    });
    var hero = $('#page-about .ab-hero'), art = hero && $('.art', hero);
    if (hero && art) {
      hero.addEventListener('pointermove', function (e) {
        var r = hero.getBoundingClientRect();
        var x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
        art.style.transform = 'scale(1.04) translate(' + (-x * 12).toFixed(1) + 'px,' + (-y * 8).toFixed(1) + 'px)';
      });
      hero.addEventListener('pointerleave', function () { art.style.transform = ''; });
    }
  }

  function start() {
    var page = document.getElementById('page-about');
    if (!page) return;
    reveal(page);
    countUp();
    flow();
    tilt();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
