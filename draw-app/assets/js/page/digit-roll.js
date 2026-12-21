// DigitRoll: countdown digits that roll like a mechanical counter.
// Each character sits in its own slot. When the number changes only the
// characters that changed move: the old one slides down and out, the new one
// comes in from above, inside the slot. Nothing else on the box moves, so
// the well, its size and its text never shake.
//
// Usage: DigitRoll(el). The element keeps getting its text the usual way
// (textContent from the timer code); the rolling copy is a layer drawn over
// it, and the element's own text is only made invisible, so its size,
// colour and screen-reader text stay as they are.
// The same file lives in draw-app/assets/js/page/digit-roll.js.
(function () {
  'use strict';
  if (window.DigitRoll) return;

  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var DUR = 420, EASE = 'cubic-bezier(.22,.8,.24,1)';

  var css = document.createElement('style');
  css.textContent =
    '.dr-src{-webkit-text-fill-color:transparent !important;text-shadow:none !important}' +
    'dr-lay{position:absolute;display:flex;align-items:center;justify-content:center;' +
      'pointer-events:none;overflow:hidden;z-index:2;white-space:pre;font-variant-numeric:tabular-nums}' +
    'dr-s{position:relative;display:inline-block;height:1.2em;line-height:1.2em;overflow:hidden;vertical-align:top;text-align:center}' +
    'dr-s>dr-d{display:block;height:1.2em;white-space:pre}' +
    'dr-s[dg]{width:var(--dr-w,auto)}' +
    'dr-s>dr-d.dr-in{position:absolute;left:0;right:0;top:0}';
  (document.head || document.documentElement).appendChild(css);

  function DigitRoll(el) {
    if (!el || el._dr) return;
    el._dr = true;
    var host = el.parentNode;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    // own tag names: page rules like '.clock span' or '.clock div' must not reach the layer
    var lay = document.createElement('dr-lay');
    lay.setAttribute('aria-hidden', 'true');
    host.appendChild(lay);
    // the source's own glow is switched off with its text, so the layer carries it
    var shadow = getComputedStyle(el).textShadow;
    el.classList.add('dr-src');

    var slots = [];

    function place() {
      var cs = getComputedStyle(el);
      lay.style.left = el.offsetLeft + 'px';
      lay.style.top = el.offsetTop + 'px';
      lay.style.width = el.offsetWidth + 'px';
      lay.style.height = el.offsetHeight + 'px';
      lay.style.paddingLeft = cs.paddingLeft;
      lay.style.paddingRight = cs.paddingRight;
      lay.style.boxSizing = 'border-box';
      lay.style.borderRadius = cs.borderRadius;
      // longhands: the 'font' shorthand reads back empty when the element
      // uses tabular-nums, and the layer then fell back to a small font
      lay.style.fontFamily = cs.fontFamily;
      lay.style.fontSize = cs.fontSize;
      lay.style.fontWeight = cs.fontWeight;
      lay.style.fontStyle = cs.fontStyle;
      lay.style.lineHeight = cs.lineHeight;
      lay.style.letterSpacing = cs.letterSpacing;
      lay.style.textShadow = shadow && shadow !== 'none' ? shadow : '';
      lay.style.color = cs.color;
      var fk = cs.fontFamily + cs.fontSize + cs.fontWeight;
      if (fk !== lay._fk) {
        lay._fk = fk;
        var m = document.createElement('dr-d');
        m.style.cssText = 'position:absolute;visibility:hidden;display:inline-block;white-space:pre';
        lay.appendChild(m);
        var w = 0;
        '0123456789'.split('').forEach(function (d) { m.textContent = d; w = Math.max(w, m.getBoundingClientRect().width); });
        lay.removeChild(m);
        if (w) lay.style.setProperty('--dr-w', Math.ceil(w) + 'px');
        else lay._fk = '';
      }
      lay.style.justifyContent = cs.textAlign === 'left' || cs.textAlign === 'start' ? 'flex-start' : 'center';
    }

    function slot(ch) {
      var s = document.createElement('dr-s');
      // digit slots share one width (the widest digit), so a narrow 1 and a
      // wide 0 never push or overlap their neighbours mid-roll
      if (/\d/.test(ch)) s.setAttribute('dg', '');
      var i = document.createElement('dr-d');
      i.textContent = ch;
      s.appendChild(i);
      lay.appendChild(s);
      return { el: s, cur: i, v: ch };
    }

    function rebuild(txt) {
      lay.textContent = '';
      slots = [];
      for (var k = 0; k < txt.length; k++) slots.push(slot(txt[k]));
    }

    // Bring a slot back to one digit at rest: cancels a roll still running
    // (a tick that came early, a tab that was in the background) so two
    // rolls never stack in one slot.
    function settle(s) {
      (s.anims || []).forEach(function (a) { try { a.cancel(); } catch (e) {} });
      s.anims = [];
      [].slice.call(s.el.children).forEach(function (c) { if (c !== s.cur) s.el.removeChild(c); });
      s.cur.className = '';
    }

    function roll(s, ch) {
      settle(s);
      var old = s.cur;
      var nw = document.createElement('dr-d');
      nw.textContent = ch;
      s.v = ch;
      s.cur = nw;
      if (/\d/.test(ch)) s.el.setAttribute('dg', ''); else s.el.removeAttribute('dg');
      // a background tab or reduced motion: swap without moving
      if (reduced || !nw.animate || document.hidden) {
        s.el.textContent = '';
        s.el.appendChild(nw);
        return;
      }
      // the outgoing digit keeps the slot's width until it has left
      nw.className = 'dr-in';
      s.el.appendChild(nw);
      var o = { duration: DUR, easing: EASE, fill: 'both' };
      var a1 = nw.animate([{ transform: 'translateY(-100%)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }], o);
      var a2 = old.animate([{ transform: 'translateY(0)', opacity: 1 }, { transform: 'translateY(100%)', opacity: 0 }], o);
      s.anims = [a1, a2];
      a2.onfinish = function () { if (s.cur === nw) settle(s); };
    }

    function update() {
      var txt = el.textContent || '';
      place();
      if (txt.length !== slots.length) { rebuild(txt); return; }
      for (var k = 0; k < txt.length; k++) {
        if (slots[k].v !== txt[k]) roll(slots[k], txt[k]);
      }
    }

    rebuild(el.textContent || '');
    place();
    new MutationObserver(update).observe(el, { childList: true, characterData: true, subtree: true });
    // colour follows heat states and font follows breakpoints
    setInterval(place, 1000);
    window.addEventListener('resize', place);
    // the box can move without a window resize (tab switch, text length,
    // panel opening): follow it at once instead of on the next second
    if (window.ResizeObserver) {
      var ro = new ResizeObserver(function () { place(); });
      ro.observe(el); ro.observe(host);
    }
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { slots.forEach(settle); place(); }
    });
  }

  window.DigitRoll = DigitRoll;
})();
