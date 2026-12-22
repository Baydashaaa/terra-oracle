// ─── TREASURY DISTRIBUTION SCRIPT ───────────────────────────
// Pure HTTP + bip39/bip32/tiny-secp256k1 - no cosmjs, no feather.js
// Distributes Protocol Treasury balance to 4 wallets:
//   25% → REWARDS_WALLET   (REP weekly rewards)
//   15% → RESERVE_WALLET   (protocol stability buffer)
//   50% → LIQUIDITY_WALLET (manual liquidity provision)
//   10% → DEV_WALLET        (development & operations)

import fetch from 'node-fetch';
import { createHash } from 'crypto';

const WALLETS = {
  treasury:  'terra1cjpwx84jj2u822wmzuylfzsf99rr3gdn2sqesw',
  rewards:   'terra10gf6zq5f0nrpcx0k2zlsrv79ec28p320fezq9q',
  reserve:   'terra1e0m2ajgn5m8tq9dehu5w5zlvaklagdpcaeuw3a',
  liquidity: 'terra1n9ntqdyf9st6x8uxz5fswa282evu2kgpzcyxef',
  dev:       'terra17928vmmve4tjkyh6swc2s2dfvthdpjqhttyw5j',
};
const DISTRIBUTION = { rewards: 0.25, reserve: 0.15, liquidity: 0.50, dev: 0.10 };
const LCD_URL     = 'https://terra-classic-lcd.publicnode.com';
const CHAIN_ID    = 'columbus-5';
const GAS_LIMIT   = 300000;
const GAS_PRICE   = 28.325;
const GAS_RESERVE = 500_000_000n;
const MIN_BALANCE = 100_000_000_000n;
// Налог на перевод (burn tax) сеть удерживает ИЗ суммы перевода: получатель
// получает сумма × (1 - ставка), с кошелька казны уходит сумма + газ.
// Проверено 21.12: 215 000 отправлено, 211 775 получено. Проценты 25/15/50/10
// считаются от суммы ДО налога.
// Ставка берётся из цепочки функцией taxRate() и нужна только для отчёта
// в логе; запасное значение живёт в TAX_FALLBACK рядом с ней.

// ── Налог на перевод ────────────────────────────────────────────────────────
// Ставка живёт в конфигурации цепочки и уже менялась: документация обещала
// 0,5%, а фактически удерживается 1,5%. Поэтому спрашиваем её, а не зашиваем.
// Ноль в ответе считаем неответом - налог по факту есть в каждой транзакции,
// значит ноль означает "не тот параметр", а не "налога нет".
const TAX_FALLBACK = 0.015;
let _taxRate = null;

async function taxRate() {
  if (_taxRate !== null) return _taxRate;
  try {
    const r = await safeFetch(`${LCD_URL}/terra/tax/v1beta1/burn_tax_rate`);
    if (r.ok) {
      const v = Number((await r.json())?.tax_rate);
      if (Number.isFinite(v) && v > 0 && v < 0.2) {
        _taxRate = v;
        console.log(`ставка налога с цепочки: ${(v * 100).toFixed(2)}%`);
        return v;
      }
    }
  } catch (e) {
    console.warn('не удалось прочитать ставку налога:', e.message);
  }
  console.warn(`ставка налога недоступна, беру запасную ${(TAX_FALLBACK * 100).toFixed(2)}%`);
  _taxRate = TAX_FALLBACK;
  return _taxRate;
}

async function safeFetch(url, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  try { const res = await fetch(url, { ...opts, signal: ctrl.signal }); clearTimeout(t); return res; }
  catch(e) { clearTimeout(t); throw e; }
}

async function deriveKeypair(mnemonic) {
  const { mnemonicToSeedSync } = await import('bip39');
  const { BIP32Factory } = await import('bip32');
  const ecc = await import('tiny-secp256k1');
  const bip32 = BIP32Factory(ecc.default || ecc);
  const seed = mnemonicToSeedSync(mnemonic);
  const child = bip32.fromSeed(seed).derivePath("m/44'/330'/0'/0/0");
  return { privateKey: child.privateKey, publicKey: child.publicKey };
}

function bech32encode(prefix, words) {
  const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  function polymod(v) { let c=1; for(const x of v){const t=c>>25;c=((c&0x1ffffff)<<5)^x;for(let i=0;i<5;i++)if((t>>i)&1)c^=gen[i];}return c; }
  function expand(h) { const r=[]; for(const c of h)r.push(c.charCodeAt(0)>>5); r.push(0); for(const c of h)r.push(c.charCodeAt(0)&31); return r; }
  const cs=[]; const chk=polymod([...expand(prefix),...words,0,0,0,0,0,0])^1;
  for(let i=0;i<6;i++)cs.push((chk>>(5*(5-i)))&31);
  return prefix+'1'+[...words,...cs].map(x=>CHARSET[x]).join('');
}
function convertbits(data,fb,tb,pad=true){let a=0,b=0;const r=[],m=(1<<tb)-1;for(const v of data){a=((a<<fb)|v)&0xffffffff;b+=fb;while(b>=tb){b-=tb;r.push((a>>b)&m);}}if(pad&&b>0)r.push((a<<(tb-b))&m);return r;}
function pubkeyToAddress(pk) { const s=createHash('sha256').update(pk).digest(),r=createHash('ripemd160').update(s).digest(); return bech32encode('terra',convertbits(r,8,5)); }

function encodeVarint(n) { n=Number(n);const b=[];while(n>127){b.push((n&0x7f)|0x80);n=Math.floor(n/128);}b.push(n&0x7f);return Buffer.from(b); }
function encodeField(f,w,d) { const t=encodeVarint((f<<3)|w);if(w===2){return Buffer.concat([t,encodeVarint(d.length),d]);}return t; }

async function sendTokens(privateKey, publicKey, fromAddr, toAddr, amountUluna, memo, accountNumber, sequence) {
  const enc = s => Buffer.from(s);
  // Комиссия = только газ. Burn tax (1.5%) сеть удерживает из самого
  // перевода: получатель получает сумма × 0.985, а отправитель тратит сумму
  // + газ (проверено на транзакции чата 22.11: 5 000 = 4 925 + 75 налога).
  // Налог, добавленный к комиссии, уходил валидаторам ВТОРОЙ раз. Выплаты
  // circuit-draw.js платят только газ и проходят.
  const totalFee = Math.ceil(GAS_LIMIT*GAS_PRICE);

  const coinP   = Buffer.concat([encodeField(1,2,enc('uluna')),encodeField(2,2,enc(String(amountUluna)))]);
  const msgSP   = Buffer.concat([encodeField(1,2,enc(fromAddr)),encodeField(2,2,enc(toAddr)),encodeField(3,2,coinP)]);
  const anyMsg  = Buffer.concat([encodeField(1,2,enc('/cosmos.bank.v1beta1.MsgSend')),encodeField(2,2,msgSP)]);
  const txBodyP = Buffer.concat([encodeField(1,2,anyMsg),encodeField(2,2,enc(memo||''))]);
  const pubkeyAny = Buffer.concat([encodeField(1,2,enc('/cosmos.crypto.secp256k1.PubKey')),encodeField(2,2,encodeField(1,2,publicKey))]);
  const modeInfoP = encodeField(1,2,Buffer.concat([encodeVarint((1<<3)|0),encodeVarint(1)]));
  const signerP   = Buffer.concat([encodeField(1,2,pubkeyAny),encodeField(2,2,modeInfoP),encodeVarint((3<<3)|0),encodeVarint(sequence)]);
  const feeCoinP  = Buffer.concat([encodeField(1,2,enc('uluna')),encodeField(2,2,enc(String(totalFee)))]);
  const feeP      = Buffer.concat([encodeField(1,2,feeCoinP),encodeVarint((2<<3)|0),encodeVarint(GAS_LIMIT)]);
  const authInfoP = Buffer.concat([encodeField(1,2,signerP),encodeField(2,2,feeP)]);
  const signDocP  = Buffer.concat([encodeField(1,2,txBodyP),encodeField(2,2,authInfoP),encodeField(3,2,enc(CHAIN_ID)),encodeVarint((4<<3)|0),encodeVarint(accountNumber)]);

  const eccMod = await import('tiny-secp256k1');
  const secp256k1 = eccMod.default || eccMod;
  const sig = Buffer.from(secp256k1.sign(createHash('sha256').update(signDocP).digest(), privateKey));
  const txRawP = Buffer.concat([encodeField(1,2,txBodyP),encodeField(2,2,authInfoP),encodeField(3,2,sig)]);

  let res;
  try {
    res = await safeFetch(`${LCD_URL}/cosmos/tx/v1beta1/txs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tx_bytes: txRawP.toString('base64'), mode: 'BROADCAST_MODE_SYNC' }),
    });
  } catch (e) { throw new UnknownOutcome(`broadcast: ${e.message}`); }
  // Синхронная рассылка отвечает только о проверке в мемпуле (CheckTx), а не
  // о блоке. Раньше пустой ответ без code читался как успех. Теперь нужен
  // валидный ответ с явным code 0 и хешем; попадание в блок проверяет
  // confirmTx() ниже.
  // Явный отказ (tx_response с ненулевым code) - транзакции точно нет, номер
  // не израсходован. Всё остальное (обрыв, не-JSON, нет code или хеша) -
  // исход неизвестен: транзакция могла уйти в мемпул.
  let data;
  try { data = await res.json(); } catch { throw new UnknownOutcome(`broadcast: non-JSON response, HTTP ${res.status}`); }
  const tr = data?.tx_response;
  if (tr && typeof tr.code === 'number' && tr.code !== 0) throw new Error(`broadcast rejected, code ${tr.code}: ${tr.raw_log || ''}`);
  if (!res.ok || !tr || tr.code !== 0) throw new UnknownOutcome(`broadcast: unusable response, HTTP ${res.status}: ${JSON.stringify(data).slice(0, 200)}`);
  if (!/^[0-9A-F]{64}$/i.test(tr.txhash || '')) throw new UnknownOutcome(`broadcast: bad txhash ${tr.txhash}`);
  return tr.txhash.toUpperCase();
}

class UnknownOutcome extends Error {}

// Ждём транзакцию в блоке. Возвращает высоту, итоговый code и сколько
// реально пришло получателю (событие coin_received). Не нашли за отведённое
// время - исход неизвестен: дальше не шлём, сначала сверка.
async function confirmTx(hash, toAddr, timeoutMs = 120000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    await new Promise(r => setTimeout(r, 4000));
    let r;
    try { r = await safeFetch(`${LCD_URL}/cosmos/tx/v1beta1/txs/${hash}`); } catch { continue; }
    if (r.status === 404 || r.status === 400) continue;      // ещё не в блоке
    if (!r.ok) continue;
    let j; try { j = await r.json(); } catch { continue; }
    const tr = j?.tx_response;
    if (!tr) continue;
    let credited = 0n;
    for (const ev of tr.events || []) {
      if (ev.type !== 'coin_received') continue;
      const a = Object.fromEntries((ev.attributes || []).map(x => [x.key, x.value]));
      if (a.receiver === toAddr && /^\d+uluna$/.test(a.amount || '')) credited += BigInt(a.amount.slice(0, -5));
    }
    return { height: Number(tr.height), code: tr.code, log: tr.raw_log || '', credited };
  }
  throw new UnknownOutcome(`${hash} not found in a block after ${Math.round(timeoutMs / 1000)} s`);
}

// Защита от повторного и параллельного запуска: если казна уже рассылала
// "Treasury: ..." за последние 5 суток, второй прогон отказывается, пока не
// передан FORCE=1. Иначе перезапуск после частичного сбоя заново делил бы
// остаток 25/15/50/10, и уже получившие доли получали бы ещё раз.
async function recentDistribution(addr) {
  const q = encodeURIComponent(`message.sender='${addr}'`);
  const r = await safeFetch(`${LCD_URL}/cosmos/tx/v1beta1/txs?query=${q}&pagination.limit=20&order_by=ORDER_BY_DESC`);
  if (!r.ok) throw new Error(`history check failed, HTTP ${r.status}: refusing to run blind`);
  const j = await r.json();
  const since = Date.now() - 5 * 86400e3;
  return (j.tx_responses || []).filter(t => Date.parse(t.timestamp) >= since
    && String(t.tx?.body?.memo || '').startsWith('Treasury:'))
    .map(t => {
      const memo = t.tx.body.memo, p = parseMemo(memo);
      let credited = 0n;
      for (const ev of t.events || []) {
        if (ev.type !== 'coin_received') continue;
        const a = Object.fromEntries((ev.attributes || []).map(x => [x.key, x.value]));
        if (p && a.receiver === WALLETS[p.key] && /^\d+uluna$/.test(a.amount || '')) credited += BigInt(a.amount.slice(0, -5));
      }
      return { hash: t.txhash, height: t.height, time: Date.parse(t.timestamp), memo, code: t.code, credited, ...(p || {}) };
    });
}

// Every transfer carries the whole plan of its run in the memo:
//   "Treasury: <run> <leg> plan=dev:<u>,reserve:<u>,rewards:<u>,liquidity:<u>"
// so a run interrupted half-way can be resumed from the chain alone, paying
// only the legs without a confirmed transfer, at the amounts first planned.
function planMemo(run, key, amounts) {
  return `Treasury: ${run} ${key} plan=` + ORDER.map(k => `${k}:${amounts[k] || 0}`).join(',');
}
function parseMemo(memo) {
  const m = String(memo).match(/^Treasury: (\S+) (dev|reserve|rewards|liquidity) plan=(\S+)$/);
  if (!m) return null;
  const plan = {};
  for (const x of m[3].split(',')) { const [k, v] = x.split(':'); if (!(k in DISTRIBUTION) || !/^\d+$/.test(v)) return null; plan[k] = Number(v); }
  return { run: m[1], key: m[2], plan };
}
// Chain rounding, measured: a 215,000,000,000 uluna send credited exactly
// 211,775,000,000 at 1.5%, and 73,500 at 0.5% credited 73,133 (the tax
// 367.5 is truncated). So the credit is amount - floor(amount * rate).
const expectedNet = (amount, rate) => BigInt(amount) - BigInt(Math.floor(amount * rate));
// Smallest first: if money runs short, the smallest share fails, not 10% of dev.
const ORDER = ['dev', 'reserve', 'rewards', 'liquidity'];

async function run() {
  // Холостой прогон: доходим до полного плана и останавливаемся перед
  // отправкой. Параметр в воркфлоу был объявлен, но не передавался и не
  // читался - кнопка была, поведения за ней не было.
  const DRY = /^(1|true|yes)$/i.test(process.env.DRY_RUN || '');

  const mnemonic = process.env.TREASURY_MNEMONIC;
  if (!mnemonic && !DRY) throw new Error('TREASURY_MNEMONIC not set');

  console.log('=== Treasury Distribution ===');
  console.log(`Date: ${new Date().toISOString()}`);

  const balRes  = await safeFetch(`${LCD_URL}/cosmos/bank/v1beta1/balances/${WALLETS.treasury}`);
  const balData = await balRes.json();
  const balance = BigInt(balData.balances?.find(b=>b.denom==='uluna')?.amount||'0');
  console.log(`Balance: ${(Number(balance)/1_000_000).toLocaleString()} LUNC`);

  const RESUME = /^(1|true|yes)$/i.test(process.env.RESUME || '');
  if (balance < MIN_BALANCE && !RESUME) { console.log('Below minimum (100,000 LUNC). Skipping.'); process.exit(0); }

  // Сколько можно раздать, чтобы хватило на всё.
  //
  // Расход кошелька = сумма переводов + газ за четыре штуки. Налог из
  // расхода не вычитается: сеть берёт его из самих переводов.
  // Отсюда: distributable = balance - 4×газ - запас (GAS_RESERVE).
  const gasFee = Math.ceil(GAS_LIMIT * GAS_PRICE);
  const budget = Number(balance) - 4 * gasFee - Number(GAS_RESERVE);
  // Ставка та же, что потом заплатится на каждом переводе. Если считать
  // бюджет по одной, а платить по другой, последняя выплата снова окажется
  // без покрытия - ровно та поломка, из-за которой появился этот расчёт.
  const rate = await taxRate();
  // Налог не прибавляется к расходу кошелька: он вычитается из переводов.
  const distributable = Math.floor(budget);
  // a resume pays the first plan, not a new one, so it may run on a small balance
  if (distributable <= 0 && !RESUME) throw new Error('Balance too small to cover fees');

  // Порядок (ORDER) - от мелкой доли к крупной. Если денег всё же не хватит,
  // не пройдёт наименьшая, а не десять процентов бюджета разработки.
  let amounts = {};
  let assigned = 0;
  for (const key of ORDER.slice(0, -1)) {
    amounts[key] = Math.floor(distributable * DISTRIBUTION[key]);
    assigned += amounts[key];
  }
  // Крупнейшей доле - остаток: так округления никуда не пропадают
  amounts[ORDER[ORDER.length - 1]] = distributable - assigned;

  const planTax = Object.values(amounts).reduce((s, x) => s + Math.ceil(x * rate), 0);
  const planSpend = Object.values(amounts).reduce((s, x) => s + x, 0) + 4 * gasFee;

  console.log(DRY ? '\n=== DRY RUN - nothing will be sent ===\nPlan:' : '\nPlan:');
  for (const [key, amt] of Object.entries(amounts)) {
    console.log(`  ${key.padEnd(12)} ${DISTRIBUTION[key]*100}%  →  ${(amt/1_000_000).toLocaleString()} LUNC  →  ${WALLETS[key]}`);
  }
  const L = n => (n / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 0 });
  console.log(`\n  distributable ${L(distributable)} LUNC`);
  console.log(`  burn tax      ${L(planTax)} LUNC  (${(rate * 100).toFixed(2)}%, taken out of the transfers - recipients get that much less)`);
  console.log(`  gas           ${L(4 * gasFee)} LUNC  (4 × ${L(gasFee)})`);
  console.log(`  total spend   ${L(planSpend)} LUNC of ${L(Number(balance))} LUNC`);
  console.log(`  left on wallet ${L(Number(balance) - planSpend)} LUNC`);

  // Адрес подписанта сверяем и в холостом прогоне: несовпадение мнемоники -
  // ровно та ошибка, которую хочется поймать заранее, а не в среду.
  let privateKey = null, publicKey = null, sender = null;
  if (mnemonic) {
    ({ privateKey, publicKey } = await deriveKeypair(mnemonic));
    sender = pubkeyToAddress(publicKey);
    if (sender !== WALLETS.treasury) throw new Error(`Address mismatch: got ${sender}`);
    console.log(`\nSigner: ${sender}`);
  } else {
    console.log('\nSigner: (no mnemonic - signature check skipped)');
  }

  if (DRY) {
    console.log('\n=== DRY RUN - nothing sent ===');
    process.exit(0);
  }

  const FORCE = /^(1|true|yes)$/i.test(process.env.FORCE || '');
  const prior = await recentDistribution(sender);
  // The latest run with a plan in its memos, and which of its legs are paid.
  const lastRun = prior.find(p => p.run)?.run || null;
  const legs = prior.filter(p => p.run && p.run === lastRun);
  const paid = new Set(legs.filter(p => p.code === 0 && p.credited > 0n).map(p => p.key));
  const lastPlan = legs[0]?.plan || null;
  const unpaid = lastPlan ? ORDER.filter(k => lastPlan[k] > 0 && !paid.has(k)) : [];
  let runTag = new Date().toISOString().slice(0, 16) + 'Z';
  if (RESUME) {
    if (!lastRun) { console.error('RESUME: no distribution with a plan in the last 5 days'); process.exit(1); }
    if (!unpaid.length) { console.log(`RESUME: run ${lastRun} is complete, nothing to send`); process.exit(0); }
    const newest = Math.max(...legs.map(p => p.time));
    if (Date.now() - newest < 10 * 60e3) {
      console.error('RESUME: the run\'s last transfer is under 10 minutes old; a pending transfer could still land. Wait and rerun.');
      process.exit(1);
    }
    runTag = lastRun;
    amounts = Object.fromEntries(unpaid.map(k => [k, lastPlan[k]]));
    const need = Object.values(amounts).reduce((s, x) => s + x, 0) + unpaid.length * gasFee;
    console.log(`\nRESUME run ${lastRun}: paid ${[...paid].join(', ') || 'none'}; sending ${unpaid.map(k => `${k} ${(amounts[k] / 1e6).toLocaleString()}`).join(', ')} LUNC as first planned`);
    if (need > Number(balance)) { console.error(`RESUME: needs ${(need / 1e6).toLocaleString()} LUNC, wallet has ${(Number(balance) / 1e6).toLocaleString()}`); process.exit(1); }
  } else if (prior.length) {
    console.error('\nTreasury already sent distribution transfers in the last 5 days:');
    for (const p of prior) console.error(`  ${p.height} ${p.hash} code ${p.code} "${p.memo}"`);
    if (unpaid.length) {
      console.error(`Run ${lastRun} is incomplete (unpaid: ${unpaid.join(', ')}). Use RESUME=1: a fresh run would split the remainder 25/15/50/10 again.`);
      process.exit(1);
    }
    if (!FORCE) { console.error('Reconcile them first; rerun with FORCE=1 only if this run is meant to happen.'); process.exit(1); }
  }
  const fullPlan = RESUME ? lastPlan : amounts;
  const fs = await import('fs');
  const summary = { run: runTag, resume: RESUME, started: new Date().toISOString(), balance: String(balance),
    tax_rate: rate, plan: Object.fromEntries(Object.entries(fullPlan).map(([k, v]) => [k, String(v)])), results: [] };
  const save = () => { try { fs.writeFileSync('distribution-result.json', JSON.stringify(summary, null, 2)); } catch {} };
  save();   // the plan is on disk before the first transfer

  // Fetch account ONCE up front. sendTokens needs accountNumber + sequence.
  // The sequence advances only once a tx is in a block (whatever its code);
  // a tx rejected at broadcast does not consume it.
  const accRes = await safeFetch(`${LCD_URL}/cosmos/auth/v1beta1/accounts/${sender}`);
  const acct   = (await accRes.json())?.account || {};
  const accountNumber = parseInt(acct.account_number || '0');
  let   sequence      = parseInt(acct.sequence || '0');
  console.log(`Account #${accountNumber}, starting sequence ${sequence}`);

  const results = summary.results;
  let ok = 0, unknown = null;
  const failed = [];
  for (const key of ORDER) {
    const to = WALLETS[key];
    const amount = amounts[key];
    if (!amount || amount <= 0) continue;
    const expected = expectedNet(amount, rate);
    const row = { key, to, amount: String(amount), expected_net: String(expected) };
    results.push(row); save();
    console.log(`\nSending ${(amount/1_000_000).toLocaleString()} LUNC → ${key} (seq ${sequence})...`);
    let hash;
    try {
      hash = await sendTokens(privateKey, publicKey, sender, to, amount, planMemo(runTag, key, fullPlan), accountNumber, sequence);
      row.hash = hash;
    } catch (e) {
      if (e instanceof UnknownOutcome) {
        console.error(`  UNKNOWN: ${e.message}`);
        row.status = 'unknown'; unknown = `${key}: no usable broadcast response`;
        break;
      }
      // Rejected before a block: sequence not consumed, the next transfer can go.
      console.error(`  REJECTED: ${e.message}`);
      row.status = 'rejected'; row.error = e.message;
      failed.push(`${key}: ${e.message}`);
      continue;
    }
    try {
      const c = await confirmTx(hash, to);
      sequence++;   // in a block: consumed whatever the code
      row.height = c.height; row.code = c.code; row.credited = String(c.credited);
      if (c.code !== 0) {
        console.error(`  FAILED in block ${c.height}, code ${c.code}: ${c.log}`);
        row.status = 'failed'; failed.push(`${key}: code ${c.code} ${hash}`);
      } else if (c.credited <= 0n) {
        console.error(`  INCLUDED but no credit to ${to} found in ${hash}`);
        row.status = 'no_credit'; failed.push(`${key}: no credit seen ${hash}`);
      } else if (c.credited - expected > 1n || expected - c.credited > 1n) {
        // 1 uluna of slack for the rounding direction; anything more is wrong
        console.error(`  CREDIT MISMATCH: ${to} got ${c.credited}, expected ${expected} (${amount} less ${(rate * 100).toFixed(2)}% tax)`);
        row.status = 'credit_mismatch'; failed.push(`${key}: credited ${c.credited}, expected ${expected}, ${hash}`);
      } else {
        console.log(`  OK: ${hash} block ${c.height}, credited ${(Number(c.credited)/1e6).toLocaleString()} LUNC`);
        row.status = 'ok'; ok++;
        if (c.credited !== expected) row.note = `credited ${c.credited} vs expected ${expected}: rounding`;
      }
    } catch (e) {
      if (!(e instanceof UnknownOutcome)) throw e;
      console.error(`  UNKNOWN: ${e.message}`);
      row.status = 'unknown'; unknown = `${key}: ${hash}`;
      break;   // outcome unknown: stop the batch, reconcile before anything else
    } finally { save(); }
  }
  summary.finished = new Date().toISOString(); save();
  console.log('\nRESULT ' + JSON.stringify(summary));
  console.log(`\n=== Done: ${ok}/${Object.values(amounts).filter(x => x > 0).length} confirmed ===`);
  if (unknown || failed.length) console.error(`To finish this run later (after reconciling): RESUME=1, run ${runTag}.`);

  if (unknown) {
    console.error(`\nStopped: outcome unknown for ${unknown}. Check it on chain before any rerun.`);
    process.exit(1);
  }
  if (failed.length) {
    console.error(`\n${failed.length} transfer(s) failed:`);
    for (const f of failed) console.error('  ' + f);
    process.exit(1);
  }
}

run().catch(e => { console.error('Fatal:', e.message); process.exit(1); });
