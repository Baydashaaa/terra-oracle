/**
 * markets.js - вкладка Markets на борде.
 *
 * Читает рынки прямо из контракта oracle-prophecy через LCD. Никакого
 * посредника между страницей и цепочкой нет намеренно: числа, которые видит
 * человек перед ставкой, должны приходить оттуда же, откуда их берёт расчёт.
 *
 * Пока боевой экземпляр не развёрнут, адрес пустой, и вкладка показывает
 * честное "скоро открытие" вместо выдуманных рынков.
 */

// Сеть раздела. ?testnet=1 ведёт на rebel-2 с тестовыми контрактами,
// ?testnet=0 возвращает на mainnet. Запоминается на вкладку: адрес теряет
// параметры при первом же переходе по меню.
const PROPHECY_TESTNET = (function () {
  try {
    if (/[?&]testnet=1/.test(location.search)) sessionStorage.setItem('mkTestnet', '1');
    if (/[?&]testnet=0/.test(location.search)) sessionStorage.removeItem('mkTestnet');
    return sessionStorage.getItem('mkTestnet') === '1';
  } catch (e) { return false; }
})();

const PROPHECY_NET = PROPHECY_TESTNET
  ? {
      chainId: 'rebel-2',
      lcd: ['https://lcd.luncblaze.com'],
      // oracle-prophecy 0.2.1 (мигрирован с 0.2.0) и oracle-court 0.1.0 (code 2454)
      prophecy: 'terra1m7vkkgvu4zz8vnh7c2lyspterzfkaeshnqvrqg4pqf2lkauvw69sgt6ktt',
      court: 'terra1st3mk29dwgd7wqg4w6zsw4cc78vpulhzed5anhnpshyv49ze446saar2za',
      // 0.2.1 принимает predict; bet - синоним для старых клиентов
      predictMsg: 'predict',
    }
  : {
      chainId: 'columbus-5',
      lcd: [
      'https://terra-classic-lcd.publicnode.com',
      'https://lcd.terra-classic.hexxagon.io',
      'https://fcd.terra-classic.hexxagon.io',
      ],
      // Боевые с 29 сентября 2026: oracle-prophecy 0.2.3 (code 11680) и
      // oracle-court 0.1.0 (code 11681). Старый 0.1.0 на terra1w3f09... не используется.
      prophecy: 'terra1rz70ljfnfpppeg9tksszca23x8w97qrdql0z7yqn4ewf6aftc45qsrgge2',
      court: 'terra1u3feuz2ugl884z3yakurm2ndynz6f83zsfsr0auzdnjztnrngshqycnqz2',
      predictMsg: 'predict',
    };

const PROPHECY_CONTRACT = PROPHECY_NET.prophecy;
const PROPHECY_LCD = PROPHECY_NET.lcd;
const PROPHECY_CHAIN = PROPHECY_NET.chainId;
const COURT_CONTRACT = PROPHECY_NET.court;

/**
 * Адрес подключённого кошелька. Сайт объявляет его через `let` в wallet.js,
 * а такая переменная НЕ становится свойством window: обращение через window
 * всегда undefined, и раздел отвечал "Connect a wallet first" при подключённом
 * кошельке. Читаем по имени, в том же порядке, что core.js.
 */
function mkWallet() {
  return (typeof globalWalletAddress !== 'undefined' && globalWalletAddress)
    || (typeof connectedAddress !== 'undefined' && connectedAddress)
    || null;
}

// Окно оспаривания живёт в конфиге контракта, а не в рынке: держим копию,
// чтобы показывать, сколько его осталось.
let prophecyCfg = null;

async function loadProphecyConfig() {
  loadTaxRate();
  if (prophecyCfg) return prophecyCfg;
  try { prophecyCfg = await prophecyQuery({ config: {} }); } catch (e) { /* не критично */ }
  return prophecyCfg;
}


// Цвет темы одинаков в значке и в подписи. Категория приходит из контракта
// строкой, незнакомая получает нейтральный цвет, а не ломает вёрстку.
const MARKET_COLORS = {
  economy: '#f4d03f',
  governance: '#a855f7',
  protocol: '#22d3ee',
  validators: '#4ade80',
  network: '#38bdf8',
  community: '#fb7185',
  macro: '#fb923c',
  // прежние значения - у рынков, созданных до переименования
  chain: '#22d3ee',
  crypto: '#f4d03f',
  sport: '#4ade80',
  politics: '#fb923c',
  world: '#a855f7',
};

/** Запрос, которым любой перепроверит исход. Это ядро всей механики,
 *  поэтому строится из спецификации рынка, а не пишется руками. */
const METRIC_PATHS = {
  oracle_rate: () => '/terra/oracle/v1beta1/denoms/exchange_rates',
  total_supply: () => '/cosmos/bank/v1beta1/supply/by_denom?denom=uluna',
  staking_ratio: () => '/cosmos/staking/v1beta1/pool',
  community_pool: () => '/cosmos/distribution/v1beta1/community_pool',
  validator_power: (p) => `/cosmos/staking/v1beta1/validators/${p}`,
  proposal_passed: (p) => `/cosmos/gov/v1/proposals/${p}`,
};

/**
 * Экранирование. На сайте розыгрыша такая функция лежит в app.js, здесь её
 * нет, и вызов внутри try превращал ReferenceError в "Chain unavailable":
 * сообщение указывало на узел, хотя виноват был скрипт.
 */
function mktEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

/** Lookup in a dictionary by a string that came from the contract. A plain
 *  obj[key] also finds inherited properties: "constructor" or "toString"
 *  return a function instead of undefined and break the card (audit MKT-02). */
function mkOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}

/** Правила спора конкретного рынка. С 0.2.4 контракт хранит их в рынке, и
 *  правка конфига их не меняет, поэтому окно и залог берутся отсюда.
 *  Конфиг - только для рынков, созданных до 0.2.4. */
function mkRules(m) {
  return (m && m.rules) || prophecyCfg || {};
}

let boardTab = 'questions';
let openMarketId = null;
let betSide = true;
// Какой список был открыт последним - для автообновления.
let mkLastResolved = false;

// ── чтение цепочки ──────────────────────────────────────────────────────────

async function prophecyQuery(msg) {
  const q = btoa(JSON.stringify(msg));
  for (const base of PROPHECY_LCD) {
    try {
      // AbortSignal.timeout не работает в части кошельковых браузеров:
      // запрос молча не уходит, и страница показывает "Chain unavailable".
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 10000);
      let r;
      try {
        r = await fetch(`${base}/cosmwasm/wasm/v1/contract/${PROPHECY_CONTRACT}/smart/${q}`, {
          headers: { Accept: 'application/json' },
          signal: ctl.signal,
        });
      } finally { clearTimeout(timer); }
      if (!r.ok) continue;
      return (await r.json()).data;
    } catch (e) { /* следующий узел */ }
  }
  throw new Error('chain unavailable');
}

// Аудит MKT-06. Раньше читались первые 500 рынков по возрастанию id, и
// новые рынки пропадали бы из списка, как только история перевалит за 500.
// С oracle-prophecy 0.2.5 у контракта индекс по статусу: живые рынки
// читаются целиком, закрытые - от новых к старым, последние MK_HISTORY_PAGES
// страниц на статус. Список, обрезанный по истории, помечен `capped`.
const MK_LIVE_STATUSES = ['open', 'proposed', 'disputed'];
const MK_FINAL_STATUSES = ['settled', 'void'];
const MK_HISTORY_PAGES = 6;   // 300 последних на статус
const MK_LIVE_PAGES = 200;    // 10 000 живых рынков - практически без предела

async function mkPages(status, descending, maxPages) {
  const list = [];
  let after = null;
  for (let page = 0; page < maxPages; page++) {
    const q = { markets: { status, limit: 50 } };
    if (after !== null) q.markets.start_after = after;
    if (descending) q.markets.descending = true;
    const res = await prophecyQuery(q);
    const batch = (res && res.markets) || [];
    list.push(...batch);
    if (batch.length < 50) return { list, capped: false };
    after = batch[batch.length - 1].id;
  }
  return { list, capped: true };
}

/** До 0.2.5 (и на тестовой сети со старым кодом): по возрастанию, 500 штук. */
async function mkLegacyMarkets() {
  const out = [];
  let after = null;
  for (let page = 0; page < 10; page++) {
    const res = await prophecyQuery({ markets: { status: null, start_after: after, limit: 50 } });
    const list = (res && res.markets) || [];
    if (!list.length) break;
    out.push(...list);
    after = list[list.length - 1].id;
    if (list.length < 50) break;
  }
  const vis = out.filter(mkVisible);
  vis.capped = out.length >= 500;
  return vis;
}

// Рынки, скрытые с сайта. Контракт не меняется: рынок рассчитывается как
// обычно и открывается по прямой ссылке, но не показывается в списке, на
// главной и в ленте. Для рынков, созданных с ошибкой, пока менять контракты
// нельзя (загрузка кода в columbus-5 закрыта до whitelist).
const MK_HIDDEN = new Set(PROPHECY_TESTNET ? [] : [
  5, // proposal #12236, created by mistake
]);
const mkVisible = (m) => !MK_HIDDEN.has(Number(m.id));

async function loadProphecyMarkets() {
  let parts;
  try {
    parts = await Promise.all([
      ...MK_LIVE_STATUSES.map((s) => mkPages(s, false, MK_LIVE_PAGES)),
      ...MK_FINAL_STATUSES.map((s) => mkPages(s, true, MK_HISTORY_PAGES)),
    ]);
  } catch (e) {
    // Контракт без `descending` отвергает запрос целиком.
    return mkLegacyMarkets();
  }
  const out = parts.flatMap((p) => p.list).filter(mkVisible);
  out.sort((a, b) => a.id - b.id);
  out.capped = parts.some((p) => p.capped);
  return out;
}

// ── подготовка чисел ────────────────────────────────────────────────────────

const luncOf = (uluna) => Math.floor(Number(uluna || 0) / 1e6);

/**
 * Мелкие суммы показываем с дробью, крупные - целыми.
 * Округление вниз на 4.7 LUNC давало "4 LUNC" и выглядело как обман; на
 * тысячах дробь наоборот мешает читать.
 */
function fmtLunc(uluna) {
  const v = Number(uluna || 0) / 1e6;
  if (v && v < 1000) {
    return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  return Math.floor(v).toLocaleString('en-US');
}

/** Короткое имя для разметки: в шаблонах оно встречается десятки раз. */
// Псевдоним fmt убран: это имя занимают модули Oracle Draw,
// и у них оно значит другое. В шаблонах ниже - fmtLunc.

/**
 * Коэффициент выплаты: своя ставка плюс доля проигравшего банка за вычетом
 * комиссии. Считается по тем же долям, что лежат в самом рынке, а не по
 * зашитым в код - у старых рынков они могут отличаться.
 */
function payoutMultiplier(m, side, extra) {
  const yes = Number(m.pot_yes) + (side && extra ? extra : 0);
  const no = Number(m.pot_no) + (!side && extra ? extra : 0);
  const boost = Number(m.boost || 0);
  const mine = side ? yes : no;
  const other = (side ? no : yes) + boost;
  if (!mine) return null;
  const kept = 10000 - m.fees.protocol_bps - m.fees.creator_bps - m.fees.boost_bps;
  return (mine + (other * kept) / 10000) / mine;
}

function timeLeft(ts) {
  const left = Number(ts) - Math.floor(Date.now() / 1000);
  if (left <= 0) return null;
  const d = Math.floor(left / 86400), h = Math.floor((left % 86400) / 3600),
        m = Math.floor((left % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m`;
}

// ── спека человеческим языком ───────────────────────────────────────────────
//
// Человек, решающий, ставить ли деньги, не должен читать "lt 6000000000000".
// Техническая правда никуда не девается - она уезжает под спойлер ниже.

const METRIC_TEXT = {
  total_supply:    { t: () => 'the total LUNC supply', u: 'lunc' },
  oracle_rate:     { t: (p) => `the LUNC oracle rate in ${mktEsc(String(p || '').replace(/^u/, '').toUpperCase())}`, u: 'raw' },
  staking_ratio:   { t: () => 'the share of LUNC staked', u: 'pct' },
  community_pool:  { t: () => 'the community pool', u: 'lunc' },
  validator_power: { t: (p) => `the stake delegated to ${mktEsc(shortAddr(p))}`, u: 'lunc' },
  proposal_passed: { t: (p) => `governance proposal #${mktEsc(p)}`, u: null },
};

const COMPARATOR_TEXT = { gt: 'above', gte: 'at least', lt: 'below', lte: 'at most' };

/** Большие числа словами: 6,000,000,000,000 читается хуже, чем 6T. Точное
 *  значение остаётся рядом в скобках, чтобы ничего не пряталось. */
function bigLunc(uluna) {
  const v = Number(uluna || 0) / 1e6;
  const exact = v.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (v >= 1e12) return `${+(v / 1e12).toFixed(2)}T LUNC <span class="exact">(${exact})</span>`;
  if (v >= 1e9) return `${+(v / 1e9).toFixed(2)}B LUNC <span class="exact">(${exact})</span>`;
  if (v >= 1e6) return `${+(v / 1e6).toFixed(2)}M LUNC <span class="exact">(${exact})</span>`;
  return `${exact} LUNC`;
}

/** Высота блока в примерную дату. Кэш общий на страницу: тянуть последний
 *  блок на каждый рынок незачем. */
let _tip = null;
async function chainTip() {
  if (_tip) return _tip;
  for (const base of PROPHECY_LCD) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 8000);
      let r;
      try {
        r = await fetch(`${base}/cosmos/base/tendermint/v1beta1/blocks/latest`,
          { headers: { Accept: 'application/json' }, signal: ctl.signal });
      } finally { clearTimeout(timer); }
      if (!r.ok) continue;
      const j = await r.json();
      _tip = { height: Number(j.block.header.height), time: Date.parse(j.block.header.time) / 1000 };
      return _tip;
    } catch (e) { /* следующий узел */ }
  }
  return null;
}

function approxDateText(height, tip) {
  if (!tip || !height) return '';
  const secs = tip.time + (Number(height) - tip.height) * 6;
  const d = new Date(secs * 1000);
  if (isNaN(d)) return '';
  const when = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return Number(height) > tip.height ? ` &mdash; around ${when}` : ` &mdash; ${when}`;
}

/** Одна фраза, по которой понятно, за что держат деньги. */
function plainSpec(m, tip) {
  const ref = mkRef(m);
  if (ref && ['fd', 'espn', 'ps', 'fred'].includes(ref.src)) {
    return `${mktEsc(m.spec.criterion)}`;
  }
  if (ref && ref.src === 'cg') {
    const at = Number(ref.at);
    const d = new Date(at * 1000);
    const when = isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
      + ', ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0') + ' UTC';
    const cmp = mkOwn(COMPARATOR_TEXT, m.spec.comparator) || mktEsc(m.spec.comparator);
    const th = Number(m.spec.threshold);
    return `Settles <b class="y">YES</b> if the CoinGecko price of ${mktEsc(mkRefSym(ref))} in USD at <b>${when}</b> is ${cmp} `
      + `<b>$${isFinite(th) ? th.toLocaleString('en-US', { maximumFractionDigits: 8 }) : mktEsc(m.spec.threshold)}</b>.`;
  }
  if (!m.spec.metric) {
    return `Settled by people against a stated criterion: ${mktEsc(m.spec.criterion)}`;
  }
  const info = mkOwn(METRIC_TEXT, m.spec.metric);
  const what = info ? info.t(m.spec.param) : mktEsc(m.spec.metric);
  const at = `at block <b>${Number(m.spec.height).toLocaleString('en-US')}</b>${approxDateText(m.spec.height, tip)}`;

  if (!info || info.u === null) return `Settles <b class="y">YES</b> if ${what} has passed, ${at}.`;

  const cmp = mkOwn(COMPARATOR_TEXT, m.spec.comparator) || mktEsc(m.spec.comparator);
  let th;
  if (info.u === 'lunc') th = bigLunc(m.spec.threshold);
  else if (info.u === 'pct') th = `${mktEsc(m.spec.threshold)}%`;
  else th = mktEsc(m.spec.threshold);

  return `Settles <b class="y">YES</b> if ${what} is ${cmp} ${th}, ${at}.`;
}

// ── отрисовка ───────────────────────────────────────────────────────────────

/** Цвет категории в виде "r,g,b": CSS прототипа кладёт его в --c и сам
 *  разводит по рамке, тексту и фону. */
function catRgb(cat) {
  const c = mkOwn(MARKET_COLORS, cat);
  const hex = (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c : '#8b96b8').slice(1);
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',');
}

function shortAddr(a) {
  const s = String(a || '');
  return s.length > 16 ? s.slice(0, 9) + '…' + s.slice(-4) : s;
}

/** Строка состояния в шапке. Один текст на все виды карточек, чтобы
 *  крупная и обычная не разъезжались. */
/** Строка состояния в шапке. Один текст на все виды карточек, чтобы
 *  крупная и обычная не разъезжались. */
function statusLine(m) {
  if (m.status === 'settled') {
    return `<b class="${m.outcome ? 'y' : 'n'}">${m.outcome ? 'YES' : 'NO'}</b> · settled`;
  }
  if (m.status === 'void') return 'void · everyone refunded';
  if (m.status === 'disputed') return '<b class="p">in court</b>';
  if (m.status === 'proposed') {
    // "Proposed" человеку ничего не говорит. Важно другое: идёт окно, внутри
    // которого исход ещё можно оспорить, и сколько его осталось.
    const ends = prophecyCfg && m.proposed_at
      ? Number(m.proposed_at) + Number(mkRules(m).challenge_secs) : 0;
    return `<b class="p">verifying</b>${
      ends > Math.floor(Date.now() / 1000) ? ' · ' + cd(ends) : ''}`;
  }
  const left = timeLeft(m.bets_close_at);
  return left ? 'closes in ' + cd(m.bets_close_at) : 'awaiting resolution';
}

/** Сколько осталось от окна оспаривания. */
function challengeLeft(m) {
  if (!prophecyCfg || !m.proposed_at) return '';
  const ends = Number(m.proposed_at) + Number(mkRules(m).challenge_secs);
  const s = ends - Math.floor(Date.now() / 1000);
  if (s <= 0) return '';
  const h = Math.floor(s / 3600), mn = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${mn}m` : `${mn}m`;
}

/** Подпись над процентами. Пока приём открыт, это текущее распределение;
 *  после закрытия банки уже не меняются, и это зафиксированный прогноз. */
function oddsCaption(m) {
  if (m.status === 'open' && timeLeft(m.bets_close_at)) return '';
  if (m.status === 'settled' || m.status === 'void') return 'Forecast at close';
  return 'Forecast at close · predictions closed';
}


/** Состояние стороны рынка: открыт, закрыт, выиграла, проиграла.
 *  Одно место на карточку и на экран рынка, чтобы они не расходились. */
function sideState(m, isYes) {
  if (m.status === 'settled' && m.outcome !== null && m.outcome !== undefined) {
    return m.outcome === isYes ? 'won' : 'lost';
  }
  if (m.status === 'void') return 'void';
  if (m.status === 'open' && timeLeft(m.bets_close_at)) return 'open';
  return 'closed';
}

function oddsBlock(m) {
  const yes = Number(m.pot_yes), no = Number(m.pot_no);
  const total = yes + no;
  // Пустой рынок рисуем ровно посередине: 50 на 50 честнее, чем ноль,
  // который выглядит как проигрыш одной стороны.
  const pct = total ? Math.round((yes / total) * 100) : 50;
  // Закрытый рынок - та же тонкая полоса, что на экране рынка: две большие
  // кнопки, на которые нельзя нажать, на телефоне занимали полэкрана.
  if (!(m.status === 'open' && timeLeft(m.bets_close_at))) return closedSplit(m, pct);
  const my = payoutMultiplier(m, true), mn = payoutMultiplier(m, false);
  const side = (isYes, label, p, mult) => {
    const st = sideState(m, isYes);
    // Коэффициент имеет смысл, только пока можно поставить.
    // Тот же язык, что на экране рынка: пустая сторона - возможность,
    // сторона без соперника - "нечего выигрывать", а не "×1.00".
    const mine = Number(isYes ? m.pot_yes : m.pot_no);
    const other = Number(isYes ? m.pot_no : m.pot_yes) + Number(m.boost || 0);
    const otherName = isYes ? 'NO' : 'YES';
    const sub = st === 'won' ? '<span class="m">won</span>'
      : st === 'lost' ? '<span class="m">lost</span>'
        : st === 'open' && !mine && other ? `<span class="m hot">first in takes the ${otherName} pool</span>`
          : st === 'open' && !mine ? '<span class="m hot">be the first</span>'
            : st === 'open' && !other ? `<span class="m">waiting for ${otherName}</span>`
              : st === 'open' && mult ? `<span class="m">pays ×${mult.toFixed(2)}</span>`
                : st === 'closed' ? '<span class="m">closed</span>' : '';
    return `
    <button class="${isYes ? 'yes' : 'no'}" type="button" data-state="${st}">
      <span class="k">${label}</span>
      <span class="p">${st === 'open' && !mine ? '—' : p + '%'}</span>
      ${sub}
    </button>`;
  };
  const cap = oddsCaption(m);
  return (cap ? `<div class="odds-cap">${cap}</div>` : '')
    + '<div class="odds">' + side(true, 'YES', pct, my)
    + side(false, 'NO', 100 - pct, mn) + '</div>';
}


function footBlock(m) {
  const total = Number(m.pot_yes) + Number(m.pot_no) + Number(m.boost || 0);
  return `
    <div class="foot">
      <span><img src="assets/img/icons/c-volume.webp" alt="" loading="lazy"><b>${fmtLunc(total)}</b> LUNC</span>
      <span><img src="assets/img/icons/c-users.webp" alt="" loading="lazy"><b>${m.bettors_yes + m.bettors_no}</b> ${m.bettors_yes + m.bettors_no === 1 ? 'participant' : 'participants'}</span>
      ${''/* доплата показана плашкой bonus pool под автором */}
    </div>`;
}

/** Метка происхождения исхода. Стоит рядом с категорией, потому что это
 *  ровно то, чем рынки отличаются друг от друга по доверию. */
function sourceTag(m) {
  const ref = mkRef(m);
  if (ref && mkOwn(MK_SRC_NAME, ref.src)) return `<span class="cat src on">resolved from ${mkOwn(MK_SRC_NAME, ref.src)}</span>`;
  return m.spec.metric
    ? '<span class="cat src on">on-chain spec</span>'
    : '<span class="cat src">human-resolved</span>';
}

// ── продвижение ─────────────────────────────────────────────────────────────
//
// Продвинутый рынок заплатил за место - это должно быть видно везде, где он
// показан: метка, рамка, бонусный пул. Метка честно называет платное место.
function promoTag(m) {
  return m.promoted ? '<span class="cat promo-tag">★ Promoted</span>' : '';
}
function bonusChip(m) {
  return Number(m.boost) > 0
    ? `<div class="mk-bonus"><img src="assets/img/lunc.webp" alt="" loading="lazy">`
      + `<b>+${fmtLunc(m.boost)} LUNC</b> bonus pool</div>`
    : '';
}


// ── v2: общие части карточки и экрана рынка (редизайн 27.10) ───────────────
//
// Карточка и экран говорят одним языком: значок категории, путь
// "категория / метрика", шкала давления YES/NO и чип фазы рынка.

const MK_CAT_ICON = {
  economy: '<path d="M3 17l5-5 4 4 8-8"/><path d="M15 8h5v5"/>',
  governance: '<path d="M12 3v18M5 21h14M6 7h12"/><path d="M6 7l-3 7a3 3 0 0 0 6 0zM18 7l-3 7a3 3 0 0 0 6 0z"/>',
  protocol: '<path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M12 22V12M21 7l-9 5-9-5"/>',
  validators: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
  network: '<circle cx="5" cy="12" r="2"/><circle cx="19" cy="5" r="2"/><circle cx="19" cy="19" r="2"/><path d="M7 11l10-5M7 13l10 5"/>',
  community: '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14c2.8.2 5 2.6 5 5.5"/>',
  macro: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 3 2.5 15 0 18M12 3c-2.5 3-2.5 15 0 18"/>',
  crypto: '<circle cx="12" cy="12" r="9"/><path d="M9 8h4.5a2 2 0 0 1 0 4H9zM9 12h5a2 2 0 0 1 0 4H9zM9 8v8M11 6v2M11 16v2"/>',
  sport: '<circle cx="12" cy="12" r="9"/><path d="M12 7l4 3-1.5 4.5h-5L8 10z"/>',
};
const MK_METRIC_SHORT = {
  total_supply: 'Total supply', oracle_rate: 'Oracle rate', staking_ratio: 'Staking ratio',
  community_pool: 'Community pool', validator_power: 'Validator stake', proposal_passed: 'Proposal vote',
};

// Значок рынка - объёмные иконки сайта, а не линейные: сначала по метрике
// (она точнее говорит, о чём рынок), иначе по категории.
const MK_METRIC_ICON = {
  total_supply: 'stat-tvl', oracle_rate: 'stat-markets', staking_ratio: 'm-open',
  community_pool: 't-reserve', validator_power: 'stat-players', proposal_passed: 'g-proposals',
};
const MK_CAT_IMG = {
  economy: 'stat-tvl', governance: 'g-scales', protocol: 't-development', validators: 'm-open',
  network: 'g-parameter', community: 'g-community', macro: 'cat-world', world: 'cat-world', crypto: 'cat-crypto',
  sport: 'cat-sport', esports: 'cat-esports',
};
// Логотипы киберспортивных команд. В рынке хранятся только номера команд
// PandaScore (128 символов spec.param на ссылки не хватает), а адрес картинки
// по номеру не построить. Поэтому логотипы берутся из каталога событий, пока
// матч в нём есть, и запоминаются в браузере - после матча карточка их не
// теряет. До загрузки каталога стоит иконка категории, потом она заменяется
// на месте (mkEsLearn).
const MK_ES_LOGOS = (() => { try { return JSON.parse(localStorage.getItem('mkEsLogos') || '{}') || {}; } catch (e) { return {}; } })();
const mkEsOk = (u) => typeof u === 'string' && /^https:\/\/cdn(-api)?\.pandascore\.co\//.test(u);
let mkEsAsked = false;
function mkEsCrests(t1, t2, big) {
  const a = MK_ES_LOGOS[t1], b = MK_ES_LOGOS[t2];
  if (!mkEsOk(a) || !mkEsOk(b)) return null;
  return `<span class="mk2-orb mk2-crests es${big ? ' big' : ''}" aria-hidden="true">`
    + `<img src="${a}" alt="" loading="lazy"><img src="${b}" alt="" loading="lazy"></span>`;
}
function mkEsLearn(cat) {
  const games = cat && cat.esports && cat.esports.games;
  const live = cat && cat.esports && cat.esports.live;
  if (games || live) {
    [].concat(Object.values(games || {}), Object.values(live || {})).forEach((list) => (list || []).forEach((x) => {
      [x.home, x.away].forEach((t) => { if (t && t.id != null && mkEsOk(t.logo)) MK_ES_LOGOS[String(t.id)] = t.logo; });
    }));
  }
  const keys = Object.keys(MK_ES_LOGOS);
  keys.slice(0, Math.max(0, keys.length - 600)).forEach((k) => delete MK_ES_LOGOS[k]);
  try { localStorage.setItem('mkEsLogos', JSON.stringify(MK_ES_LOGOS)); } catch (e) { /* приватный режим */ }
  document.querySelectorAll('.mk2-result-teams .ph[data-team]').forEach((el) => {
    const u = MK_ES_LOGOS[el.dataset.team];
    if (mkEsOk(u)) el.outerHTML = `<img src="${u}" alt="" width="56" height="56" loading="lazy">`;
  });
  document.querySelectorAll('.mk2-orb[data-es]').forEach((el) => {
    const [t1, t2] = el.dataset.es.split(',');
    const html = mkEsCrests(t1, t2, el.classList.contains('big'));
    if (html) el.outerHTML = html;
  });
}
window.mkEsLearn = mkEsLearn;

// Логотипы команд, которых нет в каталоге (матч уже сыгран, а на этом
// устройстве сайт открыт впервые): одним запросом к oracle-events /teams,
// который хранит их в KV. Номера, что уже спрашивали, второй раз не идут.
const MK_EVENTS = 'https://oracle-events.vladislav-baydan.workers.dev';
const mkEsAskedIds = new Set();   // уже спрошенные номера
const mkEsQueue = new Set();      // ждут отправки
let mkEsTimer = null;
function mkEsWant(...ids) {
  ids.forEach((id) => {
    if (!id || MK_ES_LOGOS[id] || mkEsAskedIds.has(id)) return;
    mkEsAskedIds.add(id);
    mkEsQueue.add(id);
  });
  // Номера со всех карточек страницы собираются в один запрос.
  if (!mkEsQueue.size || mkEsTimer) return;
  mkEsTimer = setTimeout(async () => {
    const ids2 = [...mkEsQueue].slice(0, 50);
    mkEsQueue.clear();
    mkEsTimer = null;
    try {
      const r = await fetch(`${MK_EVENTS}/teams?ids=${ids2.join(',')}`, { signal: AbortSignal.timeout(8000) });
      const j = await r.json();
      const teams = (j && j.teams) || {};
      Object.entries(teams).forEach(([id, logo]) => { if (mkEsOk(logo)) MK_ES_LOGOS[id] = logo; });
      mkEsLearn(null);
    } catch (e) { /* остаётся иконка категории */ }
  }, 50);
}

// Логотипы монет для крипторынков (CoinGecko). Как с командами киберспорта:
// адрес картинки берётся из каталога oracle-events (crypto.assets[].image) и
// запоминается в браузере; до загрузки каталога стоит иконка категории, потом
// она заменяется на месте (mkCgLearn). LUNC - своя картинка сайта.
const MK_CG_LOGOS = (() => { try { return JSON.parse(localStorage.getItem('mkCgLogos') || '{}') || {}; } catch (e) { return {}; } })();
const mkCgOk = (u) => typeof u === 'string' && /^https:\/\/coin-images\.coingecko\.com\//.test(u);
const MK_CG_LOCAL = { 'terra-luna': 'assets/img/lunc.webp' };
let mkCgAsked = false;
function mkCgSrc(id) { return mkOwn(MK_CG_LOCAL, id) || (mkCgOk(MK_CG_LOGOS[id]) ? MK_CG_LOGOS[id] : null); }
function mkCgCoin(id, big) {
  const src = mkCgSrc(id);
  return src ? `<span class="mk2-orb mk2-coin${big ? ' big' : ''}" aria-hidden="true"><img src="${src}" alt="" loading="lazy"></span>` : null;
}
function mkCgLearn(cat) {
  const assets = cat && cat.crypto && cat.crypto.assets;
  if (Array.isArray(assets)) {
    assets.forEach((x) => { if (x && x.id && mkCgOk(x.image)) MK_CG_LOGOS[String(x.id)] = x.image; });
    try { localStorage.setItem('mkCgLogos', JSON.stringify(MK_CG_LOGOS)); } catch (e) { /* приватный режим */ }
  }
  document.querySelectorAll('.mk2-orb[data-cg]').forEach((el) => {
    const html = mkCgCoin(el.dataset.cg, el.classList.contains('big'));
    if (html) el.outerHTML = html;
  });
}

function mkOrb(m, big) {
  const ref = mkRef(m);
  // Крипта: логотип выбранной монеты, а не общая иконка раздела.
  if (ref && ref.src === 'cg' && /^[a-z0-9-]{2,64}$/.test(ref.asset || '')) {
    const html = mkCgCoin(ref.asset, big);
    if (html) return html;
    if (!mkCgAsked && typeof window.mkCatalogLoad === 'function') {
      mkCgAsked = true;
      setTimeout(() => window.mkCatalogLoad().then(mkCgLearn).catch(() => {}), 0);
    }
    return `<span class="mk2-orb${big ? ' big' : ''}" data-cg="${ref.asset}" aria-hidden="true"><img src="assets/img/icons/cat-crypto.webp" alt="" loading="lazy"></span>`;
  }
  // Киберспорт: логотипы обеих команд внахлёст, как гербы в футболе.
  if (ref && ref.src === 'ps' && /^\d+$/.test(ref.t1 || '') && /^\d+$/.test(ref.t2 || '')) {
    const html = mkEsCrests(ref.t1, ref.t2, big);
    if (html) return html;
    // Логотипов ещё нет - спросить по номерам и подтянуть каталог; иконка
    // заменится сама, когда придёт любой из ответов.
    mkEsWant(ref.t1, ref.t2);
    if (!mkEsAsked && typeof window.mkCatalogLoad === 'function') {
      mkEsAsked = true;
      setTimeout(() => window.mkCatalogLoad().then(mkEsLearn).catch(() => {}), 0);
    }
    return `<span class="mk2-orb${big ? ' big' : ''}" data-es="${ref.t1},${ref.t2}" aria-hidden="true"><img src="assets/img/icons/cat-esports.webp" alt="" loading="lazy"></span>`;
  }
  // NBA/NHL: логотипы команд ESPN по аббревиатуре.
  if (ref && ref.src === 'espn' && mkOwn(MK_ESPN_PATH, ref.lg) && /^[a-z]{2,4}$/.test(ref.h || '') && /^[a-z]{2,4}$/.test(ref.a || '')) {
    return `<span class="mk2-orb mk2-crests${big ? ' big' : ''}" aria-hidden="true">`
      + `<img src="https://a.espncdn.com/i/teamlogos/${ref.lg}/500/${ref.h}.png" alt="" loading="lazy">`
      + `<img src="https://a.espncdn.com/i/teamlogos/${ref.lg}/500/${ref.a}.png" alt="" loading="lazy"></span>`;
  }
  // Матч: гербы хозяев и гостей внахлёст вместо общей иконки категории.
  if (ref && ref.src === 'fd' && /^\d+$/.test(ref.h || '') && /^\d+$/.test(ref.a || '')) {
    return `<span class="mk2-orb mk2-crests${big ? ' big' : ''}" aria-hidden="true">`
      + `<img src="https://crests.football-data.org/${ref.h}.png" alt="" loading="lazy">`
      + `<img src="https://crests.football-data.org/${ref.a}.png" alt="" loading="lazy"></span>`;
  }
  const icon = mkOwn(MK_METRIC_ICON, m.spec && m.spec.metric) || mkOwn(MK_CAT_IMG, m.category) || 'markets';
  return `<span class="mk2-orb${big ? ' big' : ''}" aria-hidden="true"><img src="assets/img/icons/${icon}.webp" alt="" loading="lazy"></span>`;
}

// Рынки вне цепочки: ссылка на источник в spec.param, "k=v;k=v".
const MK_CG_SYM = {
  bitcoin: 'BTC', ethereum: 'ETH', 'terra-luna': 'LUNC', terrausd: 'USTC', solana: 'SOL', binancecoin: 'BNB',
  ripple: 'XRP', cardano: 'ADA', dogecoin: 'DOGE', cosmos: 'ATOM', tron: 'TRX', toncoin: 'TON', 'the-open-network': 'TON',
};
const MK_FD_COMP = {
  PL: 'Premier League', PD: 'La Liga', SA: 'Serie A', BL1: 'Bundesliga', FL1: 'Ligue 1', CL: 'Champions League',
  DED: 'Eredivisie', PPL: 'Primeira Liga', ELC: 'Championship', BSA: 'Brasileirão', EC: 'European Championship', WC: 'World Cup',
};
function mkRef(m) {
  if (!m || !m.spec || m.spec.metric || !m.spec.param || m.spec.param.indexOf('src=') < 0) return null;
  const out = {};
  String(m.spec.param).split(';').forEach((kv) => {
    const i = kv.indexOf('=');
    if (i > 0) out[kv.slice(0, i)] = kv.slice(i + 1);
  });
  return out.src ? out : null;
}
function mkRefSym(ref) { return (ref && (mkOwn(MK_CG_SYM, ref.asset) || String(ref.asset || '').toUpperCase())) || ''; }
const MK_SRC_NAME = { cg: 'CoinGecko', fd: 'football-data.org', espn: 'ESPN', ps: 'PandaScore', fred: 'FRED' };
const MK_PS_GAME = { dota2: 'Dota 2', csgo: 'CS2', lol: 'League of Legends' };
const MK_ESPN_PATH = { nba: 'basketball/nba', nhl: 'hockey/nhl', ufc: 'mma/ufc' };
function mkEspnRule(ref) {
  if (!ref || ref.src !== 'espn') return '';
  if (ref.lg === 'ufc') return 'winner';
  if (ref.lg === 'nba') return 'incl. OT';
  return ref.tpl === 'home_win' || ref.tpl === 'away_win' ? 'incl. OT/SO' : 'regulation';
}

function mkCrumb(m, withCreator) {
  const ref = mkRef(m);
  const metric = ref && ref.src === 'ps' ? `${mkOwn(MK_PS_GAME, ref.g) || 'Esports'} · series winner`
    : ref && ref.src === 'fred' ? (String(ref.ev || '').indexOf('fomc') === 0 ? 'Fed rate decision' : 'US CPI, year over year')
    : ref && ref.src === 'espn' ? `${String(ref.lg || '').toUpperCase()} · ${mkEspnRule(ref)}`
    : ref && ref.src === 'fd' ? (mkOwn(MK_FD_COMP, ref.c) || 'Football') + ' · 90 min'
    : ref && ref.src === 'cg' ? `${mkRefSym(ref)} price`
    : mkOwn(MK_METRIC_SHORT, m.spec && m.spec.metric) || (m.spec && m.spec.metric ? '' : 'Stated criterion');
  return `<div class="mk2-crumb">
    <span class="cat">${mktEsc(m.category)}</span>
    ${metric ? `<i>&nbsp;/&nbsp;</i><span>${mktEsc(metric)}</span>` : ''}
    ${withCreator ? `<i>&nbsp;/&nbsp;</i><span>Created by ${mktEsc(shortAddr(m.creator))}</span>` : ''}
    ${m.promoted ? '<span class="promo">★ Promoted</span>' : ''}
  </div>`;
}

/** Чип фазы: что происходит с рынком сейчас и сколько до следующего шага. */
function mkPhaseChip(m) {
  const now = Math.floor(Date.now() / 1000);
  let cls = 'live', txt;
  if (m.status === 'settled') { cls = m.outcome ? 'yes' : 'no'; txt = `Settled · ${m.outcome ? 'YES' : 'NO'}`; }
  else if (m.status === 'void') { cls = 'idle'; txt = 'Void · refunded'; }
  else if (m.status === 'disputed') { cls = 'court'; txt = 'In court'; }
  else if (m.status === 'proposed') {
    const ends = Number(m.proposed_at || 0) + Number(mkRules(m).challenge_secs || 0);
    // Результат уже есть - говорим его и когда выплаты, а не "Verifying".
    cls = m.outcome ? 'yes' : 'no';
    txt = ends > now ? `${m.outcome ? 'YES' : 'NO'} · payouts in ${timeLeft(ends)}` : `${m.outcome ? 'YES' : 'NO'} · finalizing`;
  } else if (Number(m.bets_close_at) > now) {
    cls = 'open'; txt = `Closes in ${timeLeft(m.bets_close_at)}`;
  } else {
    const at = Number(m.resolve_after);
    txt = at > now ? `Outcome in ${timeLeft(at)}` : 'Outcome due';
  }
  return `<span class="mk2-phase ${cls}"><i aria-hidden="true"></i>${txt}</span>`;
}

/** Шкала давления: проценты над ней, суммы под ней. */
function mkGauge(m, pct, bare) {
  const yes = Number(m.pot_yes), no = Number(m.pot_no);
  const sy = sideState(m, true), sn = sideState(m, false);
  const tag = (st) => (st === 'won' ? ' <b class="won">WON</b>' : '');
  // 1,000 LUNC против 201,000 - это не «0 %»: малая доля пишется как <1
  const shY = yes && pct === 0 ? '&lt;1' : no && pct === 100 ? '&gt;99' : pct;
  const shN = no && pct === 100 ? '&lt;1' : yes && pct === 0 ? '&gt;99' : 100 - pct;
  return `
    <div class="mk2-gauge${bare ? ' bare' : ''}">
      <div class="mk2-gauge-top">
        <span class="y ${sy}">${shY}<small>%</small> <em>YES</em>${tag(sy)}</span>
        <span class="n ${sn}">${tag(sn)}<em>NO</em> ${shN}<small>%</small></span>
      </div>
      <div class="mk2-bar" role="img" aria-label="${pct} percent YES, ${100 - pct} percent NO">
        <span class="y" style="width:${pct}%"></span><span class="n" style="width:${100 - pct}%"></span>
        <span class="spark" style="left:${pct}%"></span>
      </div>
      <div class="mk2-gauge-sub">
        <span>${fmtLunc(yes)} LUNC<i class="w"> · ${playersText(m.bettors_yes)}</i></span>
        <span>${fmtLunc(no)} LUNC<i class="w"> · ${playersText(m.bettors_no)}</i></span>
      </div>
    </div>`;
}

/** Низ карточки: пул, кошельки, фаза. */
function mkFoot(m) {
  const total = Number(m.pot_yes) + Number(m.pot_no) + Number(m.boost || 0);
  const w = m.bettors_yes + m.bettors_no;
  return `<div class="mk2-foot">
    <span class="pool"><b>${fmtLunc(total)}</b> LUNC pool</span>
    <span class="w">${w} ${w === 1 ? 'wallet' : 'wallets'}</span>
    ${mkPhaseChip(m)}
  </div>`;
}

/** Дорожка фаз на экране рынка: где рынок и что дальше. */
function mkPhaseTrack(m) {
  const now = Math.floor(Date.now() / 1000);
  const accepting = m.status === 'open' && Number(m.bets_close_at) > now;
  const cur = m.status === 'settled' || m.status === 'void' ? 4
    : m.status === 'proposed' || m.status === 'disputed' ? 3
      : accepting ? 0 : 1;
  const r = mkRules(m);
  const when = (ts) => {
    const d = new Date(Number(ts) * 1000);
    return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
      + ', ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0') + ' UTC';
  };
  const steps = [
    ['Open', accepting ? `closes ${when(m.bets_close_at)}` : 'done'],
    ['Predictions closed', cur === 1 ? 'now · waiting for the block' : cur > 1 ? 'done' : when(m.bets_close_at)],
    ['Outcome posted', cur >= 3 ? 'done' : when(m.resolve_after)],
    [m.status === 'disputed' ? 'In court' : 'Challenge window',
      m.status === 'proposed' ? (challengeLeft(m) ? challengeLeft(m) + ' left' : 'closing')
        : m.status === 'disputed' ? 'council votes'
          : cur > 3 ? 'done' : (r.challenge_secs ? Math.round(Number(r.challenge_secs) / 3600) + ' hours' : '')],
    [m.status === 'void' ? 'Void' : 'Settled',
      m.status === 'settled' ? (m.outcome ? 'YES won' : 'NO won') : m.status === 'void' ? 'everyone refunded' : 'winners claim'],
  ];
  const at = m.status === 'proposed' || m.status === 'disputed' ? 3 : cur === 4 ? 4 : cur === 0 ? 0 : 1;
  return `<ol class="mk2-track">${steps.map((s, i) => `
    <li class="${i < at ? 'done' : i === at ? 'now' : ''}"><span class="bar"></span>
      <b>${s[0]}</b><em>${mktEsc(s[1])}</em></li>`).join('')}</ol>`;
}

/**
 * Одна строка статуса под вопросом: где рынок сейчас и когда следующий шаг,
 * и откуда берётся исход. Полоса из пяти этапов занимала полэкрана над
 * графиком; она переехала вниз, в "How this resolves".
 */
function mkStatusLine(m, tip) {
  const now = Math.floor(Date.now() / 1000);
  const accepting = m.status === 'open' && Number(m.bets_close_at) > now;
  const ref = mkRef(m);
  const at = Number(m.resolve_after);
  const d = new Date(at * 1000);
  const when = isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
    + ', ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0') + ' UTC';
  let k, txt;
  if (accepting) { k = 'open'; txt = `Open · closes in ${cd(m.bets_close_at)}`; }
  else if (m.status === 'open' || m.status === 'locked') {
    k = 'wait'; txt = at > now ? `Predictions closed · result in ${cd(at)}` : 'Predictions closed · result due now';
  } else if (m.status === 'proposed') {
    const left = challengeLeft(m);
    k = 'posted'; txt = `Outcome posted: ${m.outcome ? 'YES' : 'NO'}${left ? ` · challenge window ${left} left` : ''}`;
  } else if (m.status === 'disputed') { k = 'court'; txt = 'Disputed · the council decides'; }
  else if (m.status === 'settled') { k = 'done'; txt = `Settled · ${m.outcome ? 'YES' : 'NO'} won, winners collect`; }
  else if (m.status === 'void') { k = 'void'; txt = 'Voided · everyone gets their LUNC back'; }
  else { k = 'wait'; txt = mktEsc(m.status); }
  const resolves = accepting || m.status === 'open' || m.status === 'locked'
    ? `<span class="mk2-chip">Result ${when}</span>` : '';
  return `<div class="mk2-status"><span class="mk2-chip st ${k}"><i></i>${txt}</span>${resolves}</div>`;
}

/**
 * Что происходит с рынком прямо сейчас и чего ждать. Полоса этапов говорила
 * об этом одной мелкой строкой ("now · waiting for the block"), и было
 * непонятно, почему рынок закрыт и когда будет результат.
 */
function mkNowBanner(m) {
  const now = Math.floor(Date.now() / 1000);
  const waiting = (m.status === 'open' && Number(m.bets_close_at) <= now) || m.status === 'locked';
  if (!waiting) return '';
  const ref = mkRef(m);
  const at = Number(m.resolve_after);
  const d = new Date(at * 1000);
  const hhmm = String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0') + ' UTC';
  const r = mkRules(m);
  const hours = r.challenge_secs ? Math.round(Number(r.challenge_secs) / 3600) : 48;
  const event = ref && (ref.src === 'ps' || ref.src === 'fd' || ref.src === 'espn') ? 'The match is being played.'
    : 'The outcome is not known yet.';
  const due = at > now
    ? `The result is posted at ${hhmm}, in <b class="mk-cd" data-until="${at}">${fmtCountdown(at - now)}</b>.`
    : 'The result is due now and appears here as soon as it is posted on chain.';
  // Киберспорт: счёт и трансляция идущего матча подставит mkFillLive из
  // каталога событий (раздел live), когда тот загрузится.
  // Какая команда - YES: шаблон t1/t2 из спецификации рынка.
  const yesTeam = ref && (ref.tpl === 't1' || ref.tpl === 't2') ? ref[ref.tpl] : '';
  const live = ref && ref.src === 'ps' && ref.m
    ? ` data-ps="${mktEsc(ref.g || '')}:${mktEsc(ref.m)}"${yesTeam ? ` data-yes="${mktEsc(yesTeam)}"` : ''}` : '';
  return `<section class="mk2-now" style="--c:${catRgb(m.category)}"${live}>
    <i class="dot"></i>
    <div class="mk2-now-tx"><b>Predictions are closed. ${event}</b>
      <span class="mk2-now-score" hidden></span>
      <p>${due} After that anyone can challenge it for ${hours} hours, then winners collect.</p></div>
    <a class="mk2-watch" target="_blank" rel="noopener" hidden><i></i>Watch live</a>
  </section>`;
}

/**
 * Счёт матча PandaScore: идущего - со счётом и трансляцией, сыгранного - с
 * победителем. Итог на цепи появляется только в resolve_after, а матч
 * обычно кончается раньше, и без этого экран до того момента молчал.
 * Источники по порядку: каталог (esports.live, esports.recent), а если там
 * матча нет - сам матч по номеру (oracle-events /esmatch): список "past"
 * у PandaScore для CS2 отдавал не все сыгранные матчи (15.11.2026).
 * Матч: { id, status, home, away, score: [h, a], winner: 'home'|'away'|null, bo, stream }.
 */
function mkFillLive() {
  const box = document.querySelector('#markets-list .mk2-now[data-ps]');
  if (!box || typeof window.mkCatalogLoad !== 'function') return;
  const [g, id] = box.dataset.ps.split(':');
  const paint = (x, done) => {
    if (!x || !x.home || !x.away || !document.body.contains(box)) return;
    const sc = box.querySelector('.mk2-now-score');
    const logo = (t) => (mkEsOk(t.logo) ? `<img src="${t.logo}" alt="" width="28" height="28" loading="lazy">` : '');
    const has = Array.isArray(x.score) && x.score.length === 2 && x.score.every((v) => v != null);
    const yesId = box.dataset.yes || '';
    const sideOf = (t) => (yesId && t.id != null ? (String(t.id) === yesId ? 'YES' : 'NO') : '');
    const tag = (t) => (sideOf(t) ? `<i class="sd ${sideOf(t) === 'YES' ? 'y' : 'n'}">${sideOf(t)}</i>` : '');
    // Сыгран: победитель - в плашке "Winner", проигравший бледнее. Одного
    // зелёного цвета у имени было мало, чтобы сразу понять, кто выиграл.
    const st = (side) => (done && x.winner ? (x.winner === side ? ' won' : ' lost') : '');
    const badge = (side) => (done && x.winner === side ? '<span class="win">Winner</span>' : '');
    sc.innerHTML = `<span class="t h${st('home')}">${logo(x.home)}<b>${mktEsc(x.home.name)}</b>${tag(x.home)}${badge('home')}</span>`
      + `<span class="s">${has ? `${Number(x.score[0])} : ${Number(x.score[1])}` : 'vs'}</span>`
      + `<span class="t a${st('away')}">${badge('away')}${tag(x.away)}<b>${mktEsc(x.away.name)}</b>${logo(x.away)}</span>`
      + (x.bo ? `<em>best of ${Number(x.bo)}</em>` : '');
    sc.hidden = false;
    const a = box.querySelector('.mk2-watch');
    const head = box.querySelector('b');
    if (done) {
      a.hidden = true;
      box.classList.add('over');
      const w = x.winner === 'home' ? x.home : x.winner === 'away' ? x.away : null;
      const score = has ? ` ${Math.max(x.score[0], x.score[1])}:${Math.min(x.score[0], x.score[1])}` : '';
      const side = w ? sideOf(w) : '';
      if (head) {
        head.innerHTML = w
          ? `Match over: ${mktEsc(w.full || w.name)} won${score}.`
            + (x.forfeit ? ' Decided by forfeit: the market is expected to be voided.'
              : side ? ` Expected result: <span class="exp ${side === 'YES' ? 'y' : 'n'}">${side}</span>` : '')
          : 'Predictions are closed. The match is over.';
      }
      return;
    }
    if (x.stream && /^https:\/\//.test(x.stream)) { a.href = x.stream; a.hidden = false; }
    if (head) head.textContent = 'Predictions are closed. The match is live now.';
  };
  window.mkCatalogLoad().then(async (cat) => {
    const es = (cat && cat.esports) || {};
    const pick = (list) => list && (list[g] || []).find((q) => String(q.id) === String(id));
    const live = pick(es.live);
    if (live) return paint(live, false);
    const rec = pick(es.recent);
    if (rec) return paint(rec, true);
    if (!/^\d{1,9}$/.test(id)) return;
    const r = await fetch(`${MK_EVENTS}/esmatch?id=${id}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return;
    const x = await r.json();
    if (x.status === 'running') paint(x, false);
    else if (x.status === 'finished') paint(x, true);
  }).catch(() => {});
}

/** Запись резолвера человеческим языком. PandaScore пишет "winner NAVI
 *  Junior, series 2-0; t1 yes" - это служебная строка, а не текст для людей. */
function mkReadingText(m) {
  const r = String(m.reading || '');
  const ps = r.match(/winner\s+([^,;]+?),\s*series\s+(\d+\s*-\s*\d+)/i);
  if (ps) return `${ps[1].trim()} won the series ${ps[2].replace(/\s+/g, '')}`;
  return r.replace(/;\s*t\d+\s+(yes|no)\s*$/i, '').replace(/^PandaScore match \d+:\s*/i, '').trim();
}

/** Киберспорт: обе команды с логотипами, победитель выделен, счёт серии. */
/**
 * Кто с кем и кто победил - карточкой для любого спорта, а не строкой
 * керпера ("ESPN NBA event ...: LAL at PHX, final 123-131 ..."). Данные - из
 * записи керпера (m.reading) и ссылки рынка (spec.param), поэтому работает и
 * для уже рассчитанных рынков. Нечего разобрать - пусто, и карточка покажет
 * строку керпера, как раньше.
 * Возвращает { l, r, win: 'l'|'r'|null, center, note }; l и r - { name, logo, score }.
 */
function mkResultMatch(m, ref) {
  if (!ref) return null;
  const rd = String(m.reading || '');
  const tail = rd.match(/;\s*([a-z0-9_]+)\s+(yes|no)\s*$/i);
  const q = String(m.question || '');
  const byScore = (x, y) => (x > y ? 'l' : y > x ? 'r' : null);

  // Киберспорт (PandaScore): слева t1, справа t2.
  if (ref.src === 'ps' && ref.t1 && ref.t2) {
    const w = rd.match(/winner\s+([^,;]+?),\s*series\s+(\d+)\s*-\s*(\d+)/i);
    if (!w || !tail || !/^t[12]$/i.test(tail[1])) return null;
    const yesIsT1 = tail[1].toLowerCase() === 't1';
    const t1won = yesIsT1 === (tail[2].toLowerCase() === 'yes');
    // В вопросе первой стоит команда YES, логотипы - в порядке t1/t2.
    const qq = q.match(/^Will\s+(.+?)\s+beat\s+(.+?)\?/i);
    const yesName = qq ? qq[1] : 'YES team', noName = qq ? qq[2] : 'NO team';
    // Счёт серии в записи - в порядке PandaScore; победителю - большее число.
    const hi = Math.max(Number(w[2]), Number(w[3])), lo = Math.min(Number(w[2]), Number(w[3]));
    mkEsWant(ref.t1, ref.t2);
    const logo = (id) => (mkEsOk(MK_ES_LOGOS[id]) ? MK_ES_LOGOS[id] : '');
    return {
      l: { name: yesIsT1 ? yesName : noName, logo: logo(ref.t1), score: t1won ? hi : lo, team: ref.t1 },
      r: { name: yesIsT1 ? noName : yesName, logo: logo(ref.t2), score: t1won ? lo : hi, team: ref.t2 },
      win: t1won ? 'l' : 'r',
    };
  }

  // NBA, NHL (ESPN): "AWAY at HOME, final H-A, winner X" или "regulation H-A".
  // Слева гости, справа хозяева - как пишут "LAL at PHX".
  if (ref.src === 'espn' && ref.lg !== 'ufc' && mkOwn(MK_ESPN_PATH, ref.lg)) {
    const x = rd.match(/:\s*([A-Za-z0-9]+)\s+at\s+([A-Za-z0-9]+),\s*(final|regulation)\s+(\d+)\s*-\s*(\d+)/i);
    if (!x) return null;
    const hs = Number(x[4]), as = Number(x[5]);
    // Полные названия - из вопроса, если он в одной из привычных форм.
    let aw = x[1].toUpperCase(), hm = x[2].toUpperCase();
    let qq = q.match(/^Will (?:the )?(.+?) win at (?:the )?(.+?)(?:,| in regulation)?\?/i);
    if (qq) { aw = qq[1]; hm = qq[2]; }
    else if ((qq = q.match(/^Will (?:the )?(.+?) beat (?:the )?(.+?)(?:,| in regulation)?\?/i))) { hm = qq[1]; aw = qq[2]; }
    else if ((qq = q.match(/^Will (.+?) at (.+?) (?:score|have) over/i))) { aw = qq[1]; hm = qq[2]; }
    const lg = ref.lg;
    const lg2 = (ab) => (/^[a-z]{2,4}$/.test(ab || '') ? `https://a.espncdn.com/i/teamlogos/${lg}/500/${ab}.png` : '');
    const total = rd.match(/(\d+)\s+(?:goals\s+)?vs line\s+([\d.]+)/i);
    const reg = /regulation/i.test(x[3]);
    return {
      l: { name: aw, logo: lg2(ref.a), score: as },
      r: { name: hm, logo: lg2(ref.h), score: hs },
      win: byScore(as, hs),
      center: reg && hs === as ? 'Tied after regulation' : '',
      note: (reg ? 'Regulation time' : 'Final score') + (total ? ` · total ${total[1]} vs line ${total[2]}` : ''),
    };
  }

  // Футбол (football-data.org): "HOME h-a AWAY in regular time".
  if (ref.src === 'fd') {
    const x = rd.match(/:\s*(.+?)\s+(\d+)\s*-\s*(\d+)\s+(.+?)\s+in regular time/i);
    if (!x) return null;
    const hs = Number(x[2]), as = Number(x[3]);
    const cr = (id) => (/^\d+$/.test(id || '') ? `https://crests.football-data.org/${id}.png` : '');
    const goals = rd.match(/(\d+)\s+goals vs line\s+([\d.]+)/i);
    return {
      l: { name: x[1], logo: cr(ref.h), score: hs },
      r: { name: x[4], logo: cr(ref.a), score: as },
      win: byScore(hs, as),
      center: hs === as ? 'Draw' : '',
      note: 'Regular time, 90 minutes' + (goals ? ` · ${goals[1]} goals vs line ${goals[2]}` : ''),
    };
  }

  // UFC (ESPN): "winner <имя>; home_win yes". Бойцы - из вопроса "Will A beat B?",
  // A - тот, на кого рынок (a1 при home_win, a2 при away_win).
  if (ref.src === 'espn' && ref.lg === 'ufc') {
    const w = rd.match(/winner\s+([^;]+?)\s*;/i);
    const qq = q.match(/^Will\s+(.+?)\s+beat\s+(.+?)\?/i);
    if (!w || !qq || !tail) return null;
    const yesIsA1 = tail[1] === 'home_win';
    const n1 = yesIsA1 ? qq[1] : qq[2], n2 = yesIsA1 ? qq[2] : qq[1];
    const yesWon = tail[2].toLowerCase() === 'yes';
    const a1won = yesIsA1 === yesWon;
    const shot = (id) => (/^\d+$/.test(id || '') ? `https://a.espncdn.com/i/headshots/ufc/players/full/${id}.png` : '');
    return {
      l: { name: n1, logo: shot(ref.a1), score: null },
      r: { name: n2, logo: shot(ref.a2), score: null },
      win: a1won ? 'l' : 'r',
      center: 'vs',
    };
  }
  return null;
}

function mkResultTeams(m, ref) {
  const x = mkResultMatch(m, ref);
  if (!x) return '';
  const ini = (n) => mktEsc(String(n || '?').replace(/^the\s+/i, '').split(/\s+/).map((w) => w[0]).join('').slice(0, 3).toUpperCase());
  const img = (t) => (t.logo
    ? `<img src="${mktEsc(t.logo)}" alt="" width="56" height="56" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('i'),{className:'ph',textContent:this.dataset.ini}))" data-ini="${ini(t.name)}">`
    : `<i class="ph"${t.team ? ` data-team="${mktEsc(t.team)}"` : ''}>${t.team ? '' : ini(t.name)}</i>`);
  const side = (t, k) => `<div class="tm${x.win === k ? ' won' : x.win ? ' lost' : ''}">${img(t)}<b>${mktEsc(t.name)}</b>${x.win === k ? '<em>Winner</em>' : ''}</div>`;
  const hasScore = x.l.score != null && x.r.score != null;
  const mid = hasScore
    ? `<div class="sc"><span>${Number(x.l.score)}</span><i>:</i><span>${Number(x.r.score)}</span>${x.center ? `<small>${mktEsc(x.center)}</small>` : ''}</div>`
    : `<div class="sc vs"><span>${mktEsc(x.center || 'vs')}</span></div>`;
  return `<div class="mk2-result-teams">${side(x.l, 'l')}${mid}${side(x.r, 'r')}</div>`
    + (x.note ? `<p class="mk2-result-note">${mktEsc(x.note)}</p>` : '');
}

/**
 * Итог рынка, когда результат уже записан: что случилось, какой исход и
 * когда выплаты. Раньше это была жёлтая плашка "Verifying · expected YES" с
 * технической строкой резолвера, и было непонятно, закончился рынок или нет.
 */
function mkResultCard(m) {
  if (m.status !== 'proposed' && m.status !== 'settled') return '';
  const yes = !!m.outcome;
  const final = m.status === 'settled';
  const what = mkReadingText(m);
  const ref = mkRef(m);
  const src = (ref && MK_SRC_NAME[ref.src]) || '';
  const r = mkRules(m);
  const ends = Number(m.proposed_at) + Number(r.challenge_secs || 0);
  const now = Math.floor(Date.now() / 1000);
  const hours = r.challenge_secs ? Math.round(Number(r.challenge_secs) / 3600) : 48;
  const steps = [
    ['Result posted', 'done'],
    [final ? 'Not disputed' : ends > now ? `Dispute window · ${cd(ends)} left` : 'Dispute window closing', final ? 'done' : 'now'],
    [final ? 'Winners collect' : 'Payouts open', final ? 'done' : ''],
  ];
  return `<section class="mk2-result ${yes ? 'y' : 'n'}${final ? ' final' : ''}" style="--c:${catRgb(m.category)}">
    <div class="mk2-result-top">
      <span class="mk2-result-tag">${final ? 'Final result' : 'Result posted'}</span>
      <span class="mk2-result-out">${yes ? 'YES' : 'NO'}</span>
    </div>
    ${mkResultTeams(m, ref) || (what ? `<h2>${mktEsc(what)}</h2>` : '')}
    <div class="mk2-result-steps">${steps.map(([t, st]) => `<span class="${st}"><i></i>${t}</span>`).join('')}</div>
    <p>${final
      ? 'The result is final. Everyone who called it right can collect their payout below.'
      : `Payouts open when the window closes. Until then anyone who thinks the result is wrong can dispute it with a bond; if nobody does within ${hours} hours, ${yes ? 'YES' : 'NO'} is final.`}
      ${src ? `<span class="src">Source: ${mktEsc(src)}${ref && ref.m ? ` · match ${mktEsc(ref.m)}` : ''}</span>` : ''}</p>
  </section>`;
}

/** Две крупные стороны закрытого рынка с множителем выплаты. */
function mkSidesClosed(m, pct) {
  const side = (isYes) => {
    const st = sideState(m, isYes);
    const mult = payoutMultiplier(m, isYes);
    const pot = Number(isYes ? m.pot_yes : m.pot_no);
    return `<div class="mk2-side ${isYes ? 'y' : 'n'} ${st}">
      <span class="k">${isYes ? 'YES' : 'NO'}${st === 'won' ? ' · won' : st === 'lost' ? ' · lost' : ''}</span>
      <span class="p">${isYes ? pct : 100 - pct}<small>%</small></span>
      <span class="s">${fmtLunc(pot)} LUNC · ${playersText(isYes ? m.bettors_yes : m.bettors_no)}${
        mult && pot && m.status !== 'void' && m.status !== 'settled' ? ` · pays ×${mult.toFixed(2)}` : ''}</span>
    </div>`;
  };
  return `<div class="mk2-sides">${side(true)}${side(false)}</div>`;
}

/** Ваша позиция: ставки, что получите при каждом исходе, кнопка выплаты. */
function mkPositionPanel(m, pos) {
  if (!pos || (!Number(pos.yes) && !Number(pos.no))) return '';
  const yes = Number(pos.yes), no = Number(pos.no);
  const won = m.status === 'settled' && Number(m.outcome ? pos.yes : pos.no) > 0;
  const canClaim = (m.status === 'settled' && won) || m.status === 'void';
  const line = [yes ? `<span><b>${fmtLunc(yes)}</b> LUNC on <em class="y">YES</em></span>` : '',
    no ? `<span><b>${fmtLunc(no)}</b> LUNC on <em class="n">NO</em></span>` : ''].filter(Boolean).join('');
  let outcomes = '';
  // Исход записан: вместо "если YES / если NO" - что выходит по этому исходу.
  if (m.status === 'proposed') {
    const mine = Number(m.outcome ? pos.yes : pos.no);
    const ends = Number(m.proposed_at) + Number(mkRules(m).challenge_secs || 0);
    outcomes = mine
      ? `<div class="mk2-pos-verdict y">You called it right. <b>${fmtLunc(pos.payout || 0)} LUNC</b> is yours, about ${netLunc(pos.payout || 0)} after the ${taxPct()}% network tax.</div>`
      : `<div class="mk2-pos-verdict n">This result means no payout for your ${m.outcome ? 'NO' : 'YES'} call.</div>`;
    const btnWait = mine ? `<div class="mk2-pos-wait">Collect opens in ${cd(ends)}</div>` : '';
    return `<section class="mk2-pos">
      <span class="lbl">Your position</span>
      <div class="mk2-pos-line">${line}</div>
      ${outcomes}${btnWait}
    </section>`;
  }
  if (m.status !== 'settled' && m.status !== 'void') {
    const my = payoutMultiplier(m, true) || 0, mn = payoutMultiplier(m, false) || 0;
    const ifYes = yes * my, ifNo = no * mn, staked = yes + no;
    const row = (label, got, cls) => {
      const d = got - staked;
      return `<div class="row"><span>${label}</span><b class="${d >= 0 ? 'y' : 'n'}">${
        got ? '≈ ' + fmtLunc(got) + ' LUNC' : 'nothing back'} <small>(${d >= 0 ? '+' : '−'}${fmtLunc(Math.abs(d))})</small></b></div>`;
    };
    outcomes = `<div class="mk2-pos-out">${row('If YES', ifYes)}${row('If NO', ifNo)}
      <p>Estimate from the current pool after fees on the losing side, before the ${taxPct()}% network tax.</p></div>`;
  }
  const pay = Number(pos.payout) && !pos.claimed
    ? `<div class="mk2-pos-pay">Pays <b>${fmtLunc(pos.payout)} LUNC</b>, about ${netLunc(pos.payout)} after the ${taxPct()}% network tax${
        m.status === 'proposed' ? ', once the challenge window closes' : ''}</div>` : '';
  const btn = pos.claimed
    ? `<div class="mk2-pos-done">${m.status === 'void' ? 'Refunded' : 'Collected'} ✓</div>`
    : canClaim
      ? `<button onclick="submitClaim()" class="mk2-claim" type="button">${m.status === 'void' ? 'Take the refund' : 'Collect'} &rarr;</button>`
      : m.status === 'settled' ? '' : '<div class="mk2-pos-wait">Collect opens when the market settles</div>';
  return `<section class="mk2-pos">
    <span class="lbl">Your position</span>
    <div class="mk2-pos-line">${line}</div>
    ${outcomes}${pay}${btn}
  </section>`;
}

/** Витрина: один рынок - как раньше; несколько продвинутых - карусель. */
function mkFeatured(feats) {
  if (feats.length < 2) return featuredCard(feats[0]);
  return `<div class="mk-rot">`
    + feats.map((m, i) => `<div class="mk-rot-slide${i ? '' : ' on'}">${featuredCard(m)}</div>`).join('')
    + `<div class="mk-rot-bar" role="tablist" aria-label="Promoted markets">`
    + feats.map((m, i) => `<button type="button" role="tab" aria-label="Promoted market ${i + 1} of ${feats.length}">`
      + `<span class="track"><i></i></span></button>`).join('')
    + `</div></div>`;
}

/** Карусель витрины. Шаг задаёт анимация заполнения сегмента (7 с): кончилась -
 *  следующий слайд. Наведение ставит анимацию на паузу, а с ней и листание.
 *  Кто просил меньше движения - анимации нет, листание только кликом. */
function mkStartCarousel(root) {
  const rot = root && root.querySelector('.mk-rot');
  if (!rot) return;
  const slides = rot.querySelectorAll('.mk-rot-slide');
  const segs = rot.querySelectorAll('.mk-rot-bar button');
  let i = 0;
  const go = (n) => {
    i = (n + slides.length) % slides.length;
    slides.forEach((s, k) => s.classList.toggle('on', k === i));
    segs.forEach((b, k) => {
      b.classList.remove('on');
      b.classList.toggle('done', k < i);
      b.setAttribute('aria-selected', String(k === i));
    });
    // Перезапуск заполнения: класс снят, кадр пересчитан, класс снова.
    void segs[i].offsetWidth;
    segs[i].classList.add('on');
  };
  segs.forEach((b, k) => {
    b.addEventListener('click', (e) => { e.stopPropagation(); go(k); });
    b.querySelector('i').addEventListener('animationend', () => { if (k === i) go(i + 1); });
  });
  go(0);
}

// ── Home: прямой эфир рынков ────────────────────────────────────────────────
//
// Открытые рынки на главной: продвинутые первыми и крупнее, дальше - по
// объёму пула и близости закрытия. Это и есть охват, за который платят.
// Пока раздел закрыт, блок виден только с ключом ?preview=1.
const MARKETS_LIVE = true;    // открыт 29 сентября 2026
function mkPublic() {
  if (MARKETS_LIVE) return true;
  try { return sessionStorage.getItem('mkPreview') === '1'; } catch (e) { return false; }
}

let mkPendingOpen = null;
// Each list render and each market open takes a number; a list render that
// finishes after a newer render or a market open drops its result instead of
// painting the list over the market.
let mkRenderSeq = 0;

// Direct link /markets/10 (through 404.html or a reload). Read while the
// script is parsed, before any DOMContentLoaded handler: the page restore in
// board.js opens Markets on DOMContentLoaded, and when the market data was
// already in hand its list render finished before this file's own handler
// had a chance to say which market to open - the link landed on the list.
let mkDeepSub = null;
try { mkDeepSub = sessionStorage.getItem('mkDeep'); sessionStorage.removeItem('mkDeep'); } catch (e) { /* без хранилища */ }
{
  const m = location.pathname.match(/^\/markets\/(\d+|create)$/);
  if (m) mkDeepSub = m[1];
  if (mkDeepSub && /^\d+$/.test(mkDeepSub)) mkPendingOpen = Number(mkDeepSub);
}

// ── адреса экранов раздела ─────────────────────────────────────────────────
// У Markets три экрана: список (/markets), рынок (/markets/6) и форма
// создания (/markets/create). Раньше адрес всегда был /markets: "Назад" в
// браузере уходил из раздела, ссылкой на рынок нельзя было поделиться, а
// открытая форма создания оставалась поверх рынка, открытого с главной.
let mkUrlMode = 'push';   // push | replace | none - для следующего mkUrl
function mkUrl(path) {
  const mode = mkUrlMode;
  mkUrlMode = 'push';
  if (mode === 'none' || !history.pushState || location.pathname === path) return;
  history[mode === 'replace' ? 'replaceState' : 'pushState']({ page: 'markets' }, '', path);
}
/** Спрятать форму создания, не трогая адрес: экран рынка или списка главнее. */
function mkHideCreate() {
  const c = document.getElementById('mk-create');
  const b = document.getElementById('mk-browse');
  if (c && c.style.display !== 'none') { c.style.display = 'none'; if (b) b.style.display = ''; }
}
/** "← All markets" на экране рынка. */
function mkBackToList(resolved) {
  renderMarkets(resolved);
  mkUrl('/markets');
}

/** С главной: перейти в раздел и открыть рынок, когда список отрисуется. */
function mkOpenFromHome(id) {
  mkPendingOpen = id || null;
  showPage('markets');
}

/** Карточка «создай рынок» на главной: слева предложение, справа живой
 *  пример - вопрос печатается, полоса YES/NO находит свой баланс. */
function hmCreateCard(alone) {
  return `
  <article class="hm-create${alone ? ' alone' : ''}" role="button" tabindex="0"
    onclick="hmCreateGo(event)" onkeydown="if(event.key==='Enter')hmCreateGo(event)">
    <div class="hc-copy">
      <span class="hc-eyebrow"><i></i>Your question &middot; settled on chain</span>
      <h4>Got a call on the future? <em>Make it a market.</em></h4>
      <p>Ask a yes or no question about Terra Classic, crypto, sport or the economy. People back a side,
        the chain settles it, and as the creator you earn <b>3%</b> of the losing side.</p>
      <div class="hc-cats"><span><img src="assets/img/icons/cat-terra.webp" alt="" loading="lazy">Terra Classic</span><span><img src="assets/img/icons/cat-crypto.webp" alt="" loading="lazy">Crypto</span><span><img src="assets/img/icons/cat-sport.webp" alt="" loading="lazy">Sport</span><span><img src="assets/img/icons/stat-tvl.webp" alt="" loading="lazy">Economy</span></div>
      <div class="hc-cta">
        <span class="hc-go">Create market <b aria-hidden="true">&rarr;</b></span>
        <a class="hc-browse" href="/markets" onclick="event.stopPropagation();mkOpenFromHome(0);return false">Browse markets</a>
      </div>
    </div>
    <div class="hc-demo" aria-hidden="true">
      <div class="hc-mk">
        <div class="hc-mk-top">
          <span class="hc-cat"><img class="hc-cat-i" src="assets/img/icons/cat-terra.webp" alt=""><b class="hc-cat-t">Terra Classic</b></span>
          <span class="hc-ends">Ends <b class="hc-ends-t">Mar 31</b></span>
        </div>
        <div class="hc-head"><span class="hc-orb"><img class="hc-orb-i" src="assets/img/icons/cat-terra.webp" alt=""></span>
          <div class="hc-q"><span class="hc-type"></span><i class="hc-caret"></i></div></div>
        <div class="hc-mid">
          <div class="hc-prob"><b><span class="hc-p">50</span>%</b><small>chance <em class="hc-d"></em></small></div>
          <svg class="hc-spark" viewBox="0 0 160 52" preserveAspectRatio="none">
            <defs><linearGradient id="hcSparkF" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stop-color="currentColor" stop-opacity=".32"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
            <path class="a" fill="url(#hcSparkF)" d=""/><path class="l" d=""/><circle class="dot" r="3" cx="-10" cy="-10"/>
          </svg>
        </div>
        <div class="hc-sides">
          <span class="hc-yes">Yes <b><span class="hc-py">50</span>%</b></span>
          <span class="hc-no">No <b><span class="hc-pn">50</span>%</b></span>
        </div>
        <div class="hc-toasts"></div>
        <div class="hc-mk-foot">
          <span class="hc-avs"><i></i><i></i><i></i><em>+<span class="hc-tr">0</span> traders</em></span>
          <span class="hc-vol"><b class="hc-v">0</b> LUNC vol.</span>
        </div>
      </div>
    </div>
  </article>`;
}
function hmCreateGo(e) {
  if (e) e.preventDefault();
  mkOpenFromHome(0);
  // форма создания открывается поверх раздела, когда он уже на экране
  setTimeout(() => { if (typeof window.openMarketCreate === 'function') window.openMarketCreate(); }, 350);
}
// Карточка «создай рынок» занимает весь остаток ряда после рынков; если
// остаток узкий (меньше двух колонок), уходит на свой ряд во всю ширину.
function hmCreateSpan(card) {
  const grid = card && card.parentNode;
  if (!grid) return;
  const cols = getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length || 1;
  const used = grid.querySelectorAll('.mkc').length + grid.querySelectorAll('.mkc.promo').length;
  const left = cols - (used % cols);
  card.style.gridColumn = left >= 2 && left < cols ? `span ${left}` : '1 / -1';
}
function hmCreateDemo(card) {
  if (!card || card._demo) return;
  card._demo = true;
  hmCreateSpan(card);
  if (window.ResizeObserver) new ResizeObserver(() => hmCreateSpan(card)).observe(card.parentNode);
  // Примеры, а не настоящие рынки: показывают, как будет выглядеть твой.
  const Q = [
    { q: 'Will LUNC reach $0.0001 by March?', cat: 'Terra Classic', ic: 'cat-terra', rgb: '245,197,66', p: 64, d: 6, vol: 182400, tr: 37, ends: 'Mar 31' },
    { q: 'Will BTC close above $50K on Friday?', cat: 'Crypto', ic: 'cat-crypto', rgb: '247,147,26', p: 41, d: -4, vol: 96500, tr: 22, ends: 'Fri' },
    { q: 'Will the v4.1 upgrade pass on chain?', cat: 'Governance', ic: 'g-scales', rgb: '168,85,247', p: 78, d: 11, vol: 240000, tr: 51, ends: 'Jan 15' },
    { q: 'Will Real Madrid win on Sunday?', cat: 'Sport', ic: 'cat-sport', rgb: '34,211,238', p: 55, d: 3, vol: 61000, tr: 18, ends: 'Sun' },
  ];
  const $ = (s2) => card.querySelector(s2);
  const typeEl = $('.hc-type'), mk = $('.hc-mk'), toasts = $('.hc-toasts');
  const line = $('.hc-spark .l'), area = $('.hc-spark .a'), dot = $('.hc-spark .dot');
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fmt = (v) => Math.round(v).toLocaleString('en-US');
  // случайная дорожка вероятности, которая приходит к pct
  function path(pct) {
    const N = 22, pts = [];
    let v = 50;
    for (let k = 0; k < N; k++) {
      const left = N - 1 - k;
      v += (pct - v) / Math.max(1, left) * 0.9 + (Math.random() - 0.5) * 9;
      v = Math.max(6, Math.min(94, k === N - 1 ? pct : v));
      pts.push([k * (160 / (N - 1)), v]);
    }
    // растянуть по высоте: иначе линия почти плоская
    const lo = Math.min(...pts.map((q) => q[1])), hi = Math.max(...pts.map((q) => q[1]));
    pts.forEach((q) => { q[1] = 46 - ((q[1] - lo) / Math.max(1, hi - lo)) * 40; });
    const d = pts.map((p2, k) => (k ? 'L' : 'M') + p2[0].toFixed(1) + ',' + p2[1].toFixed(1)).join(' ');
    return { d, a: d + ' L160,52 L0,52 Z', end: pts[N - 1] };
  }
  function tween(ms, f) {
    return new Promise((res) => {
      const t0 = performance.now();
      const step = (t) => { const k = Math.min(1, (t - t0) / ms); f(1 - Math.pow(1 - k, 3)); k < 1 ? requestAnimationFrame(step) : res(); };
      requestAnimationFrame(step);
    });
  }
  function show(x, k) {
    const p = Math.round(50 + (x.p - 50) * k);
    $('.hc-p').textContent = p; $('.hc-py').textContent = p; $('.hc-pn').textContent = 100 - p;
    $('.hc-v').textContent = fmt(x.vol * k); $('.hc-tr').textContent = Math.round(x.tr * k);
  }
  function toast(side, amt) {
    const w = 'terra1' + Math.random().toString(36).slice(2, 5) + '\u2026' + Math.random().toString(36).slice(2, 4);
    const t = document.createElement('div');
    t.className = 'hc-toast ' + (side ? 'y' : 'n');
    t.innerHTML = `<i></i><span>${w}</span>predicted<b>${side ? 'YES' : 'NO'}</b><em>+${amt} LUNC</em><small>just now</small>`;
    // одна строка ленты: старая уезжает вверх, новая приходит снизу
    [...toasts.children].forEach((o) => { o.classList.add('out'); setTimeout(() => o.remove(), 450); });
    toasts.append(t);
  }
  function setup(x) {
    mk.style.setProperty('--cat', x.rgb);
    mk.classList.toggle('lean-no', x.p < 50);
    $('.hc-cat-t').textContent = x.cat; $('.hc-ends-t').textContent = x.ends;
    // те же иконки категорий, что у рынков на сайте
    const src = 'assets/img/icons/' + x.ic + '.webp';
    $('.hc-cat-i').src = src; $('.hc-orb-i').src = src;
    const orb = $('.hc-orb'); orb.classList.remove('pop'); void orb.offsetWidth; orb.classList.add('pop');
    const d = $('.hc-d'); d.textContent = (x.d > 0 ? '\u25B2 ' : '\u25BC ') + Math.abs(x.d) + '%'; d.className = 'hc-d ' + (x.d > 0 ? 'up' : 'dn');
    const g = path(x.p);
    line.setAttribute('d', g.d); area.setAttribute('d', g.a);
    dot.setAttribute('cx', g.end[0]); dot.setAttribute('cy', g.end[1]);
    const L = line.getTotalLength ? line.getTotalLength() : 400;
    line.style.transition = 'none'; line.style.strokeDasharray = L; line.style.strokeDashoffset = L;
    area.style.opacity = 0; dot.style.opacity = 0;
    mk.classList.remove('ready');
    toasts.textContent = '';
    show(x, 0);
  }
  if (reduced) { const x = Q[0]; setup(x); typeEl.textContent = x.q; show(x, 1); line.style.strokeDashoffset = 0; area.style.opacity = 1; dot.style.opacity = 1; mk.classList.add('ready'); return; }
  let i = 0;
  const live = () => card.isConnected && !document.hidden
    && !!(document.getElementById('page-home') || { classList: { contains: () => false } }).classList.contains('active');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  (async function loop() {
    for (;;) {
      if (!card.isConnected) return;
      if (!live()) { await wait(1500); continue; }
      const x = Q[i++ % Q.length];
      setup(x);
      for (let k = 1; k <= x.q.length; k++) { typeEl.textContent = x.q.slice(0, k); await wait(34); }
      await wait(250);
      mk.classList.add('ready');
      void line.getBoundingClientRect();
      line.style.transition = 'stroke-dashoffset 1.6s cubic-bezier(.3,.7,.2,1)'; line.style.strokeDashoffset = 0;
      area.style.transition = 'opacity .8s ease .6s'; area.style.opacity = 1;
      setTimeout(() => { dot.style.opacity = 1; }, 1500);
      await tween(1600, (k) => show(x, k));
      toast(true, '25K'); await wait(1300);
      toast(x.p < 50, '10K'); await wait(1300);
      toast(true, '50K'); await wait(1800);
      for (let k = x.q.length; k >= 0; k -= 2) { typeEl.textContent = x.q.slice(0, k); await wait(12); }
      await wait(200);
    }
  })();
}

async function renderHomeMarkets() {
  const sec = document.getElementById('home-markets');
  const grid = document.getElementById('home-markets-grid');
  if (!sec || !grid) return;
  if (!mkPublic()) { sec.hidden = true; return; }
  let all;
  try {
    await loadProphecyConfig();
    all = await loadProphecyMarkets();
  } catch (e) {
    sec.hidden = true;
    return;
  }
  const now = Date.now() / 1000;
  const pot = (m) => Number(m.pot_yes) + Number(m.pot_no) + Number(m.boost || 0);
  // Живые рынки - все, что ещё не рассчитаны: принимают прогнозы, ждут
  // исхода, исход объявлен или оспорен. Раньше показывались только
  // принимающие прогнозы, и рынок пропадал с главной в момент закрытия
  // приёма, хотя самое интересное (исход) было впереди. Сначала те, куда
  // ещё можно войти.
  const isLive = (m) => m.status === 'open' || m.status === 'proposed' || m.status === 'disputed';
  const accepting = (m) => m.status === 'open' && Number(m.bets_close_at) > now;
  const open = all.filter(isLive);
  open.sort((a, b) => (Number(accepting(b)) - Number(accepting(a)))
    || (Number(!!b.promoted) - Number(!!a.promoted))
    || (pot(b) - pot(a)) || (Number(a.bets_close_at) - Number(b.bets_close_at)));
  const shown = open.slice(0, 8);
  const count = document.getElementById('home-markets-count');
  // Главная не должна ломаться из-за одного странного рынка: при ошибке
  // блок просто прячется.
  try {
    // Мало рынков - рядом карточка «создай свой» на остаток ряда, чтобы
    // ряд не стоял полупустым и людям было куда нажать.
    grid.innerHTML = shown.map((m) => marketCard(m).replace(`openProphecyMarket(${m.id})`, `mkOpenFromHome(${m.id})`)).join('')
      + (shown.length < 4 ? hmCreateCard(!shown.length) : '');
    hmCreateDemo(grid.querySelector('.hm-create'));
  } catch (e) {
    sec.hidden = true;
    return;
  }
  const nAcc = open.filter(accepting).length;
  if (count) count.textContent = open.length
    ? (nAcc ? `${nAcc} open` : '') + (open.length > nAcc ? `${nAcc ? ' · ' : ''}${open.length - nAcc} awaiting outcome` : '')
    : '';
  sec.hidden = false;
}

(function () {
  const run = () => {
    renderHomeMarkets();
    setInterval(() => {
      const home = document.getElementById('page-home');
      if (home && home.classList.contains('active')) renderHomeMarkets();
    }, 60000);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();
})();

/** One broken market must not take the whole list down with it: the error
 *  used to reach the global handler and show "Chain unavailable" (MKT-02). */
function mkSafeCard(fn, m) {
  try { return fn(m); } catch (e) {
    console.error('[markets] could not render market', m && m.id, e);
    return `<article class="mkc"><div class="mk-plain">Market #${Number(m && m.id) || '?'} could not be displayed.</div></article>`;
  }
}
function marketCard(m) { return mkSafeCard(marketCardRaw, m); }
function featuredCard(m) { return mkSafeCard(featuredCardRaw, m); }

function marketCardRaw(m, big) {
  const yes = Number(m.pot_yes), no = Number(m.pot_no), total = yes + no;
  const pct = total ? Math.round((yes / total) * 100) : 50;
  const accepting = m.status === 'open' && timeLeft(m.bets_close_at);
  const note = m.ruling ? `Court decision: ${mktEsc(rulingText(m.ruling))}`
    : m.reading && m.status === 'disputed' ? `Disputed reading: ${mktEsc(m.reading)}`
      : m.reading && m.status === 'proposed' ? `Posted reading, still open to dispute: ${mktEsc(m.reading)}`
        : m.reading ? mktEsc(m.reading) : '';
  return `
  <article class="mkc mk2c${big ? ' big' : ''}${m.promoted ? ' promo' : ''}" style="--c:${catRgb(m.category)}" onclick="openProphecyMarket(${m.id})">
    <div class="mk2-head">
      ${mkOrb(m)}
      <div class="mk2-titles">
        ${mkCrumb(m)}
        <h4>${mktEsc(m.question)}</h4>
      </div>
    </div>
    ${bonusChip(m)}
    ${big && note ? `<p class="mk2-note">${note}</p>` : ''}
    ${accepting ? oddsBlock(m) : mkGauge(m, pct)}
    ${mkFoot(m)}
  </article>`;
}

/** Витрина: тот же рынок, крупнее. */
function featuredCardRaw(m) { return marketCardRaw(m, true); }


function emptyPanel(text, sub) {
  return `<div style="border:1px solid var(--border);border-radius:16px;background:var(--surface);
    padding:40px 24px;text-align:center;">
    <div style="font-family:'Rajdhani',sans-serif;font-weight:700;font-size:20px;margin-bottom:8px;">${text}</div>
    <div style="font-size:13.5px;color:var(--muted);max-width:52ch;margin:0 auto;line-height:1.6;">${sub}</div>
  </div>`;
}

// Фильтр по разделу и поиск по тексту списка рынков.
const MK_GROUPS = {
  terra: ['economy', 'governance', 'protocol', 'validators', 'network', 'community', 'chain'],
  crypto: ['crypto'],
  sport: ['sport'],
  esports: ['esports'],
  world: ['macro', 'world', 'politics'],
};
let mkFilter = { group: 'all', q: '' };
function mkMatchesFilter(m) {
  if (mkFilter.group !== 'all' && !(MK_GROUPS[mkFilter.group] || []).includes(m.category)) return false;
  const q = mkFilter.q.trim().toLowerCase();
  if (!q) return true;
  const ref = mkRef(m);
  const hay = [m.question, m.category, m.creator, ref ? mkRefSym(ref) : '', m.spec && m.spec.metric].join(' ').toLowerCase();
  return q.split(/\s+/).every((w) => hay.includes(w));
}
function mkSetGroup(btn, g) {
  mkFilter.group = g;
  document.querySelectorAll('#mkGroups button').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
  renderMarkets(mkLastResolved);
}
let mkSearchT = 0;
function mkSearch(v) {
  mkFilter.q = v;
  clearTimeout(mkSearchT);
  mkSearchT = setTimeout(() => renderMarkets(mkLastResolved), 250);
}

async function renderMarkets(resolved) {
  mkLastResolved = !!resolved;
  // Вкладки нужны списку. Возвращаясь из рынка, подсвечиваем ту, что открыта.
  const mkTabsEl = document.getElementById('mkTabs');
  mkListChrome(true);
  if (mkTabsEl) {
    mkTabsEl.style.display = '';
    mkTabsEl.querySelectorAll('button').forEach((b, i) => {
      b.setAttribute('aria-pressed', String(i === (resolved ? 1 : 0)));
    });
  }
  const host = document.getElementById('markets-list');
  if (!host) return;
  openMarketId = null;
  const seq = ++mkRenderSeq;

  if (!PROPHECY_CONTRACT) {
    host.innerHTML = emptyPanel('Opening soon',
      'Prediction markets fix a metric, a threshold and a block height before the first prediction, ' +
      'so anyone can recompute the answer. The operator posts the outcome; the contract does not ' +
      'read the chain itself.');
    return;
  }

  // Контракт помечен в цепочке как TEST, admin и resolver - один кошелёк.
  // Пока это так, интерфейс обязан говорить об этом прямо.
  const TEST_BANNER = `
    <div class="mk2-beta">
      <span class="tag">${COURT_CONTRACT && !PROPHECY_TESTNET ? 'BETA' : 'TEST'}</span>
      <span class="txt">${COURT_CONTRACT
        ? (PROPHECY_TESTNET
          ? 'TEST deployment on rebel-2. Outcomes are posted by the operator and can be disputed; amounts are capped.'
          : 'Outcomes come from the chain or from the source named in each market, and anyone can dispute one in the council court. Caps apply while the section is new.')
        : 'TEST deployment. Outcomes are posted by the operator, not computed by the contract. Amounts are capped.'}</span>
    </div>`;

  host.innerHTML = '<div style="color:var(--muted);font-size:13px;padding:20px;">Loading markets…</div>';
  try {
    await loadProphecyConfig();
    const all = await loadProphecyMarkets();
    renderMarketStats(all);
    if (seq !== mkRenderSeq) return;   // a newer render or a market open took over
    const live = ['open', 'locked', 'proposed', 'disputed'];
    const list = all.filter((m) => (resolved ? !live.includes(m.status) : live.includes(m.status)))
      .filter(mkMatchesFilter);
    // Свежие сверху: у открытых интереснее ближайшие к закрытию, у закрытых -
    // последние рассчитанные.
    list.sort((a, b) => (resolved ? b.id - a.id : a.bets_close_at - b.bets_close_at));
    // Первым идёт продвинутый рынок, а если такого нет - ближайший к
    // закрытию: список уже отсортирован. Один рынок на всю ширину, потому
    // что сетка из одной колонки выглядит как ошибка вёрстки.
    // Витрина - все продвинутые по очереди, а без них - ближайший к
    // закрытию. В сетке продвинутые не повторяются; среди открытых
    // продвинутые идут первыми (сортировка стабильная).
    // В карусели только рынки с открытым приёмом: так все слайды одного
    // вида, а продвинутый рынок, который ждёт исхода, уходит в сетку.
    const nowS = Date.now() / 1000;
    const promos = resolved ? [] : list.filter((m) => m.promoted
      && m.status === 'open' && Number(m.bets_close_at) > nowS);
    // Витрина во всю ширину - только для продвинутых рынков. Обычные идут
    // сеткой: раньше первый рынок всегда растягивался на всю ширину, и до
    // остальных нужно было листать.
    const feats = promos;
    const rest = list.filter((m) => !feats.includes(m));
    if (!resolved) rest.sort((a, b) => Number(!!b.promoted) - Number(!!a.promoted));
    const featHtml = feats.length ? mkFeatured(feats) : '';
    const grid = featHtml
      + (rest.length ? `<div class="mk-list mk2-cards">${rest.map(marketCard).join('')}</div>` : '');
    host.innerHTML = TEST_BANNER + (list.length
      ? grid
      : (mkFilter.q || mkFilter.group !== 'all')
        ? emptyPanel('Nothing matches', 'Try another word or section, or open this market yourself.')
        : emptyPanel(resolved ? 'Nothing settled yet' : 'No open markets',
          resolved ? 'Settled and voided markets will be listed here with their readings.'
                   : 'Be the first to open one.'))
      + (resolved && all.capped
        ? `<p style="color:var(--muted);font-size:13px;margin:14px 2px 0;">Showing the latest ${list.length.toLocaleString('en-US')} settled and voided markets. Older ones stay on chain and open by their number.</p>`
        : '');
    mkStartCarousel(host);
    if (mkPendingOpen) {
      const id = mkPendingOpen;
      mkPendingOpen = null;
      // Раздел уже записал /markets в историю - заменить, а не добавить.
      // Переход по истории (popstate) адрес уже выставил - не трогать.
      if (mkUrlMode !== 'none') mkUrlMode = 'replace';
      openProphecyMarket(id);
    }
  } catch (e) {
    if (seq !== mkRenderSeq) return;
    host.innerHTML = emptyPanel('Chain unavailable',
      'Could not read the markets contract. This is a node problem, not a market problem - try again shortly.');
  }
}

// ── переключение вкладок ────────────────────────────────────────────────────

function switchBoardTab(tab) {
  boardTab = tab;
  ['markets', 'questions', 'resolved'].forEach((t) => {
    const pane = document.getElementById(`board-pane-${t}`);
    const btn = document.getElementById(`board-tab-${t}`);
    if (pane) pane.style.display = t === tab ? 'block' : 'none';
    if (btn) btn.classList.toggle('active', t === tab);
  });

  // Заголовок и кнопка принадлежат вкладке, а не странице: одно действие,
  // меняется только то, что именно создаётся.
  const title = document.getElementById('board-title');
  const btn = document.getElementById('board-action');
  if (title) {
    title.innerHTML = tab === 'questions' ? 'COMMUNITY <em>BOARD</em>'
      : tab === 'markets' ? 'Prediction Markets' : 'Settled';
  }
  if (btn) {
    btn.textContent = tab === 'questions' ? 'Ask a question' : 'Open a market';
    btn.onclick = tab === 'questions'
      ? () => showPage('ask')
      : () => mkToast('Market creation opens with the contract launch.');
    btn.style.display = tab === 'resolved' ? 'none' : '';
  }

  if (tab === 'markets') renderMarkets(false);
  if (tab === 'resolved') renderMarkets(true);
}

window.switchBoardTab = switchBoardTab;
window.renderMarkets = renderMarkets;
window.openProphecyMarket = openProphecyMarket;
window.setBetSide = setBetSide;
window.updateBetCalc = updateBetCalc;
window.submitBet = submitBet;
window.submitClaim = submitClaim;

// ── экран одного рынка ──────────────────────────────────────────────────────

/** Блок проверки: спецификация плюс готовая команда. Строится из полей
 *  рынка, поэтому показывает ровно то условие, на которое ставили люди. */
/** Техническая часть: ровно то условие, на которое ставили люди, плюс
 *  готовая команда. Живёт внутри спойлера - нужна проверяющему, а не
 *  каждому, кто открыл рынок. */
function verifyBlock(m) {
  const ref = mkRef(m);
  if (ref && ref.src === 'ps' && /^\d+$/.test(ref.m || '')) {
    return `
      <pre>${mktEsc('curl -s -H "Authorization: Bearer <your free token>" https://api.pandascore.co/matches/' + ref.m)}</pre>
      <div class="mk-plain">The answer holds <code>status</code>, <code>winner_id</code>, <code>forfeit</code> and the series score in
        <code>results</code>. A free token is available at pandascore.co.</div>`;
  }
  if (ref && ref.src === 'fred') {
    const series = String(ref.ev || '').indexOf('fomc') === 0 ? 'DFEDTARU' : 'CPIAUCNS';
    return `
      <div class="mk-plain">${mktEsc(m.spec.criterion)}</div>
      <div class="mk-plain"><a href="https://fred.stlouisfed.org/series/${series}" target="_blank" rel="noopener">Open ${series} on FRED</a></div>`;
  }
  if (ref && ref.src === 'espn' && ref.lg === 'ufc' && /^\d{8}$/.test(ref.d || '')) {
    return `
      <pre>${mktEsc('curl -s "https://site.api.espn.com/apis/site/v2/sports/mma/ufc/scoreboard?dates=' + ref.d + '"')}</pre>
      <div class="mk-plain">Find event <code>${mktEsc(ref.ev)}</code>, bout <code>${mktEsc(ref.b)}</code>: each fighter has
        <code>winner</code>, and the bout has a <code>status</code>.</div>`;
  }
  if (ref && ref.src === 'espn' && mkOwn(MK_ESPN_PATH, ref.lg) && /^\d+$/.test(ref.ev || '')) {
    return `
      <pre>${mktEsc('curl -s "https://site.api.espn.com/apis/site/v2/sports/' + mkOwn(MK_ESPN_PATH, ref.lg) + '/summary?event=' + ref.ev + '"')}</pre>
      <div class="mk-plain">In the answer, <code>header.competitions[0]</code> holds the status, each team's
        <code>score</code>, <code>winner</code> and <code>linescores</code> by period.
        ${ref.lg === 'nhl' ? 'Regulation is the sum of the first three periods.' : 'The final score includes overtime.'}</div>`;
  }
  if (ref && ref.src === 'fd') {
    return `
      <pre>${mktEsc('curl -s -H "X-Auth-Token: <your free key>" https://api.football-data.org/v4/matches/' + ref.match)}</pre>
      <div class="mk-plain">The keeper reads <code>score.fullTime</code> when the match ends in 90 minutes, and
        <code>score.regularTime</code> when it went to extra time. A free key is available at football-data.org.</div>`;
  }
  if (ref && ref.src === 'cg') {
    const at = Number(ref.at);
    const api = `https://api.coingecko.com/api/v3/coins/${encodeURIComponent(ref.asset)}/market_chart/range?vs_currency=usd&from=${at - 5400}&to=${at}`;
    return `
      <div class="mk-plain">${mktEsc(m.spec.criterion)}</div>
      <pre>${mktEsc('curl -s "' + api + '"')}</pre>
      <div class="mk-plain">The last price in that answer is the reading. CoinGecko keeps 5-minute points for about a day,
        then hourly ones, so check soon after the deadline for the exact same number the keeper used.
        <a href="https://www.coingecko.com/en/coins/${encodeURIComponent(ref.asset)}" target="_blank" rel="noopener">Open on CoinGecko</a></div>`;
  }
  if (!m.spec.metric) {
    return `<div class="mk-plain">The agreement is the criterion above. Nothing here is read
      from the chain, so the outcome is posted by a person.</div>`;
  }
  const path = (mkOwn(METRIC_PATHS, m.spec.metric) || (() => ''))(m.spec.param || '');
  const cmd = `curl -s -H "x-cosmos-block-height: ${m.spec.height}" \\\n  "${PROPHECY_LCD[0]}${path}"`;
  const cond = m.spec.comparator
    ? `${mktEsc(m.spec.comparator)} <code>${mktEsc(m.spec.threshold)}</code>`
    : 'proposal passes';
  return `
    <div class="mk-spec">
      <div>Metric</div><div>${mktEsc(m.spec.metric)}${m.spec.param ? ' · ' + mktEsc(m.spec.param) : ''}</div>
      <div>Condition</div><div>${cond}</div>
      <div>Block height</div><div><code>${mktEsc(m.spec.height)}</code></div>
    </div>
    <pre>${mktEsc(cmd)}</pre>
    <div class="mk-plain">The contract stored this the moment the market opened, so what you
      check now is the question people actually bet on. The outcome itself is posted by the
      operator: the contract records the claim, it does not verify the metric.</div>`;
}


/** Форма ставки. Выбор стороны переехал в крупные кнопки самого рынка -
 *  два набора кнопок на одном экране путали: люди жали в карточке и
 *  думали, что ставка сделана. */
function betForm(m) {
  return `
  <section class="card mk-bet">
    <h3>Make a prediction</h3>
    <label class="mk-amount">
      <span>Amount</span>
      <input id="bet-amount" type="text" inputmode="numeric" placeholder="0"
             oninput="updateBetCalc()" autocomplete="off">
      <em>LUNC</em>
    </label>
    <div id="bet-calc" class="mk-calc">Pick a side above and enter an amount.</div>
    <button onclick="submitBet()" id="bet-go" class="ask-go mk-place">Place bet &rarr;</button>
    <div class="mk-plain">Terra Classic taxes every transfer, so a payout arrives about
      ${taxPct()}% smaller than the figure shown.</div>
  </section>`;
}


function positionBlock(m, pos) {
  if (!pos || (!Number(pos.yes) && !Number(pos.no))) return '';
  const won = m.status === 'settled' && Number(m.outcome ? pos.yes : pos.no) > 0;
  const canClaim = (m.status === 'settled' && won) || m.status === 'void';
  const side = Number(pos.yes)
    ? `<b class="y">${fmtLunc(pos.yes)} LUNC</b> on yes`
    : '';
  const side2 = Number(pos.no)
    ? `<b class="n">${fmtLunc(pos.no)} LUNC</b> on no`
    : '';
  return `
  <section class="card mk-pos">
    <h3>Your prediction</h3>
    <div class="mk-pos-line">${[side, side2].filter(Boolean).join(' &nbsp;·&nbsp; ')}</div>
    ${Number(pos.payout) && !pos.claimed
      ? `<div class="mk-pos-pay">Pays <b>${fmtLunc(pos.payout)} LUNC</b> · about
          <b>${netLunc(pos.payout)} LUNC</b> after the ${taxPct()}% network tax${
          m.status === 'proposed' ? ', once the challenge window closes' : ''}</div>`
      : ''}
    ${pos.claimed
      ? `<div class="mk-pos-done">${m.status === 'void' ? 'Refunded' : 'Collected'} ✓</div>`
      : canClaim
        ? `<button onclick="submitClaim()" class="ask-go mk-place">${
            m.status === 'void' ? 'Take the refund' : 'Collect'} &rarr;</button>`
        : ''}
  </section>`;
}


/**
 * Одно место с тремя состояниями. Пока рынок принимает ставки - форма сверху.
 * Как только исход объявлен, форма исчезает совсем: ставить уже нельзя, и
 * предлагать бессмысленно. После расчёта экран превращается в доказательство.
 */
/** Рассчитанный рынок как доказательство: что прочитали, с чем сравнили
 *  и почему получился такой исход. Одна строка "Settled: NO" оставляла
 *  человека гадать. */
function evidenceBlock(m) {
  // Условие словами, как в "How this settles": сырое `lt 6000000000000000000`
  // в карточке, которую читают первой, ничего не говорит.
  const info = mkOwn(METRIC_TEXT, m.spec.metric);
  const th = !info ? mktEsc(m.spec.threshold)
    : info.u === 'lunc' ? bigLunc(m.spec.threshold)
      : info.u === 'pct' ? mktEsc(m.spec.threshold) + '%' : mktEsc(m.spec.threshold);
  const cond = m.spec.metric && m.spec.comparator
    ? `${mkOwn(COMPARATOR_TEXT, m.spec.comparator) || mktEsc(m.spec.comparator)} ${th}`
    : m.spec.metric ? 'proposal passed' : 'stated criterion';
  // При споре показание резолвера - одна из сторон, а не установленный
  // факт: суд мог его отвергнуть. Подписи говорят, кто что утверждал.
  const disputed = !!m.challenge_reading;
  return `
    <div class="mk-banner done mk-evidence">
      <h3>Settled · <b class="${m.outcome ? 'y' : 'n'}">${m.outcome ? 'YES' : 'NO'}</b></h3>
      ${m.reading ? `<div class="ev-row"><span>${disputed ? "Resolver's reading" : 'Reading'}</span><b>${mktEsc(m.reading)}</b></div>` : ''}
      <div class="ev-row"><span>Condition</span><b>${cond}</b></div>
      ${m.spec.height ? `<div class="ev-row"><span>Block</span><b>${Number(m.spec.height).toLocaleString('en-US')}</b></div>` : ''}
      ${m.challenge_reading ? `<div class="ev-row"><span>Challenger's reading</span><b>${mktEsc(m.challenge_reading)}</b></div>` : ''}
      ${m.ruling ? `<div class="ev-row"><span>Court decision</span><b>${mktEsc(rulingText(m.ruling))}</b></div>` : ''}
      <div class="ev-row"><span>Therefore</span><b class="${m.outcome ? 'y' : 'n'}">${
        m.outcome ? 'YES' : 'NO'}</b></div>
    </div>`;
}

async function openProphecyMarket(id) {
  openMarketId = id;
  mkRenderSeq++;   // any list render still loading must not paint over this market
  mkHideCreate();
  mkUrl('/markets/' + id);
  // Экран рынка - про один рынок. Баннер раздела, статистика и вкладки
  // списка здесь только отодвигали ставку за край экрана.
  mkListChrome(false);
  const host = document.getElementById('markets-list');
  if (!host) return;
  // Тот же рынок уже на экране - это обновление, а не открытие: экран не
  // очищается и не прокручивается наверх. Раньше рынок, у которого приём
  // закрыт, а исход ещё не записан, каждые 20 секунд перерисовывался через
  // "Loading…" - страница мигала всё время матча.
  const same = host.dataset.mid === String(id) && !!host.querySelector('.mk2-hero');
  if (!same) {
    host.innerHTML = '<div class="mk-loading">Loading…</div>';
    const main = document.querySelector('.main');
    if (main) main.scrollTop = 0;
  }

  let m, pos = null, tip = null;
  await loadProphecyConfig();
  try {
    m = await prophecyQuery({ market: { market_id: id } });
    if (mkWallet()) {
      pos = await prophecyQuery({ position: { market_id: id, address: mkWallet() } });
    }
  } catch (e) {
    // При обновлении узел мог не ответить один раз - оставляем то, что есть.
    if (!same) host.innerHTML = emptyPanel('Chain unavailable', 'Could not load this market.');
    return;
  }
  if (openMarketId !== id) return;   // пока грузили, человек ушёл с этого рынка
  try { tip = await chainTip(); } catch (e) { /* дата необязательна */ }
  window._prophecyMarket = m;
  loadProphecyMarkets().then(renderMarketStats).catch(() => {});

  const open = m.status === 'open' && timeLeft(m.bets_close_at);
  const yes = Number(m.pot_yes), no = Number(m.pot_no);
  const total = yes + no;
  const pct = total ? Math.round((yes / total) * 100) : 50;

  // Ничего не изменилось - не перерисовываем: ни вспышки, ни сброса полей.
  const sig = JSON.stringify([m, pos, !!open, mkWallet() || '']);
  if (same && host.dataset.sig === sig) return;
  host.dataset.mid = String(id);
  host.dataset.sig = sig;

  // Две колонки: слева - о рынке, справа - билет (.mk2-ticket). На открытом
  // рынке сначала прогноз, позиция под ним; после закрытия главное действие -
  // Collect в позиции, поэтому она сверху.
  host.innerHTML = `
    <div class="mk-back" onclick="mkBackToList(${m.status === 'open' || m.status === 'locked' ? 'false' : 'true'})">&larr; All markets</div>
    <div class="mk2-layout">
    <div class="mk2-col">
    <section class="mk2-hero${m.promoted ? ' promo' : ''}" style="--c:${catRgb(m.category)}">
      <div class="mk2-head">
        ${mkOrb(m, true)}
        <div class="mk2-titles">
          ${mkCrumb(m, true)}
          <h1>${mktEsc(m.question)}</h1>
        </div>
      </div>
      ${mkStatusLine(m, tip)}
      ${bonusChip(m)}
    </section>
    ${mkNowBanner(m)}
    ${mkResultCard(m)}
    <div class="mk2-body">
      ${resultBlock(m)}
      <div id="mk-dispute"></div>
      <div id="mk-activity"></div>
      <section class="mk2-panel mk2-how">
        <span class="lbl">How this resolves</span>
        <p class="mk-lead">${plainSpec(m, tip)}</p>
        ${mkPhaseTrack(m)}
        <details class="mk-verify">
          <summary>Check it on the chain yourself</summary>
          ${verifyBlock(m)}
        </details>
      </section>
    </div>
    </div>
    <aside class="mk2-ticket" aria-label="${open ? 'Make your call' : 'Your position and forecast'}">
      ${open ? '' : mkPositionPanel(m, pos)}
      <section class="mkc mk-detail mk2-panel mk2-forecast">
        <div class="mk2-panel-cap">
          <span>${open ? 'Make your call' : oddsCaption(m) || 'Forecast at close'}</span>
          <span>${fmtLunc(total + Number(m.boost || 0))} LUNC pool · ${playersText(m.bettors_yes + m.bettors_no)}</span>
        </div>
        ${open ? openSides(m, pct) + betPanel(m) : mkSidesClosed(m, pct) + mkGauge(m, pct, true)}
      </section>
      ${open ? mkPositionPanel(m, pos) : ''}
    </aside>
    </div>`;
  if (open) updateBetCalc();
  mkFitTicket();
  mkFillLive();
  if (window.renderDispute) window.renderDispute(m);
  if (window.renderActivity) window.renderActivity(m);
}

/**
 * Билет выше окна прокручивался внутри себя, и его низ (позиция) было не
 * достать, не прокрутив сначала центр. Теперь он едет вместе со страницей,
 * пока не покажется его низ, и только потом прилипает: top = окно минус
 * высота билета (отрицательный, если билет выше окна). Пересчёт - при
 * изменении размера окна и самого билета (открыли список токенов и т. п.).
 */
let mkTicketRO = null;
function mkFitTicket() {
  const t = document.querySelector('#markets-list .mk2-ticket');
  if (!t) return;
  const fit = () => {
    if (!document.body.contains(t)) return;
    const main = document.querySelector('.main');
    const scrolls = main && /(auto|scroll)/.test(getComputedStyle(main).overflowY);
    const view = scrolls ? main.clientHeight : window.innerHeight;
    t.style.top = Math.min(12, view - t.offsetHeight - 16) + 'px';
  };
  fit();
  if (mkTicketRO) mkTicketRO.disconnect();
  if (window.ResizeObserver) { mkTicketRO = new ResizeObserver(fit); mkTicketRO.observe(t); }
  if (!window._mkFitBound) { window._mkFitBound = true; window.addEventListener('resize', () => mkFitTicket()); }
}

/** Баннер, статистика и вкладки нужны списку, а не экрану одного рынка. */
function mkListChrome(show) {
  ['#page-markets .mk-hero', '#mkStats', '#page-markets .mk2-bar-row', '#mkGroups'].forEach((sel) => {
    const el = document.querySelector(sel);
    if (el) el.style.display = show ? '' : 'none';
  });
}

/** Сторона рынка считает кошельки, а не прогнозы: два прогноза с одного
 *  кошелька - один участник. Слово "wallet" не оставляет вопроса. */
function playersText(n) {
  return `${n} ${n === 1 ? 'wallet' : 'wallets'}`;
}

/**
 * Стороны открытого рынка - и прогноз, и выбор ставки. Пустая сторона
 * подаётся как возможность: первый на ней при победе забирает почти весь
 * банк другой стороны. "0%" читалось как "здесь проигрывают".
 */
function openSides(m, pct) {
  const yes = Number(m.pot_yes), no = Number(m.pot_no), boost = Number(m.boost || 0);
  const side = (isYes) => {
    const mine = isYes ? yes : no;
    const other = (isYes ? no : yes) + boost;
    const otherName = isYes ? 'NO' : 'YES';
    const mult = payoutMultiplier(m, isYes);
    let sub;
    if (!mine && other) sub = `<span class="m hot">No predictions yet · first in takes the ${otherName} pool</span>`;
    else if (!mine) sub = '<span class="m hot">No predictions yet · be the first</span>';
    else if (!other) sub = `<span class="m">Nothing to win until someone takes ${otherName}</span>`;
    else sub = `<span class="m">pays ×${mult.toFixed(2)}</span>`;
    const players = isYes ? m.bettors_yes : m.bettors_no;
    return `
      <button class="${isYes ? 'yes' : 'no'}" type="button" data-state="open"
              data-side="${isYes ? 1 : 0}" aria-pressed="${betSide === isYes}"
              onclick="setBetSide(${isYes})">
        <span class="k">${isYes ? 'YES' : 'NO'}</span>
        <span class="p">${mine ? (isYes ? pct : 100 - pct) + '%' : '—'}</span>
        ${sub}
        <span class="s">${fmtLunc(mine)} LUNC · ${playersText(players)}</span>
      </button>`;
  };
  return `<div class="odds" id="bet-side-row">${side(true)}${side(false)}</div>`;
}

/** Ставка прямо под выбором стороны: одно место, одно действие. */
function betPanel(m) {
  const max = prophecyCfg ? Number(prophecyCfg.max_bet) / 1e6 : 0;
  // Пресеты под цену LUNC: 10-500 были под тестовую сеть.
  const chips = [10000, 50000, 200000, 500000].filter((n) => !max || n <= max);
  const chipText = (n) => (n >= 1000 ? n / 1000 + 'K' : String(n));
  return `
    <div class="mk-betbox">
      <label class="mk-amount">
        <span>Amount</span>
        <input id="bet-amount" type="text" inputmode="numeric" placeholder="0"
               oninput="updateBetCalc()" autocomplete="off">
        <em>LUNC</em>
      </label>
      <div class="mk-chips">${chips.map((n) =>
        `<button type="button" data-amt="${n}" aria-pressed="false" onclick="setBetAmount(${n})">${chipText(n)}</button>`).join('')}</div>
      <div id="bet-calc" class="mk-calc"></div>
      <button onclick="submitBet()" id="bet-go" class="ask-go mk-place" type="button">Bet</button>
      <div class="mk-plain">Terra Classic taxes every transfer, so a payout arrives about ${taxPct()}%
        smaller than the figure shown.</div>
    </div>`;
}

function setBetAmount(n) {
  const el = document.getElementById('bet-amount');
  if (!el) return;
  el.value = String(n);
  // Выбран пресет - процент гаснет сразу, до пересчёта: иначе markBetChips
  // видел бы ещё нажатый процент и не зажигал пресет.
  document.querySelectorAll('#markets-list .mk-pct button').forEach((b) => b.setAttribute('aria-pressed', 'false'));
  // Как ввод руками: ползунок встаёт на свою долю (markets-paywith), сумма
  // пересчитывается (oninput поля).
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

// Один выбор на два ряда (25%-Max и 10K-500K): нажат процент - пресеты
// не горят; иначе горит пресет, равный сумме в поле.
function markBetChips(lunc) {
  const pctOn = !!document.querySelector('#markets-list .mk-pct button[aria-pressed="true"]');
  document.querySelectorAll('#markets-list .mk-chips button[data-amt]').forEach((b) => {
    b.setAttribute('aria-pressed', String(!pctOn && Number(b.dataset.amt) === lunc));
  });
}

/** Закрытый рынок: прогноз уже история, а не действие - тонкая полоса. */
function closedSplit(m, pct) {
  const yes = Number(m.pot_yes), no = Number(m.pot_no);
  const sy = sideState(m, true), sn = sideState(m, false);
  const won = (st) => (st === 'won' ? ' <b class="won">WON</b>' : '');
  return `
    <div class="odds-cap">${oddsCaption(m) || 'Forecast at close'}</div>
    <div class="mk-split">
      <div class="y ${sy}" style="flex-basis:${pct}%"></div>
      <div class="n ${sn}" style="flex-basis:${100 - pct}%"></div>
    </div>
    <div class="mk-split-legend">
      <span class="y ${sy}">YES ${pct}%${won(sy)}<em>${fmtLunc(yes)} LUNC · ${playersText(m.bettors_yes)}</em></span>
      <span class="n ${sn}">NO ${100 - pct}%${won(sn)}<em>${fmtLunc(no)} LUNC · ${playersText(m.bettors_no)}</em></span>
    </div>`;
}

/** Итог рынка сразу под карточкой: объявление, доказательство или void. */
function resultBlock(m) {
  if (m.status === 'proposed' && typeof mkResultCard === 'function') return '';   // всё уже в карточке результата
  if (m.status === 'proposed') {
    const left = challengeLeft(m);
    return `<div class="mk-banner warn">
      <h3>Verifying · expected ${m.outcome ? 'YES' : 'NO'}</h3>
      <p>A reading has been posted and payouts stay shut while it can still be disputed${
        left ? `. <b>${cd(Number(m.proposed_at) + Number(mkRules(m).challenge_secs))}</b> left` : ''}.</p>
      ${m.reading ? `<p class="read">${mktEsc(m.reading)}</p>` : ''}</div>`;
  }
  if (m.status === 'settled') return evidenceBlock(m);
  if (m.status === 'void') {
    return `<div class="mk-banner">
      <h3>Void · nobody won or lost</h3>
      <p>Every prediction is refunded in full.</p>
      ${m.void_reason ? `<p class="read">Reason: ${mktEsc(m.void_reason)}</p>` : ''}
      ${m.bad_spec
        ? '<p>The question could not be verified, so the creator\'s bond went to the boost fund.</p>'
        : '<p>The creator\'s bond is returned.</p>'}</div>`;
  }
  return '';
}


// ── ставка и выплата ────────────────────────────────────────────────────────

/**
 * Переключение стороны меняет только подсветку кнопок и пересчитывает выплату.
 * Полная перерисовка тянула цепочку заново и стирала введённую сумму: человек
 * набирал 50,000, менял сторону и обнаруживал пустое поле.
 */
/**
 * Переключение стороны меняет только состояние кнопок и пересчитывает
 * выплату. Полная перерисовка тянула цепочку заново и стирала введённую
 * сумму: человек набирал 50,000, менял сторону и обнаруживал пустое поле.
 */
function setBetSide(side) {
  betSide = side;
  if (!window._prophecyMarket) return;
  document.querySelectorAll('#bet-side-row button').forEach((b) => {
    b.setAttribute('aria-pressed', String((b.dataset.side === '1') === betSide));
  });
  updateBetCalc();
}


// Сумма в целых LUNC: "10000", "10,000", "10 000". Раньше из строки просто
// выкидывалось всё, кроме цифр, и "1000.5" превращалось в 10 005 LUNC -
// в десять раз больше задуманного. Дробь или мусор теперь - NaN, не склейка.
function parseWholeLunc(raw) {
  const s = String(raw || '').replace(/[\s,_]/g, '');
  if (!s) return 0;
  return /^\d+$/.test(s) ? Number(s) : NaN;
}
window.parseWholeLunc = parseWholeLunc;

function updateBetCalc() {
  const m = window._prophecyMarket;
  const box = document.getElementById('bet-calc');
  const btn = document.getElementById('bet-go');
  const raw = (document.getElementById('bet-amount') || {}).value || '';
  const lunc = parseWholeLunc(raw);
  const side = betSide ? 'YES' : 'NO';
  if (Number.isNaN(lunc)) {
    if (btn && !btn.disabled) btn.textContent = 'Enter a whole LUNC amount';
    if (box) box.innerHTML = '<div class="row muted"><span>Whole LUNC only, no decimals</span></div>';
    return;
  }
  // После всех обработчиков ввода: ползунок (markets-paywith) снимает выбор
  // процента позже oninput поля, и проверять нужно итоговое состояние.
  queueMicrotask(() => markBetChips(lunc));
  if (!m || !box) return;
  // В кнопке видно, на что уходят деньги: сумма и сторона.
  if (btn && !btn.disabled) {
    btn.textContent = lunc
      ? `Predict ${side} · ${lunc.toLocaleString('en-US')} LUNC →`
      : `Choose an amount to predict ${side}`;
  }
  if (!lunc) {
    // Пример выигрыша ещё до ввода суммы: "pays ×7.65" само по себе ни о чём
    // не говорило, и сколько можно выиграть, видно было только после ввода.
    const min0 = prophecyCfg ? Number(prophecyCfg.min_bet) / 1e6 : 0;
    const ex = Math.max(10000, min0);
    box.innerHTML = mkWinBox(side, ex, Math.floor(ex * payoutMultiplier(m, betSide, ex * 1e6)), true);
    return;
  }
  const min = prophecyCfg ? Number(prophecyCfg.min_bet) / 1e6 : 0;
  const max = prophecyCfg ? Number(prophecyCfg.max_bet) / 1e6 : 0;
  if (min && lunc < min) {
    box.innerHTML = `<div class="row muted"><span>Minimum amount</span><b>${min.toLocaleString('en-US')} LUNC</b></div>`;
    return;
  }
  if (max && lunc > max) {
    box.innerHTML = `<div class="row muted"><span>Maximum per side on this market</span><b>${max.toLocaleString('en-US')} LUNC</b></div>`;
    return;
  }
  // Собственная ставка входит в расчёт: без неё цифра завышена, и человек
  // считает по коэффициенту, которого уже не будет.
  const mult = payoutMultiplier(m, betSide, lunc * 1e6);
  const payout = Math.floor(lunc * mult);
  box.innerHTML = mkWinBox(side, lunc, payout, false)
    + `<div class="row"><span>You put in</span><b>${lunc.toLocaleString('en-US')} LUNC</b></div>
    <div class="row muted"><span>If ${side === 'YES' ? 'NO' : 'YES'} wins</span><b>you lose it</b></div>`;
}

/**
 * Главная цифра билета: сколько придёт, если исход угадан. Крупно, цветом
 * стороны; прибыль и множитель - под ней. example - сумма ещё не введена,
 * показываем пример. Общая для прогноза в LUNC и токеном (markets-paywith).
 */
function mkWinBox(side, stake, payout, example) {
  const f = (n) => Math.floor(n).toLocaleString('en-US');
  const cls = side === 'YES' ? 'y' : 'n';
  if (!(payout > stake)) {
    const other = side === 'YES' ? 'NO' : 'YES';
    return `<div class="mk-win ${cls} none"><span>Nothing to win yet</span>
      <em>No one has predicted ${other}. If ${side} wins now, you get back what you put in. Every ${other} prediction adds to your win.</em></div>`;
  }
  const mult = (payout / stake).toFixed(2);
  return example
    ? `<div class="mk-win ${cls} ex"><span>${f(stake)} LUNC on ${side} → if ${side} wins</span><b>≈ ${f(payout)} LUNC</b>
        <em>+${f(payout - stake)} profit · ×${mult} · enter your amount above</em></div>`
    : `<div class="mk-win ${cls}"><span>If ${side} wins you get</span><b>≈ ${f(payout)} LUNC</b>
        <em>+${f(payout - stake)} profit · ×${mult}</em></div>`;
}

async function submitBet() {
  const m = window._prophecyMarket;
  const btn = document.getElementById('bet-go');
  const raw = (document.getElementById('bet-amount') || {}).value || '';
  const lunc = parseWholeLunc(raw);
  if (Number.isNaN(lunc)) { mkToast('Enter a whole LUNC amount, without decimals.', 'info'); return; }
  if (!m || !lunc || !btn) return;
  if (!mkWallet()) { mkToast('Connect a wallet first.', 'info'); return; }
  const minB = prophecyCfg ? Number(prophecyCfg.min_bet) / 1e6 : 0;
  const maxB = prophecyCfg ? Number(prophecyCfg.max_bet) / 1e6 : 0;
  if ((minB && lunc < minB) || (maxB && lunc > maxB)) {
    mkToast(`Predictions on this market are ${minB.toLocaleString('en-US')} to ${maxB.toLocaleString('en-US')} LUNC per side, per wallet.`, 'info');
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Confirm in your wallet…';
  try {
    const hash = await window.sendExecuteContract(
      mkWallet(), PROPHECY_CONTRACT,
      { [PROPHECY_NET.predictMsg]: { market_id: m.id, side: betSide } },
      [{ denom: 'uluna', amount: String(lunc * 1e6) }],
      'oracle-prophecy: prediction ' + m.id, PROPHECY_CHAIN, 600000
    );
    if (window.OracleSound) window.OracleSound.play('coin');
    console.log('[prophecy] bet tx', hash);
    btn.textContent = 'Waiting for the block…';
    // Перерисовка после блока: раньше контракт ещё покажет старые суммы.
    // При отказе контракта кнопка снова доступна; если транзакция застряла,
    // остаётся выключенной, чтобы не отправить вторую.
    await mkTrack(hash, 'Prediction', (r) => {
      openProphecyMarket(m.id);
      if (typeof renderHomeMarkets === 'function') renderHomeMarkets();
      if (r.status === 'failed') { btn.disabled = false; updateBetCalc(); }
    });
  } catch (e) {
    mkToast(e.message || 'Transaction failed', 'err');
    btn.disabled = false;
    updateBetCalc();
  }
}

/**
 * Аудит MKT-07: после отправки ждём блок и говорим правду - подтверждено,
 * отказано контрактом или всё ещё в пути. До ответа ничего не объявляем
 * успешным. Возвращает статус; onSettled вызывается в любом случае, чтобы
 * экран перечитал состояние.
 */
async function mkTrack(hash, what, onSettled) {
  mkToast(`${what}: sent, waiting for the block…`, 'info');
  let r = { status: 'pending' };
  if (typeof window.waitForTx === 'function') {
    try { r = await window.waitForTx(hash, PROPHECY_CHAIN); } catch (e) { r = { status: 'pending' }; }
  } else {
    await new Promise((res) => setTimeout(res, 7000));
    r = { status: 'unknown' };
  }
  if (r.status === 'confirmed') {
    mkToast(`${what}: confirmed in block ${r.height.toLocaleString('en-US')}.`, 'ok');
    // Прогноз, новый рынок, выплата - моменты, которые стоит отметить.
    if (/^(Prediction|New market|Payout)$/.test(what) && typeof window.oracleCelebrate === 'function') window.oracleCelebrate();
  }
  else if (r.status === 'failed') mkToast(`${what} failed on chain: ${r.log || 'code ' + r.code}`, 'err');
  else if (r.status === 'pending') {
    mkToast(`${what}: not in a block after a minute. Check tx ${String(hash).slice(0, 10)}… in the explorer before trying again.`, 'info');
  }
  if (onSettled) { try { onSettled(r); } catch (e) { /* экран перечитается при следующем заходе */ } }
  return r.status;
}

async function submitClaim() {
  const m = window._prophecyMarket;
  if (!m || !mkWallet()) return;
  try {
    const hash = await window.sendExecuteContract(
      mkWallet(), PROPHECY_CONTRACT,
      { claim: { market_id: m.id } }, [],
      'oracle-prophecy: claim ' + m.id, PROPHECY_CHAIN, 800000
    );
    console.log('[prophecy] claim tx', hash);
    await mkTrack(hash, 'Payout', () => openProphecyMarket(m.id));
  } catch (e) {
    mkToast(e.message || 'Transaction failed', 'err');
  }
}


// ── страница Markets: статистика и переключатель ────────────────────────────

function renderMarketStats(all) {
  const live = ['open', 'locked', 'proposed', 'disputed'];
  const set = (id, v) => {
    const el = document.getElementById(id);
    if (el) el.textContent = v;
  };
  const staked = all.reduce((s, m) => s + Number(m.pot_yes) + Number(m.pot_no), 0);
  const players = all.reduce((s, m) => s + m.bettors_yes + m.bettors_no, 0);
  set('mk-stat-open', all.filter((m) => live.includes(m.status)).length);
  set('mk-stat-vol', fmtLunc(staked));
  const settled = all.filter((m) => m.status === 'settled').length;
  set('mk-stat-settled', all.capped ? settled.toLocaleString('en-US') + '+' : settled);
  set('mk-stat-players', players.toLocaleString('en-US'));
}

function switchMarketView(btn, resolved) {
  const row = document.getElementById('mkTabs');
  if (row) row.querySelectorAll('button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b === btn));
  });
  renderMarkets(resolved);
}

window.switchMarketView = switchMarketView;
window.renderMarketStats = renderMarketStats;


// ── живые таймеры и автообновление ─────────────────────────────────────────

/** 25:41, 04:12:33 или 1d 04:12:33. */
function fmtCountdown(s) {
  s = Math.max(0, Math.floor(s));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const p = (n) => String(n).padStart(2, '0');
  if (d) return `${d}d ${p(h)}:${p(m)}:${p(s % 60)}`;
  if (h) return `${p(h)}:${p(m)}:${p(s % 60)}`;
  return `${p(m)}:${p(s % 60)}`;
}

/** Отсчёт до момента `until` (секунды). Тикает один общий таймер ниже. */
function cd(until) {
  const s = Number(until) - Math.floor(Date.now() / 1000);
  return `<span class="mk-cd" data-until="${Number(until)}">${fmtCountdown(s)}</span>`;
}

function mkPageVisible() {
  const p = document.getElementById('page-markets');
  return !!(p && p.classList.contains('active'));
}

/** Человек печатает - экран не трогаем, иначе набранный текст пропадёт. */
function mkUserTyping() {
  return ['ch-reading', 'bet-amount'].some((id) => {
    const el = document.getElementById(id);
    return el && (el.value || document.activeElement === el);
  });
}

let mkRefreshing = false;
async function mkRefresh() {
  if (mkRefreshing || !mkPageVisible() || mkUserTyping()) return;
  mkRefreshing = true;
  try {
    if (openMarketId !== null) await openProphecyMarket(openMarketId);
    else await renderMarkets(mkLastResolved);
  } finally {
    mkRefreshing = false;
  }
}

// Один таймер на весь раздел: обновляет все отсчёты раз в секунду.
setInterval(() => {
  if (!mkPageVisible()) return;
  const now = Math.floor(Date.now() / 1000);
  let expired = false;
  document.querySelectorAll('#page-markets .mk-cd').forEach((el) => {
    const left = Number(el.dataset.until) - now;
    el.textContent = fmtCountdown(left);
    if (left <= 0 && !el.dataset.done) {
      el.dataset.done = '1';
      expired = true;
    }
  });
  // Ноль - значит сменилось состояние: закрылся приём, окно оспаривания или
  // голосование. Ждём блок, в котором это время уже прошло, и перечитываем.
  if (expired) setTimeout(mkRefresh, 7000);
}, 1000);

// Пока рынок в споре или ждёт оспаривания, его меняют другие люди: голоса,
// чужое оспаривание. Раз в 20 секунд перечитываем. Если статус тот же -
// перерисовываем только блок суда, без мигания и прокрутки; если сменился -
// весь экран.
setInterval(async () => {
  const cur = window._prophecyMarket;
  if (openMarketId === null || !cur || !mkPageVisible()) return;
  // Открытый рынок обновляем точечно: проценты, коэффициенты и ленту.
  // Поле суммы при этом не трогается, поэтому печатать можно спокойно.
  if (cur.status === 'open') { liveOpenRefresh(); return; }
  if (mkUserTyping()) return;
  if (cur.status !== 'disputed' && cur.status !== 'proposed') return;
  try {
    const m = await prophecyQuery({ market: { market_id: openMarketId } });
    if (m.status !== cur.status) { mkRefresh(); return; }
    if (m.status === 'disputed' && window.renderDispute) {
      window._prophecyMarket = m;
      window.renderDispute(m);
    }
  } catch (e) { /* узел не ответил - попробуем в следующий раз */ }
}, 20000);

// Тестовая сеть видна сразу, чтобы её невозможно было принять за настоящую.
if (PROPHECY_TESTNET) {
  const pg = document.getElementById('page-markets');
  if (pg && !document.getElementById('mk-testnet')) {
    pg.insertAdjacentHTML('afterbegin',
      '<div id="mk-testnet" class="mk-testnet">TESTNET · rebel-2 · test contracts, no real money</div>');
  }
}


// ── уведомления ────────────────────────────────────────────────────────────
//
// Вместо системного alert: снизу, в стиле раздела, исчезают сами. kind -
// 'ok', 'err' или 'info'.
function mkToast(msg, kind) {
  let box = document.getElementById('mk-toasts');
  if (!box) {
    box = document.createElement('div');
    box.id = 'mk-toasts';
    document.body.appendChild(box);
  }
  const el = document.createElement('div');
  el.className = 'mk-toast ' + (kind || 'info');
  // Ошибки кошелька приходят длинными и техническими - оставляем суть.
  let text = String(msg || '');
  const raw = text.match(/raw_log['":\s]*(.*)$/);
  if (raw) text = raw[1];
  if (/rejected by the user|Request rejected/i.test(text)) text = 'Cancelled in the wallet.';
  if (/insufficient funds/i.test(text)) text = 'Not enough LUNC to cover this and the network fee.';
  // Расширение кошелька обновилось или перезапустилось, а вкладка открыта
  // раньше: его скрипт на странице отрезан ("Extension context invalidated").
  // Чинится только перезагрузкой страницы - говорим это прямо и даём кнопку.
  const stale = /context invalidated/i.test(text);
  if (stale) text = 'Your wallet extension was updated or restarted. Reload the page and try again.';
  el.textContent = text.length > 220 ? text.slice(0, 217) + '…' : text;
  if (stale) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = 'Reload';
    b.style.cssText = 'margin-left:12px;padding:4px 12px;border-radius:8px;border:1px solid #7B5CFF;background:rgba(123,92,255,.3);color:#fff;font:inherit;font-weight:600;cursor:pointer';
    b.addEventListener('click', () => location.reload());
    el.appendChild(b);
  }
  box.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  }, stale ? 20000 : kind === 'err' ? 8000 : 5000);
}


/** Сколько придёт на кошелёк: выплаты из контракта теряют налог по ставке
 *  цепочки (mkTaxRate). Раньше здесь было зашито 0.5% - ставка rebel-2,
 *  замер на rebel-2 сошёлся до uluna. */
function netLunc(uluna) {
  return (Number(uluna || 0) * (1 - mkTaxRate()) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 });
}


/** Точечное обновление открытого рынка: стороны, расчёт и лента. Полная
 *  перерисовка стёрла бы набранную сумму и прокрутила экран наверх. */
async function liveOpenRefresh() {
  try {
    const m = await prophecyQuery({ market: { market_id: openMarketId } });
    // Приём закрылся или рынок сменил статус - нужен другой экран целиком.
    if (m.status !== 'open' || !timeLeft(m.bets_close_at)) {
      openProphecyMarket(openMarketId);
      return;
    }
    window._prophecyMarket = m;
    const row = document.getElementById('bet-side-row');
    const yes = Number(m.pot_yes), no = Number(m.pot_no);
    const total = yes + no;
    if (row) row.outerHTML = openSides(m, total ? Math.round((yes / total) * 100) : 50);
    updateBetCalc();
    if (window.renderActivity) window.renderActivity(m);
  } catch (e) { /* узел не ответил - в следующий раз */ }
}


// ── окно подтверждения ─────────────────────────────────────────────────────
//
// Вместо системного confirm: в стиле раздела, с объяснением последствий.
// Esc и клик мимо окна - отмена, Enter - подтверждение.
function mkConfirm({ title, body, ok = 'Confirm', tone = '' }) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'mk-modal';
    wrap.innerHTML = `
      <div class="mk-modal-box ${tone}" role="dialog" aria-modal="true">
        <h3>${title}</h3>
        <div class="mk-modal-body">${body}</div>
        <div class="mk-modal-btns">
          <button type="button" class="mk-modal-cancel">Cancel</button>
          <button type="button" class="mk-modal-ok">${ok}</button>
        </div>
      </div>`;
    const done = (v) => {
      document.removeEventListener('keydown', onKey);
      wrap.classList.remove('show');
      setTimeout(() => wrap.remove(), 200);
      resolve(v);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') done(false);
      if (e.key === 'Enter') done(true);
    };
    wrap.addEventListener('click', (e) => { if (e.target === wrap) done(false); });
    wrap.querySelector('.mk-modal-cancel').onclick = () => done(false);
    wrap.querySelector('.mk-modal-ok').onclick = () => done(true);
    document.addEventListener('keydown', onKey);
    document.body.appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.add('show'));
    wrap.querySelector('.mk-modal-ok').focus();
  });
}


// ── как это работает ───────────────────────────────────────────────────────
//
// Механика простым языком, в три вкладки. Суммы, сроки и доли - из конфига
// контракта: поменяли параметр - окно показывает новое без правки сайта.
// Пример пула в первой вкладке условный и одинаков для обеих сетей.
function mkDuration(secs) {
  const s = Number(secs || 0);
  // Сутки пишем часами: "24 hours" понятнее, чем "1 day".
  if (s >= 172800 && s % 86400 === 0) {
    const d = s / 86400;
    return d + (d === 1 ? ' day' : ' days');
  }
  if (s >= 3600) {
    const h = Math.round(s / 3600);
    return h + (h === 1 ? ' hour' : ' hours');
  }
  const m = Math.max(1, Math.round(s / 60));
  return m + (m === 1 ? ' minute' : ' minutes');
}

const MKA_ICON = {
  predict: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/>',
  outcome: '<circle cx="12" cy="12" r="9"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>',
  create: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8.5v7M8.5 12h7"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
  earn: '<circle cx="12" cy="12" r="9"/><path d="M12 7v10M9.5 9.5h3.8a1.8 1.8 0 010 3.5h-2.6a1.8 1.8 0 000 3.5h3.8"/>',
  promo: '<path d="M7 17L17 7M9 7h8v8"/>',
  gift: '<path d="M4 11h16v9H4zM3 7h18v4H3zM12 7v13M12 7C10 3 6.5 3.5 7 6s5 1 5 1zm0 0c2-4 5.5-3.5 5-1s-5 1-5 1z"/>',
};
function mkaIcon(name, size) {
  return '<svg viewBox="0 0 24 24" width="' + (size || 16) + '" height="' + (size || 16)
    + '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"'
    + ' stroke-linejoin="round" aria-hidden="true">' + MKA_ICON[name] + '</svg>';
}

async function mkAbout() {
  const c = await loadProphecyConfig();
  if (!c) {
    mkToast('Could not load market settings. Try again in a moment.', 'info');
    return;
  }
  const L = (v) => fmtLunc(v) + ' LUNC';
  const n = (v) => Number(v).toLocaleString('en-US');
  const pct = (bps) => (Number(bps) / 100).toLocaleString('en-US') + '%';
  const winBps = 10000 - Number(c.protocol_bps) - Number(c.creator_bps) - Number(c.boost_bps);

  // Условный пример: YES 6,000 (вместе с вашими 1,000), NO 4,000.
  const ex = { yes: 6000, no: 4000, you: 1000 };
  const toWinners = Math.floor(ex.no * winBps / 10000);
  const yourCut = Math.floor(toWinners * ex.you / ex.yes);

  const split = [
    { bps: winBps, label: 'Winners', color: 'var(--lime,#22c55e)' },
    { bps: c.creator_bps, label: 'Market creator', color: 'var(--amber,#f4d03f)' },
    { bps: c.boost_bps, label: 'New-market fund', color: 'var(--cyan,#22d3ee)' },
    { bps: c.protocol_bps, label: 'Weekly draw and treasury', color: '#a78bfa' },
  ];
  const bar = split.map((s) =>
    `<i style="flex:${Number(s.bps)} 0 0;background:${s.color}"></i>`).join('');
  const legend = split.map((s) =>
    `<div><em style="background:${s.color}"></em>${s.label}<b>${pct(s.bps)}</b></div>`).join('');

  const perks = [
    `<div class="mka-perk">${mkaIcon('earn', 18)}<div><b>You earn ${pct(c.creator_bps)}</b>
      <p>of the losing side's pool on every market you open.</p></div></div>`,
    // Порог совпадает с MARKET_REP_MIN_LOSING керпера (300,000 LUNC).
    `<div class="mka-perk"><img src="assets/img/icons/markets.webp" alt="" width="22" height="22"
      style="flex:none;object-fit:contain;margin-top:-1px"><div><b>And 40 REP</b>
      <p>when your market settles with predictions on both sides and at least 300,000 LUNC on
      the losing side. REP counts toward your rank and the weekly rewards pool.</p></div></div>`,
  ];
  // С 0.2.2 доплату получают только продвигаемые рынки, поэтому бонус -
  // часть продвижения, а не отдельная строка.
  const boostOn = Number(c.boost_amount) > 0 && Number(c.boost_per_week) > 0;
  if (Number(c.promo_fee) > 0) {
    perks.push(`<div class="mka-perk">${mkaIcon(boostOn ? 'gift' : 'promo', 18)}<div><b>Promote it</b>
      <p>Pay ${L(c.promo_fee)} to show your market higher in the list${boostOn
        ? ` and add a bonus of ${L(c.boost_amount)} from the new-market fund for the winners.
          The bonus goes to up to ${c.boost_per_week} promoted markets a week, while the fund has money`
        : ''}. The promotion fee is not returned.</p></div></div>`);
  }

  const wrap = document.createElement('div');
  wrap.className = 'mk-modal';
  wrap.innerHTML = `
    <div class="mk-modal-box mk-about" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="mka-title">
      <h3 id="mka-title">How markets work</h3>
      <p class="mka-sub">Yes-or-no questions about Terra Classic, sport, crypto and the economy, each with its source named up front.</p>

      <div class="mka-tabs" role="tablist">
        <button type="button" role="tab" data-t="predict" aria-selected="true">${mkaIcon('predict')}Predict</button>
        <button type="button" role="tab" data-t="outcome" aria-selected="false">${mkaIcon('outcome')}Outcome</button>
        <button type="button" role="tab" data-t="create" aria-selected="false">${mkaIcon('create')}Create</button>
      </div>

      <div class="mk-modal-body">
        <section class="mka-pane on" data-p="predict" role="tabpanel">
          <p class="mka-lead">Pick a side and put in LUNC. If you are right, you get it back plus a share
            of the other side's pool.</p>
          <div class="mka-pools" aria-label="Example pools">
            <div class="mka-pool y" style="flex:${ex.yes}"><span>YES pool</span><b>${n(ex.yes)}</b><i>your ${n(ex.you)} is in here</i></div>
            <div class="mka-pool n" style="flex:${ex.no}"><span>NO pool</span><b>${n(ex.no)}</b></div>
          </div>
          <div class="mka-outcomes">
            <div class="mka-out win"><span>If YES is right</span><b>+${n(yourCut)}</b>
              <p>You get your ${n(ex.you)} back and ${n(yourCut)} on top: your share of the
              ${n(toWinners)} the NO side leaves after fees.</p></div>
            <div class="mka-out lose"><span>If NO is right</span><b>&minus;${n(ex.you)}</b>
              <p>Your ${n(ex.you)} goes to the people who picked NO.</p></div>
          </div>
          <h5 class="mka-h">Where the losing pool goes</h5>
          <div class="mka-bar">${bar}</div>
          <div class="mka-legend">${legend}</div>
          <p class="mka-note">From ${L(c.min_bet)} to ${L(c.max_bet)} per wallet on each side of one market.
            Predictions close before the answer can be seen. Collect a payout on the market page;
            Terra Classic takes its usual transfer tax from it.</p>
        </section>

        <section class="mka-pane" data-p="outcome" role="tabpanel">
          <ol class="mka-steps">
            <li><b>Predictions close</b><p>Before the answer is known.</p></li>
            <li><b>The source answers</b><p>At the resolution time, the keeper reads the answer from the
              source named in the market - the chain itself for Terra Classic, the named data feed for
              sport, crypto and the economy - and posts the result.</p></li>
            <li><b>Anyone can object <span class="mka-chip">${mkDuration(c.challenge_secs)}</span></b>
              <p>Think the result is wrong? Challenge it with a bond of ${L(c.challenge_bond)}.</p>
              <div class="mka-branch">
                <div><b>No challenge</b>Payouts open.</div>
                <div><b>Challenged <span class="mka-chip">${mkDuration(c.arbiter_secs)}</span></b>The court
                  votes. If the challenger was right, they get the bond back plus the protocol share
                  of that market.</div>
              </div>
            </li>
          </ol>
          <div class="mka-safety">${mkaIcon('shield', 18)}<p>No result within ${mkDuration(c.resolve_grace_secs)},
            or no court decision in time: the market is voided and everyone gets their LUNC back.</p></div>
        </section>

        <section class="mka-pane" data-p="create" role="tabpanel">
          <p class="mka-lead">Anyone can open a market on Terra Classic data, sport, crypto or the economy.</p>
          <div class="mka-bond">
            <div><span>You put up a bond</span><b>${L(c.creation_bond)}</b></div>
            ${mkaIcon('arrow', 20)}
            <div class="back"><span>It comes back in full</span><b>${L(c.creation_bond)}</b></div>
          </div>
          <p class="mka-note">The bond returns when the market settles or is voided. It is kept only if
            the question cannot be checked, and then it funds bonuses for new markets.</p>
          <div class="mka-perks">${perks.join('')}</div>
        </section>
      </div>

      <div class="mk-modal-btns">
        <button type="button" class="mk-modal-ok">Got it</button>
      </div>
    </div>`;

  const tabs = wrap.querySelectorAll('.mka-tabs button');
  tabs.forEach((t) => {
    t.onclick = () => {
      tabs.forEach((x) => x.setAttribute('aria-selected', String(x === t)));
      wrap.querySelectorAll('.mka-pane').forEach((p) => p.classList.toggle('on', p.dataset.p === t.dataset.t));
    };
  });

  const done = () => {
    document.removeEventListener('keydown', onKey);
    wrap.classList.remove('show');
    setTimeout(() => wrap.remove(), 200);
  };
  // Только Esc: Enter на вкладке должен переключать её, а не закрывать окно.
  const onKey = (e) => { if (e.key === 'Escape') done(); };
  wrap.addEventListener('click', (e) => { if (e.target === wrap) done(); });
  wrap.querySelector('.mk-modal-ok').onclick = done;
  document.addEventListener('keydown', onKey);
  document.body.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('show'));
  wrap.querySelector('.mk-about').focus();
}


/** Суд пишет решение как "court: 0 yes, 2 no, ...". Подпись "Court decision"
 *  рядом уже говорит, чьё это решение. */
function rulingText(r) {
  return String(r || '').replace(/^court:\s*/i, '');
}


// ── налог на выплаты ───────────────────────────────────────────────────────
//
// Выплаты из контракта облагаются налогом на сжигание, и его ставку меняет
// голосование: на rebel-2 0.5%, на mainnet сейчас 1.5%. Берём из цепочки.
// Пока ответа нет - 1.5%: лучше пообещать чуть меньше, чем придёт, чем больше.
let mkTax = null;
let mkTaxLoading = null;

function loadTaxRate() {
  if (mkTax !== null || mkTaxLoading) return mkTaxLoading;
  mkTaxLoading = (async () => {
    for (const base of PROPHECY_LCD) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 8000);
      try {
        const r = await fetch(`${base}/terra/tax/v1beta1/burn_tax_rate`, { signal: ctl.signal });
        if (!r.ok) continue;
        const v = Number((await r.json()).tax_rate);
        if (v >= 0 && v < 0.5) { mkTax = v; return v; }
      } catch (e) { /* следующий узел */ } finally { clearTimeout(timer); }
    }
    return null;
  })();
  return mkTaxLoading;
}

function mkTaxRate() {
  return mkTax !== null ? mkTax : 0.015;
}

/** "1.5" или "0.5": без лишних нулей. */
function taxPct() {
  return String(+(mkTaxRate() * 100).toFixed(2));
}


// ── навигация раздела: форма создания, история, прямые ссылки ──────────────
// Форма создания объявлена в markets-catalog.js, он грузится позже - обёртки
// ставятся после загрузки всех скриптов.
document.addEventListener('DOMContentLoaded', () => {
  const open = window.openMarketCreate, close = window.closeMarketCreate;
  if (typeof open === 'function') {
    window.openMarketCreate = function () {
      openMarketId = null;
      const r = open.apply(this, arguments);
      mkUrl('/markets/create');
      return r;
    };
  }
  if (typeof close === 'function') {
    window.closeMarketCreate = function () {
      const r = close.apply(this, arguments);
      if (location.pathname === '/markets/create') mkUrl('/markets');
      return r;
    };
  }
  // Прямая ссылка /markets/6 или /markets/create (через 404.html или
  // перезагрузку): открыть нужный экран, когда раздел покажется.
  // The market number was taken while the file was parsed (see mkDeepSub).
  const sub = mkDeepSub;
  if (sub === 'create') setTimeout(() => { mkUrlMode = 'replace'; if (typeof window.openMarketCreate === 'function') window.openMarketCreate(); }, 300);
});

// "Назад" и "Вперёд" между экранами раздела. nav.js уже показывает страницу
// Markets со списком; здесь - какой из трёх экранов.
window.addEventListener('popstate', () => {
  const m = location.pathname.match(/^\/markets(?:\/(\d+|create))?$/);
  if (!m) return;
  if (m[1] === 'create') {
    // После showPage из nav.js, который при входе в раздел прячет форму.
    setTimeout(() => { mkUrlMode = 'none'; if (typeof window.openMarketCreate === 'function') window.openMarketCreate(); }, 0);
    return;
  }
  mkHideCreate();
  if (m[1]) {
    // Список рисуется заново (showPage), рынок откроется после него.
    mkPendingOpen = Number(m[1]);
    mkUrlMode = 'none';
  } else {
    openMarketId = null;
  }
});
