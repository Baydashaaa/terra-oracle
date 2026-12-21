// Live line on the module cards of the home page: each card shows one real,
// current number from its module (pool, open questions, zones, markets), so
// the cards read as running systems rather than pictures. Everything is read
// from data the page already has; a card with nothing to say shows no line.
// The Oracle Draw card takes turns between the daily and the weekly pool.
(function () {
  'use strict';
  function fmt(n) { return Number(n).toLocaleString('en-US'); }
  // the frame sends placeholders ('-', '—') until it has numbers
  function real(v) { var t = String(v === undefined || v === null ? '' : v).trim(); return t && !/^[-\u2013\u2014.]+$/.test(t) ? t : ''; }
  function text(view) {
    try {
      var st = window.oracleDrawStats || {};
      if (view === 'draw') {
        // both draws take turns on the chip (see rotate below)
        var list = [];
        var dp = real(st.daily && st.daily.pool), wp = real(st.weekly && st.weekly.pool);
        if (dp) list.push({ t: 'Daily pool ' + dp + ' LUNC', rgb: '245,197,66' });
        if (wp) list.push({ t: 'Weekly pool ' + wp + ' LUNC', rgb: '168,85,247' });
        return list.length > 1 ? list : (list[0] ? list[0].t : '');
      }
      if (view === 'circuit') {
        var z = real(st.circuit && st.circuit.pool);
        return z ? z + ' / 250 zones claimed' : '';
      }
      if (view === 'ask') {
        if (typeof questions === 'undefined' || !questions.length) return '';
        return fmt(questions.length) + (questions.length === 1 ? ' open question' : ' open questions');
      }
      if (view === 'chat') {
        if (typeof cachedMsgs === 'undefined' || !cachedMsgs.length) return '';
        var n = cachedMsgs.filter(function (m) { return !m.isSystem; }).length;
        return n ? fmt(n) + ' messages on chain' : '';
      }
      if (view === 'markets') {
        var el = document.getElementById('home-markets-count');
        return el && el.textContent.trim() ? el.textContent.trim() : '';
      }
    } catch (e) {}
    return '';
  }
  function paint() {
    document.querySelectorAll('.mods > .mod[data-view]').forEach(function (card) {
      // the Circuit card links to the draw view with its own tab
      var t = text(card.getAttribute('data-draw-tab') === 'circuit' ? 'circuit' : card.getAttribute('data-view'));
      var chip = card.querySelector('.mod-live');
      if (!t) { if (chip) chip.hidden = true; return; }
      if (!chip) {
        chip = document.createElement('span');
        chip.className = 'mod-live';
        chip.innerHTML = '<i aria-hidden="true"></i><span></span>';
        card.appendChild(chip);
      }
      chip.hidden = false;
      if (Array.isArray(t)) { cycle(chip, t); return; }
      chip._cycle = null;
      chip.classList.remove('mod-live--cycle');
      chip.style.removeProperty('--live-rgb');
      var s = chip.querySelector('span');
      if (s.textContent !== t) s.textContent = t;
    });
  }

  // A chip with several lines (Daily / Weekly pool) shows one at a time and
  // rolls to the next every few seconds: the line slides up and out, the next
  // comes in from below, and the dot takes that draw's colour. The chip is
  // sized to the longest line so it never changes width while rolling.
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function cycle(chip, list) {
    var c = chip._cycle;
    if (!c) {
      c = chip._cycle = { i: 0, list: list };
      chip.classList.add('mod-live--cycle');
      chip.querySelector('span').textContent = list[0].t;
      chip.style.setProperty('--live-rgb', list[0].rgb);
    }
    c.list = list;
    var s = chip.querySelector('span');
    if (c.i >= list.length) c.i = 0;
    // keep the current line's figures fresh without restarting the roll
    if (!c.busy && s.textContent !== list[c.i].t) s.textContent = list[c.i].t;
    // width of the longest line, measured off-screen
    var m = document.createElement('span');
    m.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:inherit;letter-spacing:inherit';
    chip.appendChild(m);
    var w = 0;
    list.forEach(function (x) { m.textContent = x.t; w = Math.max(w, m.offsetWidth); });
    chip.removeChild(m);
    if (w) s.style.minWidth = w + 'px';
  }
  function roll() {
    document.querySelectorAll('.mod-live--cycle').forEach(function (chip) {
      var c = chip._cycle;
      if (!c || c.list.length < 2 || c.busy) return;
      if (chip.closest('.mod') && chip.closest('.mod').matches(':hover')) return;   // hold while pointed at
      c.i = (c.i + 1) % c.list.length;
      var next = c.list[c.i];
      var s = chip.querySelector('span');
      chip.style.setProperty('--live-rgb', next.rgb);
      if (reduced || !s.animate) { s.textContent = next.t; return; }
      c.busy = true;
      var o = { duration: 260, easing: 'cubic-bezier(.4,0,.6,1)', fill: 'forwards' };
      s.animate([{ transform: 'translateY(0)', opacity: 1 }, { transform: 'translateY(-110%)', opacity: 0 }], o).onfinish = function () {
        s.textContent = next.t;
        var a = s.animate([{ transform: 'translateY(110%)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }],
          { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'forwards' });
        a.onfinish = function () { c.busy = false; s.getAnimations().forEach(function (x) { x.cancel(); }); };
      };
    });
  }
  function start() { paint(); setInterval(paint, 3000); setInterval(roll, 4200); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
