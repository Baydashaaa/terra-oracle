// ─── TREASURY DISTRIBUTION SCRIPT ───────────────────────────
// Pure HTTP + bip39/bip32/tiny-secp256k1 - no cosmjs, no feather.js
// Distributes Protocol Treasury balance to 4 wallets:
//   25% → REWARDS_WALLET   (REP weekly rewards)
//   15% → RESERVE_WALLET   (protocol stability buffer)
//   50% → LIQUIDITY_WALLET (manual liquidity provision)
//   10% → DEV_WALLET        (development & operations)

import fetch from 'node-fetch';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';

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

async function taxRate(strict = false) {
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
  // A real transfer needs the real rate: the expected net credit depends on it.
  if (strict) throw new Error('the burn tax rate could not be read from the chain');
  console.warn(`ставка налога недоступна, беру запасную ${(TAX_FALLBACK * 100).toFixed(2)}%`);
  return TAX_FALLBACK;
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

// ════════════════════════════════════════════════════════════════════════
// Durable batches, reconciled by account sequence (Nans review V4.2).
//
// THE RULE. Every transaction the treasury key ever lands consumes exactly one
// account sequence. Before anything is signed, the script reads the account
// sequence S and must identify the ONE transaction at every sequence from the
// ledger's checkpoint up to S - 1, each a payment recorded in the ledger or a
// transaction a person acknowledged there. The next transfer is signed with
// exactly S. So:
//   - a payment the ledger does not know (an older copy of the ledger, a
//     missing page, a lagging index) leaves a sequence unexplained: stop;
//   - a retry reuses the sequence of the attempt it replaces, and the chain
//     accepts one transaction per sequence: both can never land.
//
// Also:
//   - the plan, and each attempt's hash, are committed to this repository
//     before they are used; if the ledger cannot be written, nothing is sent;
//   - a receipt without a code, height, events or body is UNKNOWN, never
//     "failed"; only a complete receipt of our own transaction decides;
//   - any contradiction freezes the batch until a person reconciles it;
//   - a missing or malformed ledger stops the run: it is never created here.
// ════════════════════════════════════════════════════════════════════════

const LEDGER = process.env.TREASURY_LEDGER || 'data/treasury-ledger.json';
const PERSIST = process.env.LEDGER_PERSIST || 'git';      // git | file (tests)
const ORDER = ['dev', 'reserve', 'rewards', 'liquidity']; // smallest share first
const TIMEOUT_BLOCKS = 40;                                // ~4 minutes at ~6 s a block
const EXPIRY_MARGIN = 10;                                 // blocks past the timeout before a retry
const MAX_POLLS = 150;                                    // ~10 minutes at 4 s
const COOLDOWN_MS = 5 * 86400e3;                          // from completion or manual resolution
const HASH = /^[0-9A-F]{64}$/;

class UnknownOutcome extends Error {}
class StorageError extends Error {}
class LedgerError extends Error {}
/** The chain's answer is missing, partial or stale: nothing may be concluded. */
class Incomplete extends Error {}

const sleep = () => new Promise(r => setTimeout(r, 4000));
const isInt = (n, lo = 0) => Number.isSafeInteger(n) && n >= lo;

/** Every hash ever signed for a leg: the current one and the replaced ones. */
const attemptsOf = leg => [...(leg.attempts || []), ...(leg.hash ? [leg] : [])];

function checkLedger(l) {
  const bad = [];
  const need = (c, m) => { if (!c) bad.push(m); };
  need(l && l.version === 2, `schema version ${l?.version}, expected 2`);
  if (bad.length) return bad;
  need(l.sender === WALLETS.treasury, `sender ${l.sender} is not the treasury`);
  need(isInt(l.checkpoint?.sequence), 'checkpoint.sequence missing');
  need(Array.isArray(l.batches), 'batches missing');
  need(Array.isArray(l.acknowledged), 'acknowledged missing');
  if (bad.length) return bad;
  for (const a of l.acknowledged) need(isInt(a.seq) && HASH.test(a.hash || '') && String(a.note || '').trim(), `acknowledged entry ${JSON.stringify(a).slice(0, 80)} needs seq, hash and note`);
  const ids = new Set(), hashes = new Set();
  for (const b of l.batches) {
    const t = `batch ${b.id}`;
    need(/^\d{8}T\d{4}Z-[0-9a-f]{6}$/.test(b.id || ''), `${t}: malformed id`);
    need(!ids.has(b.id), `${t}: duplicate id`); ids.add(b.id);
    need(['open', 'frozen', 'complete', 'resolved'].includes(b.status), `${t}: status ${b.status}`);
    const keys = o => Object.keys(o || {}).sort().join(','), all = [...ORDER].sort().join(',');
    if (keys(b.plan) !== all || keys(b.legs) !== all) { bad.push(`${t}: plan and legs must be exactly ${all}`); continue; }
    need(ORDER.every(k => isInt(b.plan[k], 1)), `${t}: plan amounts`);
    need(ORDER.reduce((x, k) => x + b.plan[k], 0) === b.distributable, `${t}: the plan does not add up to ${b.distributable}`);
    need(Number.isFinite(Date.parse(b.created)), `${t}: created`);
    const live = b.status === 'open' || b.status === 'frozen';
    for (const k of ORDER) {
      const leg = b.legs[k], u = `${t} ${k}`;
      need(leg.amount === b.plan[k], `${u}: amount differs from the plan`);
      need(leg.memo === planMemo(b.id, k, b.plan), `${u}: memo differs from the plan`);
      need(leg.expected_net === expectedNet(leg.amount, leg.tax_rate), `${u}: expected net`);
      if (live) need(leg.to === WALLETS[k], `${u}: destination ${leg.to}`);
      need(['planned', 'broadcast', 'rejected', 'failed', 'expired', 'confirmed', 'mismatch'].includes(leg.status), `${u}: status ${leg.status}`);
      need(leg.status === 'planned' || leg.hash, `${u}: ${leg.status} without a hash`);
      for (const a of attemptsOf(leg)) {
        need(HASH.test(a.hash || '') && isInt(a.seq) && isInt(a.timeout_height, 1), `${u}: malformed attempt`);
        need(!hashes.has(a.hash), `${u}: hash ${a.hash} recorded twice`); hashes.add(a.hash);
      }
      if (leg.status === 'confirmed') need(isInt(leg.height, 1) && isInt(leg.credited, 1) && Math.abs(leg.credited - leg.expected_net) <= 1, `${u}: confirmed without a full receipt`);
      if (b.status === 'complete') need(leg.status === 'confirmed', `${u}: ${leg.status} in a complete batch`);
    }
    if (b.status === 'complete') need(Number.isFinite(Date.parse(b.completed)), `${t}: completed date`);
    if (b.status === 'resolved') need(Number.isFinite(Date.parse(b.resolved_at)) && String(b.resolved_note || '').trim(), `${t}: resolved needs resolved_at and resolved_note`);
  }
  need(l.batches.filter(b => b.status === 'open' || b.status === 'frozen').length <= 1, 'more than one open batch');
  return bad;
}

let persistCount = 0;
function loadLedger() {
  if (!fs.existsSync(LEDGER)) throw new LedgerError(`${LEDGER} is missing. Restore it from git; it is never created by this script`);
  let l;
  try { l = JSON.parse(fs.readFileSync(LEDGER, 'utf8')); }
  catch (e) { throw new LedgerError(`${LEDGER} unreadable: ${e.message}`); }
  const bad = checkLedger(l);
  if (bad.length) throw new LedgerError(`${LEDGER} is not valid: ${bad.slice(0, 5).join('; ')}`);
  return l;
}
const git = (...a) => execFileSync('git', a, { stdio: 'pipe' }).toString();
function persist(ledger, message) {
  persistCount++;
  const failAt = Number(process.env.LEDGER_FAIL_AT || 0);  // test hook: the Nth write fails
  try {
    if (failAt && persistCount >= failAt) throw new Error('simulated storage failure');
    const bad = checkLedger(ledger);
    if (bad.length) throw new Error('refusing to save an invalid ledger: ' + bad.slice(0, 3).join('; '));
    const tmp = LEDGER + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2) + '\n');
    fs.renameSync(tmp, LEDGER);
    if (PERSIST === 'git') {
      git('add', LEDGER);
      git('commit', '-m', `treasury ledger: ${message}`, '--', LEDGER);
      let pushed = false, last = '';
      for (let i = 0; i < 3 && !pushed; i++) {
        try { git('pull', '--rebase', '--quiet'); git('push', '--quiet'); pushed = true; }
        catch (e) { last = String(e.stderr || e.message).slice(0, 200); }
      }
      if (!pushed) throw new Error('git push failed: ' + last);
    }
  } catch (e) {
    throw new StorageError(`ledger not saved (${message}): ${e.message}`);
  }
}

// Every transfer's memo carries its batch and the whole plan, so the chain
// alone also shows what a batch was meant to be.
function planMemo(id, key, plan) {
  return `Treasury: ${id} ${key} plan=` + ORDER.map(k => `${k}:${plan[k] || 0}`).join(',');
}
// Chain rounding, measured: 215,000,000,000 uluna at 1.5% credited exactly
// 211,775,000,000; 73,500 at 0.5% credited 73,133 (tax 367.5 truncated).
const expectedNet = (amount, rate) => amount - Math.floor(amount * rate);

async function chainHeight() {
  const r = await safeFetch(`${LCD_URL}/cosmos/base/tendermint/v1beta1/blocks/latest`);
  if (!r.ok) throw new Error(`latest block: HTTP ${r.status}`);
  const h = Number((await r.json())?.block?.header?.height);
  if (!(h > 0)) throw new Error('latest block: no height');
  return h;
}
async function account(addr) {
  const r = await safeFetch(`${LCD_URL}/cosmos/auth/v1beta1/accounts/${addr}`);
  if (!r.ok) throw new Error(`account: HTTP ${r.status}`);
  const a = (await r.json())?.account || {};
  const n = Number(a.account_number), s = Number(a.sequence);
  if (!Number.isInteger(n) || !Number.isInteger(s)) throw new Error('account: no number or sequence');
  return { accountNumber: n, sequence: s };
}
async function balanceOf(addr) {
  const r = await safeFetch(`${LCD_URL}/cosmos/bank/v1beta1/balances/${addr}`);
  if (!r.ok) throw new Error(`balance: HTTP ${r.status}`);
  return Number((await r.json()).balances?.find(b => b.denom === 'uluna')?.amount || '0');
}

/** The signed transfer and its hash, computed before broadcast (the tx hash
 *  is the sha256 of the raw bytes), with a timeout height after which the
 *  chain will never include it. */
async function buildTransfer(privateKey, publicKey, from, to, amount, memo, accountNumber, sequence, timeoutHeight) {
  const enc = s => Buffer.from(s);
  const fee = Math.ceil(GAS_LIMIT * GAS_PRICE);   // gas only: the burn tax comes out of the transfer
  const coinP   = Buffer.concat([encodeField(1,2,enc('uluna')),encodeField(2,2,enc(String(amount)))]);
  const msgSP   = Buffer.concat([encodeField(1,2,enc(from)),encodeField(2,2,enc(to)),encodeField(3,2,coinP)]);
  const anyMsg  = Buffer.concat([encodeField(1,2,enc('/cosmos.bank.v1beta1.MsgSend')),encodeField(2,2,msgSP)]);
  const txBodyP = Buffer.concat([encodeField(1,2,anyMsg),encodeField(2,2,enc(memo)),encodeVarint((3<<3)|0),encodeVarint(timeoutHeight)]);
  const pubkeyAny = Buffer.concat([encodeField(1,2,enc('/cosmos.crypto.secp256k1.PubKey')),encodeField(2,2,encodeField(1,2,publicKey))]);
  const modeInfoP = encodeField(1,2,Buffer.concat([encodeVarint((1<<3)|0),encodeVarint(1)]));
  const signerP   = Buffer.concat([encodeField(1,2,pubkeyAny),encodeField(2,2,modeInfoP),encodeVarint((3<<3)|0),encodeVarint(sequence)]);
  const feeCoinP  = Buffer.concat([encodeField(1,2,enc('uluna')),encodeField(2,2,enc(String(fee)))]);
  const feeP      = Buffer.concat([encodeField(1,2,feeCoinP),encodeVarint((2<<3)|0),encodeVarint(GAS_LIMIT)]);
  const authInfoP = Buffer.concat([encodeField(1,2,signerP),encodeField(2,2,feeP)]);
  const signDocP  = Buffer.concat([encodeField(1,2,txBodyP),encodeField(2,2,authInfoP),encodeField(3,2,enc(CHAIN_ID)),encodeVarint((4<<3)|0),encodeVarint(accountNumber)]);
  const eccMod = await import('tiny-secp256k1');
  const secp = eccMod.default || eccMod;
  const sig = Buffer.from(secp.sign(createHash('sha256').update(signDocP).digest(), privateKey));
  const raw = Buffer.concat([encodeField(1,2,txBodyP),encodeField(2,2,authInfoP),encodeField(3,2,sig)]);
  return { bytes: raw.toString('base64'), hash: createHash('sha256').update(raw).digest('hex').toUpperCase() };
}

/** Broadcast. An explicit CheckTx rejection (tx_response with a non-zero
 *  code) means the tx is not in the mempool. Anything else unusable, or a
 *  response whose hash is not the one we built, is an unknown outcome. */
async function broadcast(bytes, hash) {
  let res, data;
  try {
    res = await safeFetch(`${LCD_URL}/cosmos/tx/v1beta1/txs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tx_bytes: bytes, mode: 'BROADCAST_MODE_SYNC' }),
    });
  } catch (e) { throw new UnknownOutcome(`broadcast: ${e.message}`); }
  try { data = await res.json(); } catch { throw new UnknownOutcome(`broadcast: non-JSON, HTTP ${res.status}`); }
  const tr = data?.tx_response;
  if (tr && typeof tr.code === 'number' && tr.code !== 0) return { rejected: true, log: `code ${tr.code}: ${tr.raw_log || ''}` };
  if (!res.ok || !tr || tr.code !== 0) throw new UnknownOutcome(`broadcast: unusable response, HTTP ${res.status}`);
  if (String(tr.txhash || '').toUpperCase() !== hash) throw new UnknownOutcome(`broadcast: response hash ${tr.txhash} is not the signed tx ${hash}`);
  return { rejected: false };
}

/** Is this hash provably absent from the index? Only an explicit "not found"
 *  counts; every other answer throws. */
async function absent(hash) {
  let r, j;
  try { r = await safeFetch(`${LCD_URL}/cosmos/tx/v1beta1/txs/${hash}`); j = await r.json(); }
  catch (e) { throw new Incomplete(`lookup ${hash.slice(0, 12)}: ${e.message}`); }
  if (r.ok && j?.tx_response) return false;
  if (!r.ok && j?.code === 5) return true;                  // gRPC NotFound
  throw new Incomplete(`lookup ${hash.slice(0, 12)}: HTTP ${r.status} is not a clear "not found"`);
}

const landed = new Map();   // sequence -> complete tx_response, immutable once read
/** The one transaction the treasury landed at sequence s. The chain emits
 *  tx.acc_seq for every included transaction, successful or failed. */
async function txAtSequence(sender, s) {
  if (landed.has(s)) return landed.get(s);
  const at = `sequence ${s}`;
  let r, j;
  try {
    r = await safeFetch(`${LCD_URL}/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(`tx.acc_seq='${sender}/${s}'`)}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    j = await r.json();
  } catch (e) { throw new Incomplete(`${at}: ${e.message}`); }
  const list = j?.tx_responses;
  if (!Array.isArray(list)) throw new Incomplete(`${at}: no transaction list`);
  const total = j.total ?? j.pagination?.total;
  if (list.length !== 1 || (total != null && Number(total) !== 1)) throw new Incomplete(`${at}: ${list.length} transaction(s) returned, index total ${total ?? '-'}, expected exactly 1`);
  const tr = list[0];
  const miss = [];
  if (!HASH.test(String(tr.txhash || '').toUpperCase())) miss.push('hash');
  if (!(Number(tr.height) > 0)) miss.push('height');
  if (!Number.isInteger(tr.code)) miss.push('code');
  if (!Array.isArray(tr.events) || !tr.events.length) miss.push('events');
  if (!Array.isArray(tr.tx?.body?.messages) || !tr.tx.body.messages.length) miss.push('body');
  if (!(tr.events || []).some(e => e.type === 'tx' && (e.attributes || []).some(a => a.key === 'acc_seq' && a.value === `${sender}/${s}`))) miss.push('acc_seq');
  if (miss.length) throw new Incomplete(`${at}: receipt without a valid ${miss.join(', ')}`);
  landed.set(s, tr);
  return tr;
}

/** One validator for every receipt, first run and resume alike. The receipt is
 *  complete here (txAtSequence refuses partial ones).
 *  confirmed: code 0, exactly the planned MsgSend and memo, the hash and
 *    sequence we recorded, a credit within 1 uluna of the expected net.
 *  failed: the same transaction with a non-zero code and no credit.
 *  mismatch: anything else: freeze. */
function validateReceipt(tr, leg, att, sender) {
  const why = [], body = tr.tx.body;
  let credited = 0;
  for (const ev of tr.events) {
    if (ev.type !== 'coin_received') continue;
    const a = Object.fromEntries((ev.attributes || []).map(x => [x.key, x.value]));
    if (a.receiver === leg.to && /^\d+uluna$/.test(a.amount || '')) credited += Number(a.amount.slice(0, -5));
  }
  const m = body.messages[0] || {}, coins = m.amount || [];
  if (body.messages.length !== 1) why.push(`${body.messages.length} messages`);
  if (m['@type'] !== '/cosmos.bank.v1beta1.MsgSend') why.push(`type ${m['@type']}`);
  if (m.from_address !== sender) why.push(`from ${m.from_address}`);
  if (m.to_address !== leg.to) why.push(`to ${m.to_address}`);
  if (coins.length !== 1 || coins[0].denom !== 'uluna' || coins[0].amount !== String(leg.amount)) why.push(`amount ${JSON.stringify(coins)}`);
  if (body.memo !== leg.memo) why.push('memo differs from the plan');
  const net = att.expected_net ?? leg.expected_net;
  if (tr.code === 0 && Math.abs(credited - net) > 1) why.push(`credited ${credited}, expected ${net}`);
  if (tr.code !== 0 && credited) why.push(`code ${tr.code} yet ${credited} credited`);
  const base = { credited, height: Number(tr.height), hash: att.hash };
  if (why.length) return { ...base, status: 'mismatch', why };
  if (tr.code !== 0) return { ...base, status: 'failed', why: [`code ${tr.code}: ${String(tr.raw_log || '').slice(0, 120)}`] };
  return { ...base, status: 'confirmed' };
}

/** Explains every sequence from the checkpoint to the account's current one.
 *  Read only. Throws Incomplete when the chain's answer proves nothing.
 *  Returns { sequence, height, state, batch, legs, why }:
 *    clean    no open batch, every transaction explained
 *    pending  an open batch; legs[k].status says what each one is
 *    frozen   a contradiction, or a payment nobody recorded */
async function reconcile(ledger, sender) {
  const { sequence } = await account(sender).catch(e => { throw new Incomplete(e.message); });
  const height = await chainHeight().catch(e => { throw new Incomplete(e.message); });
  const from = ledger.checkpoint.sequence;
  if (sequence < from) throw new Incomplete(`account sequence ${sequence} is behind the checkpoint ${from}: stale node`);

  const known = new Map();     // hash -> { b, k, att }
  for (const b of ledger.batches) for (const k of ORDER) for (const att of attemptsOf(b.legs[k])) known.set(att.hash, { b, k, att });
  const acked = new Map(ledger.acknowledged.map(a => [a.hash, a]));
  const batch = ledger.batches.find(b => b.status === 'open' || b.status === 'frozen');
  const legs = {}, why = [];

  for (let s = from; s < sequence; s++) {
    const tr = await txAtSequence(sender, s);
    const hash = tr.txhash.toUpperCase(), x = known.get(hash);
    if (!x) {
      if (acked.get(hash)?.seq === s) continue;
      why.push(`sequence ${s}: ${hash} is not in the ledger (memo "${String(tr.tx.body.memo || '').slice(0, 60)}")`);
      continue;
    }
    if (x.att.seq !== s) { why.push(`${x.k}: ${hash} landed at sequence ${s}, recorded as ${x.att.seq}`); continue; }
    if (x.b !== batch) continue;                            // complete, or resolved by a person
    const v = validateReceipt(tr, batch.legs[x.k], x.att, sender);
    if (v.status === 'mismatch') why.push(`${x.k}: ${v.why.join('; ')}`);
    if (legs[x.k]?.status === 'confirmed' && v.status === 'confirmed') why.push(`${x.k}: paid twice, ${legs[x.k].hash} and ${hash}`);
    if (legs[x.k]?.status !== 'confirmed') legs[x.k] = v;
  }

  if (batch) for (const k of ORDER) {
    const leg = batch.legs[k];
    if (leg.hash && leg.seq < from) why.push(`${k}: sequence ${leg.seq} is before the checkpoint ${from}`);
    if (leg.status === 'confirmed' && legs[k]?.status !== 'confirmed') {
      if (leg.seq >= sequence) throw new Incomplete(`${k}: confirmed at sequence ${leg.seq}, the node reports ${sequence}: stale node`);
      why.push(`${k}: confirmed in the ledger, not on chain`);
    }
    // a failed older attempt says nothing about the current one
    if (legs[k] && (legs[k].status !== 'failed' || legs[k].hash === leg.hash)) continue;
    if (!leg.hash) { legs[k] = { status: 'planned' }; continue; }
    // its sequence was taken by another transaction, identified above (if it
    // was not ours, "why" already freezes the batch): this one cannot land
    if (leg.seq < sequence) { legs[k] = { status: 'expired', why: [`sequence ${leg.seq} was used by another transaction`] }; continue; }
    if (leg.seq > sequence) throw new Incomplete(`${k}: signed at sequence ${leg.seq}, the node reports ${sequence}: stale node`);
    // its sequence is still free: not landed
    if (height <= leg.timeout_height + EXPIRY_MARGIN) { legs[k] = { status: 'unknown', why: [`not in a block yet (height ${height}, times out after ${leg.timeout_height})`] }; continue; }
    if (!(await absent(leg.hash))) throw new Incomplete(`${k}: ${leg.hash.slice(0, 12)} is indexed while sequence ${sequence} reads as free: stale node`);
    legs[k] = { status: 'expired', why: [`timed out at ${leg.timeout_height}, sequence ${leg.seq} still free`] };
  }
  if (batch?.status === 'frozen') why.unshift(...(batch.frozen_why || ['frozen']));
  return { sequence, height, batch, legs, why, state: why.length || batch?.status === 'frozen' ? 'frozen' : batch ? 'pending' : 'clean' };
}

/** Retries while the index or a lagging node catches up. */
async function reconcileSoon(ledger, sender) {
  for (let i = 1; ; i++) {
    try { return await reconcile(ledger, sender); }
    catch (e) { if (!(e instanceof Incomplete) || i >= 4) throw e; await sleep(); }
  }
}

const L = n => (Number(n) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 6 });
const now = () => new Date().toISOString();

/** Writes what the chain proved into the ledger: the full receipt, saved
 *  before anything else happens. */
function absorb(ledger, v, label) {
  let changed = false;
  for (const k of ORDER) {
    const leg = v.batch.legs[k], x = v.legs[k];
    if (!x || !['confirmed', 'failed', 'expired', 'mismatch'].includes(x.status)) continue;
    if (leg.status === x.status && (x.status !== 'confirmed' || (leg.height && leg.credited))) continue;
    if (x.hash && x.hash !== leg.hash) {                    // an earlier attempt is the one that landed
      const a = leg.attempts.find(y => y.hash === x.hash);
      leg.attempts = [...leg.attempts.filter(y => y !== a), { hash: leg.hash, seq: leg.seq, timeout_height: leg.timeout_height, expected_net: leg.expected_net, ended: leg.status }];
      Object.assign(leg, { hash: a.hash, seq: a.seq, timeout_height: a.timeout_height });
    }
    Object.assign(leg, { status: x.status, why: x.why, credited: x.credited ?? null, height: x.height ?? null, checked: now() });
    changed = true;
  }
  if (v.state === 'frozen' && v.batch.status !== 'frozen') {
    Object.assign(v.batch, { status: 'frozen', frozen_why: v.why, frozen_at: now() });
    changed = true;
  }
  if (changed) persist(ledger, `${v.batch.id} ${label}`);
}

/** Signs and sends one leg at the sequence just reconciled, then waits for a
 *  proven outcome. Returns the leg's status, or 'unknown'. */
async function sendLeg(ledger, b, k, keys, sender) {
  const leg = b.legs[k];
  const { accountNumber } = await account(sender);
  const rate = await taxRate(true);
  const v = await reconcileSoon(ledger, sender);            // the last read before signing
  if (v.state !== 'pending' || !['planned', 'failed', 'expired'].includes(v.legs[k].status)) {
    absorb(ledger, v, `${k} not sent`);
    return v.state === 'frozen' ? 'mismatch' : 'unknown';
  }
  const timeout = v.height + TIMEOUT_BLOCKS;
  const tx = await buildTransfer(keys.privateKey, keys.publicKey, sender, leg.to, leg.amount, leg.memo, accountNumber, v.sequence, timeout);
  if (leg.hash) leg.attempts = [...(leg.attempts || []), { hash: leg.hash, seq: leg.seq, timeout_height: leg.timeout_height, expected_net: leg.expected_net, ended: v.legs[k].status }];
  Object.assign(leg, { hash: tx.hash, seq: v.sequence, timeout_height: timeout, tax_rate: rate, expected_net: expectedNet(leg.amount, rate), status: 'broadcast', at: now(), credited: null, height: null, why: undefined });
  persist(ledger, `${b.id} ${k} sending ${tx.hash.slice(0, 12)}`);          // saved before it leaves
  console.log(`  ${k}: ${L(leg.amount)} LUNC to ${leg.to}, seq ${leg.seq}, hash ${tx.hash}, times out after ${timeout}`);
  let rejected = null;
  try { const r = await broadcast(tx.bytes, tx.hash); if (r.rejected) rejected = r.log; }
  catch (e) { if (!(e instanceof UnknownOutcome)) throw e; console.log(`  ${k}: ${e.message}; resolving on chain`); }
  if (rejected) {
    leg.status = 'rejected'; leg.note = `CheckTx: ${rejected}`.slice(0, 200);
    persist(ledger, `${b.id} ${k} rejected at broadcast`);
    return 'rejected';
  }
  let last = '';
  for (let i = 0; i < MAX_POLLS; i++) {
    await sleep();
    let x;
    try { x = await reconcile(ledger, sender); }
    catch (e) { if (!(e instanceof Incomplete)) throw e; last = e.message; continue; }
    const st = x.state === 'frozen' ? 'mismatch' : x.legs[k].status;
    if (st === 'unknown') { last = x.legs[k].why.join('; '); continue; }
    absorb(ledger, x, `${k} ${st}`);
    console.log(`  ${k}: ${st}${leg.credited ? `, credited ${L(leg.credited)} at height ${leg.height}` : ''}${x.legs[k]?.why ? ' (' + x.legs[k].why.join('; ') + ')' : ''}`);
    return st;
  }
  console.log(`  ${k}: outcome still unknown: ${last}`);
  return 'unknown';
}

/** Can this runner save the ledger and read it back from the remote? Moves no
 *  money and needs no key. */
function storageCheck() {
  const ledger = loadLedger();
  const mark = `${now()} run ${process.env.GITHUB_RUN_ID || 'local'}`;
  ledger.storage_checks = [...(ledger.storage_checks || []), mark].slice(-5);
  persist(ledger, 'storage check');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-restore-'));
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
  git('fetch', '--quiet', 'origin', branch);
  fs.writeFileSync(path.join(dir, 'ledger.json'), git('show', `FETCH_HEAD:${LEDGER}`));
  const back = JSON.parse(fs.readFileSync(path.join(dir, 'ledger.json'), 'utf8'));
  if (JSON.stringify(back) !== JSON.stringify(ledger)) throw new StorageError('the ledger read back from the remote differs');
  console.log(`Storage check passed: "${mark}" committed, pushed and read back from origin/${branch}. Nothing was sent.`);
}

async function run() {
  const yes = v => /^(1|true|yes)$/i.test(String(v || '').trim());
  if (yes(process.env.STORAGE_CHECK)) return storageCheck();
  // Three independent brakes; money moves only when all three are off.
  const brakes = [];
  if (yes(process.env.TREASURY_HOLD)) brakes.push('TREASURY_HOLD is set in the workflow');
  if (process.env.TREASURY_LIVE !== 'yes') brakes.push('the TREASURY_LIVE switch is not "yes"');
  if (yes(process.env.DRY_RUN)) brakes.push('dry run requested');
  const DRY = brakes.length > 0;
  const RESUME = yes(process.env.RESUME), FORCE = yes(process.env.FORCE);
  const reason = String(process.env.FORCE_REASON || '').trim();
  const mnemonic = process.env.TREASURY_MNEMONIC;
  if (!mnemonic && !DRY) throw new Error('TREASURY_MNEMONIC not set');
  console.log(`=== Treasury distribution ${now()}${DRY ? ` (DRY RUN, nothing is sent or saved: ${brakes.join('; ')})` : ''} ===`);

  let keys = null;
  const sender = WALLETS.treasury;
  if (mnemonic) {
    keys = await deriveKeypair(mnemonic);
    const got = pubkeyToAddress(keys.publicKey);
    if (got !== sender) throw new Error(`Address mismatch: got ${got}`);
  }
  const ledger = loadLedger();
  const v = await reconcileSoon(ledger, sender);
  console.log(`ledger ${LEDGER}: ${ledger.batches.length} batch(es), checkpoint ${ledger.checkpoint.sequence}, account sequence ${v.sequence}; verdict: ${v.state}`);
  if (v.batch) {
    console.log(`open batch ${v.batch.id}, created ${v.batch.created}`);
    for (const k of ORDER) console.log(`  ${k.padEnd(9)} ${L(v.batch.legs[k].amount).padStart(14)} LUNC  ledger: ${v.batch.legs[k].status}  chain: ${v.legs[k]?.status || '-'}${v.legs[k]?.why ? ' (' + v.legs[k].why.join('; ') + ')' : ''}`);
  }

  // ---- stop conditions, identical in dry run and in a real run
  if (v.state === 'frozen') {
    if (!DRY && v.batch) absorb(ledger, v, 'frozen');
    console.error(`\nFROZEN: ${v.why.join('; ')}.\nNothing will be sent until a person reconciles this in ${LEDGER}. FORCE and RESUME do not override it.`);
    process.exit(1);
  }
  if (v.state === 'pending' && !RESUME) {
    console.error(`\nStopped: batch ${v.batch.id} is open. Run with RESUME=1 to finish it; a new batch is refused until it completes.`);
    process.exit(1);
  }
  if (v.state === 'pending' && ORDER.some(k => v.legs[k].status === 'unknown')) {
    console.error('\nStopped: an earlier transfer is still undetermined (see above). Rerun after its timeout height has passed.');
    process.exit(1);
  }

  let b;
  if (v.state === 'pending') {
    b = v.batch;
    const todo = ORDER.filter(k => v.legs[k].status !== 'confirmed');
    console.log(`\nRESUME ${b.id}: to send ${todo.join(', ') || 'nothing'} at the first plan's amounts`);
    if (DRY) { console.log('DRY RUN: stopping here.'); process.exit(0); }
    absorb(ledger, v, 'reconciled');                        // full receipts, before continuing
  } else {
    // ---- a new batch
    if (RESUME) { console.log('RESUME: no open batch.'); process.exit(0); }
    const recent = ledger.batches.filter(x => Date.now() - Date.parse(x.completed || x.resolved_at) < COOLDOWN_MS).pop();
    if (recent && !(FORCE && reason)) {
      console.error(`\nStopped: batch ${recent.id} was completed or resolved less than 5 days ago. FORCE=1 with a FORCE_REASON overrides this; the reason is kept in the ledger.`);
      process.exit(1);
    }
    const balance = await balanceOf(sender);
    console.log(`\nBalance: ${L(balance)} LUNC`);
    if (BigInt(balance) < MIN_BALANCE) { console.log('Below minimum (100,000 LUNC). Skipping.'); process.exit(0); }
    const rate = await taxRate(!DRY);
    const gasFee = Math.ceil(GAS_LIMIT * GAS_PRICE);
    const distributable = balance - 4 * gasFee - Number(GAS_RESERVE);
    if (distributable <= 0) throw new Error('Balance too small to cover fees');
    const plan = {}; let assigned = 0;
    for (const k of ORDER.slice(0, -1)) { plan[k] = Math.floor(distributable * DISTRIBUTION[k]); assigned += plan[k]; }
    plan[ORDER[ORDER.length - 1]] = distributable - assigned;   // the largest share takes the rounding
    const id = now().slice(0, 16).replace(/[-:]/g, '') + 'Z-' + createHash('sha256').update(String(Math.random()) + now()).digest('hex').slice(0, 6);
    b = { id, status: 'open', created: now(), sender, tax_rate: rate, gas_fee: gasFee, balance, distributable, plan, legs: {} };
    if (recent) b.forced = { reason, over: recent.id };
    for (const k of ORDER) b.legs[k] = { to: WALLETS[k], amount: plan[k], tax_rate: rate, expected_net: expectedNet(plan[k], rate), memo: planMemo(id, k, plan), status: 'planned' };
    console.log(`\nPlan ${id} (tax ${(rate * 100).toFixed(2)}%, gas ${L(gasFee)} per transfer):`);
    for (const k of ORDER) console.log(`  ${k.padEnd(9)} ${(DISTRIBUTION[k] * 100).toFixed(0).padStart(2)}%  ${L(plan[k]).padStart(14)} LUNC  net ${L(b.legs[k].expected_net)}  -> ${WALLETS[k]}`);
    if (DRY) { console.log('\nDRY RUN: nothing sent, nothing saved.'); process.exit(0); }
    ledger.batches.push(b);
    persist(ledger, `${id} planned`);           // the plan exists before anything is sent
  }

  // ---- send, one leg at a time; stop at the first leg that is not confirmed
  for (const k of ORDER) {
    if (b.legs[k].status === 'confirmed') continue;
    const st = await sendLeg(ledger, b, k, keys, sender);
    if (st === 'mismatch') {
      console.error(`\nFROZEN at ${k}: ${(b.frozen_why || []).join('; ')}`);
      process.exit(1);
    }
    if (st !== 'confirmed') {
      console.error(`\nStopped at ${k} (${st}). Batch ${b.id} stays open; finish it with RESUME=1.`);
      process.exit(1);
    }
  }
  // ---- close only on a last full reconciliation: four recipients, once each
  const end = await reconcileSoon(ledger, sender);
  if (end.state === 'frozen') { absorb(ledger, end, 'frozen'); console.error(`\nFROZEN: ${end.why.join('; ')}`); process.exit(1); }
  if (!ORDER.every(k => end.legs[k].status === 'confirmed')) throw new Incomplete('not every leg is confirmed on the closing check');
  b.status = 'complete'; b.completed = now();
  ledger.checkpoint = { sequence: end.sequence, height: end.height, at: now(), note: `after ${b.id}` };
  persist(ledger, `${b.id} complete`);
  console.log(`\n=== ${b.id} complete: 4 transfers confirmed, checkpoint ${end.sequence} ===`);
}

run().catch(e => {
  const kind = e instanceof StorageError ? ' (storage)' : e instanceof LedgerError ? ' (ledger)' : e instanceof Incomplete ? ' (incomplete evidence)' : '';
  console.error(`Fatal${kind}: ${e.message}. Nothing further was sent.`);
  process.exit(1);
});
