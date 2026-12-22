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

// ════════════════════════════════════════════════════════════════════════
// Durable batches (Nans review V4.1, 22 Dec 2026).
//
// Every distribution is a BATCH with a fixed plan, kept in a ledger file
// committed to this repository BEFORE anything is sent, and updated (and
// committed) before every broadcast and after every receipt. The chain is
// checked against the ledger, never the other way round:
//   - one receipt validator for the first run and for a resume;
//   - a transfer whose outcome cannot be proven is never treated as unpaid:
//     each tx carries a timeout height, and only a tx that provably can no
//     longer land (height passed, hash not found, sequence not consumed by
//     anything else) is sent again;
//   - any mismatch freezes the batch: no resume, no new run, no FORCE, until
//     a person reconciles it and marks it "resolved" in the ledger;
//   - an open batch outlives any history window; a fresh run is refused
//     while one exists;
//   - if the ledger cannot be written, nothing is sent.
// ════════════════════════════════════════════════════════════════════════

const LEDGER = process.env.TREASURY_LEDGER || 'data/treasury-ledger.json';
const PERSIST = process.env.LEDGER_PERSIST || 'git';      // git | file (tests)
const ORDER = ['dev', 'reserve', 'rewards', 'liquidity']; // smallest share first
const TIMEOUT_BLOCKS = 40;                                // ~4 minutes at ~6 s a block
const FORCE_WINDOW_MS = 5 * 86400e3;

class UnknownOutcome extends Error {}
class StorageError extends Error {}

let persistCount = 0;
function loadLedger() {
  if (!fs.existsSync(LEDGER)) return { version: 1, batches: [] };
  try { return JSON.parse(fs.readFileSync(LEDGER, 'utf8')); }
  catch (e) { throw new StorageError(`ledger ${LEDGER} unreadable: ${e.message}`); }
}
function persist(ledger, message) {
  persistCount++;
  const failAt = Number(process.env.LEDGER_FAIL_AT || 0);  // test hook: the Nth write fails
  try {
    if (failAt && persistCount >= failAt) throw new Error('simulated storage failure');
    fs.mkdirSync(path.dirname(LEDGER), { recursive: true });
    const tmp = LEDGER + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2) + '\n');
    fs.renameSync(tmp, LEDGER);
    if (PERSIST === 'git') {
      const git = (...a) => execFileSync('git', a, { stdio: 'pipe' }).toString();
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
function memoBatch(memo) {
  const m = String(memo).match(/^Treasury: (\S+) (dev|reserve|rewards|liquidity) plan=/);
  return m ? m[1] : null;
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

/** The tx with exactly this hash, committed in a block; null if not found. */
async function lookup(hash) {
  let r;
  try { r = await safeFetch(`${LCD_URL}/cosmos/tx/v1beta1/txs/${hash}`); } catch { return { error: 'network' }; }
  if (r.status === 404 || r.status === 400) return null;
  if (!r.ok) return { error: `HTTP ${r.status}` };
  let j; try { j = await r.json(); } catch { return { error: 'non-JSON' }; }
  if (!j?.tx_response) return { error: 'no tx_response' };
  return j;
}

/** One validator for every receipt, first run and resume alike.
 *  confirmed: in a block at a positive height, the hash we built, code 0,
 *    exactly one MsgSend from the treasury to the planned recipient for the
 *    planned gross amount in uluna, the planned memo, and a recipient credit
 *    within 1 uluna of the expected net.
 *  failed: in a block with a non-zero code and no credit: nothing moved but
 *    gas; the leg may be sent again.
 *  mismatch: anything else in a block: freeze the batch. */
function validateReceipt(j, leg, sender) {
  const tr = j.tx_response, body = j.tx?.body || {};
  const why = [];
  if (String(tr.txhash || '').toUpperCase() !== leg.hash) why.push(`hash ${tr.txhash} is not ${leg.hash}`);
  if (!(Number(tr.height) > 0)) why.push(`height ${tr.height}`);
  let credited = 0;
  for (const ev of tr.events || []) {
    if (ev.type !== 'coin_received') continue;
    const a = Object.fromEntries((ev.attributes || []).map(x => [x.key, x.value]));
    if (a.receiver === leg.to && /^\d+uluna$/.test(a.amount || '')) credited += Number(a.amount.slice(0, -5));
  }
  if (why.length) return { status: 'mismatch', why, credited };
  if (tr.code !== 0) {
    return credited ? { status: 'mismatch', why: [`code ${tr.code} yet ${credited} credited`], credited }
      : { status: 'failed', why: [`code ${tr.code}: ${String(tr.raw_log || '').slice(0, 120)}`], credited: 0, height: Number(tr.height) };
  }
  const msgs = body.messages || [];
  const m = msgs[0] || {};
  const coins = m.amount || [];
  if (msgs.length !== 1) why.push(`${msgs.length} messages`);
  if (m['@type'] !== '/cosmos.bank.v1beta1.MsgSend') why.push(`type ${m['@type']}`);
  if (m.from_address !== sender) why.push(`from ${m.from_address}`);
  if (m.to_address !== leg.to) why.push(`to ${m.to_address}`);
  if (coins.length !== 1 || coins[0].denom !== 'uluna' || coins[0].amount !== String(leg.amount)) why.push(`amount ${JSON.stringify(coins)}`);
  if (body.memo !== leg.memo) why.push('memo differs from the plan');
  if (Math.abs(credited - leg.expected_net) > 1) why.push(`credited ${credited}, expected ${leg.expected_net}`);
  return why.length ? { status: 'mismatch', why, credited } : { status: 'confirmed', credited, height: Number(tr.height) };
}

/** What a sent leg is now, from the chain. 'unknown' means: wait. */
async function settleLeg(leg, sender) {
  if (!leg.hash) return { status: 'planned' };
  const j = await lookup(leg.hash);
  if (j && !j.error) return validateReceipt(j, leg, sender);
  if (j && j.error) return { status: 'unknown', why: [`lookup ${j.error}`] };
  // not found: only provably dead once the timeout height has passed
  const h = await chainHeight();
  if (h <= leg.timeout_height + 2) return { status: 'unknown', why: [`not in a block yet (height ${h}, times out after ${leg.timeout_height})`] };
  const { sequence } = await account(sender);
  if (sequence > leg.seq) {
    // the sequence this tx used was consumed, yet its hash is not on chain:
    // something else was signed with the same key. Never resend blindly.
    return { status: 'mismatch', why: [`sequence ${leg.seq} consumed (now ${sequence}) but ${leg.hash} is not on chain`] };
  }
  return { status: 'expired', why: [`timed out at ${leg.timeout_height}, never included`] };
}

const L = n => (Number(n) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 6 });
const now = () => new Date().toISOString();

/** Read-only verdict on the ledger and the chain, the same in dry run and in a
 *  real run: 'clean', 'pending' (an open batch to resume), 'frozen'. */
async function verdict(ledger, sender) {
  const open = ledger.batches.filter(b => b.status !== 'complete' && b.status !== 'resolved');
  if (open.length > 1) return { state: 'frozen', why: [`${open.length} open batches`], open };
  const b = open[0];
  if (!b) return { state: 'clean' };
  if (b.status === 'frozen') return { state: 'frozen', batch: b, why: b.frozen_why || ['frozen'] };
  const legs = {};
  for (const k of ORDER) {
    const leg = b.legs[k];
    if (!leg) continue;
    legs[k] = leg.status === 'confirmed' ? { status: 'confirmed' } : await settleLeg(leg, sender);
  }
  if (Object.values(legs).some(x => x.status === 'mismatch')) return { state: 'frozen', batch: b, legs, why: ['a receipt does not match the plan'] };
  return { state: 'pending', batch: b, legs };
}

/** Treasury transfers on chain whose batch the ledger does not know: the
 *  ledger is missing or out of date. Any such transfer stops everything. */
async function strangers(ledger, sender) {
  const q = encodeURIComponent(`message.sender='${sender}'`);
  const r = await safeFetch(`${LCD_URL}/cosmos/tx/v1beta1/txs?query=${q}&pagination.limit=50&order_by=ORDER_BY_DESC`);
  if (!r.ok) throw new Error(`history: HTTP ${r.status}`);
  const known = new Set(ledger.batches.map(b => b.id));
  const out = [];
  for (const t of (await r.json()).tx_responses || []) {
    const memo = t.tx?.body?.memo || '';
    if (!String(memo).startsWith('Treasury:')) continue;
    const id = memoBatch(memo);
    if (!id) {                                   // the older memo format, before batches
      if (Date.now() - Date.parse(t.timestamp) < FORCE_WINDOW_MS) out.push({ hash: t.txhash, memo, old: true });
      continue;
    }
    if (!known.has(id)) out.push({ hash: t.txhash, memo });
  }
  return out;
}

async function sendLeg(ledger, b, k, keys, sender) {
  const leg = b.legs[k];
  const { accountNumber, sequence } = await account(sender);
  const h = await chainHeight();
  const tx = await buildTransfer(keys.privateKey, keys.publicKey, sender, leg.to, leg.amount, leg.memo, accountNumber, sequence, h + TIMEOUT_BLOCKS);
  leg.attempts = [...(leg.attempts || []), ...(leg.hash ? [{ hash: leg.hash, seq: leg.seq, timeout_height: leg.timeout_height, ended: leg.status }] : [])];
  Object.assign(leg, { hash: tx.hash, seq: sequence, timeout_height: h + TIMEOUT_BLOCKS, status: 'broadcast', at: now() });
  persist(ledger, `${b.id} ${k} sending ${tx.hash.slice(0, 12)}`);          // saved before it leaves
  console.log(`  ${k}: ${L(leg.amount)} LUNC to ${leg.to}, seq ${sequence}, hash ${tx.hash}, times out after ${leg.timeout_height}`);
  let rejected = null;
  try { const r = await broadcast(tx.bytes, tx.hash); if (r.rejected) rejected = r.log; }
  catch (e) { if (!(e instanceof UnknownOutcome)) throw e; console.log(`  ${k}: ${e.message}; resolving by hash`); }
  if (rejected) {
    leg.status = 'rejected'; leg.note = `CheckTx: ${rejected}`.slice(0, 200);
    persist(ledger, `${b.id} ${k} rejected at broadcast`);
    return 'rejected';
  }
  // wait for the block, or for the timeout height to pass
  for (;;) {
    await new Promise(r => setTimeout(r, 4000));
    const s = await settleLeg(leg, sender);
    if (s.status === 'unknown') continue;
    Object.assign(leg, { status: s.status, why: s.why, credited: s.credited ?? null, height: s.height ?? null, checked: now() });
    persist(ledger, `${b.id} ${k} ${s.status}`);
    console.log(`  ${k}: ${s.status}${s.why ? ' (' + s.why.join('; ') + ')' : ''}${s.credited ? `, credited ${L(s.credited)}` : ''}`);
    return s.status;
  }
}

async function run() {
  const DRY = /^(1|true|yes)$/i.test(process.env.DRY_RUN || '');
  const RESUME = /^(1|true|yes)$/i.test(process.env.RESUME || '');
  const FORCE = /^(1|true|yes)$/i.test(process.env.FORCE || '');
  const mnemonic = process.env.TREASURY_MNEMONIC;
  if (!mnemonic && !DRY) throw new Error('TREASURY_MNEMONIC not set');
  console.log(`=== Treasury distribution ${now()}${DRY ? ' (DRY RUN: nothing is sent or saved)' : ''} ===`);

  let keys = null, sender = WALLETS.treasury;
  if (mnemonic) {
    keys = await deriveKeypair(mnemonic);
    sender = pubkeyToAddress(keys.publicKey);
    if (sender !== WALLETS.treasury) throw new Error(`Address mismatch: got ${sender}`);
  }
  const ledger = loadLedger();
  const v = await verdict(ledger, sender);
  const unknownBatches = await strangers(ledger, sender);
  console.log(`ledger ${LEDGER}: ${ledger.batches.length} batch(es); verdict: ${v.state}`);
  if (v.batch) {
    console.log(`open batch ${v.batch.id}, created ${v.batch.created}`);
    for (const k of ORDER) if (v.batch.legs[k]) console.log(`  ${k.padEnd(9)} ${L(v.batch.legs[k].amount).padStart(14)} LUNC  ledger: ${v.batch.legs[k].status}  chain: ${v.legs?.[k]?.status || '-'}${v.legs?.[k]?.why ? ' (' + v.legs[k].why.join('; ') + ')' : ''}`);
  }
  if (unknownBatches.length) {
    console.error('\nTreasury transfers on chain that the ledger does not record:');
    for (const x of unknownBatches) console.error(`  ${x.hash} "${x.memo.slice(0, 100)}"`);
  }

  // ---- stop conditions, identical in dry run and in a real run
  if (v.state === 'frozen') {
    if (!DRY && v.batch && v.batch.status !== 'frozen') {
      v.batch.status = 'frozen'; v.batch.frozen_why = v.why; v.batch.frozen_at = now();
      for (const k of ORDER) if (v.legs?.[k] && v.batch.legs[k]) Object.assign(v.batch.legs[k], { status: v.legs[k].status, why: v.legs[k].why, credited: v.legs[k].credited ?? v.batch.legs[k].credited });
      persist(ledger, `${v.batch.id} frozen`);
    }
    console.error(`\nFROZEN: ${(v.why || []).join('; ')}. Nothing will be sent until the batch is reconciled by hand and marked "resolved" in ${LEDGER}.`);
    process.exit(1);
  }
  if (unknownBatches.length) {
    console.error('Stopped: reconcile these with the ledger first. FORCE does not override this.');
    process.exit(1);
  }
  if (v.state === 'pending' && !RESUME) {
    console.error(`\nStopped: batch ${v.batch.id} is open. Run with RESUME=1 to finish it; a new batch is refused until it completes.`);
    process.exit(1);
  }
  if (v.state === 'pending' && Object.values(v.legs).some(x => x.status === 'unknown')) {
    console.error('\nStopped: an earlier transfer is still undetermined (see above). Rerun after its timeout height has passed.');
    process.exit(1);
  }

  const rate = await taxRate();
  let b;
  if (v.state === 'pending') {
    b = v.batch;
    const todo = ORDER.filter(k => b.legs[k] && v.legs[k].status !== 'confirmed');
    console.log(`\nRESUME ${b.id}: to send ${todo.join(', ') || 'nothing'} at the first plan's amounts`);
    if (DRY) { console.log('DRY RUN: stopping here.'); process.exit(0); }
    for (const k of ORDER) if (b.legs[k] && v.legs[k].status === 'confirmed' && b.legs[k].status !== 'confirmed') b.legs[k].status = 'confirmed';
  } else {
    // ---- a new batch
    if (RESUME) { console.log('RESUME: no open batch.'); process.exit(0); }
    const recent = ledger.batches.filter(x => (x.status === 'complete' || x.status === 'resolved') && Date.now() - Date.parse(x.created) < FORCE_WINDOW_MS);
    if (recent.length && !FORCE) {
      console.error(`\nStopped: batch ${recent[recent.length - 1].id} completed less than 5 days ago. FORCE=1 only if this run is meant to happen.`);
      process.exit(1);
    }
    const balance = await balanceOf(sender);
    console.log(`\nBalance: ${L(balance)} LUNC`);
    if (BigInt(balance) < MIN_BALANCE) { console.log('Below minimum (100,000 LUNC). Skipping.'); process.exit(0); }
    const gasFee = Math.ceil(GAS_LIMIT * GAS_PRICE);
    const distributable = balance - 4 * gasFee - Number(GAS_RESERVE);
    if (distributable <= 0) throw new Error('Balance too small to cover fees');
    const plan = {}; let assigned = 0;
    for (const k of ORDER.slice(0, -1)) { plan[k] = Math.floor(distributable * DISTRIBUTION[k]); assigned += plan[k]; }
    plan[ORDER[ORDER.length - 1]] = distributable - assigned;   // the largest share takes the rounding
    const id = now().slice(0, 16).replace(/[-:]/g, '') + 'Z-' + createHash('sha256').update(String(Math.random()) + now()).digest('hex').slice(0, 6);
    b = { id, status: 'open', created: now(), sender, tax_rate: rate, gas_fee: gasFee, balance, distributable, plan, legs: {} };
    for (const k of ORDER) b.legs[k] = { to: WALLETS[k], amount: plan[k], expected_net: expectedNet(plan[k], rate), memo: planMemo(id, k, plan), status: 'planned' };
    console.log(`\nPlan ${id} (tax ${(rate * 100).toFixed(2)}%, gas ${L(gasFee)} per transfer):`);
    for (const k of ORDER) console.log(`  ${k.padEnd(9)} ${(DISTRIBUTION[k] * 100).toFixed(0).padStart(2)}%  ${L(plan[k]).padStart(14)} LUNC  net ${L(b.legs[k].expected_net)}  -> ${WALLETS[k]}`);
    if (DRY) { console.log('\nDRY RUN: nothing sent, nothing saved.'); process.exit(0); }
    ledger.batches.push(b);
    persist(ledger, `${id} planned`);           // the plan exists before anything is sent
  }

  // ---- send, one leg at a time; stop at the first leg that is not confirmed
  for (const k of ORDER) {
    const leg = b.legs[k];
    if (!leg || leg.status === 'confirmed') continue;
    const st = await sendLeg(ledger, b, k, keys, sender);
    if (st === 'mismatch') {
      b.status = 'frozen'; b.frozen_why = [`${k}: ${(leg.why || []).join('; ')}`]; b.frozen_at = now();
      persist(ledger, `${b.id} frozen`);
      console.error(`\nFROZEN at ${k}: ${b.frozen_why[0]}`);
      process.exit(1);
    }
    if (st !== 'confirmed') {
      console.error(`\nStopped at ${k} (${st}). Batch ${b.id} stays open; finish it with RESUME=1.`);
      process.exit(1);
    }
  }
  b.status = 'complete'; b.completed = now();
  persist(ledger, `${b.id} complete`);
  console.log(`\n=== ${b.id} complete: ${ORDER.filter(k => b.legs[k]).length} transfers confirmed ===`);
}

run().catch(e => {
  console.error(`Fatal${e instanceof StorageError ? ' (storage)' : ''}: ${e.message}`);
  process.exit(1);
});
