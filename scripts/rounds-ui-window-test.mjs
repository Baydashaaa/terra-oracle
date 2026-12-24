// House quote timing and freshness in rounds.js (Nans review V4.1). Takes the
// functions as written in the file, and (V4.2) the send path with a pending position. It takes the functions as written and runs them with stubbed globals. Exits 1
// on any failure.
// Usage: node rounds-ui-window-test.mjs assets/js/app/rounds.js
import fs from 'fs';
const src = fs.readFileSync(process.argv[2] || 'assets/js/app/rounds.js', 'utf8');
const grab = (name) => { let i = src.indexOf(`function ${name}(`); if (i < 0) throw new Error('no ' + name); if (src.slice(i - 6, i) === 'async ') i -= 6; let d = 0;
  for (let k = src.indexOf('{', i); k < src.length; k++) { if (src[k] === '{') d++; if (src[k] === '}' && --d === 0) return src.slice(i, k + 1); } };
const decl = src.match(/const HOUSE_DECIDE = \d+, HOUSE_LANDED = \d+;/)[0];
const lets = src.match(/let houseLoading = false, houseAsked = 0;/)[0];
let T = 0, HOUSE = null, fetches = 0;
const env = { now: () => T, R: () => 300, epochNow: () => Math.floor(T / 300), C: () => ({ min_bet: '1000000000' }) };
const f = new Function('env', 'getH', 'setH', 'countFetch', `const { now, R, epochNow, C } = env;
  const Date = { now: () => now() * 1000 };
  const NET = { worker: 'https://k' };
  const fetch = async () => { countFetch(); return { ok: false }; };
  let HOUSE; const sync = () => { HOUSE = getH(); };
  ${lets}\n${decl}\n${grab('loadHouse')}\n${grab('houseFresh')}\n${grab('housePhase')}\n${grab('houseCover')}
  return { houseFresh: () => (sync(), houseFresh()), housePhase, houseCover: (...a) => (sync(), houseCover(...a)) };`)(env, () => HOUSE, (h) => { HOUSE = h; }, () => fetches++);
const start = 1000 * 300, r = { epoch: 1000, asset: 'BTC', up: '0', down: '0' }, r2 = { ...r, epoch: 1001 };
const quote = (asOf, got = asOf) => ({ _at: got * 1000, as_of: asOf, ttl: 60, f: 1, floor_bps: 5000, defense_max: null, assets: { BTC: { on: true, lim: '3750112500' } } });
let fails = 0; const ok = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fails++; };
const mine = 7500000000n, LIM = 3750112500n;
// phases: conditional before T-75, unconfirmed to T-15, then the pool only
for (const [left, want, ph] of [[120, LIM, 'before'], [76, LIM, 'before'], [74, null, 'deciding'], [59, null, 'deciding'], [30, null, 'deciding'], [26, null, 'deciding'], [14, 0n, 'past'], [9, 0n, 'past']]) {
  T = start - left; HOUSE = quote(T - 2);
  ok(f.housePhase(r) === ph && f.houseCover('BTC', mine, r) === want, `T-${left}: ${ph}, cover ${f.houseCover('BTC', mine, r)}`);
}
// freshness
T = start - 200;
HOUSE = quote(T - 59); ok(f.houseCover('BTC', mine, r) === LIM, 'age 59 s: used');
HOUSE = quote(T - 60); ok(f.houseCover('BTC', mine, r) === null, 'age exactly 60 s: stale');
HOUSE = quote(T - 5, T - 61); ok(f.houseCover('BTC', mine, r) === null, 'received 61 s ago: stale');
HOUSE = { ...quote(T - 5), as_of: undefined }; ok(f.houseCover('BTC', mine, r) === null, 'no as_of: not used');
HOUSE = quote(T + 10, T); ok(f.houseCover('BTC', mine, r) === null, 'as_of 10 s in the future: not used');
HOUSE = quote(T + 3, T); ok(f.houseCover('BTC', mine, r) === LIM, 'as_of 3 s ahead (clock skew): used');
// computed 10 s before the rollover, received 5 s after it
T = start - 300 + 5; HOUSE = quote(start - 300 - 10, start - 300 + 5);
ok(f.houseCover('BTC', mine, r) === null, 'computed in the previous round, received in this one: stale');
// the round after next is before its decision window even late in this round
T = start - 30; HOUSE = quote(T - 2);
ok(f.housePhase(r2) === 'before' && f.houseCover('BTC', mine, r2) === LIM, 'round after next: conditional quote');
// coalesced reloads: many stale checks in one repaint ask once
await new Promise((res) => setTimeout(res, 0));   // let earlier reloads finish
T = start - 290; HOUSE = quote(start - 310); fetches = 0;
for (let i = 0; i < 8; i++) f.houseFresh();
await new Promise((res) => setTimeout(res, 0));
ok(fetches === 1, `eight stale checks in one repaint: ${fetches} request`);
T = start - 200; HOUSE = { ...quote(T - 61, T), ttl: 100 };
ok(f.houseCover('BTC', mine, r) === null, 'server ttl 100: a 61 s old quote is still stale, the cap is 60 s');
ok(f.housePhase({ epoch: (T + 75) / 300 }) === 'deciding' && f.housePhase({ epoch: (T + 15) / 300 }) === 'past', 'exactly T-75 is "deciding", exactly T-15 is pool-only');

// ---- a sent prediction whose stake is not in the pool yet
const mkSubmit = new Function('S', `const { side, amount, NET, PROPHECY_CHAIN } = S; const asset = 'BTC'; let busy = false, pending = [];
  const wallet = () => 'terra1me', betEpoch = () => 7, now = () => 1, toast = (...a) => S.toasts.push(a), paintBet = () => S.log.push('paintBet:' + busy);
  const refresh = () => {}, refreshMine = () => {}, loadBook = () => {}; const window = { sendExecuteContract: S.send }; const mkTrack = S.track;
  const C = () => ({ fee_bps: 300, min_bet: '1' }), houseCover = () => null;
  ${grab('estimate')}
  const paintMine = () => { S.log.push('paintMine'); S.paint(estimate, pending[0]); };
  ${grab('submit')}
  return { submit, state: () => ({ busy, pending }) };`);
const base = (o) => ({ side: true, amount: 1000, NET: {}, PROPHECY_CHAIN: {}, toasts: [], log: [], paint: () => {}, send: async () => 'HASH', ...o });
for (const up of [true, false]) {
  // the pool still shows zero on our side: subtracting our stake gives mine = 0
  const S = base({ side: up, track: async (h, w, done) => { S.log.push('track'); S.done = done; }, paint: (est, p) => { S.est = est({ asset: 'BTC', up: up ? String(-p.uluna) : '1000', down: up ? '1000' : String(-p.uluna) }, up, p.uluna); } });
  const x = mkSubmit(S); await x.submit();
  ok(S.toasts.length === 0 && S.est === null && x.state().busy, `${up ? 'UP' : 'DOWN'} sent, pool not updated: no error, button stays locked`);
  ok(S.log.indexOf('track') < S.log.indexOf('paintMine'), 'tracking starts before the repaint');
  S.done({ status: 'ok' }); ok(!x.state().busy && x.state().pending.length === 1, 'unlocked when the block confirms');
}
{ const S = base({ track: async (h, w, done) => { S.log.push('track'); }, paint: () => { throw new Error('render'); } }); await mkSubmit(S).submit();
  ok(S.toasts.length === 0 && S.log.includes('track'), 'a render error after sending is not shown as a failed transaction'); }
{ const S = base({ track: async () => { throw new Error('tracker down'); } }); await mkSubmit(S).submit();
  ok(S.toasts.length === 1 && /HASH/.test(S.toasts[0][0]) && S.toasts[0][1] === 'info', 'tracking lost: the message gives the hash and says to check it first'); }
{ const S = base({ send: async () => { throw new Error('Request rejected'); }, track: async () => {} }); const x = mkSubmit(S); await x.submit();
  ok(/rejected/.test(S.toasts[0][0]) && S.toasts[0][1] === 'err' && !x.state().busy && !x.state().pending.length, 'wallet rejection: an error, nothing pending, button free'); }
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
