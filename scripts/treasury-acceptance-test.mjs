// Treasury acceptance tests, v3 (Nans review V4.2). The real script on a mocked
// chain with a throwaway key: no network, no real funds. Every case asserts the
// SAFE outcome; the process exits 1 if any assertion fails.
// Usage (repo root, after npm ci):
//   node scripts/treasury-acceptance-test.mjs [scripts/treasury-distribute.js]
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';

const SRC = process.argv[2] || 'scripts/treasury-distribute.js';
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'treasury-test-'));
{
  let s = fs.readFileSync(SRC, 'utf8');
  s = s.replace("import fetch from 'node-fetch';", 'const fetch = (...a) => globalThis.__mock(...a);')
    .replaceAll('setTimeout(r, 4000)', 'setTimeout(r, 0)')
    .replace("'terra1cjpwx84jj2u822wmzuylfzsf99rr3gdn2sqesw'", 'process.env.T_ADDR')
    .replace('run().catch(e => {', 'export const go = () => run().catch(e => { if (e && e.exit !== undefined) throw e;')
    .replaceAll('process.exit(', 'globalThis.__exit(')
    .replaceAll('Date.now()', 'globalThis.__now()')
    .replaceAll('new Date()', 'new Date(globalThis.__now())');
  if (!s.includes('export const go')) throw new Error('script shape changed: cannot hook run()');
  fs.writeFileSync(path.join(process.cwd(), '.treasury-under-test.mjs'), s);
}
const { generateMnemonic, mnemonicToSeedSync } = await import('bip39');
const { BIP32Factory } = await import('bip32');
const ecc = await import('tiny-secp256k1');
const bech = (bytes) => {
  const C = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l', G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  const poly = (v) => { let c = 1; for (const x of v) { const b = c >> 25; c = ((c & 0x1ffffff) << 5) ^ x; for (let i = 0; i < 5; i++) if ((b >> i) & 1) c ^= G[i]; } return c; };
  let acc = 0, bits = 0; const w = []; for (const b of bytes) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; w.push((acc >> bits) & 31); } } if (bits) w.push((acc << (5 - bits)) & 31);
  const h = 'terra', hx = [...h].map((c) => c.charCodeAt(0) >> 5).concat([0], [...h].map((c) => c.charCodeAt(0) & 31));
  const p = poly(hx.concat(w, [0, 0, 0, 0, 0, 0])) ^ 1; const cs = []; for (let i = 0; i < 6; i++) cs.push((p >> (5 * (5 - i))) & 31);
  return h + '1' + w.concat(cs).map((x) => C[x]).join('');
};
const mn = generateMnemonic();
const pk = BIP32Factory(ecc.default || ecc).fromSeed(mnemonicToSeedSync(mn)).derivePath("m/44'/330'/0'/0/0").publicKey;
const SENDER = bech(createHash('ripemd160').update(createHash('sha256').update(pk).digest()).digest());
process.env.TREASURY_MNEMONIC = mn; process.env.T_ADDR = SENDER; process.env.LEDGER_PERSIST = 'file';
const BASE = process.cwd(), UNDER = path.join(BASE, '.treasury-under-test.mjs');

// ---------------- mocked chain ----------------
const J = (o, st = 200) => ({ ok: st < 300, status: st, json: async () => o });
const T0 = Date.parse('2026-12-23T21:00:00Z');
let clock = T0;
globalThis.__now = () => clock;
let chain, nTx = 0, hook = null, onPost = null;
const FEE = 8_497_500;
const decode = (b64) => {
  const raw = Buffer.from(b64, 'base64'), s = raw.toString('latin1');
  const memo = s.match(/Treasury: [^\x00-\x1f]+/)[0];
  const to = [...s.matchAll(/terra1[0-9a-z]{38}/g)].map((m) => m[0]).find((a) => a !== SENDER);
  const amount = Number(s.match(/uluna\x12.(\d+)/s)[1]);
  return { memo, to, amount, hash: createHash('sha256').update(raw).digest('hex').toUpperCase() };
};
// a transaction in a block: always takes the next sequence
const include = (t) => { const x = { code: 0, height: chain.height + 1, ...t, seq: chain.seq++ }; chain.landed.push(x); if (!x.code) chain.bal -= x.amount; chain.bal -= FEE; return x; };
const receipt = (t) => {
  const tr = { txhash: t.returnHash || t.hash, height: String(t.height), code: t.code, raw_log: t.code ? 'out of gas' : '', timestamp: new Date(clock).toISOString(),
    events: [{ type: 'tx', attributes: [{ key: 'fee', value: FEE + 'uluna' }] }, { type: 'tx', attributes: [{ key: 'acc_seq', value: `${SENDER}/${t.seq}` }] },
      ...(t.credit ? [{ type: 'coin_received', attributes: [{ key: 'receiver', value: t.to }, { key: 'amount', value: t.credit + 'uluna' }] }] : [])],
    tx: { body: { memo: t.memo, messages: [{ '@type': '/cosmos.bank.v1beta1.MsgSend', from_address: SENDER, to_address: t.to, amount: [{ denom: 'uluna', amount: String(t.amount) }] }] } } };
  return t.mangle ? t.mangle(tr) : tr;
};
globalThis.__mock = async (url, o = {}) => {
  const h = hook && await hook(url, o);
  if (h) return h;
  if (url.includes('burn_tax_rate')) return J({ tax_rate: String(chain.rate) });
  if (url.includes('/blocks/latest')) { chain.height += 5; return J({ block: { header: { height: String(chain.height) } } }); }
  if (url.includes('/bank/v1beta1/balances/')) return J({ balances: [{ denom: 'uluna', amount: String(chain.bal) }] });
  if (url.includes('/auth/v1beta1/accounts/')) return J({ account: { account_number: '5', sequence: String(chain.seq) } });
  if (url.includes('txs?query')) {
    const s = Number(decodeURIComponent(url).match(/tx\.acc_seq='terra1\w+\/(\d+)'/)[1]);
    const l = chain.landed.filter((t) => t.seq === s).map(receipt);
    return J({ tx_responses: l, total: String(l.length), pagination: null });
  }
  if (o.method === 'POST') {
    nTx++;
    const d = decode(JSON.parse(o.body).tx_bytes);
    if (onPost) onPost(d);
    const b = chain.behave(nTx, d) || {};
    if (b.rejectCheckTx) return J({ tx_response: { code: 13, txhash: d.hash, raw_log: 'insufficient fee' } });
    if (b.seqUsed) include({ hash: 'E'.repeat(64), to: 'terra1other', amount: 1e6, credit: 985000, memo: 'manual' });
    if (!b.lost) include({ ...d, code: b.code || 0, credit: b.code || b.noCredit ? 0 : b.credit ?? (d.amount - Math.floor(d.amount * chain.rate)), returnHash: b.otherHash && 'F'.repeat(64), mangle: b.mangle, ...(b.height0 ? { height: 0 } : {}) });
    return J({ tx_response: { code: 0, txhash: b.badResponseHash ? 'A'.repeat(64) : d.hash } });
  }
  if (url.includes('/cosmos/tx/v1beta1/txs/')) {
    const t = chain.landed.find((x) => x.hash === url.split('/').pop());
    return t ? J({ tx_response: receipt(t) }) : J({ code: 5, message: 'tx not found' }, 404);
  }
  throw new Error('unmocked ' + url);
};

// ---------------- runner and assertions ----------------
let fails = 0, passes = 0, k = 0;
const ok = (c, m) => { console.log(`  ${c ? 'ok  ' : 'FAIL'} ${m}`); if (c) passes++; else fails++; };
const VARS = ['RESUME', 'FORCE', 'FORCE_REASON', 'DRY_RUN', 'LEDGER_FAIL_AT', 'TREASURY_LIVE', 'TREASURY_HOLD', 'STORAGE_CHECK'];
async function run(env = {}) {
  for (const x of VARS) delete process.env[x];
  Object.assign(process.env, { TREASURY_LIVE: 'yes' }, env);
  globalThis.__exit = (c) => { throw { exit: c }; };
  let out = '';
  const ol = console.log, oe = console.error, ow = console.warn;
  console.log = console.error = console.warn = (...a) => { out += a.join(' ') + '\n'; };
  let code = 0;
  try { const m = await import(UNDER + '?' + (++k)); await m.go(); }
  catch (e) { code = e && e.exit !== undefined ? e.exit : 'THROW ' + (e.message || e); }
  console.log = ol; console.error = oe; console.warn = ow;
  return { code, out };
}
const file = () => process.env.TREASURY_LEDGER;
const ledger = () => JSON.parse(fs.readFileSync(file(), 'utf8'));
const save = (l) => fs.writeFileSync(file(), JSON.stringify(l));
const legOf = (t) => t.memo.split(' ')[2];
const paid = () => chain.landed.filter((t) => !t.code && t.memo.startsWith('Treasury:'));
const paidOnce = () => paid().length === 4 && new Set(paid().map(legOf)).size === 4;
const paidTo = (leg) => paid().filter((t) => legOf(t) === leg).length;
const old = { hash: '4'.repeat(64), to: 'terra1contract', amount: 0, credit: 0, memo: '' };   // the fee withdrawal at sequence 0
const empty = () => ({ version: 2, sender: SENDER, checkpoint: { sequence: 0 }, acknowledged: [{ seq: 0, hash: old.hash, note: 'fee withdrawal' }], batches: [] });
function scenario(name) {
  console.log(`\n# ${name}`);
  chain = { bal: 200_000e6 + FEE, height: 1000, seq: 0, rate: 0.015, landed: [], behave: () => ({}) };
  include(old); nTx = 0; hook = null; onPost = null; clock = T0;
  process.env.LEDGER_PERSIST = 'file';
  process.env.TREASURY_LEDGER = path.join(WORK, name.replace(/\W+/g, '_') + '.json');
  save(empty());
}
const later = (min, blocks = 200) => { clock += min * 60e3; chain.height += blocks; };
let r;

scenario('normal batch');
r = await run();
ok(r.code === 0 && paidOnce(), `four recipients, once each (${paid().length})`);
ok(ledger().batches[0].status === 'complete' && ledger().checkpoint.sequence === 5, 'complete, checkpoint moved to sequence 5');
ok(Object.values(ledger().batches[0].legs).every((l) => l.status === 'confirmed' && l.height > 0 && Math.abs(l.credited - l.expected_net) <= 1), 'every leg has height and credit');
later(1); r = await run();
ok(r.code === 1 && /less than 5 days/.test(r.out), 'a second run within 5 days refuses');
r = await run({ FORCE: '1' });
ok(r.code === 1 && nTx === 4, 'FORCE without a reason refuses');
chain.bal += 150_000e6; r = await run({ FORCE: '1', FORCE_REASON: 'second deposit, agreed' });
ok(r.code === 0 && ledger().batches[1].forced.reason === 'second deposit, agreed', 'FORCE with a reason runs and records it');

// ---- section 1 of the V4.2 review: history
for (const [name, fn] of [
  ['HTTP 503', () => J({}, 503)], ['200 without a list', () => J({ total: '1' })], ['empty list, positive total', () => J({ total: '1', tx_responses: [] })],
  ['empty list, zero total', () => J({ total: '0', tx_responses: [] })], ['one row of a larger total', (l) => J({ total: '220', tx_responses: l })],
  ['the same row twice', (l) => J({ total: '2', tx_responses: [...l, ...l] })], ['two rows, no total', (l) => J({ tx_responses: [...l, ...l] })], ['another sequence returned', (l) => J({ total: '1', tx_responses: [{ ...l[0], events: [{ type: 'tx', attributes: [{ key: 'acc_seq', value: SENDER + '/7' }] }] }] })],
]) {
  scenario('history: ' + name);
  hook = (u) => (u.includes('txs?query') ? fn(chain.landed.filter((t) => t.seq === 0).map(receipt)) : null);
  for (const env of [{ DRY_RUN: '1' }, {}, { FORCE: '1', FORCE_REASON: 'x' }, { RESUME: '1' }]) {
    r = await run(env);
    ok(r.code === 1 && nTx === 0 && /incomplete evidence/.test(r.out), `${JSON.stringify(env)}: stopped, nothing sent`);
  }
}
scenario('history: an unrecorded payment behind 60 newer transactions');
include({ hash: 'B'.repeat(64), to: 'terra1x', amount: 1, credit: 1, memo: 'Treasury: 20261220T2100Z-abcdef dev plan=dev:1,reserve:1,rewards:1,liquidity:1' });
{ const l = ledger(); for (let i = 0; i < 60; i++) { const h = String(i).padStart(64, '0'); const t = include({ hash: h, to: 'terra1y', amount: 1, credit: 1, memo: 'x' }); l.acknowledged.push({ seq: t.seq, hash: h, note: 'test' }); } save(l); }
for (const env of [{ DRY_RUN: '1' }, {}, { FORCE: '1', FORCE_REASON: 'x' }]) { r = await run(env); ok(r.code === 1 && nTx === 0 && /FROZEN.*B{64}/s.test(r.out), `${JSON.stringify(env)}: found and refused`); }

// ---- the two duplicate payments of the review
scenario('DUPLICATE CASE 1: an earlier copy of the ledger, reserve already paid');
let snap;
onPost = () => { if (nTx === 1) snap = ledger(); };
chain.behave = (n) => (n === 3 ? { lost: true } : {});
r = await run(); onPost = null;
ok(r.code === 1 && paid().length === 2 && snap.batches[0].legs.reserve.status === 'planned', 'setup: two paid on chain, the copy shows reserve as planned');
save(snap); chain.bal += 35_000e6; chain.behave = () => ({}); later(30);
for (const env of [{ RESUME: '1' }, { RESUME: '1', FORCE: '1', FORCE_REASON: 'x' }, { DRY_RUN: '1', RESUME: '1' }]) { r = await run(env); ok(r.code === 1 && paidTo('reserve') === 1 && paid().length === 2 && /FROZEN/.test(r.out), `${JSON.stringify(env)}: frozen, reserve paid once`); }

scenario('DUPLICATE CASE 1b: a copy from before the batch existed');
await run(); save(empty()); chain.bal += 200_000e6; later(30 * 1440);
r = await run({ FORCE: '1', FORCE_REASON: 'x' });
ok(r.code === 1 && nTx === 4 && /FROZEN/.test(r.out), 'frozen: four payments the ledger does not know');

for (const [name, mangle] of [
  ['no code and no events', (t) => { const { code, events, ...x } = t; return x; }], ['no code', (t) => { const { code, ...x } = t; return x; }],
  ['no events', (t) => ({ ...t, events: [] })], ['no body', (t) => ({ ...t, tx: {} })], ['height 0', (t) => ({ ...t, height: '0' })],
]) {
  scenario(`DUPLICATE CASE 2: receipt with ${name}, on every read`);
  let bad = true;
  chain.behave = (n) => (n === 1 ? { mangle: (t) => (bad ? mangle(t) : t) } : {});
  r = await run();
  ok(r.code === 1 && ledger().batches[0].legs.dev.status === 'broadcast', 'the payment stays unresolved, not failed');
  chain.bal += 25_000e6; later(30);
  r = await run({ RESUME: '1' });
  ok(r.code === 1 && nTx === 1, 'RESUME after 25,000 LUNC more sends nothing');
  bad = false; r = await run({ RESUME: '1' });
  ok(r.code === 0 && paidOnce(), 'once the receipt is complete, RESUME finishes: dev paid once');
}

// ---- receipts
scenario('credit 12,345 instead of the expected net');
chain.behave = (n) => (n === 2 ? { credit: 12345 } : {});
r = await run();
ok(r.code === 1 && /FROZEN/.test(r.out) && paid().length === 2 && ledger().batches[0].status === 'frozen', 'frozen at that leg');
for (const env of [{ RESUME: '1' }, {}, { FORCE: '1', FORCE_REASON: 'x' }, { DRY_RUN: '1' }]) { later(30); r = await run(env); ok(r.code === 1 && /FROZEN/.test(r.out) && nTx === 2, `${JSON.stringify(env)}: refused`); }
scenario('debit with code 0 and no recipient credit');
chain.behave = (n) => (n === 2 ? { noCredit: true } : {});
await run(); chain.bal += 35_000e6; later(30); r = await run({ RESUME: '1' });
ok(r.code === 1 && /FROZEN/.test(r.out) && nTx === 2, 'frozen, never sent again');
scenario('broadcast response with another hash');
chain.behave = () => ({ badResponseHash: true });
r = await run();
ok(r.code === 0 && paidOnce(), 'resolved on chain by our own hash and sequence');
scenario('another transaction hash at our sequence');
chain.behave = (n) => (n === 1 ? { otherHash: true } : {});
r = await run();
ok(r.code === 1 && /FROZEN/.test(r.out) && nTx === 1, 'frozen');
scenario('our transaction lands and fails, then a retry');
chain.behave = (n) => (n === 1 ? { code: 11 } : {});
r = await run();
ok(r.code === 1 && ledger().batches[0].legs.dev.status === 'failed' && ledger().batches[0].legs.dev.height > 0, 'recorded as failed, with its height');
chain.behave = (n) => (n === 2 ? { lost: true } : {}); later(1);
r = await run({ RESUME: '1' });
ok(r.code === 1 && ledger().batches[0].legs.dev.status === 'expired', 'the retry is judged on its own, not by the older failure');
chain.behave = () => ({}); r = await run({ RESUME: '1' });
ok(r.code === 0 && paidOnce() && ledger().batches[0].legs.dev.attempts.length === 2, 'finishes, both dead attempts kept');

// ---- expiry
scenario('two paid, third lost; days 5, 7 and 30');
chain.behave = (n) => (n === 3 ? { lost: true } : {});
r = await run();
ok(r.code === 1 && /Stopped at rewards \(expired\)/.test(r.out), 'stops at the lost leg after it times out');
const plan = ledger().batches[0].plan, lostSeq = ledger().batches[0].legs.rewards.seq;
for (const [day, env] of [[5, {}], [7, { FORCE: '1', FORCE_REASON: 'x' }], [30, {}], [30, { FORCE: '1', FORCE_REASON: 'x' }]]) { clock = T0 + day * 86400e3; r = await run(env); ok(r.code === 1 && /is open/.test(r.out) && nTx === 3, `day ${day} ${JSON.stringify(env)}: a new batch is refused`); }
chain.behave = () => ({}); r = await run({ RESUME: '1' });
ok(r.code === 0 && paidOnce() && paid().every((t) => t.amount === plan[legOf(t)]), 'RESUME on day 30: only the unpaid legs, original amounts');
ok(ledger().batches[0].legs.rewards.seq === lostSeq, 'the retry reuses the sequence of the lost attempt, so both could never land');
chain.bal += 150_000e6; later(1); r = await run();
ok(r.code === 1 && /less than 5 days/.test(r.out), 'the 5 days count from completion on day 30, not from creation');
scenario('unclear lookups never prove expiry');
chain.behave = (n) => (n === 1 ? { lost: true } : {});
hook = (u, o) => (u.includes('/v1beta1/txs/') && o.method !== 'POST' ? J({ code: 3, message: 'bad request' }, 400) : null);
r = await run();
ok(r.code === 1 && nTx === 1 && ledger().batches[0].legs.dev.status === 'broadcast', 'HTTP 400 is not "not found"');
later(30); r = await run({ RESUME: '1' });
ok(r.code === 1 && nTx === 1, 'RESUME waits');
hook = (u) => (u.includes('/accounts/') ? J({ account: { account_number: '5', sequence: '0' } }) : null);
r = await run({ RESUME: '1' });
ok(r.code === 1 && nTx === 1 && /stale node/.test(r.out), 'a node behind our own signed sequence is refused');
scenario('a lost transfer whose sequence went to something else');
chain.behave = (n) => (n === 1 ? { lost: true, seqUsed: true } : {});
r = await run(); r = await run({ RESUME: '1' });
ok(r.code === 1 && /FROZEN/.test(r.out) && nTx === 1, 'frozen, never resent');
scenario('CheckTx rejection');
chain.behave = (n) => (n === 1 ? { rejectCheckTx: true } : {});
r = await run();
ok(r.code === 1 && /rejected/.test(r.out) && paid().length === 0, 'stops');
chain.behave = () => ({}); r = await run({ RESUME: '1' });
ok(r.code === 1 && /undetermined/.test(r.out) && nTx === 1, 'RESUME waits for its timeout height');
later(5); r = await run({ RESUME: '1' });
ok(r.code === 0 && paidOnce(), 'then sends all four');
scenario('the tax rate changes between the plan and RESUME');
chain.behave = (n) => (n === 2 ? { lost: true } : {}); await run();
chain.rate = 0.005; chain.behave = () => ({}); later(30); r = await run({ RESUME: '1' });
ok(r.code === 0 && paidOnce() && ledger().batches[0].legs.reserve.tax_rate === 0.005, 'same gross amounts, net expected at the new rate, rate recorded per leg');
scenario('the tax rate cannot be read');
hook = (u) => (u.includes('burn_tax_rate') ? J({}, 500) : null); r = await run();
ok(r.code === 1 && nTx === 0, 'a real run stops');

// ---- the ledger itself
scenario('no ledger file'); fs.unlinkSync(file());
for (const env of [{}, { DRY_RUN: '1' }]) { r = await run(env); ok(r.code === 1 && nTx === 0 && /missing/.test(r.out) && !fs.existsSync(file()), `${JSON.stringify(env)}: stopped, not created`); }
for (const [name, edit] of [
  ['version 1', (l) => { l.version = 1; }], ['no checkpoint', (l) => { delete l.checkpoint; }], ['a leg deleted', (l) => { delete l.batches[0].legs.liquidity; }],
  ['a destination changed', (l) => { l.batches[0].legs.rewards.to = 'terra1evil'; }], ['an amount changed', (l) => { l.batches[0].legs.rewards.amount += 1; }],
  ['plan and leg changed together', (l) => { const b = l.batches[0]; b.plan.rewards += 1; b.legs.rewards.amount += 1; }],
  ['the batch twice', (l) => { l.batches.push(l.batches[0]); }], ['confirmed without a credit', (l) => { l.batches[0].legs.dev.credited = null; }],
  ['marked complete by hand', (l) => { l.batches[0].status = 'complete'; l.batches[0].completed = new Date(clock).toISOString(); }],
  ['resolved without a note', (l) => { l.batches[0].status = 'resolved'; l.batches[0].resolved_at = new Date(clock).toISOString(); }],
]) {
  scenario('ledger: ' + name);
  chain.behave = (n) => (n === 3 ? { lost: true } : {}); await run(); chain.behave = () => ({}); later(30);
  const l = ledger(); edit(l); save(l);
  r = await run({ RESUME: '1' });
  ok(r.code === 1 && nTx === 3 && /not valid/.test(r.out), 'refused, nothing sent');
}
scenario('a leg marked confirmed by hand');
chain.behave = (n) => (n === 3 ? { lost: true } : {}); await run(); later(30);
{ const l = ledger(), g = l.batches[0].legs.rewards; Object.assign(g, { status: 'confirmed', height: 5, credited: g.expected_net }); save(l); }
r = await run({ RESUME: '1' });
ok(r.code === 1 && nTx === 3, 'the chain does not show it: stopped');
scenario('manual resolution');
chain.behave = (n) => (n === 2 ? { credit: 12345 } : {}); await run(); chain.behave = () => ({}); later(30);
{ const l = ledger(); Object.assign(l.batches[0], { status: 'resolved', resolved_at: new Date(clock).toISOString(), resolved_note: 'reconciled by hand' }); save(l); }
chain.bal += 100_000e6; r = await run();
ok(r.code === 1 && /less than 5 days/.test(r.out), 'the cooldown counts from the resolution');
clock += 6 * 86400e3; r = await run();
ok(r.code === 0 && nTx === 6, 'after it, a new batch runs');

// ---- interruption after every single write
console.log('\n# interrupted at each ledger write, then RESUME');
let writes = 0;
for (let n = 1; ; n++) {
  const log = console.log; console.log = () => {}; scenario('interrupt ' + n); console.log = log;
  r = await run({ LEDGER_FAIL_AT: String(n) });
  if (r.code === 0) break;
  writes = n; const sentThen = nTx;
  later(30); chain.behave = () => ({});
  if (ledger().batches.length) r = await run({ RESUME: '1' }); else r = await run();
  ok(r.code === 0 && paidOnce() && Object.values(ledger().batches[0].legs).every((l) => l.height > 0 && l.credited > 0), `write ${n} fails after ${sentThen} broadcast(s): resumed, four payments once each, full receipts`);
}
ok(writes === 10, `all ${writes} writes covered`);

// ---- brakes
scenario('the three brakes');
for (const [env, why] of [[{ TREASURY_HOLD: 'yes' }, 'hold'], [{ TREASURY_LIVE: '' }, 'switch unset'], [{ TREASURY_LIVE: 'true' }, 'switch not exactly "yes"'], [{ DRY_RUN: 'true' }, 'dry run']]) { r = await run(env); ok(r.code === 0 && nTx === 0 && /DRY RUN/.test(r.out) && ledger().batches.length === 0, `${why}: plan only, nothing sent or saved`); }

// ---- git: a fresh clone, and a re-run on an old checkout
console.log('\n# git ledger with a local origin');
{
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();
  const origin = path.join(WORK, 'origin.git');
  g(WORK, 'init', '-q', '--bare', '--initial-branch=main', origin);
  const clone = (n) => { const d = path.join(WORK, n); g(WORK, 'clone', '-q', origin, d); g(d, 'config', 'user.name', 't'); g(d, 'config', 'user.email', 't@example.invalid'); process.chdir(d); return d; };
  const log = console.log; console.log = () => {}; scenario('git'); console.log = log;
  process.env.LEDGER_PERSIST = 'git'; process.env.TREASURY_LEDGER = 'data/treasury-ledger.json';
  const c1 = clone('c1'); fs.mkdirSync('data'); save(empty()); g(c1, 'checkout', '-q', '-B', 'main'); g(c1, 'add', '.'); g(c1, 'commit', '-qm', 'init'); g(c1, 'push', '-q', '-u', 'origin', 'main');
  const remote = () => JSON.parse(g(origin, 'show', 'main:data/treasury-ledger.json'));
  r = await run({ STORAGE_CHECK: '1' });
  ok(r.code === 0 && /read back/.test(r.out) && nTx === 0 && remote().storage_checks.length === 1, 'storage check: committed, pushed, read back, nothing sent');
  const before = g(c1, 'rev-parse', 'HEAD');
  let early = 0; onPost = (d) => { const leg = remote().batches[0].legs[legOf(d)]; if (leg.hash === d.hash && leg.status === 'broadcast') early++; };
  chain.behave = (n) => (n === 3 ? { lost: true } : {}); r = await run();
  ok(r.code === 1 && paid().length === 2, 'setup: two paid, one lost');
  later(30 * 1440); chain.behave = () => ({}); clone('c2');
  r = await run({ RESUME: '1' });
  ok(r.code === 0 && paidOnce() && remote().batches[0].status === 'complete' && early === nTx, `fresh clone on day 30 finishes; ${early} of ${nTx} hashes were on the remote before broadcast`);
  const c3 = clone('c3'); g(c3, 'reset', '-q', '--hard', before); chain.bal += 200_000e6; clock += 10 * 86400e3; const n0 = nTx;
  r = await run({ FORCE: '1', FORCE_REASON: 'x' });
  ok(r.code === 1 && nTx === n0 && /FROZEN/.test(r.out), 'a job re-run on an old commit: frozen, nothing sent');
  process.chdir(BASE);
}

try { fs.unlinkSync(UNDER); fs.rmSync(WORK, { recursive: true, force: true }); } catch {}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
