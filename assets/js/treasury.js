// ─── TREASURY MODULE · terra-oracle ──────────────────────────
const T_WALLETS = {
  treasury:  'terra1cjpwx84jj2u822wmzuylfzsf99rr3gdn2sqesw', // Main Treasury
  daily:     'terra1d9ga3dzhg63v6rmm8ahts55ekjpwlm6dusw5cwhpt60s6t0actqqsul6tm', // Daily Draw Pool (контракт, с 31 авг 2026)
  weekly:    'terra19w39c3qz6kc756hap92x374reptah9kp5825f5c67hmquy383r5qd7dmd8', // Weekly Draw Pool (контракт, с 31 авг 2026)
  rewards:   'terra10gf6zq5f0nrpcx0k2zlsrv79ec28p320fezq9q', // REP Rewards 25%
  reserve:   'terra1e0m2ajgn5m8tq9dehu5w5zlvaklagdpcaeuw3a', // Reserve 15%
  liquidity: 'terra1n9ntqdyf9st6x8uxz5fswa282evu2kgpzcyxef', // Liquidity 50%
  dev:       'terra17928vmmve4tjkyh6swc2s2dfvthdpjqhttyw5j', // Development 10%
  // Circuit. Пул зон - такие же деньги протокола, как daily и weekly, и
  // входит в TVL. Кошелёк выкупа копит LUNC до порога покупки TCO и тоже
  // входит. Кошелёк сжигания держит TCO, а не LUNC, - в TVL НЕ входит.
  circuit:   'terra1e53vkyt829lqjq38tqxlukgqsg9mxlwdq6mjsr', // Circuit Pool
  tcoBuy:    'terra1e2cn6vayjjf85ehatmcchcrp2awlfyuu7pu5y2', // TCO buyback
  tcoBurn:   'terra1c35meph8ke6g5xh6xc50qzhek3kyaxukyq2lpg', // TCO held for burn
};
// Казна 5-минутных раундов. Капитал лежит внутри контракта раундов (house),
// туда же копится половина комиссий для казны (fees) до вывода советом.
// Это деньги протокола, поэтому входят в TVL. Ставки игроков в том же
// контракте - не наши и в TVL не входят. Стартовый капитал - 300K из
// Liquidity и 200K из Reserve 17.12.2026; при новом пополнении советом
// поправить T_ROUNDS_SEED, иначе «Result since launch» покажет его как доход.
const T_ROUNDS = 'terra1n73g3el7a86ytmtvzds22c7h6dx6tpryrrdqeh2cmu4p3a2fcr9q79v4mp';
const T_ROUNDS_SEED = 500_000_000_000;
const T_TCO_TOKEN = 'terra1566znlxwke0kp9jkhe6qgapsmcfdmc7k9czh380tlx80va8zlsgqzvjtfp';
const T_TCO_BOND  = 'terra1xnejslpfa398nn2mexv34y8737fcq998zz4dsnq74qn464lu9m4s604du5';
const T_DRAW_WORKER = 'https://oracle-draw.vladislav-baydan.workers.dev';
const T_LCD = [
  // Раньше первым стоял terra-classic.publicnode.com - это RPC-хост, REST API
  // он не отдаёт. Каждый из семи запросов баланса сначала бился о него впустую.
  //
  // lcd.terraclassic.community и terra-classic-lcd.hexxagon.io убраны: их
  // домены больше не резолвятся (ERR_NAME_NOT_RESOLVED), и каждый запрос к
  // ним - это ожидание таймаута DNS перед переходом к рабочему узлу.
  'https://terra-classic-lcd.publicnode.com',
  'https://lcd.terra-classic.hexxagon.io',
];
// Мемо транзакции пишет кто угодно: достаточно послать копеечный перевод на
// отслеживаемый кошелёк, чтобы содержимое мемо попало в эту страницу. Раньше
// оно вставлялось в innerHTML сырым. Свой эскейпер, а не escHtml из nav.js:
// этот файл подключается раньше него.
function tEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function tFmt(uluna) {
  const n = uluna / 1_000_000;
  if (n >= 1_000_000) return (n/1_000_000).toFixed(2) + 'M LUNC';
  if (n >= 1_000)     return (n/1_000).toFixed(1) + 'K LUNC';
  return n.toLocaleString(undefined,{maximumFractionDigits:0}) + ' LUNC';
}
function tFmtUsd(uluna, price) {
  const usd = (uluna/1_000_000)*price;
  if (usd >= 1000) return '≈ $'+(usd/1000).toFixed(2)+'K USD';
  return '≈ $'+usd.toFixed(2)+' USD';
}
function tSet(id, val) { const e=document.getElementById(id); if(e) e.textContent=val; }
async function tFetchBal(addr) {
  for (const lcd of T_LCD) {
    try {
      const r = await fetch(`${lcd}/cosmos/bank/v1beta1/balances/${addr}`, {
        signal: AbortSignal.timeout(6000),
      });
      if (!r.ok) continue;
      const d = await r.json();
      const amt = d.balances?.find(b=>b.denom==='uluna')?.amount||'0';
      return parseInt(amt);
    } catch(e) { continue; }
  }
  return null;
}
async function tFetchPrice() {
  // Через воркер oracle-draw: там кэш в KV на 60 секунд и цепочка
  // CryptoCompare → CoinGecko. Прямой вызов CoinGecko из браузера шёл на
  // каждое открытие страницы, без кэша и без запасного источника, и упирался
  // в лимиты публичного API. Заодно цена на обоих сайтах теперь одна и та же.
  const W = (typeof O_DRAW_WORKER !== 'undefined' && O_DRAW_WORKER) || 'https://oracle-draw.vladislav-baydan.workers.dev';
  try {
    const r = await fetch(`${W}/lunc-price`, { signal: AbortSignal.timeout(8000) });
    if (r.ok) {
      const d = await r.json();
      if (d.LUNC > 0) return d.LUNC;
    }
  } catch(e) {}
  try {
    const r = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=terra-luna-classic&vs_currencies=usd', { signal: AbortSignal.timeout(8000) });
    const d = await r.json();
    if (d['terra-luna-classic']?.usd) return d['terra-luna-classic'].usd;
  } catch(e) {}
  return 0.00009;
}
let _countdownTimer = null;
function tStartCountdowns() {
  if (_countdownTimer) clearInterval(_countdownTimer);
  // Расписание и формат отсчёта - в общем файле assets/js/draw-schedule.js.
  // Он ПОБАЙТОВО тот же, что в репо oracle-draw (draw.terraoracle.io), и должен
  // грузиться обычным <script> ДО treasury.js. Своей арифметики здесь больше нет:
  // три независимые копии этой логики и разъехались 3 авг 2026.
  if (!window.DRAW_SCHEDULE) {
    console.error('[treasury] assets/js/draw-schedule.js не загружен - счётчики ' +
      'розыгрыша считать нечем. Проверь порядок <script> в index.html: ' +
      'draw-schedule.js должен идти ДО treasury.js.');
    return;
  }

  function tick() {
    var S = window.DRAW_SCHEDULE;
    // Один и тот же формат для обоих: >24ч → "1d 02:57", иначе → "02:57:23".
    // Раньше daily печатался с секундами, а weekly без - одинаковое время
    // выглядело по-разному и читалось как расхождение.
    tSet('t-daily-countdown',  S.format(S.msToNext('daily')));
    tSet('t-weekly-countdown', S.format(S.msToNext('weekly')));
  }
  tick(); _countdownTimer = setInterval(tick, 1000);
}
// Сумма uluna из событий transfer в логах транзакции. Для минта NFT
// (MsgExecuteContract) это единственное место, где видно движение монет -
// в самом сообщении LUNC не лежит. amount приходит строкой "N uluna" или
// "Nuluna", иногда несколько монет через запятую.
function sumTransferEvents(logs, wallet, dir) {
  if (!Array.isArray(logs)) return 0;
  const wantKey = dir === 'out' ? 'sender' : 'recipient';
  let total = 0;
  for (const lg of logs) {
    for (const ev of (lg.events || [])) {
      if (ev.type !== 'transfer') continue;
      // Атрибуты идут плоским списком recipient/sender/amount, повторяясь
      // тройками. Проходим окном по 3.
      const a = ev.attributes || [];
      for (let i = 0; i < a.length; i++) {
        if (a[i].key !== 'amount') continue;
        // ближайшие recipient и sender до этого amount
        let recipient = null, sender = null;
        for (let j = i; j >= 0; j--) {
          if (!sender && a[j].key === 'sender') sender = a[j].value;
          if (!recipient && a[j].key === 'recipient') recipient = a[j].value;
          if (sender && recipient) break;
        }
        const party = wantKey === 'sender' ? sender : recipient;
        const other = wantKey === 'sender' ? recipient : sender;
        if (party !== wallet) continue;
        if (other === wallet) continue; // самому себе
        for (const part of String(a[i].value).split(',')) {
          const m = part.trim().match(/^(\d+)\s*uluna$/);
          if (m) total += parseInt(m[1]);
        }
      }
    }
  }
  return total;
}

async function tLoadRecentTxs(retries = 5) {
  const el = document.getElementById('t-recent-txs');
  if (!el) {
    if (retries > 0) setTimeout(() => tLoadRecentTxs(retries - 1), 200);
    return;
  }
  el.innerHTML = '<div style="text-align:center;color:var(--muted);padding:20px;font-size:12px;">Loading transactions...</div>';

  // Helper: fetch txs for one wallet - tries FCD first, falls back to LCD
  const T_FCD = [
    'https://fcd.terra-classic.hexxagon.io',
    'https://terra-classic-fcd.publicnode.com',
  ];

  // dir: 'in' - что пришло на кошелёк, 'out' - что с него ушло
  async function fetchTxsFor(wallet, limit, dir) {
    let txs = [];
    const evKey = dir === 'out' ? 'transfer.sender' : 'transfer.recipient';

    {
      for (const lcd of T_LCD) {
        try {
          const url = `${lcd}/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(`${evKey}='${wallet}'`)}&pagination.limit=${limit}&order_by=2`;
          const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
          if (!r.ok) continue;
          const data = await r.json();
          // Convert LCD format to FCD-like format
          const bodies = data.txs || [];
          const metas  = data.tx_responses || [];
          txs = metas.map((meta, i) => ({
            txhash:    meta.txhash,
            timestamp: meta.timestamp,
            // События transfer - единственное место, где виден LUNC из
            // MsgExecuteContract (минт NFT): в самом сообщении его нет.
            // Старые ноды кладут их в logs[].events, новые - в плоский
            // tx_response.events. Сохраняем оба, sumTransferEvents съест любой.
            logs:   meta.logs || [],
            events: meta.events || [],
            tx: {
              value: {
                memo: bodies[i]?.body?.memo || '',
                msg:  (bodies[i]?.body?.messages || []).map(m => ({
                  type:  m['@type'] || '',
                  value: {
                    amount: m.amount, from_address: m.from_address, to_address: m.to_address,
                    // funds контрактного вызова - запасной путь, если логов нет
                    funds: m.funds || (m.msg && m.msg.funds) || null,
                  },
                })),
              },
            },
          }));
          if (txs.length) break;
        } catch(e) { continue; }
      }
    }

    const results = [];
    const CHAT_AMT     = 5_000_000_000;     // 5,000 LUNC
    const QA_AMT       = 100_000_000_000;   // 100,000 LUNC
    const TOL          = 0.08;

    // NFT tier thresholds - full price paid by user
    const NFT_TIERS = [
      { label: 'Legendary', min: 240_000_000_000, max: 260_000_000_000 },
      { label: 'Rare',      min:  120_000_000_000, max: 130_000_000_000 },
      { label: 'Common',    min:   23_000_000_000, max:  27_000_000_000 },
    ];

    for (const tx of txs) {
      const tsRaw = tx.timestamp ? new Date(tx.timestamp) : null;
      const ts = tsRaw
        ? tsRaw.toLocaleDateString('en-US',{month:'short',day:'numeric'}) + ' ' + tsRaw.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})
        : '';
      const tsMs = tsRaw ? tsRaw.getTime() : 0;
      const hash = tx.txhash || '';
      // Обрезаем сразу: в строке подписи мемо всё равно не помещается, а
      // длинное значение только раздувает разметку.
      const memo = String(tx.tx?.value?.memo || tx.tx?.body?.memo || '').slice(0, 120);
      const msgs = tx.tx?.value?.msg  || tx.tx?.body?.messages || [];

      // Переводы самому себе не считаем ни в одну, ни в другую сторону
      let rawUluna = 0;
      // Who the money came from (or went to). This is what tells a question
      // apart from a draw share when both are 25,000 LUNC.
      let counterparty = '';
      let viaEvents = false;
      let fromMarkets = false;
      for (const msg of msgs) {
        const to    = msg.value?.to_address   || msg.to_address   || '';
        const from  = msg.value?.from_address || msg.from_address || '';
        const coins = msg.value?.coins || msg.value?.amount || msg.amount || [];
        const lunc  = Array.isArray(coins) ? coins.find(c => c.denom === 'uluna') : null;
        if (!lunc) continue;
        if (dir === 'out') { if (from === wallet && to !== wallet) { rawUluna += parseInt(lunc.amount); counterparty = counterparty || to; } }
        else               { if (to === wallet && from !== wallet) { rawUluna += parseInt(lunc.amount); counterparty = counterparty || from; } }
      }

      // MsgSend ничего не дал → это контрактная транзакция (минт NFT).
      // Читаем события transfer из логов: recipient/sender/amount, где amount -
      // строка вида "25000000000uluna". Отбираем по нужной стороне и по кошельку.
      if (!rawUluna) {
        // logs[].events (старые ноды) ИЛИ плоский events (новые) - приводим
        // к единому виду [{events:[...]}] и разбираем.
        const logSets = (tx.logs && tx.logs.length) ? tx.logs
                      : (tx.events && tx.events.length) ? [{ events: tx.events }]
                      : [];
        rawUluna = sumTransferEvents(logSets, wallet, dir);
        // Контракт рынков платит казне и пулам розыгрыша при расчёте рынка.
        // Отличаем его от минта NFT по отправителю в событиях transfer.
        if (rawUluna && typeof PROPHECY_CONTRACT !== 'undefined') {
          fromMarkets = logSets.some(function (l) {
            return (l.events || []).some(function (ev) {
              return ev.type === 'transfer' && (ev.attributes || []).some(function (a) {
                return a.key === 'sender' && a.value === PROPHECY_CONTRACT;
              });
            });
          });
        }
        // No MsgSend means the transfer came out of a contract call, and the
        // only contract paying these wallets is the NFT one. That is a firmer
        // signal than any amount.
        if (rawUluna) viaEvents = true;
      }
      // Последний фолбэк - funds контрактного вызова (если логи не пришли)
      if (!rawUluna && dir === 'in') {
        for (const msg of msgs) {
          const funds = msg.value?.funds;
          const lunc  = Array.isArray(funds) ? funds.find(c => c.denom === 'uluna') : null;
          if (lunc) rawUluna += parseInt(lunc.amount);
        }
      }
      if (!rawUluna) continue;

      // Detect NFT tier by amount
      function detectNFTTier(amt) {
        for (const t of NFT_TIERS) {
          if (amt >= t.min && amt <= t.max) return t.label;
        }
        return null;
      }

      // Classify by destination wallet + amount
      // A mint reaches these wallets through the NFT contract, so it has no
      // MsgSend of its own. A draw share comes from a pool wallet. Anything
      // else arriving from an ordinary address is somebody paying for
      // something - and that holds whatever the discount was.
      const fromPool = counterparty === T_WALLETS.daily || counterparty === T_WALLETS.weekly;
      let label;
      if (dir === 'out') {
        label = wallet === T_WALLETS.daily  ? 'Daily draw - prize payout'
              : wallet === T_WALLETS.weekly ? 'Weekly draw - prize payout'
              : (memo || 'Treasury outflow');
      } else if (fromMarkets) {
        label = wallet === T_WALLETS.treasury ? 'Markets - protocol fee (2.5% of the losing side)'
              : 'Markets - draw pool share (2.5% of the losing side)';
      } else if (viaEvents) {
        const nftTier = detectNFTTier(rawUluna);
        const pool = wallet === T_WALLETS.weekly ? 'Weekly' : 'Daily';
        label = nftTier ? `Oracle Draw - ${pool} NFT | ${nftTier}` : `Oracle Draw - ${pool} NFT`;
      } else if (wallet === T_WALLETS.treasury) {
        if (fromPool)
          label = counterparty === T_WALLETS.daily
            ? 'Oracle Draw - Daily (10%)'
            : 'Oracle Draw - Weekly (10%)';
        else if (rawUluna >= CHAT_AMT*(1-TOL) && rawUluna <= CHAT_AMT*(1+TOL))
          label = 'DAO Chat message';
        else
          label = 'Q&A - Treasury';
      } else if (wallet === T_WALLETS.weekly) {
        label = fromPool ? (memo || 'Transfer') : 'Q&A - Weekly Pool';
      } else if (wallet === T_WALLETS.daily) {
        label = memo || 'Transfer';
      } else {
        label = memo || 'Transfer';
      }

      results.push({ label, amount: tFmt(rawUluna), hash, ts, tsMs, dir: dir === 'out' ? 'out' : 'in' });
    }
    return results;
  }

  try {
    // Три кошелька × два направления. Раньше спрашивали только
    // transfer.recipient, поэтому на странице было видно, как деньги
    // приходят, но не как уходят - выплаты победителям не показывались.
    const groups = await Promise.all([
      fetchTxsFor(T_WALLETS.treasury, 8, 'in'),
      fetchTxsFor(T_WALLETS.weekly,   8, 'in'),
      fetchTxsFor(T_WALLETS.daily,    8, 'in'),
      fetchTxsFor(T_WALLETS.treasury, 6, 'out'),
      fetchTxsFor(T_WALLETS.weekly,   6, 'out'),
      fetchTxsFor(T_WALLETS.daily,    6, 'out'),
    ]);

    // Одна транзакция может прийти из двух запросов (перевод между своими
    // кошельками) - оставляем по одной записи на пару хеш+направление
    const seen = new Set();
    const allTxs = groups.flat()
      .filter(t => { const k = t.hash + '|' + t.dir; if (seen.has(k)) return false; seen.add(k); return true; })
      .sort((a, b) => b.tsMs - a.tsMs)
      .slice(0, 14);

    if (!allTxs.length) {
      el.innerHTML = '<div style="text-align:center;color:var(--muted);padding:20px;font-size:12px;">No transactions yet</div>';
      return;
    }

    // Направление читается тремя способами сразу - стрелкой, знаком и цветом
    const ARROW = {
      in:  '<path d="M12 4.6v14.8"/><path d="M6.4 13.6 12 19.4l5.6-5.8"/>',
      out: '<path d="M12 19.4V4.6"/><path d="M6.4 10.4 12 4.6l5.6 5.8"/>',
    };
    el.innerHTML = allTxs.map(tx => {
      const isOut = tx.dir === 'out';
      const c = isOut ? '#ff8a7a' : '#66ffaa';
      return `
      <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 0;border-bottom:1px solid rgba(255,255,255,0.05);gap:12px;">
        <div style="display:flex;align-items:center;gap:9px;min-width:0;flex:1;">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;">${isOut ? ARROW.out : ARROW.in}</svg>
          <div style="min-width:0;">
            <div style="font-size:11px;color:var(--text);margin-bottom:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${tEsc(tx.label)}</div>
            <div style="font-size:10px;color:var(--muted);">${tEsc(tx.ts)}</div>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-shrink:0;">
          <span style="font-size:11px;font-weight:700;color:${c};font-family:Rajdhani,sans-serif;">${isOut ? '\u2212' : '+'}${tEsc(tx.amount)}</span>
          <a href="https://finder.terraport.finance/mainnet/tx/${encodeURIComponent(tx.hash)}" target="_blank" title="${tEsc(tx.hash)}"
            style="display:inline-flex;align-items:center;gap:4px;font-size:9px;color:var(--accent);text-decoration:none;background:rgba(84,147,247,0.08);border:1px solid rgba(84,147,247,0.2);border-radius:5px;padding:3px 8px;white-space:nowrap;">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.6 13.4a4.5 4.5 0 0 0 6.8.5l2.7-2.7a4.5 4.5 0 0 0-6.4-6.4l-1.5 1.5"/><path d="M13.4 10.6a4.5 4.5 0 0 0-6.8-.5l-2.7 2.7a4.5 4.5 0 0 0 6.4 6.4l1.5-1.5"/></svg>${tEsc(String(tx.hash).slice(0,8))}</a>
        </div>
      </div>`;
    }).join('');
  } catch(e) {
    el.innerHTML = '<div style="text-align:center;color:var(--muted);padding:20px;font-size:12px;">Could not load transactions</div>';
  }
}
async function loadTreasuryData() {
  if (typeof tLoadMarkets === 'function') tLoadMarkets();
  const btn = document.getElementById('t-refresh-btn');
  if (btn) { btn.textContent='Loading…'; btn.disabled=true; }

  const [price, tB, dB, wB, rB, resB, liqB, devB, cB, buyB, rH] = await Promise.all([
    tFetchPrice(),
    tFetchBal(T_WALLETS.treasury),
    tFetchBal(T_WALLETS.daily),
    tFetchBal(T_WALLETS.weekly),
    tFetchBal(T_WALLETS.rewards),
    tFetchBal(T_WALLETS.reserve),
    tFetchBal(T_WALLETS.liquidity),
    tFetchBal(T_WALLETS.dev),
    tFetchBal(T_WALLETS.circuit),
    tFetchBal(T_WALLETS.tcoBuy),
    tFetchRoundsHouse(),
  ]);

  const setWallet = (balId, usdId, bal) => {
    if (bal!==null) { tSet(balId,tFmt(bal)); tSet(usdId,tFmtUsd(bal,price)); }
    else { tSet(balId,'Error'); tSet(usdId,'Node unreachable'); }
  };

  setWallet('t-oracle-bal',   't-oracle-usd',   tB);
  setWallet('t-draw-bal',     't-draw-usd',     dB);
  setWallet('t-weekly-bal',   't-weekly-usd',   wB);
  setWallet('t-rewards-bal',  't-rewards-usd',  rB);
  setWallet('t-reserve-bal',  't-reserve-usd',  resB);
  setWallet('t-liquidity-bal','t-liquidity-usd',liqB);
  setWallet('t-dev-bal',      't-dev-usd',      devB);
  setWallet('t-circuit-bal',  't-circuit-usd',  cB);

  // Доли считаются по ПОСТУПЛЕНИЯМ, а не по остаткам: план 25/15/50/10
  // управляет входящим потоком, а остаток уменьшается расходами. Считать
  // долю остатка и подписывать её «actual» значило бы обвинять кошелёк
  // разработки в недоборе ровно за то, что с него тратили.
  //
  // Запрос тяжелее остальных (четыре поиска по LCD), поэтому не ждём его:
  // страница уже наполнена, полосы дорисуются сами.
  tLoadDistributionFlow();

  // Circuit добавлен в состав TVL: пул зон и кошелёк выкупа держат такие же
  // деньги протокола. На графике это даёт ступеньку в момент выкатки - смена
  // состава, а не ошибка данных.
  const total = (tB||0)+(dB||0)+(wB||0)+(rB||0)+(resB||0)+(liqB||0)+(devB||0)+(cB||0)+(buyB||0)
    // Казна раундов: 500K ушли туда из Liquidity и Reserve 17.12.2026. Без
    // неё TVL показывал минус на эту сумму, хотя деньги на месте.
    + (rH ? rH.house + rH.fees : 0);
  tShowRoundsHouse(rH);
  // График берёт отсюда сегодняшнюю точку. Без этого он рисовал последний
  // СНИМОК воркера и подписывал его «now», расходясь с заголовком на сумму,
  // изменившуюся с прошлого часа.
  window.__tvlTotalUluna = total;
  tSet('t-total-tvl', tFmt(total));
  tSet('t-total-usd', tFmtUsd(total,price));
  tSet('t-last-updated','Updated '+new Date().toLocaleTimeString());
  // Живой итог уходит в дельту: иначе она считается между снимками и после
  // вечернего розыгрыша расходится с показанным TVL на сумму выплаты.
  tLoadTvlDelta(total);

  tSetTco('t-tco-buy', buyB, '#38d9d0');
  tLoadCircuitStrip();

  if (btn) { btn.textContent='↻ Refresh'; btn.disabled=false; }
  tLoadRecentTxs();
}

// Полоса TCO: сколько зон продано, сколько TCO лежит до сжигания и насколько
// бондинг-кривая заполнена. Три независимых запроса - падение любого не должно
// ронять остальные, поэтому каждый в своём try.
// Ноль - это «ещё не накопилось», а не число, которым надо кричать. Крупный
// цветной 0 читался как поломка, поэтому пустое значение приглушается.
// unit: tFmt подписывает всё как LUNC, но кошелёк сжигания держит TCO -
// число там правильное, единица была чужой.
function tSetTco(id, uluna, color, unit) {
  const el = document.getElementById(id);
  if (!el) return;
  if (!uluna || uluna <= 0) {
    el.textContent = '-';
    el.style.color = 'var(--muted)';
    el.style.opacity = '.65';
  } else {
    el.textContent = unit ? tFmt(uluna).replace(/LUNC/, unit) : tFmt(uluna);
    el.style.color = color;
    el.style.opacity = '1';
  }
}

async function tLoadCircuitStrip() {
  const smart = async (contract, msg) => {
    const q = btoa(JSON.stringify(msg));
    for (const node of T_LCD) {
      try {
        const r = await fetch(`${node}/cosmwasm/wasm/v1/contract/${contract}/smart/${q}`,
                              { signal: AbortSignal.timeout(8000) });
        const d = await r.json();
        if (d.data !== undefined) return d.data;
      } catch (e) { /* следующий узел */ }
    }
    return null;
  };

  try {
    const r = await fetch(`${T_DRAW_WORKER}/circuit/state`, { signal: AbortSignal.timeout(8000) });
    if (r.ok) {
      const d = await r.json();
      tSet('t-circuit-zones', d.sold + '/' + d.maxZones);
    }
  } catch (e) { /* бейдж останется прочерком */ }

  try {
    const b = await smart(T_TCO_TOKEN, { balance: { address: T_WALLETS.tcoBurn } });
    // У TCO шесть знаков, как у LUNC, поэтому формат тот же
    if (b && b.balance !== undefined) tSetTco('t-tco-burn', Number(b.balance), '#ff8a7a', 'TCO');
  } catch (e) { /* прочерк */ }

  try {
    const info = await smart(T_TCO_BOND, { info: {} });
    if (info && info.completion_percentage !== undefined) {
      const pct = Number(info.completion_percentage) * 100;
      tSet('t-curve-pct', pct.toFixed(1) + '%');
      const bar = document.getElementById('t-curve-bar');
      if (bar) bar.style.width = Math.min(100, pct).toFixed(1) + '%';
      const raised = Number(info.vault_native || 0) / 1e6;
      const tcoLunc = Number(info.price || 0);
      const luncUsd = await tFetchPrice();
      let note = tFmt(Number(info.vault_native || 0)) + ' of 37.5M LUNC raised';
      if (tcoLunc > 0) {
        note += ' \u00b7 1 TCO = ' + tcoLunc.toFixed(4) + ' LUNC';
        if (luncUsd > 0) note += ' \u2248 $' + (tcoLunc * luncUsd).toFixed(8);
      }
      tSet('t-curve-note', note);
    }
  } catch (e) { /* прочерк */ }
}

// Раздел казны за период - по ОТПРАВКАМ с кошелька казны.
//
// Раньше здесь был поиск по `transfer.recipient` для каждого из четырёх
// адресов. На publicnode этот индекс неполон: для кошелька разработки он
// возвращал одну апрельскую транзакцию, хотя переводы шли регулярно. Доли
// остальных трёх при этом нормировались на сумму без четвёртого и выходили
// завышенными. Поиск по отправителю те же переводы находит полностью.
//
// Так и правильнее по смыслу: план 25/15/50/10 описывает раздел КАЗНЫ, а не
// любые поступления на адрес.
// Ротация ключей 24 окт 2026: казна переехала на новый адрес. Историю за период
// собираем с обоих, а переводы на старые адреса долей засчитываем новым.
const T_FLOW_OLD_TREASURY = 'terra1549z8zd9hkggzlwf0rcuszhc9rs9fxqfy2kagt';
const T_FLOW_ALIAS = {
  'terra1ty6fxd9u0jzae5lpzcs56rfclxg4q32hw5x4ce': 'terra10gf6zq5f0nrpcx0k2zlsrv79ec28p320fezq9q', // rewards
  'terra10q6syec2e27x8g76a0mvm3frgvarl5dz27a2jz': 'terra1e0m2ajgn5m8tq9dehu5w5zlvaklagdpcaeuw3a', // reserve
  'terra1gukarslv6c8n0s2259822l7059putpqxz405su': 'terra1n9ntqdyf9st6x8uxz5fswa282evu2kgpzcyxef', // liquidity
  'terra17g55uzkm6cr5fcl3vzcrmu73v8as4yvf2kktzr': 'terra17928vmmve4tjkyh6swc2s2dfvthdpjqhttyw5j', // dev
};

async function tOutflowFrom(sender, sinceMs, limit) {
  const q = encodeURIComponent(`transfer.sender='${sender}'`);
  let sawEmpty = false;
  for (const lcd of T_LCD) {
    try {
      const url = `${lcd}/cosmos/tx/v1beta1/txs?query=${q}&pagination.limit=${limit}&order_by=2`;
      const r = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (!r.ok) continue;
      const d = await r.json();
      const metas = d.tx_responses || [];
      const bodies = d.txs || [];
      if (!metas.length) { sawEmpty = true; continue; }

      const sums = {};
      let oldest = Infinity;
      for (let i = 0; i < metas.length; i++) {
        const ts = metas[i].timestamp ? Date.parse(metas[i].timestamp) : 0;
        if (ts) oldest = Math.min(oldest, ts);
        if (ts < sinceMs) continue;
        if (metas[i].code) continue;                    // неуспешные не считаем
        const msgs = ((bodies[i] || {}).body || {}).messages || [];
        for (const m of msgs) {
          if (!m.to_address) continue;
          const to = T_FLOW_ALIAS[m.to_address] || m.to_address;
          for (const c of (m.amount || [])) {
            if (c.denom !== 'uluna') continue;
            sums[to] = (sums[to] || 0) + Number(c.amount || 0);
          }
        }
      }
      return { sums, capped: metas.length >= limit && oldest > sinceMs };
    } catch (e) { /* следующий узел */ }
  }
  return sawEmpty ? { sums: {}, capped: false } : null;
}

async function tDistributionOutflow(sinceMs, limit = 100) {
  const parts = await Promise.all(
    [T_WALLETS.treasury, T_FLOW_OLD_TREASURY].map(s => tOutflowFrom(s, sinceMs, limit)));
  const ok = parts.filter(Boolean);
  if (!ok.length) return null;
  const sums = {};
  for (const part of ok)
    for (const [k, v] of Object.entries(part.sums)) sums[k] = (sums[k] || 0) + v;
  return { sums, capped: ok.some(x => x.capped) };
}

async function tLoadDistributionFlow(days = 30) {
  const since = Date.now() - days * 24 * 3600 * 1000;
  const keys = [
    ['rewards',   T_WALLETS.rewards,   25],
    ['reserve',   T_WALLETS.reserve,   15],
    ['liquidity', T_WALLETS.liquidity, 50],
    ['dev',       T_WALLETS.dev,       10],
  ];

  const res = await tDistributionOutflow(since);
  if (!res) {
    keys.forEach(([k]) => tSet('t-' + k + '-pct', 'flow unavailable'));
    return;
  }

  const got = keys.map(([, addr]) => res.sums[addr] || 0);
  const total = got.reduce((s, x) => s + x, 0);

  keys.forEach(([k], i) => {
    const share = total > 0 ? (got[i] / total) * 100 : 0;
    tSet('t-' + k + '-pct', total > 0
      ? share.toFixed(1) + '% of ' + days + 'd split'
      : 'no split in ' + days + 'd');
    const bar = document.getElementById('t-' + k + '-bar');
    if (bar) bar.style.width = Math.min(100, share).toFixed(1) + '%';
  });

  const note = document.getElementById('t-dist-note');
  if (note) {
    note.textContent = total > 0
      ? 'Bars: how the treasury split its outgoing funds over the last ' + days +
        ' days · ' + tFmt(total) + ' distributed' +
        (res.capped ? ' (sample hit its limit, the window may be shorter)' : '') +
        '. Marks show the target split.'
      : 'The treasury has not distributed anything in the last ' + days + ' days.';
  }
}

// Копирование адреса кошелька. Clipboard API недоступен вне защищённого
// контекста и в части встроенных браузеров кошельков, поэтому есть запасной
// путь через скрытое textarea + execCommand.
function tCopyAddr(ev, addr) {
  ev.preventDefault();
  ev.stopPropagation();
  const btn = ev.currentTarget;
  const done = () => { btn.classList.add('ok'); setTimeout(() => btn.classList.remove('ok'), 1300); };
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = addr;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) {}
    document.body.removeChild(ta);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(addr).then(done).catch(fallback);
  } else {
    fallback();
  }
}
window.tCopyAddr = tCopyAddr;

// Изменение TVL за 24 часа. Снимок пишет крон воркера oracle-draw раз в час,
// поэтому первые сутки после запуска дельты ещё нет - тогда блок просто скрыт.
async function tLoadTvlDelta(liveTotal) {
  const el = document.getElementById('t-tvl-delta');
  if (!el) return;
  const W = (typeof O_DRAW_WORKER !== 'undefined' && O_DRAW_WORKER) || 'https://oracle-draw.vladislav-baydan.workers.dev';
  try {
    const r = await fetch(`${W}/treasury-history`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) { el.style.display = 'none'; return; }
    const d = await r.json();

    // Точка отсчёта - снимок суточной давности. Конец окна - ЖИВОЙ итог со
    // страницы, а не снимок воркера: тот пишется раз в час и после розыгрыша
    // отстаёт на сумму выплаты, из-за чего дельта и показанный TVL описывали
    // разные моменты.
    const prev = d.prev;
    if (!prev || typeof prev.uluna !== 'number') { el.style.display = 'none'; return; }
    const base = (typeof liveTotal === 'number' && liveTotal > 0)
      ? liveTotal
      : (d.current && d.current.uluna);
    if (typeof base !== 'number') { el.style.display = 'none'; return; }

    const deltaUluna = base - prev.uluna;
    // Фактическое окно, а не константа: при пропущенном снимке подпись
    // скажет 25h вместо того, чтобы соврать про сутки.
    const hours = Math.max(1, Math.round((Date.now() - prev.ts) / 3_600_000));
    const lunc = deltaUluna / 1_000_000;
    const up = deltaUluna >= 0;
    const color = up ? '#66ffaa' : '#ff8a7a';
    const sign  = up ? '+' : '−';
    const mag   = Math.abs(lunc);
    const val   = mag >= 1_000_000 ? (mag/1_000_000).toFixed(2)+'M'
                : mag >= 1_000     ? (mag/1_000).toFixed(1)+'K'
                : Math.round(mag).toString();
    // Треугольник, а не стрелка. В списке транзакций стрелки означают
    // направление движения денег (приход рисуется ВНИЗ), здесь - рост или
    // падение. Одинаковые фигуры с противоположной логикой на одном экране
    // читались как ошибка.
    const arr = up
      ? '<path d="M12 5.5 20.5 19h-17z"/>'
      : '<path d="M12 18.5 3.5 5h17z"/>';
    el.innerHTML =
      '<span style="display:inline-flex;align-items:center;gap:5px;color:' + color + ';">' +
      '<svg width="11" height="11" viewBox="0 0 24 24" fill="' + color + '" stroke="none">' + arr + '</svg>' +
      sign + val + ' LUNC' +
      '</span>' +
      '<span style="color:var(--muted);font-weight:600;margin-left:6px;">' + hours + 'h</span>';
    el.style.display = 'block';
  } catch (e) {
    el.style.display = 'none';
  }
}


// ── Markets: что лежит в контракте рынков и куда уходят деньги ─────────────
//
// Всё считается из самого контракта, без своих оценок:
//   залоги       - bond рынков, ещё не возвращённые создателям;
//   в прогнозах  - банки живых рынков (YES + NO);
//   выплачено    - доли проигравшей стороны рассчитанных рынков по их же
//                  комиссиям: половина протокольной - казне, половина -
//                  пулам розыгрыша, доля создателя, отчисление в фонд
//                  продвижения.
async function tLoadMarkets() {
  const host = document.getElementById('t-markets');
  if (!host || typeof loadProphecyMarkets !== 'function' || typeof PROPHECY_CONTRACT === 'undefined') return;
  try {
    const [all, bal] = await Promise.all([loadProphecyMarkets(), tFetchBal(PROPHECY_CONTRACT)]);
    const live = all.filter((m) => ['open', 'locked', 'proposed', 'disputed'].includes(m.status));
    const bonds = all.filter((m) => !m.bond_returned && !['settled', 'void'].includes(m.status))
      .reduce((n, m) => n + Number(m.bond || 0), 0);
    const pools = live.reduce((n, m) => n + Number(m.pot_yes) + Number(m.pot_no), 0);
    let treasury = 0, draw = 0, creators = 0, boost = 0, settled = 0, voided = 0;
    all.forEach((m) => {
      if (m.status === 'void') { voided++; return; }
      if (m.status !== 'settled' || typeof m.outcome !== 'boolean') return;
      settled++;
      const losing = Number(m.outcome ? m.pot_no : m.pot_yes);
      const f = m.fees || {};
      const protocol = Math.floor(losing * Number(f.protocol_bps || 0) / 10000);
      draw += Math.floor(protocol / 2);
      treasury += protocol - Math.floor(protocol / 2);
      creators += Math.floor(losing * Number(f.creator_bps || 0) / 10000);
      boost += Math.floor(losing * Number(f.boost_bps || 0) / 10000);
    });
    const set = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    set('tm-balance', tFmt(bal));
    set('tm-bonds', tFmt(bonds));
    set('tm-pools', tFmt(pools));
    set('tm-live', String(live.length));
    set('tm-treasury', tFmt(treasury));
    set('tm-draw', tFmt(draw));
    set('tm-creators', tFmt(creators));
    set('tm-boost', tFmt(boost));
    set('tm-settled', settled ? settled + ' settled' + (voided ? ' · ' + voided + ' voided, everyone refunded' : '') + ' · the other 90% went to the winners'
      : 'Nothing settled yet. Each settlement splits 10% of the losing side as shown, the rest goes to the winners.');
  } catch (e) {
    const n = document.getElementById('tm-settled');
    if (n) n.textContent = 'Markets data is not available right now';
  }
}

// ── Rounds house: капитал казны 5-минутных раундов ─────────────────────────
//
// Из контракта, без оценок: {"house":{}} даёт капитал и комиссии для казны,
// баланс контракта минус они - это ставки игроков и невыбранные выигрыши
// (инвариант контракта: банк = house + fees + должное игрокам).
async function tFetchRoundsHouse() {
  const b64 = encodeURIComponent(btoa('{"house":{}}'));
  for (const base of T_LCD) {
    try {
      const [r, bank] = await Promise.all([
        fetch(`${base}/cosmwasm/wasm/v1/contract/${T_ROUNDS}/smart/${b64}`, { signal: AbortSignal.timeout(8000) }),
        tFetchBal(T_ROUNDS),
      ]);
      if (!r.ok) continue;
      const d = (await r.json()).data || {};
      const house = Number(d.balance || 0), fees = Number(d.fees || 0);
      return { house, fees, cap: Number(d.match_cap || 0), play: bank === null ? null : Math.max(0, bank - house - fees) };
    } catch (e) { /* следующий узел */ }
  }
  return null;
}

function tShowRoundsHouse(h) {
  const set = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
  if (!h) { set('tr-note', 'Rounds house data is not available right now'); return; }
  set('tr-house', tFmt(h.house));
  set('tr-cap', h.cap ? tFmt(h.cap) : '-');
  set('tr-seed', tFmt(T_ROUNDS_SEED));
  set('tr-fees', tFmt(h.fees));
  set('tr-play', h.play === null ? '-' : tFmt(h.play));
  // Итог казны с запуска: капитал сейчас против стартового. Комиссии для
  // казны сюда не входят - они уже не деньги казны раундов.
  const pnl = h.house - T_ROUNDS_SEED;
  const el = document.getElementById('tr-pnl');
  if (el) {
    el.textContent = (pnl > 0 ? '+' : pnl < 0 ? '-' : '') + tFmt(Math.abs(pnl));
    el.style.color = pnl >= 0 ? '#66ffaa' : '#ff8a7a';
  }
}

function showPage_treasury(e, _unused, skipHistory) {
  document.querySelectorAll('.page').forEach(p=>p.classList.remove('active'));
  document.querySelectorAll('.nav-tab').forEach(t=>t.classList.remove('active'));
  const pg = document.getElementById('page-treasury');
  if (pg) pg.classList.add('active');
  if (!skipHistory && history.pushState) history.pushState({ page: 'treasury' }, '', '/treasury');
  try { sessionStorage.setItem('currentPage', 'treasury'); } catch(e) {}
  if (typeof smoothScrollTop==='function') smoothScrollTop();
  loadTreasuryData();
  tStartCountdowns();
}
