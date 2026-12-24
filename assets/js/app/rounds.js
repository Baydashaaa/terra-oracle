/**
 * rounds.js - пятиминутные раунды "вверх или вниз" (контракт oracle-rounds).
 *
 * Вид - по образцу predict.fun: карточки активов (цель, текущая цена,
 * сколько осталось), под ними экран раунда с графиком против цели, лентой
 * раундов и панелью прогноза. Те же карточки - на главной.
 *
 * Прогноз принимается на следующий раунд, пока идёт текущий. Цену старта и
 * конца пишет керпер (oracle-rounds-keeper). Живая цена - из markets-live.js.
 * Загружать ПОСЛЕ markets.js и markets-live.js.
 */
(function () {
  'use strict';
  // Панели раундов перерисовываются каждую секунду. Запись того же HTML всё
  // равно пересоздаёт узлы, а если среди них был якорь прокрутки браузера,
  // страница на телефоне подёргивается и «сама доезжает» после свайпа.
  // rdHtml пишет только когда разметка правда изменилась.
  if (!('rdHtml' in Element.prototype)) {
    Object.defineProperty(Element.prototype, 'rdHtml', {
      configurable: true,
      set(v) { if (this.__rdh !== v) { this.__rdh = v; this.innerHTML = v; } },
      get() { return this.innerHTML; },
    });
    // то же для текста: таймеры и цены пишутся 4 раза в секунду
    Object.defineProperty(Element.prototype, 'rdText', {
      configurable: true,
      set(v) { v = v == null ? '' : String(v); if (this.textContent !== v) this.textContent = v; },
      get() { return this.textContent; },
    });
  }


  const NET = (typeof PROPHECY_TESTNET !== 'undefined' && PROPHECY_TESTNET)
    ? { contract: 'terra1dq50n8a6dg76hnj46t056xjtx4evmfdctyxjh2w2f6m0kuskh00qxzy84t', houseMax: 500,
        worker: 'https://oracle-rounds-keeper.vladislav-baydan.workers.dev' }
    : { contract: 'terra1n73g3el7a86ytmtvzds22c7h6dx6tpryrrdqeh2cmu4p3a2fcr9q79v4mp', houseMax: 50000,   // code 11786, 17.12.2026
        worker: 'https://oracle-rounds-keeper-main.vladislav-baydan.workers.dev' };
  // houseMax - потолок ответной ставки казны (MATCH_MAX_ULUNA у керпера), LUNC.
  if (!NET.contract) return;

  // Закрытый тест на mainnet: раунды видны только по ссылке ?rounds=1 (флаг
  // держится до закрытия вкладки), ?rounds=0 снимает его. Открыть всем -
  // ROUNDS_PUBLIC = true.
  const ROUNDS_PUBLIC = true;   // открыто всем 17.12.2026
  const IS_TESTNET = typeof PROPHECY_TESTNET !== 'undefined' && PROPHECY_TESTNET;
  if (!IS_TESTNET && !ROUNDS_PUBLIC) {
    try {
      const q = new URLSearchParams(location.search).get('rounds');
      if (q === '1') sessionStorage.setItem('rdOpen', '1');
      if (q === '0') sessionStorage.removeItem('rdOpen');
      if (sessionStorage.getItem('rdOpen') !== '1') return;
    } catch (e) { return; }
  }

  // Что казна готова поставить прямо сейчас (oracle-rounds-keeper /house): долю f
  // от ставок игроков, но не меньше порога (половины); не может - не ставит,
  // и раунд вернёт ставки. Нет ответа - говорим осторожно, без обещаний.
  let HOUSE = null;
  const TAX = (typeof PROPHECY_TESTNET !== 'undefined' && PROPHECY_TESTNET) ? 0.5 : 1.5;
  // Gas the wallet charges: the gas limits submit() and collect() send, at the
  // columbus-5 gas price. Shown as an estimate next to the amounts.
  const GAS_PRICE = 28.325;
  const GAS_PREDICT_U = BigInt(Math.ceil(400000 * GAS_PRICE));
  const GAS_COLLECT_U = BigInt(Math.ceil(470000 * GAS_PRICE));
  const afterTax = (u) => u - (u * BigInt(Math.round(TAX * 100))) / 10000n;
  // Один запрос за раз и не чаще раза в 3 с: перерисовка могла просить
  // обновление при каждом вызове houseFresh (восемь за одну перерисовку).
  let houseLoading = false, houseAsked = 0;
  async function loadHouse() {
    if (houseLoading || Date.now() - houseAsked < 3000) return;
    houseLoading = true; houseAsked = Date.now();
    try {
      const r = await fetch(NET.worker + '/house', { cache: 'no-store' });
      if (r.ok) { const j = await r.json(); if (j && j.assets) { j._at = Date.now(); HOUSE = j; } }
    } catch (e) { /* прошлый ответ живёт, пока не устарел (houseFresh) */ }
    finally { houseLoading = false; }
  }
  // Старый ответ не выдаём за текущий. Срок - ttl, который объявляет keeper
  // (60 с): и с момента расчёта, и с момента получения. И только в том раунде,
  // где ответ получен: со сменой раунда меняются бюджет и открытые ставки.
  // Ответ годен строго моложе ttl (60 с: ровно 60 - уже нет), и по времени
  // расчёта (as_of обязателен), и по времени получения; оба - в текущем
  // раунде. as_of из будущего (часы keeper впереди наших больше чем на 5 с)
  // не принимаем: возраст тогда не проверить.
  function houseFresh() {
    if (!HOUSE || !HOUSE._at || !(Number(HOUSE.as_of) > 0)) return false;
    const ttl = Math.min(60, Number(HOUSE.ttl) > 0 ? Number(HOUSE.ttl) : 60);   // keeper может сократить срок, но не продлить
    const t = now(), asOf = Number(HOUSE.as_of), got = HOUSE._at / 1000;
    if (asOf > t + 5) return false;
    if (t - asOf >= ttl || t - got >= ttl) return false;
    try {
      const e = epochNow();
      if (Math.floor(asOf / R()) !== e || Math.floor(got / R()) !== e) { loadHouse(); return false; }
    } catch (e) { return false; }
    return true;
  }
  // Казна решает один раз за раунд: keeper ставит, когда до старта от 75 до
  // 25 с, а транзакция ещё садится в блок. Поэтому до T-75 оценка условная,
  // с T-75 решение не подтверждено, а начиная ровно с T-15 верим только пулу.
  const HOUSE_DECIDE = 75, HOUSE_LANDED = 15;
  /** 'before' - решение впереди, 'deciding' - не подтверждено, 'past' - окно закрыто. */
  function housePhase(r) {
    const left = r.epoch * R() - now();
    return left > HOUSE_DECIDE ? 'before' : left > HOUSE_LANDED ? 'deciding' : 'past';
  }
  loadHouse();
  setInterval(loadHouse, 20000);
  /** Сколько казна поставит против стороны mine (uluna) в активе a; 0n - не
   *  поставит, null - неизвестно (нет ответа /house). */
  function houseCover(a, mine, r) {
    if (!a || !houseFresh() || !HOUSE.assets) return null;   // не знаем актив или ответ устарел
    if (r) { const ph = housePhase(r); if (ph === 'deciding') return null; if (ph === 'past') return 0n; }
    const h = HOUSE.assets[a];
    if (!h || !h.on || !HOUSE.f || mine <= 0n) return 0n;
    if (HOUSE.defense_max && mine > BigInt(HOUSE.defense_max)) return 0n;
    const minBet = BigInt(C().min_bet);
    let amt = (mine * BigInt(Math.round(HOUSE.f * 10000))) / 10000n;
    if (amt < minBet) amt = minBet;
    if (amt > mine) amt = mine;
    if (amt > BigInt(h.lim)) amt = BigInt(h.lim);
    // the keeper's floor rounds up: half of an odd amount needs the extra uluna
    let floor = (mine * BigInt(HOUSE.floor_bps) + 9999n) / 10000n;
    if (floor < minBet) floor = minBet;
    return amt < floor ? 0n : amt;
  }

  const ASSETS = [
    { id: 'BTC', sym: 'BTC', name: 'Bitcoin', color: '#F7931A' },
    { id: 'ETH', sym: 'ETH', name: 'Ethereum', color: '#8C8CFF' },
    { id: 'LUNC', sym: 'LUNC', name: 'Terra Classic', color: '#F2D45C' },
    { id: 'PAXG', sym: 'Gold', name: 'Gold', color: '#E9C46A' },
  ];

  // Монеты: LUNC - картинка сайта, остальные - векторные, в одной манере:
  // объёмный круг с бликом и ободком.
  let coinN = 0;
  function coin(id, size) {
    if (id === 'LUNC') return `<img class="coin" src="assets/img/lunc.webp" alt="" width="${size}" height="${size}">`;
    const n = ++coinN;
    const base = {
      BTC: ['#FFC266', '#F7931A', '#C46A00'],
      ETH: ['#A9B0FF', '#6C72E8', '#3B3FA8'],
      PAXG: ['#5A4618', '#33280E', '#171106'],
    }[id];
    const glyph = id === 'BTC'
      ? `<text x="32" y="44" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-weight="700" font-size="34" fill="#fff" transform="rotate(14 32 32)">\u20bf</text>`
      : id === 'ETH'
        ? `<g fill="#fff"><path d="M32 10 18.5 32.4 32 40.4l13.5-8z" opacity=".95"/><path d="M32 10v30.4l13.5-8z" opacity=".7"/><path d="M32 43 18.5 35 32 54l13.5-19z" opacity=".95"/><path d="M32 43v11l13.5-19z" opacity=".7"/></g>`
        : `<defs><linearGradient id="cg${n}b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFE9A3"/><stop offset=".55" stop-color="#E9B949"/><stop offset="1" stop-color="#A9761A"/></linearGradient></defs>
           <path d="M15 42h34l-5-14H20z" fill="url(#cg${n}b)"/><path d="M20 28h24l-2.6-7H22.6z" fill="url(#cg${n}b)" opacity=".9"/>
           <path d="M15 42h34l-1.2 3H16.2z" fill="#8A5E12"/><path d="M22 30h20" stroke="#FFF4CC" stroke-width="1.4" opacity=".7"/>`;
    return `<svg class="coin" width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
      <defs><radialGradient id="cg${n}" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="${base[0]}"/><stop offset=".6" stop-color="${base[1]}"/><stop offset="1" stop-color="${base[2]}"/></radialGradient></defs>
      <circle cx="32" cy="32" r="30" fill="url(#cg${n})"/>
      <circle cx="32" cy="32" r="28.5" fill="none" stroke="#fff" stroke-opacity=".22" stroke-width="1.5"/>
      <ellipse cx="24" cy="16" rx="13" ry="6" fill="#fff" opacity=".18" transform="rotate(-20 24 16)"/>
      ${glyph}</svg>`;
  }

  // Таймер по цифре в ячейке фиксированной ширины: у шрифта сайта цифры
  // разной ширины, и время прыгало при смене секунд.
  const digits = (str) => [...str].map((c) => (c === ':' ? '<span class="sep">:</span>' : `<span class="dg">${c}</span>`)).join('');
  const REDUCED = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  let cfg = null;
  // Пока конфиг не прочитан, интерфейс работает на значениях по умолчанию:
  // выбор стороны и суммы не должен ждать узел. Контракт всё равно проверит.
  const DEF = { round_secs: 300, fee_bps: 300, min_bet: '1000000', max_bet: '1000000000000' };
  const C = () => cfg || DEF;
  let lastErr = '';
  let asset = 'BTC';
  let side = null;            // true - UP, false - DOWN
  let amount = 0;             // LUNC
  const rounds = {};          // asset -> последние раунды, новые первыми
  let positions = {};         // asset -> [PositionResponse]
  // Ставка подписана, но контракт её ещё не показывает: держим её на экране
  // со статусом "Confirming", чтобы она не пропадала после тоста.
  let pending = [];           // { asset, epoch, up, uluna, at }
  let ahead = 1;              // на какой раунд прогноз: 1 - следующий, 2 - через один
  let bookTab = 'next';       // live | next | after
  let midTab = 'book';        // book | activity | rules
  let botTab = 'open';        // open | history
  let win = 60;               // окно графика, с: 60 - приближено, 300 - весь раунд
  let recent = [];            // последние прогнозы по раундам (Worker /recent)
  const tradeSeen = new Set();
  let trades = [];            // всплывающие на графике: { up, amount, at }
  let book = null;            // { asset, epoch, up: [{addr, amount, house}], down: [...] }
  let busy = false;
  let state = 'loading';      // loading | ok | down

  const now = () => Date.now() / 1000;
  const live = () => window._mkLive || null;
  const esc = (x) => (typeof mktEsc === 'function' ? mktEsc(x) : String(x).replace(/[<>&"]/g, ''));
  const fmtUsd = (p) => (p == null ? '-' : live() ? live().fmtUsd(p) : '$' + p);
  const lunc = (u) => (typeof fmtLunc === 'function' ? fmtLunc(u) : String(Number(u) / 1e6));
  const wallet = () => (typeof mkWallet === 'function' ? mkWallet() : null);
  const toast = (m, k) => (typeof mkToast === 'function' ? mkToast(m, k) : alert(m));
  const A = (id) => ASSETS.find((a) => a.id === id);

  // Тестовый LCD не отдаёт CORS: браузер его не читает. Тогда идём через
  // keeper-Worker (/q - только чтение и только этот контракт). Что сработало
  // первым, то и запоминаем.
  const PROXY = NET.worker + '/q?m=';
  // На тестнете прямой узел без CORS: каждый запрос ждал таймаута 10 с, прежде
  // чем уйти на Worker. Там сразу идём через Worker.
  let viaProxy = PROPHECY_LCD.some((u) => /luncblaze/.test(u));
  async function q(msg) {
    const b64 = btoa(JSON.stringify(msg));
    if (viaProxy) {
      try {
        const r = await fetch(PROXY + encodeURIComponent(b64), { signal: AbortSignal.timeout(10000) });
        const j = await r.json();
        if (r.ok) return j.data;
      } catch (e) { /* ниже - прямой узел */ }
    }
    let last;
    for (const base of PROPHECY_LCD) {
      try {
        const r = await fetch(`${base}/cosmwasm/wasm/v1/contract/${NET.contract}/smart/${encodeURIComponent(b64)}`,
          { signal: AbortSignal.timeout(10000) });
        if (r.ok) return (await r.json()).data;
        last = new Error(`${base} ${r.status}`);
      } catch (e) { last = e; }
    }
    if (!viaProxy) {
      try {
        const r = await fetch(PROXY + encodeURIComponent(b64), { signal: AbortSignal.timeout(10000) });
        const j = await r.json();
        if (r.ok) { viaProxy = true; return j.data; }
        last = new Error(j.error || 'proxy ' + r.status);
      } catch (e) { last = e; }
    }
    console.warn('[rounds] query failed', msg, last);
    throw last || new Error('rounds unavailable');
  }

  const R = () => C().round_secs;
  const epochNow = () => Math.floor(now() / R());
  const hm = (t) => new Date(t * 1000).toTimeString().slice(0, 5);
  const mmss = (s) => { s = Math.max(0, Math.floor(s)); return [Math.floor(s / 60), s % 60].map((x) => String(x).padStart(2, '0')); };
  const liveRound = (a) => (rounds[a] || []).find((r) => r.epoch === epochNow());
  const roundAt = (a, e) => (rounds[a] || []).find((r) => r.epoch === e)
    || { asset: a, epoch: e, up: '0', down: '0', up_count: 0, down_count: 0 };
  const nextRound = (a) => roundAt(a, epochNow() + 1);
  // Контракт принимает два будущих раунда: следующий и через один.
  const betEpoch = () => epochNow() + ahead;
  const betRound = (a) => roundAt(a, betEpoch());
  // Цель показываем только у раунда, который правда разыгрывается (обе
  // стороны не пустые). Тик кипера ставит цену старта и пустому раунду на
  // стыке, и сайт до конца этих 5 минут показывал «Target» раунда, в котором
  // никого нет и который просто вернётся.
  const plays = (r) => !!r && BigInt(r.up || 0) > 0n && BigInt(r.down || 0) > 0n;
  const lockOf = (a) => { const r = liveRound(a); return r && r.lock_price && plays(r) ? Number(r.lock_price) : null; };
  const priceOf = (a) => { const f = live() && live().feeds[a]; return f && f.last != null ? f.last : null; };

  /** Выплата при победе. Пустую сторону за минуту до старта казна закрывает
   *  по своей политике (houseCover); не закроет - раунд вернёт ставки. */
  function estimate(r, up, amtU) {
    const mine = BigInt(up ? r.up : r.down) + amtU;
    // The position may arrive before the pool includes its stake.
    if (mine <= 0n || mine < amtU) return null;
    let other = BigInt(up ? r.down : r.up);
    if (!other) other = houseCover(r.asset, mine, r) || 0n;
    if (!other || !amtU) return null;
    const fee = BigInt(C().fee_bps);
    return amtU + ((other - (other * fee) / 10000n) * amtU) / mine;
  }

  // ── карточка актива (раздел и главная) ───────────────────────────────────
  function cardHtml(a, sel, act) {
    // Свой id градиента у каждой карточки: если ссылаться на градиент из
    // скрытой страницы, Chrome его не рисует.
    const gid = 'rdcf' + (++coinN);
    // С кнопками UP/DOWN карточка - div: кнопка внутри кнопки недопустима.
    const tag = act ? 'div' : 'button';
    const attrs = act ? 'role="button" tabindex="0"' : 'type="button"';
    return `<${tag} ${attrs} class="rdc${act ? ' act' : ''}" data-a="${a.id}" aria-pressed="${!!sel}" style="--ac:${a.color}">
      <span class="rdc-h">${coin(a.id, 34)}<span class="tt"><b>${a.sym} Up or Down</b><small>${a.name}</small></span><em>5 min</em></span>
      <svg class="rdc-sp" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".28"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
        <path class="sa" fill="url(#${gid})"/><path class="sl"/></svg>
      <span class="rdc-f">
        <span><small>Target</small><b class="t">-</b></span>
        <span><small>Current</small><b class="c">-</b></span>
        <span class="r"><small>Time left</small><b class="tl">--:--</b></span>
      </span>
      ${act ? `<span class="rdc-act"><button type="button" class="up" data-s="1">UP <em class="pu">50%</em></button><button type="button" class="dn" data-s="0">DOWN <em class="pd">50%</em></button></span>` : ''}
    </${tag}>`;
  }

  function paintCards(root) {
    root.querySelectorAll('.rdc').forEach((card) => {
      const a = card.dataset.a;
      const lock = lockOf(a), p = priceOf(a);
      const tEl = card.querySelector('.t');
      tEl.rdText = lock ? fmtUsd(lock) : state === 'loading' ? '' : '-';
      tEl.classList.toggle('sk', !lock && state === 'loading');
      const c = card.querySelector('.c');
      c.rdText = p == null ? '' : fmtUsd(p);
      c.classList.toggle('sk', p == null);
      card.querySelector('.rdc-sp').classList.toggle('sk', !(live() && live().feeds[a] && live().feeds[a].pts.length > 1));
      card.classList.toggle('is-up', !!(lock && p && p > lock));
      card.classList.toggle('is-dn', !!(lock && p && p < lock));
      const pu = card.querySelector('.pu');
      if (pu) {
        const r = nextRound(a), u = Number(r.up), d = Number(r.down);
        const pc = u + d ? Math.round((u / (u + d)) * 100) : 50;
        pu.rdText = pc + '%';
        card.querySelector('.pd').rdText = (100 - pc) + '%';
      }
      const [m, s] = mmss((epochNow() + 1) * R() - now());
      const lEl = card.querySelector('.tl');
      if (lEl.dataset.v !== m + s) { lEl.dataset.v = m + s; lEl.innerHTML = digits(`${m}:${s}`); }
      const f = live() && live().feeds[a];
      if (f && f.pts.length > 1) {
        const pts = f.pts.slice(-120);
        let lo = Infinity, hi = -Infinity;
        pts.forEach((q2) => { lo = Math.min(lo, q2[1]); hi = Math.max(hi, q2[1]); });
        const rng = hi - lo || 1;
        const d = pts.map((q2, i) =>
          (i ? 'L' : 'M') + (i / (pts.length - 1) * 100).toFixed(1) + ',' + (27 - ((q2[1] - lo) / rng) * 24).toFixed(1)).join(' ');
        card.querySelector('.rdc-sp .sl').setAttribute('d', d);
        card.querySelector('.rdc-sp .sa').setAttribute('d', d + ' L100,30 L0,30 Z');
      }
    });
  }

  // ── экран раунда ─────────────────────────────────────────────────────────
  function shell() {
    const rules = `<ol class="rd-rules">
      <li><b>Pick a future round.</b> The round on the chart is already running. You can predict the next round or the one after it; predictions close the moment a round starts.</li>
      <li><b>The start price is the target.</b> UP wins if the price five minutes later is higher, DOWN wins if it is lower.</li>
      <li><b>Winners share the losing side.</b> Your stake comes back plus your share of the other side, minus a ${(C().fee_bps / 100).toFixed(0)}% fee taken only from the losing side.</li>
      <li><b>A rival when the house can.</b> If everyone is on one side, a minute before the start the house takes the other side with part of its amount, never less than half. If it can't offer that much, it stays out and the round refunds.</li>
      <li><b>Refunds, never a guess.</b> If the price does not move, a side stays empty or the price is not posted in time, everyone gets their stake back with no game fee. The network still takes about ${TAX}% of the stake on the way out, and both transactions cost gas, so a refunded prediction costs a little.</li>
      <li><b>Where the price comes from.</b> The median of several exchanges, posted on chain at every boundary with each exchange's price, so anyone can check it.</li>
      <li><b>Collect.</b> Winnings wait in the contract until you press Collect. The network tax takes about ${TAX}% of each transfer out of the contract.</li>
    </ol>`;
    return `
      <section class="rd" id="rd" aria-label="Five-minute rounds">
        <div class="rd-home-h"><h3><i></i>5-minute rounds</h3><button type="button" class="rd-toggle" aria-expanded="false">Open rounds</button></div>
        <div class="rd-cards">${ASSETS.map((a) => cardHtml(a, false, true)).join('')}</div>
        <div class="rd-main">
          <div class="rd-box rd-left">
            <header class="rd-head">
              <span class="ic"></span>
              <div><h3></h3><span class="range"></span></div>
              <span class="rd-live"><i></i>Live · closed to new predictions</span>
            </header>
            <div class="rd-call" hidden></div>
            <div class="rd-figs">
              <div><small>Price to beat</small><b class="lock">-</b><span class="sub lsub"></span></div>
              <div><small>Current price</small><b class="cur">-</b><span class="dl"></span></div>
              <div class="rd-clock">
                <span class="u"><b class="mm"></b><small>Min</small></span>
                <span class="colon">:</span>
                <span class="u"><b class="ss"></b><small>Sec</small></span>
              </div>
            </div>
            <div class="rd-plot">
              <div class="rd-chart">
                <svg viewBox="0 0 600 180" preserveAspectRatio="none" aria-hidden="true">
                  <defs><linearGradient id="rdArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".22"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
                  <path class="area" fill="url(#rdArea)"/><line class="tline" x1="0" x2="600"/><path class="line"/></svg>
                <span class="head"></span>
                <div class="rd-trades" aria-live="polite"></div>
                <div class="rd-win" role="group" aria-label="Chart window"><button type="button" data-w="60" aria-pressed="true">1m</button><button type="button" data-w="300" aria-pressed="false">5m</button></div>
                <p class="rd-empty">Loading price…</p>
              </div>
              <div class="rd-yax"><span></span><span></span><span></span><em class="tpill">Target</em></div>
            </div>
            <div class="rd-x"><span></span><span></span><span></span></div>
            <div class="rd-strip" aria-label="Rounds"></div>
          </div>

          <div class="rd-box rd-mid">
            <div class="rd-tabs" role="tablist">
              <button type="button" data-t="book" aria-pressed="true">Round book</button>
              <button type="button" data-t="activity" aria-pressed="false">Activity</button>
              <button type="button" data-t="rules" aria-pressed="false">Rules</button>
            </div>
            <div class="rd-pane" data-p="book">
              <div class="rd-book-tabs" role="tablist"><button type="button" data-b="live"></button><button type="button" data-b="next"></button><button type="button" data-b="after"></button></div>
              <div class="rd-book-g">
                <div class="col up"><div class="ch"><b>UP</b><span class="tot"></span></div><div class="rows"></div></div>
                <div class="col dn"><div class="ch"><b>DOWN</b><span class="tot"></span></div><div class="rows"></div></div>
              </div>
            </div>
            <div class="rd-pane" data-p="activity" hidden><div class="rd-act"></div></div>
            <div class="rd-pane" data-p="rules" hidden>${rules}</div>
          </div>

          <div class="rd-box rd-right">
            <div class="rd-next"><b>Predict</b><span class="nrange"></span></div>
            <div class="rd-when" role="group" aria-label="Round to predict"><button type="button" data-k="1"></button><button type="button" data-k="2"></button></div>
            <div class="rd-open"><span>Open for predictions</span><b class="ncd"></b></div>
            <div class="rd-in" hidden></div>
            <div class="rd-sides">
              <button type="button" class="up" data-s="1"><b>UP</b><span class="p">50%</span></button>
              <button type="button" class="dn" data-s="0"><b>DOWN</b><span class="p">50%</span></button>
            </div>
            <div class="rd-tap"><span>One-tap amount</span><button type="button" class="rd-how">How rounds work</button></div>
            <div class="rd-chips"></div>
            <label class="rd-amt"><span>Or type</span><input type="text" inputmode="numeric" placeholder="0" autocomplete="off"><em>LUNC</em></label>
            <button type="button" class="rd-go" disabled>Pick UP or DOWN</button>
            <div class="rd-pool"></div>
            <p class="rd-house"></p>
            <p class="rd-cost"></p>
          </div>
        </div>

        <div class="rd-box rd-bottom" hidden>
          <div class="rd-bot-h">
            <div class="rd-tabs" role="tablist">
              <button type="button" data-o="open" aria-pressed="true">Positions <em class="n-open"></em></button>
              <button type="button" data-o="history" aria-pressed="false">History <em class="n-hist"></em></button>
            </div>
            <span class="rd-hist-sum"></span>
          </div>
          <div class="rd-hist-t" role="table"></div>
        </div>
      </section>`;
  }

  function mount() {
    if (document.getElementById('rd')) return;
    const anchor = document.getElementById('mkStats');
    if (!anchor) return;
    anchor.insertAdjacentHTML('beforebegin', shell());
    const el = document.getElementById('rd');
    // На списке рынков раунды - полоса карточек. Полный экран (график,
    // стакан, прогноз) раскрывается по клику на карточку или её UP/DOWN.
    el.querySelector('.rd-cards').addEventListener('click', (e) => {
      const b = e.target.closest('.rdc');
      if (!b) return;
      const sideBtn = e.target.closest('.rdc-act button[data-s]');
      select(b.dataset.a);
      if (sideBtn) { side = sideBtn.dataset.s === '1'; setAhead(1); }
      expand(true);
    });
    el.querySelector('.rd-cards').addEventListener('keydown', (e) => {
      const b = e.target.closest('.rdc');
      if (b && e.target === b && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(b.dataset.a); expand(true); }
    });
    el.querySelector('.rd-toggle').addEventListener('click', () => expand(!expanded));
    el.querySelector('.rd-sides').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-s]');
      if (!b) return;
      side = b.dataset.s === '1';
      paintBet();
    });
    el.querySelector('.rd-chips').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-v]');
      if (!b) return;
      amount = Number(b.dataset.v);
      el.querySelector('.rd-amt input').value = amount.toLocaleString('en-US');
      el.querySelectorAll('.rd-chips button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      paintBet();
    });
    el.querySelector('.rd-amt input').addEventListener('input', (e) => {
      // Дробь ("1000.5") раньше склеивалась в 10 005; теперь сумма не принимается.
      const v = typeof parseWholeLunc === 'function' ? parseWholeLunc(e.target.value)
        : Number(String(e.target.value).replace(/[^0-9]/g, ''));
      amount = Number.isNaN(v) ? 0 : v;
      el.querySelectorAll('.rd-chips button').forEach((x) => x.setAttribute('aria-pressed', 'false'));
      paintBet();
    });
    el.querySelector('.rd-go').addEventListener('click', submit);
    el.querySelector('.rd-book-tabs').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-b]');
      if (!b) return;
      bookTab = b.dataset.b;
      book = null; paintBook(); loadBook();
    });
    const tabs = (sel, attr, set) => el.querySelectorAll(sel).forEach((t) => t.addEventListener('click', (e) => {
      const b = e.target.closest(`button[${attr}]`);
      if (b) set(b.getAttribute(attr));
    }));
    tabs('.rd-mid .rd-tabs', 'data-t', (v) => { midTab = v; paintTabs(); if (v === 'activity') paintActivity(); });
    tabs('.rd-bottom .rd-tabs', 'data-o', (v) => { botTab = v; paintTabs(); paintMine(); });
    tabs('.rd-win', 'data-w', (v) => { win = Number(v); paintTabs(); });
    tabs('.rd-when', 'data-k', (v) => setAhead(Number(v)));
    el.querySelector('.rd-strip').addEventListener('click', (e) => {
      const p = e.target.closest('[data-k]');
      if (p) setAhead(Number(p.dataset.k));
    });
    el.addEventListener('click', (e) => {
      if (e.target.closest('.rd-collect')) collect();
      if (e.target.closest('.rd-how')) { midTab = 'rules'; paintTabs(); el.querySelector('.rd-mid').scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }); }
    });
    paintHead();
  }

  let expanded = false;
  function expand(v) {
    expanded = !!v;
    const el = document.getElementById('rd');
    if (!el) return;
    el.classList.toggle('open', expanded);
    const t = el.querySelector('.rd-toggle');
    t.rdText = expanded ? 'Hide' : 'Open rounds';
    t.setAttribute('aria-expanded', String(expanded));
    el.querySelectorAll('.rdc').forEach((x) => x.setAttribute('aria-pressed', String(expanded && x.dataset.a === asset)));
    if (expanded) { paintHead(); paintBet(); paintStrip(); paintMine(); paintBook(); loadBook(); }
  }

  function setAhead(k) {
    ahead = k === 2 ? 2 : 1;
    bookTab = ahead === 2 ? 'after' : 'next';
    book = null;
    paintBet(); paintStrip(); paintMine(); paintBook(); loadBook();
  }

  function paintTabs() {
    const el = document.getElementById('rd');
    if (!el) return;
    const press = (sel, attr, val) => el.querySelectorAll(sel).forEach((b) => b.setAttribute('aria-pressed', String(b.getAttribute(attr) === String(val))));
    press('.rd-mid .rd-tabs button', 'data-t', midTab);
    press('.rd-bottom .rd-tabs button', 'data-o', botTab);
    press('.rd-win button', 'data-w', win);
    el.querySelectorAll('.rd-mid .rd-pane').forEach((p) => { p.hidden = p.dataset.p !== midTab; });
  }

  function select(a) {
    asset = a;
    document.querySelectorAll('#rd .rdc').forEach((x) => x.setAttribute('aria-pressed', String(expanded && x.dataset.a === a)));
    const el = document.getElementById('rd');
    if (el) el.querySelector('.rd-strip').innerHTML = '';
    if (el) el.querySelectorAll('.rd-book-g .rows, .rd-act, .rd-trades').forEach((n) => { n.__rdh = undefined; });
    paintHead(); paintBet(); paintStrip();
    book = null; paintBook(); loadBook();
  }

  function paintHead() {
    const el = document.getElementById('rd');
    if (!el) return;
    const a = A(asset);
    el.querySelector('.rd-head .ic').innerHTML = coin(a.id, 44);
    el.querySelector('.rd-head h3').rdText = `${a.name} Up or Down · 5 min`;
    const e0 = epochNow();
    el.querySelector('.range').rdText = `${hm(e0 * R())} - ${hm((e0 + 1) * R())}`;
  }

  /** Largest lone amount (LUNC) the house can still answer on this round,
   *  rounded down to a tidy figure; null when unknown or the house is out. */
  function houseChip(r) {
    if (!houseFresh() || !HOUSE.assets || housePhase(r) !== 'before') return null;
    const h = HOUSE.assets[asset];
    if (!h || !h.on || !h.max_lone) return null;
    let lone = Number(h.max_lone) / 1e6;
    if (side !== null) {
      const mineNow = Number(side ? r.up : r.down) / 1e6, otherNow = Number(side ? r.down : r.up);
      if (otherNow > 0) return null;          // a rival is already there
      lone -= mineNow;
    }
    const step = lone < 10000 ? 500 : lone < 100000 ? 1000 : 5000;
    const v = Math.floor(lone / step) * step;
    return v >= Number(C().min_bet) / 1e6 ? v : null;
  }

  function paintChips() {
    const host = document.querySelector('#rd .rd-chips');
    if (!host) return;
    const min = Number(C().min_bet) / 1e6, max = Number(C().max_bet) / 1e6;
    // Пресеты как у рынков, одинаковые на тестнете и mainnet.
    let base = [10000, 50000, 200000, 500000];
    const r = betRound(asset);
    // Первая кнопка - самая крупная одинокая сторона, которой казна ещё
    // ответит (max_lone из /house), за вычетом того, что на этой стороне уже
    // стоит. Иначе при пилотных лимитах любая кнопка вела к возврату.
    const hc = houseChip(r);
    if (hc && hc < base[0]) base = [hc, ...base.slice(0, 3)];
    host.rdHtml = base.filter((v) => v >= min && v <= max).map((v) => {
      const amtU = BigInt(v) * 1000000n;
      const est = side === null ? null : estimate(r, side, amtU);
      const tip = v === hc ? ' title="The largest amount the house can match right now"' : '';
      // the house's share of this side, when it would be the rival
      let pct = '';
      if (est && side !== null && !Number(side ? r.down : r.up)) {
        const mineU = BigInt(side ? r.up : r.down) + amtU, cov = houseCover(r.asset, mineU, r);
        if (cov) pct = ` · ${Math.floor(Number((cov * 1000n) / mineU)) / 10}%`;
      }
      return `<button type="button" data-v="${v}" aria-pressed="${amount === v}"${tip}>
        <b>${v >= 1000 ? (v / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 }) + 'K' : v}</b><small>${est ? 'Net ' + lunc(afterTax(est)) + pct : 'LUNC'}</small></button>`;
    }).join('');
  }

  function paintBet() {
    const el = document.getElementById('rd');
    if (!el) return;
    const r = betRound(asset);
    const u = Number(r.up), d = Number(r.down);
    el.querySelectorAll('.rd-when button').forEach((b) => {
      const k = Number(b.dataset.k), e2 = epochNow() + k;
      b.rdText = `${k === 1 ? 'Next' : 'After'} · ${hm(e2 * R())}`;
      b.setAttribute('aria-pressed', String(k === ahead));
    });
    const p = u + d ? Math.round((u / (u + d)) * 100) : 50;
    const [up, dn] = el.querySelectorAll('.rd-sides button');
    up.setAttribute('aria-pressed', String(side === true));
    dn.setAttribute('aria-pressed', String(side === false));
    up.querySelector('.p').rdText = p + '%';
    dn.querySelector('.p').rdText = (100 - p) + '%';
    el.querySelector('.nrange').rdText = `${hm(r.epoch * R())} - ${hm((r.epoch + 1) * R())}`;
    const [cm, cs] = mmss(r.epoch * R() - now());
    el.querySelector('.ncd').rdText = `closes in ${cm}:${cs}`;
    el.querySelector('.rd-pool').rdHtml = `<span>UP pool <b>${lunc(r.up)}</b></span><span>DOWN pool <b>${lunc(r.down)}</b></span>`;
    // Своя только что отправленная ставка в пуле появляется с задержкой: для
    // подсказки считаем её уже стоящей, иначе "вторая сторона пуста" врёт.
    const own = wallet() ? myRounds().find((p2) => p2.asset === asset && p2.epoch === r.epoch) : null;
    const u2 = Math.max(u, own ? Number(own.up) : 0), d2 = Math.max(d, own ? Number(own.down) : 0);
    // Одна сторона пустая - казна закроет её за минуту до старта.
    const empty = u2 && !d2 ? 'DOWN' : d2 && !u2 ? 'UP' : !u2 && !d2 ? 'the other side' : '';
    const fills = (empty === 'DOWN' && side === false) || (empty === 'UP' && side === true);
    const houseAt = hm(r.epoch * R() - 60);  // за минуту до старта этого раунда
    // Что ответит казна на эту сторону с этой суммой: её ставка, или отказ,
    // и тогда раунд без соперника вернёт ставки. Говорим это до ставки.
    const mineU = side === null ? 0n : BigInt(Math.round((side ? u2 : d2) + (amount || 0) * 1e6));
    const otherEmpty = side !== null && (side ? !d2 : !u2);
    const cover = otherEmpty && mineU > 0n ? houseCover(r.asset, mineU, r) : null;
    const phase = housePhase(r);
    const noHouse = otherEmpty && mineU > 0n && cover === 0n;
    const share = cover ? Math.floor(Number((cover * 1000n) / mineU)) / 10 : 0;
    const when = `If the book stays like this, at about ${houseAt}`;
    el.querySelector('.rd-house').rdText = !empty ? ''
      : fills
      ? `Nobody on ${empty} yet. Your prediction would take that side, so the round would have both sides and play out.`
      : phase === 'past'
      ? `No house stake in the pool. Unless someone predicts ${empty} before the start, this round will refund when it settles.`
      : phase === 'deciding'
      ? `Nobody on ${empty} yet. The house decides between 75 and 25 seconds before the start; not confirmed yet. Its stake shows in the pool if it takes the side.`
      : noHouse
      ? `Nobody on ${empty} yet. The house takes at least half of a side or stays out, and right now it can't cover ${lunc(mineU)} LUNC. Unless someone predicts ${empty}, this round refunds.`
      : cover
      ? `Nobody on ${empty} yet. ${when} the house takes it with about ${lunc(cover)} LUNC against ${lunc(mineU)} on ${side ? 'UP' : 'DOWN'} (${share}% of your side).`
      : `Nobody on ${empty} yet. A minute before the start the house may take it; if it doesn't, the round refunds.`;
    el.querySelector('.rd-house').classList.toggle('warn', !fills && (noHouse || (phase === 'past' && !!empty)));
    // What the player pays and gets back, before signing: gross and net of the
    // network tax, the refund case, and gas apart (Nans review, 22 Dec).
    const costEl = el.querySelector('.rd-cost');
    if (side === null || !amount) costEl.rdText = '';
    else {
      const stakeU = BigInt(Math.round(amount)) * 1000000n;
      const winU = estimate(r, side, stakeU);
      const parts = [];
      if (winU) {
        const profit = afterTax(winU) - stakeU - GAS_PREDICT_U - GAS_COLLECT_U;
        parts.push(`If you win: about ${lunc(winU)} LUNC back before tax, ${lunc(afterTax(winU))} after the ${TAX}% network tax, ${profit < 0n ? `a net loss of about ${lunc(-profit)}` : `a profit of about ${lunc(profit)}`} after your stake and gas. Later predictions can change this.`);
      }
      const lost = stakeU - afterTax(stakeU) + GAS_PREDICT_U + GAS_COLLECT_U;
      parts.push(`If the round refunds: ${lunc(afterTax(stakeU))} LUNC back (your stake less ${TAX}% tax), so a refund costs you about ${lunc(lost)} LUNC in all, gas included.`);
      parts.push(`Gas: about ${lunc(GAS_PREDICT_U)} LUNC to predict and ${lunc(GAS_COLLECT_U)} to collect, paid by your wallet.`);
      costEl.rdText = parts.join(' ');
    }
    paintChips();

    const go = el.querySelector('.rd-go');
    const min = Number(C().min_bet) / 1e6, max = Number(C().max_bet) / 1e6;
    const closing = r.epoch * R() - now() < 10;
    go.className = 'rd-go' + (side === true ? ' up' : side === false ? ' dn' : '');
    if (side === null) { go.disabled = true; go.rdText = 'Pick UP or DOWN'; return; }
    if (!amount) { go.disabled = true; go.rdText = 'Choose an amount'; return; }
    if (amount < min || amount > max) {
      go.disabled = true; go.rdText = `${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')} LUNC per side`; return;
    }
    const est = estimate(r, side, BigInt(Math.round(amount)) * 1000000n);
    go.disabled = busy || closing;
    go.rdText = busy ? 'Waiting for the block…' : closing ? 'Next round opens in a moment'
      : `Predict ${side ? 'UP' : 'DOWN'} · ${amount.toLocaleString('en-US')} LUNC${est ? ` · net ≈ ${lunc(afterTax(est))}` : ''}`;
  }

  function paintStrip() {
    const host = document.querySelector('#rd .rd-strip');
    if (!host) return;
    const e0 = epochNow();
    // только раунды за последний час: старые пустые раунды дня назад не к месту рядом с Live
    const list = (rounds[asset] || []).filter((r) => r.epoch < e0 && r.epoch >= e0 - 12).slice(0, 4).reverse();
    const pill = (r) => {
      const o = r.outcome;
      const cls = o === 'up' ? 'up' : o === 'down' ? 'dn' : o === 'void' ? 'void' : 'wait';
      const mark = o === 'up' ? '\u25b2' : o === 'down' ? '\u25bc' : o === 'void' ? '\u21ba' : '\u2026';
      const tip = r.lock_price && r.close_price ? `${fmtUsd(Number(r.lock_price))} to ${fmtUsd(Number(r.close_price))}` : o === 'void' ? 'refunded' : 'settling';
      const me = wallet() && (positions[asset] || []).some((p) => p.epoch === r.epoch) ? ' me' : '';
      return `<span class="p ${cls}${me}" title="${tip}${me ? ' - you were in' : ''}"><i>${mark}</i>${hm(r.epoch * R())}</span>`;
    };
    const fut = (k) => {
      const e2 = e0 + k;
      const me = wallet() && (positions[asset] || []).some((p) => p.epoch === e2) ? ' me' : '';
      return `<button type="button" class="p next${k === ahead ? ' sel' : ''}${me}" data-k="${k}" aria-pressed="${k === ahead}">${hm(e2 * R())}</button>`;
    };
    const html = list.map(pill).join('')
      + `<span class="p now"><i></i>Live ${hm(e0 * R())}</span>` + fut(1) + fut(2);
    if (host.innerHTML === html) return;
    host.innerHTML = html;
    // На телефоне полоса листается вбок: держим Live в поле зрения, двигая
    // только саму полосу. scrollIntoView тут нельзя - он двигает и страницу.
    if (host.scrollWidth > host.clientWidth) {
      const now = host.querySelector('.p.now');
      if (now) host.scrollLeft = Math.max(0, now.offsetLeft - host.offsetLeft - 8);
    }
  }

  /** Позиции кошелька плюс неподтверждённые, по раундам, новые первыми. */
  function myRounds() {
    const map = new Map();
    Object.entries(positions).forEach(([a, list]) => (list || []).forEach((p) => {
      map.set(a + ':' + p.epoch, { ...p, asset: a, up: BigInt(p.up), down: BigInt(p.down) });
    }));
    pending = pending.filter((x) => now() - x.at < 120);
    pending.forEach((x) => {
      const k = x.asset + ':' + x.epoch;
      const cur = map.get(k);
      const have = cur ? (x.up ? cur.up : cur.down) : 0n;
      if (have >= x.uluna) return;            // контракт уже показывает
      const row = cur || { asset: x.asset, epoch: x.epoch, up: 0n, down: 0n, claimed: false, outcome: 'accepting', payout: '0' };
      row.pending = true;
      if (x.up) row.up += x.uluna; else row.down += x.uluna;
      map.set(k, row);
    });
    return [...map.values()].sort((a, b) => b.epoch - a.epoch || a.asset.localeCompare(b.asset));
  }

  const callText = (p) => [p.up ? `UP ${lunc(p.up)}` : '', p.down ? `DOWN ${lunc(p.down)}` : ''].filter(Boolean).join(' + ');
  const callCls = (p) => (p.up && p.down ? 'both' : p.up ? 'up' : 'dn');

  /** Статус позиции словами. Для идущего раунда - по живой цене. */
  function status(p) {
    if (p.pending) return { t: 'Confirming…', c: 'wait' };
    const o = p.outcome;
    if (o === 'accepting') {
      const [m, s2] = mmss(p.epoch * R() - now());
      return { t: `Starts in ${m}:${s2}`, c: 'next' };
    }
    if (o === 'live' || o === 'closing') {
      // Раунд без соперника не разыгрывается: ставка вернётся.
      const rr = roundAt(p.asset, p.epoch);
      if (rr && (!BigInt(rr.up) || !BigInt(rr.down))) return { t: 'No rival · refund', c: 'void' };
      const lock = lockOf(p.asset), price = priceOf(p.asset);
      if (!lock || !price || (p.up && p.down)) return { t: o === 'live' ? 'Live' : 'Settling', c: 'live' };
      const win = p.up ? price > lock : price < lock;
      return { t: win ? 'Winning now' : 'Losing now', c: win ? 'win' : 'lose' };
    }
    if (o === 'void') return { t: p.claimed ? 'Refunded' : 'Refund', c: 'void' };
    const won = (o === 'up' && p.up > 0n) || (o === 'down' && p.down > 0n);
    if (!won) return { t: 'Lost', c: 'lost' };
    return p.claimed ? { t: 'Collected', c: 'done' } : { t: `Won ${lunc(p.payout)}, net ${lunc(afterTax(BigInt(p.payout)))}`, c: 'won' };
  }

  function paintMine() {
    const el = document.getElementById('rd');
    if (!el) return;
    const mine = wallet() ? myRounds() : [];
    const hist = el.querySelector('.rd-bottom');
    hist.hidden = !mine.length;
    const isOpen = (p) => p.pending || ['accepting', 'live', 'closing'].includes(p.outcome);
    const openL = mine.filter(isOpen), histL = mine.filter((p) => !isOpen(p));
    el.querySelector('.n-open').rdText = openL.length || '';
    el.querySelector('.n-hist').rdText = histL.length || '';
    const shown = (botTab === 'open' ? openL : histL).slice(0, 10);

    // Таблица по всем активам.
    const total = mine.filter((p) => !p.claimed && Number(p.payout) > 0).reduce((s2, p) => s2 + Number(p.payout), 0);
    el.querySelector('.rd-hist-sum').rdHtml = total
      ? `<button type="button" class="rd-collect" title="${lunc(total)} LUNC before the ${TAX}% network tax">Collect ≈ ${lunc(afterTax(BigInt(total)))} LUNC net</button>` : '';
    el.querySelector('.rd-hist-t').rdHtml = shown.length ? `<div class="tr th" role="row"><span>Round</span><span>Your call</span><span>Result</span></div>`
      + shown.map((p) => {
        const st = status(p);
        return `<div class="tr" role="row">
          <span class="a">${coin(p.asset, 22)}<b>${A(p.asset).sym}</b><em>${hm(p.epoch * R())} - ${hm((p.epoch + 1) * R())}</em></span>
          <span class="k ${callCls(p)}">${callText(p)} <small>LUNC</small></span>
          <span class="s ${st.c}">${st.t}</span></div>`;
      }).join('')
      : `<p class="none">${botTab === 'open' ? 'No open positions. Pick UP or DOWN on a future round.' : 'No finished rounds yet.'}</p>`;

    // Плашка над графиком: твоя ставка в идущем раунде выбранного актива.
    const call = el.querySelector('.rd-call');
    const liveMine = mine.find((p) => p.asset === asset && p.epoch === epochNow());
    call.hidden = !liveMine;
    if (liveMine) {
      const st = status(liveMine);
      call.className = 'rd-call ' + st.c;
      call.rdHtml = `<span>Your call</span><b class="${callCls(liveMine)}">${callText(liveMine)}</b><em>${st.t}</em>`;
    }

    // Карточка в панели прогноза: ты уже в следующем раунде.
    const inEl = el.querySelector('.rd-in');
    const nextMine = mine.find((p) => p.asset === asset && p.epoch === betEpoch());
    inEl.hidden = !nextMine;
    if (nextMine) {
      const r = betRound(asset);
      const st = status(nextMine);
      const est = nextMine.pending ? null
        : nextMine.up && !nextMine.down ? estimate({ ...r, up: String(BigInt(r.up) - nextMine.up) }, true, nextMine.up)
        : nextMine.down && !nextMine.up ? estimate({ ...r, down: String(BigInt(r.down) - nextMine.down) }, false, nextMine.down) : null;
      inEl.rdHtml = `<div class="l1"><i></i>You're in<em>${st.t}</em></div>
        <div class="l2"><b class="${callCls(nextMine)}">${callText(nextMine)}</b>${est ? `<span>net ≈ ${lunc(afterTax(est))}</span>` : ''}</div>`;
    }
    paintStrip();
  }

  // ── стакан раунда ─────────────────────────────────────────────────────────
  const bookEpoch = () => epochNow() + ({ live: 0, next: 1, after: 2 }[bookTab] || 0);

  async function loadBook() {
    const a = asset, e = bookEpoch();
    try {
      const r = await fetch(`${NET.worker}/book?asset=${a}&epoch=${e}`, { signal: AbortSignal.timeout(8000) });
      const j = await r.json();
      if (!r.ok || j.error) return;
      if (a === asset && e === bookEpoch()) { book = j; paintBook(); }
    } catch (err) { /* следующий опрос */ }
  }

  function paintBook() {
    const el = document.getElementById('rd');
    if (!el) return;
    const e = bookEpoch();
    el.querySelectorAll('.rd-book-tabs button').forEach((b) => {
      const k = { live: 0, next: 1, after: 2 }[b.dataset.b];
      b.rdText = `${k === 0 ? 'Live' : k === 1 ? 'Next' : 'After'} ${hm((epochNow() + k) * R())}`;
      b.setAttribute('aria-pressed', String(b.dataset.b === bookTab));
    });
    const b = book && book.asset === asset && book.epoch === e ? book : { up: [], down: [] };
    // Неподтверждённая своя ставка - сразу в стакан.
    const w = wallet();
    const rows = { up: b.up.map((x) => ({ ...x })), down: b.down.map((x) => ({ ...x })) };
    // Своя ставка: из позиций контракта (подтверждена) или из только что
    // подписанной (confirming). Поиск по транзакциям может отставать от блока.
    if (w) {
      const pos = (positions[asset] || []).find((p) => p.epoch === e);
      [['up', true], ['down', false]].forEach(([k, up]) => {
        const list = rows[k];
        if (list.some((r) => r.addr === w)) return;
        const conf = pos ? BigInt(up ? pos.up : pos.down) : 0n;
        const pend = pending.filter((x) => x.asset === asset && x.epoch === e && x.up === up).reduce((t, x) => t + x.uluna, 0n);
        if (conf > 0n) list.unshift({ addr: w, amount: conf.toString() });
        else if (pend > 0n) list.unshift({ addr: w, amount: pend.toString(), pending: true });
      });
    }
    const sum = (l) => l.reduce((t, r) => t + BigInt(r.amount), 0n);
    const tot = { up: sum(rows.up), down: sum(rows.down) };
    const fee = BigInt(C().fee_bps);
    const pays = (mine, other) => (mine && other ? 1 + Number(other - (other * fee) / 10000n) / Number(mine) : null);
    const max = [...rows.up, ...rows.down].reduce((m, r) => (BigInt(r.amount) > m ? BigInt(r.amount) : m), 1n);
    ['up', 'down'].forEach((k) => {
      const col = el.querySelector(`.rd-book-g .col.${k === 'up' ? 'up' : 'dn'}`);
      const other = k === 'up' ? tot.down : tot.up;
      const x = pays(tot[k], other);
      col.querySelector('.tot').rdText = tot[k]
        ? `${lunc(tot[k])} LUNC${x ? ` · pays x${x.toFixed(2)}` : ' · no rival yet'}`
        : 'empty';
      col.querySelector('.rows').rdHtml = rows[k].length ? rows[k].map((r) => {
        const amt = BigInt(r.amount);
        const me = w && r.addr === w;
        const who = me ? 'You' : r.house ? 'House' : (typeof shortAddr === 'function' ? shortAddr(r.addr) : r.addr.slice(0, 10) + '…');
        const win = me && other ? amt + ((other - (other * fee) / 10000n) * amt) / tot[k] : null;
        const pct = Math.max(4, Number((amt * 100n) / max));
        return `<div class="row${me ? ' me' : ''}${r.house ? ' house' : ''}">
          <i style="width:${pct}%"></i>
          <span class="w">${esc(who)}${r.pending ? ' <small>confirming</small>' : ''}</span>
          <b>${lunc(amt)}</b>
          ${me ? `<em>${win ? 'net ≈ ' + lunc(afterTax(win)) : 'waiting for a rival'}</em>` : ''}</div>`;
      }).join('') : `<p class="none">Nobody on ${k === 'up' ? 'UP' : 'DOWN'} yet</p>`;
    });
  }

  // ── активность раунда и сделки на графике ────────────────────────────────
  async function loadRecent() {
    try {
      const r = await fetch(NET.worker + '/recent', { signal: AbortSignal.timeout(6000) });
      const j = await r.json();
      if (!r.ok || !j.items) return;
      const first = !recent.length && !tradeSeen.size;
      recent = j.items;
      recent.forEach((x) => {
        if (tradeSeen.has(x.key)) return;
        tradeSeen.add(x.key);
        // На график - только свежие и только по выбранному активу.
        if (!first && x.asset === asset && now() - x.t < 120) trades.unshift({ up: x.up, amount: x.amount, at: now() });
      });
      trades = trades.slice(0, 6);
      if (midTab === 'activity') paintActivity();
    } catch (e) { /* следующий опрос */ }
  }

  function ago(t) {
    const d = Math.max(0, Math.floor(now() - t));
    return d < 60 ? d + 's ago' : d < 3600 ? Math.floor(d / 60) + 'm ago' : Math.floor(d / 3600) + 'h ago';
  }

  function paintActivity() {
    const host = document.querySelector('#rd .rd-act');
    if (!host) return;
    const w = wallet();
    const list = recent.filter((x) => x.asset === asset).slice(0, 12);
    host.rdHtml = list.length ? list.map((x) => {
      const who = w && x.who === w ? 'You' : x.house ? 'House' : (typeof shortAddr === 'function' ? shortAddr(x.who) : x.who.slice(0, 10) + '…');
      return `<div class="r"><span class="w${x.house ? ' house' : ''}${w && x.who === w ? ' me' : ''}">${esc(who)}</span>
        <b class="${x.up ? 'up' : 'dn'}">${x.up ? 'UP' : 'DOWN'} ${lunc(x.amount)}</b>
        <span class="e">${hm(x.epoch * R())}</span><em>${ago(x.t)}</em></div>`;
    }).join('') : `<p class="none">No predictions on ${A(asset).sym} rounds yet.</p>`;
  }

  function paintTrades() {
    const host = document.querySelector('#rd .rd-trades');
    if (!host) return;
    trades = trades.filter((t) => now() - t.at < 60);
    const key = trades.map((t) => t.at).join(',');
    if (host.dataset.k === key) return;
    host.dataset.k = key;
    host.rdHtml = trades.map((t) => `<span class="${t.up ? 'up' : 'dn'}">+${lunc(t.amount)} ${t.up ? '\u25b2' : '\u25bc'}</span>`).join('');
  }

  // ── график ───────────────────────────────────────────────────────────────
  function frame() {
    const el = document.getElementById('rd');
    if (!el) return;
    paintCards(el);
    const e0 = epochNow(), t0 = e0 * R(), t1 = t0 + R();
    const [m, s] = mmss(t1 - now());
    const clk = el.querySelector('.rd-clock');
    if (clk.dataset.v !== m + s) {
      clk.dataset.v = m + s;
      clk.querySelector('.mm').rdHtml = digits(m);
      clk.querySelector('.ss').rdHtml = digits(s);
    }
    clk.classList.toggle('hot', t1 - now() < 30);
    const lock = lockOf(asset);
    const lr = liveRound(asset);
    const lockEl = el.querySelector('.lock');
    lockEl.rdText = lock ? fmtUsd(lock) : state === 'loading' ? '' : '-';
    lockEl.classList.toggle('sk', !lock && state === 'loading');
    el.querySelector('.lsub').rdText = lock ? ''
      : state === 'down' ? `Contract not reachable (${lastErr}), retrying` : lr && lr.outcome === 'void' ? 'No start price - this round refunds'
        : state === 'loading' ? 'Loading'
        : lr && (BigInt(lr.up || 0) > 0n || BigInt(lr.down || 0) > 0n) ? 'One side only - this round refunds'
        : 'Nobody in this round';
    const p = priceOf(asset);
    const curEl = el.querySelector('.cur');
    curEl.rdText = p == null ? '' : fmtUsd(p);
    curEl.classList.toggle('sk', p == null);
    const dl = el.querySelector('.dl');
    const upNow = lock && p ? p > lock : null;
    el.classList.toggle('is-up', upNow === true);
    el.classList.toggle('is-dn', upNow === false);
    dl.rdText = lock && p ? `${p >= lock ? '\u25b2' : '\u25bc'} ${Math.abs(((p - lock) / lock) * 100).toFixed(3)}%` : '';

    // 1m: последние 60 с и запас справа, как у predict.fun - видно каждое
    // движение. 5m: весь раунд. Объявлено до фильтра точек: раньше стояло
    // ниже, и отрисовка падала на обращении к ещё не объявленной переменной.
    const zoom = win < R();
    const v0 = zoom ? now() - win : t0;
    const v1 = zoom ? now() + win * 0.08 : t1;
    const f = live() && live().feeds[asset];
    const pts = f ? f.pts.filter((q2) => q2[0] >= (zoom ? v0 - 2 : t0 - 2)) : [];
    const empty = el.querySelector('.rd-empty');
    const show = pts.length > 0;
    empty.hidden = show;
    el.querySelector('.rd-chart svg').style.visibility = show ? '' : 'hidden';
    el.querySelector('.head').style.display = show ? '' : 'none';
    el.querySelector('.tpill').style.display = show && lock ? '' : 'none';
    const hms = (t) => new Date(t * 1000).toTimeString().slice(0, zoom ? 8 : 5);
    const xs = el.querySelectorAll('.rd-x span');
    xs[0].rdText = hms(v0); xs[1].rdText = hms((v0 + v1) / 2); xs[2].rdText = hms(Math.min(v1, t1));
    paintTrades();
    if (!show) { empty.rdText = 'Waiting for the first price…'; return; }

    let lo = Infinity, hi = -Infinity;
    pts.forEach((q2) => { lo = Math.min(lo, q2[1]); hi = Math.max(hi, q2[1]); });
    if (lock) { lo = Math.min(lo, lock); hi = Math.max(hi, lock); }
    // Узкая шкала: минимальный размах 0.02% цены, иначе мелкие движения
    // не видны и линия кажется прямой.
    const span = Math.max(hi - lo, p * 0.0002);
    const mid = (hi + lo) / 2;
    lo = mid - span * 0.62; hi = mid + span * 0.62;
    const X = (t) => ((Math.min(Math.max(t, v0), v1) - v0) / (v1 - v0)) * 600;
    const Y = (v) => 180 - ((v - lo) / (hi - lo)) * 180;
    const d = pts.map((q2, i) => (i ? 'L' : 'M') + X(q2[0]).toFixed(1) + ',' + Y(q2[1]).toFixed(1)).join(' ')
      + ' L' + X(now()).toFixed(1) + ',' + Y(p).toFixed(1);
    el.querySelector('.line').setAttribute('d', d);
    el.querySelector('.area').setAttribute('d', d + ` L${X(now()).toFixed(1)},180 L${X(Math.max(pts[0][0], v0)).toFixed(1)},180 Z`);
    const head = el.querySelector('.head');
    head.style.left = (X(now()) / 6) + '%';
    head.style.top = (Y(p) / 1.8) + '%';
    const tl = el.querySelector('.tline');
    if (lock) {
      tl.setAttribute('y1', Y(lock)); tl.setAttribute('y2', Y(lock)); tl.style.display = '';
      el.querySelector('.tpill').style.top = (Y(lock) / 1.8) + '%';
    } else tl.style.display = 'none';
    const ys = el.querySelectorAll('.rd-yax span');
    ys[0].rdText = fmtUsd(hi); ys[1].rdText = fmtUsd((hi + lo) / 2); ys[2].rdText = fmtUsd(lo);

    if (t1 - now() < 0.6 && !el.dataset.flip) {
      el.dataset.flip = '1';
      setTimeout(() => { delete el.dataset.flip; paintHead(); refresh(); }, 12000);
    }
  }

  // ── данные ───────────────────────────────────────────────────────────────
  // Последнее состояние - в браузере: при открытии страницы карточки сразу
  // показывают его, пока идёт свежий запрос. Раунды на 5 минут, поэтому
  // старше 10 минут не берём.
  const CACHE_KEY = 'rdState:' + NET.contract;
  function loadCached() {
    try {
      const j = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (!j || now() - j.time > 600) return;
      cfg = j.config;
      ASSETS.forEach((a) => { if (j.rounds[a.id]) rounds[a.id] = j.rounds[a.id]; });
      state = 'cached';
    } catch (e) { /* нет кэша */ }
  }

  async function fetchState() {
    // Один запрос к Worker вместо пяти к узлу. Не вышло - старым путём.
    try {
      const r = await fetch(NET.worker + '/state', { signal: AbortSignal.timeout(8000) });
      const j = await r.json();
      if (r.ok && j.config && j.rounds) return j;
      throw new Error(j.error || 'state ' + r.status);
    } catch (e) {
      const config = await q({ config: {} });
      const lists = await Promise.all(ASSETS.map((a) => q({ rounds: { asset: a.id, limit: 8 } })));
      const out = { time: Math.floor(now()), config, rounds: {} };
      ASSETS.forEach((a, i) => { out.rounds[a.id] = lists[i]; });
      return out;
    }
  }

  async function refresh() {
    try {
      const j = await fetchState();
      cfg = j.config;
      const prev = nextRound(asset);
      ASSETS.forEach((a) => { rounds[a.id] = j.rounds[a.id] || []; });
      try { localStorage.setItem(CACHE_KEY, JSON.stringify({ time: Math.floor(now()), config: j.config, rounds: j.rounds })); } catch (e) { /* приватный режим */ }
      state = 'ok';
      const nr = nextRound(asset);
      if (prev.epoch === nr.epoch && !REDUCED) {
        const du = Number(nr.up) - Number(prev.up), dd = Number(nr.down) - Number(prev.down);
        if (du > 0) pop(true, du);
        if (dd > 0) pop(false, dd);
      }
      paintBet(); paintStrip();
    } catch (e) {
      state = 'down';
      lastErr = String((e && e.message) || e).slice(0, 80);
    }
  }

  // Результат своего раунда - тостом, звуком и в колокольчик (OracleNotify).
  // Уже закрытые на момент открытия страницы раунды не объявляем: только те,
  // что закрылись, пока страница открыта.
  let seenFinal = null;
  function announce() {
    const w = wallet();
    if (!w || !window.OracleNotify) return;
    const fin = myRounds().filter((p) => !p.pending && ['up', 'down', 'void'].includes(p.outcome));
    if (!seenFinal) { seenFinal = new Set(fin.map((p) => p.asset + ':' + p.epoch)); return; }
    fin.forEach((p) => {
      const k = p.asset + ':' + p.epoch;
      if (seenFinal.has(k)) return;
      seenFinal.add(k);
      const won = (p.outcome === 'up' && p.up > 0n) || (p.outcome === 'down' && p.down > 0n);
      const what = `${A(p.asset).sym} ${hm(p.epoch * R())} - ${hm((p.epoch + 1) * R())}`;
      const item = p.outcome === 'void'
        ? { kind: 'claim', title: 'Round refunded', body: `${what}: your ${lunc(p.up + p.down)} LUNC is ready to collect, about ${TAX}% less after the network tax.` }
        : won
          ? { kind: 'win', title: `You won ${lunc(p.payout)} LUNC`, body: `${what} closed ${p.outcome.toUpperCase()}. About ${lunc(afterTax(BigInt(p.payout)))} after the ${TAX}% network tax; collect it on the Markets page.` }
          : { kind: 'circ', title: 'Round lost', body: `${what} closed ${p.outcome.toUpperCase()}. Your call: ${callText(p)}.` };
      window.OracleNotify.push({ id: `round:${NET.contract.slice(-6)}:${k}`, link: '/markets', ...item });
    });
  }

  async function refreshMine() {
    const w = wallet();
    if (!w || !document.getElementById('rd')) { positions = {}; paintMine(); return; }
    try {
      const res = await Promise.all(ASSETS.map((a) => q({ positions: { address: w, asset: a.id, limit: 20 } })));
      ASSETS.forEach((a, i) => { positions[a.id] = res[i]; });
      paintMine();
      announce();
    } catch (e) { /* позже */ }
  }

  function pop(up, uluna) {
    const b = document.querySelector(`#rd .rd-sides .${up ? 'up' : 'dn'}`);
    if (!b) return;
    const s = document.createElement('span');
    s.className = 'mkl-bubble ' + (up ? 'y' : 'n');
    s.rdText = `+${lunc(uluna)} LUNC`;
    s.style.left = '50%';
    b.appendChild(s);
    s.addEventListener('animationend', () => s.remove());
  }

  // ── транзакции ───────────────────────────────────────────────────────────
  async function submit() {
    const w = wallet();
    if (!w) { toast('Connect a wallet first.', 'info'); return; }
    if (side === null || !amount || busy) return;
    const epoch = betEpoch();
    const mark = { asset, epoch, up: side, uluna: BigInt(Math.round(amount)) * 1000000n };
    busy = true; paintBet();
    let hash;
    try {
      hash = await window.sendExecuteContract(
        w, NET.contract, { predict: { asset, epoch, up: side } },
        [{ denom: 'uluna', amount: String(BigInt(Math.round(amount)) * 1000000n) }],
        `oracle-rounds: ${asset} ${side ? 'up' : 'down'} ${epoch}`, PROPHECY_CHAIN, 400000);
      mark.at = now();
      pending.push(mark);
      const done = (r) => {
        busy = false;
        if (r && r.status === 'failed') { pending = pending.filter((x) => x !== mark); paintBet(); }
        refresh(); refreshMine(); loadBook();
      };
      // Start tracking before rendering. Rendering errors cannot undo a broadcast.
      const hasTrack = typeof mkTrack === 'function';
      const tracking = hasTrack ? mkTrack(hash, 'Prediction', done) : null;
      try { paintMine(); } catch (err) { console.warn('Pending position render deferred', err); }
      try { if (window.OracleSound) window.OracleSound.play('coin'); } catch (err) { /* optional sound */ }
      if (hasTrack) await tracking;
      else done();
    } catch (e) {
      busy = false;
      if (hash) {
        toast(`Prediction sent. Check transaction ${hash} before trying again.`, 'info');
        return;
      }
      paintBet();
      toast(/not taking predictions/i.test(e.message) ? 'That round has just started. Try the next one.' : (e.message || 'Transaction failed'), 'err');
    }
  }

  async function collect() {
    const w = wallet();
    if (!w) return;
    const btn = document.querySelector('#rd .rd-collect');
    if (btn) { btn.disabled = true; btn.rdText = 'Confirm in your wallet…'; }
    try {
      for (const a of ASSETS) {
        const epochs = (positions[a.id] || []).filter((p) => !p.claimed && Number(p.payout) > 0).map((p) => p.epoch);
        if (!epochs.length) continue;
        const hash = await window.sendExecuteContract(w, NET.contract, { claim: { asset: a.id, epochs } }, [],
          // На mainnet выплата одного раунда заняла 341,315 газа (на rebel-2
          // меньше): прежний лимит 340,000 ронял Collect. Запас ~35%; комиссия
          // считается от лимита, поэтому без лишнего.
          `oracle-rounds: collect ${a.id}`, PROPHECY_CHAIN, 420000 + epochs.length * 50000);
        if (typeof mkTrack === 'function') await mkTrack(hash, 'Payout', () => {});
      }
    } catch (e) { toast(e.message || 'Transaction failed', 'err'); }
    refreshMine();
  }

  // ── главная ──────────────────────────────────────────────────────────────
  function mountHome() {
    if (document.getElementById('rd-home')) return;
    const anchor = document.getElementById('home-markets');
    if (!anchor) return;
    anchor.insertAdjacentHTML('beforebegin', `
      <section class="rd-home" id="rd-home" aria-label="Five-minute rounds">
        <div class="rd-home-h"><h3><i></i>5-minute rounds</h3><a href="/markets">All rounds</a></div>
        <div class="rd-cards">${ASSETS.map((a) => cardHtml(a, false, true)).join('')}</div>
      </section>`);
    const sec = document.getElementById('rd-home');
    // up: true/false - сразу выбрать сторону; undefined - только открыть раунд.
    const go = (a, up) => {
      select(a);
      if (up !== undefined) { side = up; setAhead(1); }
      expand(true);
      if (typeof mkOpenFromHome === 'function') mkOpenFromHome(0);
      // В разделе могла остаться открытой форма создания рынка или экран
      // одного рынка - тогда раунды не видны.
      if (typeof window.closeMarketCreate === 'function') window.closeMarketCreate();
      if (typeof openMarketId !== 'undefined' && openMarketId !== null && typeof renderMarkets === 'function') renderMarkets(false);
      setTimeout(() => { const el = document.getElementById('rd'); if (el) el.scrollIntoView({ block: 'start', inline: 'nearest', behavior: REDUCED ? 'auto' : 'smooth' }); }, 300);
    };
    // лента активности: тот же адрес контракта, те же монеты, тот же переход
    window.OracleRounds = Object.assign(window.OracleRounds || {}, { open: go });
    sec.addEventListener('click', (e) => {
      const sideBtn = e.target.closest('.rdc-act button[data-s]');
      const b = e.target.closest('.rdc');
      if (sideBtn && b) { e.preventDefault(); go(b.dataset.a, sideBtn.dataset.s === '1'); }
      else if (b) { e.preventDefault(); go(b.dataset.a); }
      else if (e.target.closest('.rd-home-h a')) { e.preventDefault(); go(asset); }
    });
    sec.addEventListener('keydown', (e) => {
      const b = e.target.closest('.rdc');
      if (b && e.target === b && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); go(b.dataset.a); }
    });
  }

  // ── связка ───────────────────────────────────────────────────────────────
  function visible(id) {
    const el = document.getElementById(id);
    return !!el && el.offsetParent !== null && !document.hidden;
  }

  // Подключили, сменили или отключили кошелёк - сразу свои позиции.
  window.addEventListener('oracle:wallet', () => { positions = {}; pending = []; refreshMine(); paintBet(); paintBook(); });

  window.OracleRounds = Object.assign(window.OracleRounds || {}, { contract: NET.contract, testnet: IS_TESTNET, coin });

  function start() {
    loadCached();
    mount(); mountHome();
    const hosts = [document.getElementById('rd'), document.getElementById('rd-home')].filter(Boolean);
    if (live()) ASSETS.forEach((a) => hosts.forEach((h) => live().subscribe(a.id, h)));
    refresh(); refreshMine(); loadRecent(); loadBook(); paintTabs();
    const mo = document.getElementById('markets-list');
    const hideOnMarket = () => {
      const el = document.getElementById('rd');
      if (el) el.hidden = typeof openMarketId !== 'undefined' && openMarketId !== null;
    };
    if (mo) new MutationObserver(hideOnMarket).observe(mo, { childList: true });
    let tick = 0;
    setInterval(() => {
      const onMarkets = visible('rd'), onHome = visible('rd-home');
      if (!onMarkets && !onHome) return;
      tick++;
      if (tick % 5 === 0) refresh();
      if (onMarkets && tick % 5 === 2) loadBook();
      if (onMarkets && tick % 5 === 3) loadRecent();
      const into = Math.floor(now()) % R();
      if ((onMarkets && tick % 15 === 0) || (wallet() && into > 5 && into < 40 && tick % 5 === 1)) refreshMine();
      if (onMarkets) { paintBet(); paintMine(); paintBook(); }
    }, 1000);
    const loop = () => {
      if (visible('rd')) frame();
      const h = document.getElementById('rd-home');
      if (h && visible('rd-home')) paintCards(h);
      setTimeout(() => requestAnimationFrame(loop), 250);
    };
    loop();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

  // Для ленты Live (markets-live.js): последние прогнозы по раундам.
  window._roundsTape = async () => {
    const r = await fetch(NET.worker + '/recent', { signal: AbortSignal.timeout(6000) });
    const j = await r.json();
    return (j.items || []).map((x) => ({
      round: true, key: 'r' + x.key, t: x.t, yes: x.up, amount: x.amount, who: x.who, house: x.house, asset: x.asset,
      label: `${(A(x.asset) || { sym: x.asset }).sym} Up or Down ${hm(x.epoch * R())}`,
    }));
  };
  const openRound = (a) => {
    select(a);
    expand(true);
    const el = document.getElementById('rd');
    if (el) el.scrollIntoView({ block: 'start', inline: 'nearest', behavior: REDUCED ? 'auto' : 'smooth' });
  };
  window._rounds = { refresh, refreshMine, rounds, open: openRound, get state() { return state; } };
})();
