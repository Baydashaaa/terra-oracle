// scripts/rounds-rep.js
// REP за 5-минутные раунды. Раз в сутки, после 00:00 UTC, за прошедший день.
//
// Правила (держать в согласии с разделом Reputation на сайте и в документации):
//   объём  +1 REP за каждые 50,000 LUNC в сыгранных раундах дня, до 20 REP;
//   серия  +10 REP за 5 верных прогнозов подряд, раз в день. В серию идут
//          только раунды со ставкой от 10,000 LUNC на одну сторону;
//   всего  не больше 30 REP в день на кошелёк.
// Сыгранный раунд - закончился UP или DOWN. Возвраты (пустая сторона, равная
// цена, нет цены) не считаются: там никто ничем не рисковал.
//
// Почему не за каждую ставку: казна закрывает пустую сторону, так что соперник
// есть всегда, и REP за участие фармился бы минимальной ставкой раз в 5 минут.
// Ожидаемая потеря игрока - около 1.5% объёма (3% с проигравшей стороны), то
// есть ~750 LUNC за 1 REP, близко к цене REP в чате и за вопросы.
//
// Откуда данные: прогнозы - из транзакций в контракт раундов (sender, сумма,
// раунд, сторона), исходы - из самого контракта. Ставки казны (keeper) не
// считаются. Решение целиком из цепочки, Worker только начисляет один раз на
// кошелёк и день и ставит запись в очередь Oracle Score.
//
// Запуск: node scripts/rounds-rep.js [YYYY-MM-DD]   (по умолчанию - вчера UTC)
//         DRY_RUN=1 - только напечатать, ничего не отправлять.

const ROUNDS   = process.env.ROUNDS_CONTRACT || 'terra1n73g3el7a86ytmtvzds22c7h6dx6tpryrrdqeh2cmu4p3a2fcr9q79v4mp';
const WORKER_URL     = process.env.WORKER_URL || '';
const ACTIONS_SECRET = process.env.ACTIONS_SECRET || '';
const DRY = process.env.DRY_RUN === '1';
const LCD_URLS = (process.env.LCD_URLS || 'https://terra-classic-lcd.publicnode.com,https://lcd.terra-classic.hexxagon.io')
  .split(',').map((s) => s.trim()).filter(Boolean);

const ULUNA = 1_000_000n;
const VOLUME_STEP   = 50_000n * ULUNA;   // 1 REP за столько объёма
const VOLUME_MAX    = 20;
const STREAK_LEN    = 5;
const STREAK_MIN    = 10_000n * ULUNA;
const STREAK_REP    = 10;
const DAY_MAX       = 30;

const log = (...a) => console.log(...a);

async function safeFetch(url, opts = {}, ms = 20000) {
  return fetch(url, { ...opts, signal: AbortSignal.timeout(ms) });
}

async function lcd(path) {
  let last;
  for (const base of LCD_URLS) {
    try {
      const r = await safeFetch(base + path);
      if (r.ok) return r.json();
      last = new Error(`${base}${path.slice(0, 80)} -> ${r.status}`);
    } catch (e) { last = e; }
  }
  throw last;
}

const smart = async (msg) => (await lcd(`/cosmwasm/wasm/v1/contract/${ROUNDS}/smart/${encodeURIComponent(Buffer.from(JSON.stringify(msg)).toString('base64'))}`)).data;

function dayBounds(arg) {
  const d = arg || new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error('day must be YYYY-MM-DD');
  const start = Date.parse(d + 'T00:00:00Z') / 1000;
  if (start + 86400 > Date.now() / 1000) throw new Error(`${d} is not over yet`);
  return { day: d, start, end: start + 86400 };
}

function parseMsg(m) {
  if (m && typeof m === 'object') return m;
  try { return JSON.parse(m); } catch { /* ниже base64 */ }
  try { return JSON.parse(Buffer.from(String(m), 'base64').toString()); } catch { return null; }
}

/** Все прогнозы в раунды, начинающиеся в [start, end). */
async function collectBets(start, end, roundSecs, keeper) {
  // Ставят на следующий раунд и через один, поэтому окно поиска шире дня на
  // два раунда в начале; ставки на раунды после конца дня отсеиваются по epoch.
  const from = start - 3 * roundSecs;
  const q = encodeURIComponent(`execute._contract_address='${ROUNDS}'`);
  const bets = [];
  const seen = new Set();
  for (let page = 1; page <= 500; page++) {
    const d = await lcd(`/cosmos/tx/v1beta1/txs?query=${q}&order_by=ORDER_BY_DESC&page=${page}&limit=100`);
    const txs = d.tx_responses || [];
    let oldest = Infinity;
    for (const t of txs) {
      const ts = Date.parse(t.timestamp) / 1000;
      oldest = Math.min(oldest, ts);
      if (seen.has(t.txhash) || (t.code || 0) !== 0 || ts < from) continue;
      seen.add(t.txhash);
      for (const m of t.tx?.body?.messages || []) {
        if (m['@type'] !== '/cosmwasm.wasm.v1.MsgExecuteContract' || m.contract !== ROUNDS) continue;
        const p = parseMsg(m.msg)?.predict;
        if (!p || m.sender === keeper) continue;
        const epoch = Number(p.epoch);
        if (!(epoch * roundSecs >= start && epoch * roundSecs < end)) continue;
        const amt = (m.funds || []).filter((c) => c.denom === 'uluna').reduce((s, c) => s + BigInt(c.amount), 0n);
        if (amt > 0n) bets.push({ wallet: m.sender, asset: String(p.asset), epoch, up: !!p.up, amount: amt, tx: t.txhash });
      }
    }
    if (txs.length < 100 || oldest < from) break;
  }
  return bets;
}

async function main() {
  const { day, start, end } = dayBounds(process.argv[2]);
  if (!DRY && (!WORKER_URL || !ACTIONS_SECRET)) throw new Error('WORKER_URL and ACTIONS_SECRET are required (or DRY_RUN=1)');
  const cfg = await smart({ config: {} });
  const roundSecs = Number(cfg.round_secs || 300);
  log(`rounds REP for ${day} UTC · contract ${ROUNDS.slice(0, 12)}… · house key ${cfg.keeper} excluded${DRY ? ' · DRY RUN' : ''}`);

  const bets = await collectBets(start, end, roundSecs, cfg.keeper);
  log(`${bets.length} prediction(s) by players`);
  if (!bets.length) return;

  // Исход каждого раунда, где были игроки.
  const outcome = new Map();
  for (const k of new Set(bets.map((b) => `${b.asset}:${b.epoch}`))) {
    const [asset, epoch] = k.split(':');
    const r = await smart({ round: { asset, epoch: Number(epoch) } });
    outcome.set(k, r && (r.outcome === 'up' || r.outcome === 'down') ? r.outcome : null);
    if (r && r.outcome === 'live') log(`  ! ${k} still live - not counted`);
  }

  // Кошелёк -> раунд -> {up, down}
  const byWallet = new Map();
  for (const b of bets) {
    const k = `${b.asset}:${b.epoch}`;
    if (!outcome.get(k)) continue;
    if (!byWallet.has(b.wallet)) byWallet.set(b.wallet, new Map());
    const m = byWallet.get(b.wallet);
    const pos = m.get(k) || { asset: b.asset, epoch: b.epoch, up: 0n, down: 0n };
    if (b.up) pos.up += b.amount; else pos.down += b.amount;
    m.set(k, pos);
  }

  const grants = [];
  for (const [wallet, rounds] of byWallet) {
    const list = [...rounds.entries()].map(([k, p]) => ({ ...p, outcome: outcome.get(k) }))
      .sort((a, b) => a.epoch - b.epoch || a.asset.localeCompare(b.asset));
    const volume = list.reduce((s, p) => s + p.up + p.down, 0n);
    const volRep = Math.min(VOLUME_MAX, Number(volume / VOLUME_STEP));

    // Серия: подряд верные раунды с одной стороной и ставкой от порога.
    // Мелкие и двусторонние раунды серию не продолжают и не обрывают.
    let run = 0, best = 0;
    for (const p of list) {
      const oneSide = (p.up > 0n) !== (p.down > 0n);
      const stake = p.up + p.down;
      if (!oneSide || stake < STREAK_MIN) continue;
      const right = (p.outcome === 'up') === (p.up > 0n);
      run = right ? run + 1 : 0;
      best = Math.max(best, run);
    }
    const streak = best >= STREAK_LEN;
    const points = Math.min(DAY_MAX, volRep + (streak ? STREAK_REP : 0));
    log(`  ${wallet}  ${list.length} round(s)  ${(volume / ULUNA).toLocaleString('en-US')} LUNC  best run ${best}  -> +${points} REP`);
    if (points > 0) grants.push({ wallet, points, volume: volume.toString(), rounds: list.length, streak });
  }

  if (!grants.length) { log('nothing to grant'); return; }
  if (DRY) { log(`[dry run] would grant ${grants.length} wallet(s)`); return; }

  const res = await safeFetch(`${WORKER_URL}/rep/rounds`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Actions-Secret': ACTIONS_SECRET },
    body: JSON.stringify({ day, contract: ROUNDS, grants }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`/rep/rounds -> ${res.status} ${j.error || ''}`);
  log(`granted ${j.granted || 0}, already done ${j.already || 0}, rejected ${j.rejected || 0}`);
}

main().catch((e) => { console.error('rounds-rep failed:', e.message); process.exit(1); });
