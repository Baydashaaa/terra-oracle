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
    'dr-s{position:relative;display:inline-block;height:1.2em;line-height:1.2em;overflow:hidden;vertical-align:top}' +
    'dr-s>dr-d{display:block;height:1.2em}' +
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
      lay.style.justifyContent = cs.textAlign === 'left' || cs.textAlign === 'start' ? 'flex-start' : 'center';
    }

    function slot(ch) {
      var s = document.createElement('dr-s');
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

    function roll(s, ch) {
      var old = s.cur;
      var nw = document.createElement('dr-d');
      nw.textContent = ch;
      s.v = ch;
      s.cur = nw;
      if (reduced || !nw.animate) {
        s.el.textContent = '';
        s.el.appendChild(nw);
        return;
      }
      // the outgoing digit keeps the slot's width until it has left
      nw.className = 'dr-in';
      s.el.appendChild(nw);
      nw.animate([{ transform: 'translateY(-100%)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }],
        { duration: DUR, easing: EASE, fill: 'both' });
      var out = old.animate([{ transform: 'translateY(0)', opacity: 1 }, { transform: 'translateY(100%)', opacity: 0 }],
        { duration: DUR, easing: EASE, fill: 'both' });
      out.onfinish = function () {
        if (old.parentNode) old.parentNode.removeChild(old);
        nw.className = '';
        nw.getAnimations && nw.getAnimations().forEach(function (a) { a.cancel(); });
      };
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
  }

  window.DigitRoll = DigitRoll;
})();
