// Проверка ленты «Latest movements» на реальных данных цепочки.
// Берёт тот же классификатор, что сайт (assets/js/treasury-ledger.js),
// и печатает каждую транзакцию: подпись, вкладку, все движения LUNC.
// Строки с UNKNOWN - то, что классификатор не смог назвать.
//
//   node scripts/ledger-audit.js          # по 10 последних на адрес
//   node scripts/ledger-audit.js 25       # глубже
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../assets/js/treasury-ledger.js', import.meta.url), 'utf8');
const mod = { exports: {} };
vm.runInNewContext(src, { module: mod, globalThis: {}, fetch, AbortSignal, Buffer, console });
const L = mod.exports;

const limit = Number(process.argv[2]) || 10;
const { rows, empty } = await L.load(limit);
if (empty) { console.log('LCD nodes did not answer'); process.exit(1); }

const who = (a) => (L.A[a] ? L.A[a].n : a.slice(0, 12) + '…' + a.slice(-6));
const lunc = (u) => (u / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 });
const byGroup = {};
for (const r of rows) {
  byGroup[r.group] = (byGroup[r.group] || 0) + 1;
  const d = new Date(r.ts).toISOString().replace('T', ' ').slice(0, 16);
  console.log(`${r.unknown ? 'UNKNOWN ' : ''}[${r.group}] ${d}  ${r.label}  in ${lunc(r.inn)} / out ${lunc(r.out)} / moved ${lunc(r.internal)}  ${r.hash.slice(0, 10)}`);
  if (r.memo) console.log(`    memo: ${r.memo.slice(0, 100)}`);
  for (const e of r.edges) console.log(`    ${e.dir.padEnd(4)} ${who(e.from)} -> ${who(e.to)}  ${lunc(e.amt)}`);
}
console.log('\n' + rows.length + ' txs', byGroup, rows.filter((r) => r.unknown).length + ' unknown');
