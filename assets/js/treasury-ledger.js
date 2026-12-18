/* ═══════════════════════════════════════════════════════════════════════════
   TREASURY LEDGER - "Latest movements" on the treasury page (18 Dec 2026)
   ---------------------------------------------------------------------------
   Replaces tLoadRecentTxs from treasury.js. The old feed looked at three
   wallets and guessed the meaning from the amount, so it missed Circuit,
   Markets, Rounds, the buyback and the four split wallets, and labelled a
   draw's 10% treasury share as an "NFT mint" (both arrive through a contract).

   How it works now:
   1. For every protocol address, ask the LCD for the latest txs where it was
      the transfer recipient and where it was the sender.
   2. Each tx is parsed ONCE (dedup by hash). From its transfer events we take
      every LUNC edge sender -> recipient that touches a protocol address.
      Edges into chain module accounts (gas fee, burn tax) are not money
      movements of the protocol and are dropped.
   3. The tx is classified by WHAT was called (contract + first key of the
      execute msg) and by WHO the addresses are - never by the amount alone.

   The same file runs in Node (scripts/ledger-audit.js) so the classifier can
   be checked against real chain data: anything it cannot name is marked
   `unknown: true` and printed there.
   ═══════════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  // ── addresses ────────────────────────────────────────────────────────────
  // group: tab the movement belongs to. feed: we query this address.
  const A = {
    'terra1cjpwx84jj2u822wmzuylfzsf99rr3gdn2sqesw': { n: 'Protocol Treasury', g: 'treasury', feed: 1 },
    'terra10gf6zq5f0nrpcx0k2zlsrv79ec28p320fezq9q': { n: 'REP Rewards',       g: 'treasury', feed: 1 },
    'terra1e0m2ajgn5m8tq9dehu5w5zlvaklagdpcaeuw3a': { n: 'Reserve',           g: 'treasury', feed: 1 },
    'terra1n9ntqdyf9st6x8uxz5fswa282evu2kgpzcyxef': { n: 'Liquidity',         g: 'treasury', feed: 1 },
    'terra17928vmmve4tjkyh6swc2s2dfvthdpjqhttyw5j': { n: 'Development',       g: 'treasury', feed: 1 },
    'terra1d9ga3dzhg63v6rmm8ahts55ekjpwlm6dusw5cwhpt60s6t0actqqsul6tm': { n: 'Daily pool',  g: 'draw', feed: 1, contract: 'pool' },
    'terra19w39c3qz6kc756hap92x374reptah9kp5825f5c67hmquy383r5qd7dmd8': { n: 'Weekly pool', g: 'draw', feed: 1, contract: 'pool' },
    'terra1hcsq79vmcqxr97sv720yw6scvyknssx62ufsa4rwlmv02gyft43s46uaqx': { n: 'Oracle Mask NFT', g: 'draw', contract: 'nft' },
    'terra1e53vkyt829lqjq38tqxlukgqsg9mxlwdq6mjsr': { n: 'Circuit pool',      g: 'circuit', feed: 1 },
    'terra1e2cn6vayjjf85ehatmcchcrp2awlfyuu7pu5y2': { n: 'TCO buyback',       g: 'circuit', feed: 1 },
    'terra1c35meph8ke6g5xh6xc50qzhek3kyaxukyq2lpg': { n: 'TCO burn wallet',   g: 'circuit' },
    'terra18pau9q25ykswgey8ckcfxhdln27nk23qv6af0pjs2vye5r5crmcs7w9fr0': { n: 'Circuit rewards', g: 'circuit', contract: 'circuit-rewards' },
    'terra1xnejslpfa398nn2mexv34y8737fcq998zz4dsnq74qn464lu9m4s604du5': { n: 'TCO bonding curve', g: 'circuit', contract: 'bond', external: 1 },
    'terra1n73g3el7a86ytmtvzds22c7h6dx6tpryrrdqeh2cmu4p3a2fcr9q79v4mp': { n: 'Rounds contract',   g: 'rounds', feed: 1, contract: 'rounds' },
    'terra1rz70ljfnfpppeg9tksszca23x8w97qrdql0z7yqn4ewf6aftc45qsrgge2': { n: 'Markets contract',  g: 'markets', feed: 1, contract: 'markets' },
    'terra1u3feuz2ugl884z3yakurm2ndynz6f83zsfsr0auzdnjztnrngshqycnqz2': { n: 'Markets court',     g: 'markets', contract: 'court' },
    'terra1u5awyahn8xp5kzjf02vsnjnjqzasem4k04tu2yuhj0tsjtqx6pzs8h0rvx': { n: 'Council multisig',  g: 'treasury', contract: 'council' },
    'terra1gl53m8f096jvs6366yzee7p3qz6yxva35pjefz': { n: 'Collection wallet', g: 'draw' },
    // Old addresses from before the 24 Oct 2026 key rotation, kept so history reads right
    'terra1549z8zd9hkggzlwf0rcuszhc9rs9fxqfy2kagt': { n: 'Treasury (old)', g: 'treasury' },
    'terra152lcj50e47865dwrc9u3u67rnrm6kpfnwejdjl': { n: 'Weekly pool (old)', g: 'draw' },
    'terra1qkewzj0jr9x9vyv38vtspfww6ugvznejapsxhl': { n: 'Daily pool (old)', g: 'draw' },
    'terra1amp68zg7vph3nq84ummnfma4dz753ezxfqa9px': { n: 'Daily pool (old)', g: 'draw' },
    'terra1p5l6q95kfl3hes7edy76tywav9f79n6xlkz6qz': { n: 'Weekly pool (old)', g: 'draw' },
    'terra1ty6fxd9u0jzae5lpzcs56rfclxg4q32hw5x4ce': { n: 'REP Rewards (old)', g: 'treasury' },
    'terra10q6syec2e27x8g76a0mvm3frgvarl5dz27a2jz': { n: 'Reserve (old)', g: 'treasury' },
    'terra1gukarslv6c8n0s2259822l7059putpqxz405su': { n: 'Liquidity (old)', g: 'treasury' },
    'terra17g55uzkm6cr5fcl3vzcrmu73v8as4yvf2kktzr': { n: 'Development (old)', g: 'treasury' },
    'terra1lkcsxf2et3s64uwemyy257n0dcep0al40a4m55': { n: 'Circuit pool (old)', g: 'circuit' },
    'terra1x3axkacpes4d8q2svfeneqdtv8rvcvccrn66j5': { n: 'TCO buyback (old)', g: 'circuit' },
    'terra1w3f09yqcna09hgc562azuze8x4qdvnzanz429cwycm84m8lygffskwcu58': { n: 'Markets contract (v0.1)', g: 'markets', contract: 'markets' },
    // Operator keys: they only spend gas, funded from Development. Named so a
    // top-up reads as one, but they are not protocol money (external).
    'terra17k8hlrtvqxu4zl69srzzckzujj0w45m9gn3zsu': { n: 'Pool keeper', g: 'draw', op: 1, external: 1 },
    'terra1n5uz3387jtg0nj0rl9zfrgvzjr6zpa6n0u722p': { n: 'Pool keeper (old)', g: 'draw', op: 1, external: 1 },
    'terra16v2ukk7dh2hvq73yksm63yxtdkd3tpljd79pa3': { n: 'Rounds keeper', g: 'rounds', op: 1, external: 1 },
    'terra1y8q5x0ysvyhzu9hw0ncqm6ccdv46mnscam4tzz': { n: 'Markets resolver', g: 'markets', op: 1, external: 1 },
    'terra1x2xf2n9kdeky2ua8ygqkp8carwqhg4cxf9pcgk': { n: 'Reputation attestor', g: 'treasury', op: 1, external: 1 },
    'terra1thxa6l2es6tztvguzg8zn7hn9dqls9fjt3pjq8': { n: 'Code deployer', g: 'treasury', op: 1, external: 1 },
    'terra1chwts59srj665gpz2xzd3qd7ppx8xht4k7g8wx': { n: 'Council signer', g: 'treasury', op: 1, external: 1 },
    'terra1e44lprp0u2efr6m4e8t6r78y2pj2zawmwh0wj2': { n: 'Contract admin', g: 'treasury', op: 1, external: 1 },
    'terra17gk9l2zmpkh0pxk5qg4fct4yvapet7cm9kpmuu': { n: 'Reputation admin', g: 'treasury', op: 1, external: 1 },
    'terra10zptfez4jdvakrhu58q4nqj2te7mnpewqhu27a': { n: 'TCO burn wallet (old)', g: 'circuit', op: 1, external: 1 },
    'terra1pj6t6v4czktz7znzq8xk2ny2yh7pdwen4jw8z4zz86zrac6ur9vqqkwcls': { n: 'Oracle Score contract', g: 'qa', external: 1 },
    'terra1x8gxjxgq7eq2hu7yswcn76dw7snzpeu782nyez': { n: 'Council signer (old)', g: 'treasury', op: 1, external: 1 },
    'terra1mfrmllxpccnnawpxn6pn8nl6qmcemdxwnm3g0p': { n: 'Reputation admin (old)', g: 'treasury', op: 1, external: 1 },
    'terra10u209ehlww30hknp85z0rq5uz3q5jx3pclx9xt': { n: 'Contract admin (old)', g: 'treasury', op: 1, external: 1 },
  };
  // Chain module accounts: sha256(name)[:20]. Gas fees and burn tax land here.
  const MODULES = new Set([
    'terra17xpfvakm2amg962yls6f84z3kell8c5lkaeqfa', // fee_collector
    'terra1sk06e3dyexuq4shw77y3dsv480xv42mq73anxu', // burn
    'terra1jv65s3grqf6v6jl3dp4t6c9t9rk99cd8pm7utl', // distribution
    'terra1vmafl8f3s6uuzwnxkqz0eza47v6ecn0t0yeca7', // treasury module
    'terra1rl7qgp4e3y0u6fj6yf0g8fnglgz97y5z2mwk79', // tax
    'terra1untf85jwv3kt0puyyc39myxjvplagr3wstgs5s', // market
    'terra1jgp27m8fykex4e4jtt0l7ze8q528ux2lh4zh0f', // oracle
  ]);

  const GROUPS = [
    ['all', 'All'], ['qa', 'Q&A & Chat'], ['draw', 'Draws'], ['circuit', 'Circuit'],
    ['markets', 'Markets'], ['rounds', 'Rounds'], ['treasury', 'Treasury'],
  ];

  const LCD = [
    'https://terra-classic-lcd.publicnode.com',
    'https://lcd.terra-classic.hexxagon.io',
  ];

  const isProto = (a) => !!A[a] && !A[a].external;
  const short = (a) => a ? a.slice(0, 10) + '…' + a.slice(-6) : '?';
  const who = (a) => (A[a] ? A[a].n : short(a));
  const fmt = (u) => {
    if (typeof tFmt === 'function') return tFmt(u);
    const n = u / 1e6;
    return (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : Math.round(n)) + ' LUNC';
  };
  const humanKey = (k) => String(k || '').replace(/_/g, ' ');

  // ── parsing ──────────────────────────────────────────────────────────────
  // Attribute keys/values are plain on current nodes and base64 on old ones.
  function attrText(v) {
    if (typeof v !== 'string') return '';
    if (/^[A-Za-z0-9+/]+=*$/.test(v) && v.length % 4 === 0 && v.length > 8) {
      try {
        const d = typeof atob === 'function' ? atob(v) : Buffer.from(v, 'base64').toString('utf8');
        if (/^[\x20-\x7e]+$/.test(d)) return d;
      } catch (e) { /* not base64 */ }
    }
    return v;
  }

  // Every LUNC transfer in the tx as {from, to, amt}. One event may carry
  // several recipient/sender/amount triples, so we collect until amount.
  function edgesOf(resp) {
    const sets = (resp.logs && resp.logs.length)
      ? resp.logs.flatMap((l) => l.events || [])
      : (resp.events || []);
    const out = [];
    for (const ev of sets) {
      if (ev.type !== 'transfer') continue;
      let cur = {};
      for (const at of (ev.attributes || [])) {
        const k = attrText(at.key), v = attrText(at.value);
        if (k === 'recipient') cur.to = v;
        else if (k === 'sender') cur.from = v;
        else if (k === 'amount') {
          for (const part of String(v).split(',')) {
            const m = part.trim().match(/^(\d+)uluna$/);
            if (m && cur.from && cur.to) out.push({ from: cur.from, to: cur.to, amt: Number(m[1]) });
          }
          cur = {};
        }
      }
    }
    return out;
  }

  function msgsOf(body) {
    return ((body && body.messages) || []).map((m) => {
      const t = String(m['@type'] || '');
      if (t.endsWith('MsgExecuteContract')) {
        let msg = m.msg;
        if (typeof msg === 'string') { try { msg = JSON.parse(attrText(msg)); } catch (e) { msg = {}; } }
        return { kind: 'exec', contract: m.contract, sender: m.sender, key: Object.keys(msg || {})[0] || '', msg: msg || {} };
      }
      if (t.endsWith('MsgSend')) return { kind: 'send', from: m.from_address, to: m.to_address };
      if (t.endsWith('MsgMultiSend')) return { kind: 'multisend' };
      return { kind: t.split('.').pop() || 'other' };
    });
  }

  const NFT_TIER = (amt) => {
    const l = amt / 1e6;
    if (l >= 240000 && l <= 260000) return 'Legendary';
    if (l >= 120000 && l <= 130000) return 'Rare';
    if (l >= 23000 && l <= 27000) return 'Common';
    return '';
  };

  // ── classification ───────────────────────────────────────────────────────
  function classify(resp, body) {
    const memo = String((body && body.memo) || '');
    const msgs = msgsOf(body);
    // Aggregate edges by pair; drop gas/tax and self-transfers.
    const pairs = new Map();
    for (const e of edgesOf(resp)) {
      if (!e.amt || e.from === e.to || MODULES.has(e.to) || MODULES.has(e.from)) continue;
      if (!isProto(e.from) && !isProto(e.to)) continue;
      const k = e.from + '>' + e.to;
      pairs.set(k, (pairs.get(k) || 0) + e.amt);
    }
    const edges = [...pairs].map(([k, amt]) => { const [from, to] = k.split('>'); return { from, to, amt }; });
    if (!edges.length) return null;

    let inn = 0, out = 0, internal = 0;
    for (const e of edges) {
      const f = isProto(e.from), t = isProto(e.to);
      if (f && t) internal += e.amt; else if (t) inn += e.amt; else out += e.amt;
      e.dir = f && t ? 'move' : t ? 'in' : 'out';
    }

    // With pay-with-token a DEX swap runs first: take the first call to OUR contract.
    const exec = msgs.find((m) => m.kind === 'exec' && A[m.contract]) || msgs.find((m) => m.kind === 'exec');
    const send = msgs.find((m) => m.kind === 'send');
    const c = exec && A[exec.contract] ? A[exec.contract].contract : null;
    let label = '', group = '', unknown = false;

    if (c === 'nft') {
      const pool = edges.find((e) => /pool/.test(who(e.to)));
      const tier = NFT_TIER(inn);
      label = 'Oracle Draw · NFT mint' + (pool ? ' · ' + who(pool.to).replace(' pool', '') : '') + (tier ? ' · ' + tier : '');
      group = 'draw';
    } else if (c === 'pool') {
      const pool = who(exec.contract).replace(' pool', '');
      label = exec.key === 'settle' || /settle|draw|close/.test(exec.key)
        ? 'Oracle Draw · ' + pool + ' draw settled'
        : 'Oracle Draw · ' + pool + ' · ' + humanKey(exec.key);
      group = 'draw';
    } else if (c === 'markets') {
      const map = { predict: 'prediction placed', bet: 'prediction placed', create: 'market created (bond)', claim: 'winnings collected',
        settle: 'market settled', finalize: 'market settled', resolve: 'market settled', void: 'market voided', refund: 'refund',
        challenge: 'outcome challenged', propose: 'outcome proposed', promote: 'market promoted',
        fund_boost: 'new-market fund topped up' };
      label = 'Markets · ' + (map[exec.key] || humanKey(exec.key));
      group = 'markets';
    } else if (c === 'court') {
      label = 'Markets court · ' + humanKey(exec.key);
      group = 'markets';
    } else if (c === 'rounds') {
      const map = { predict: 'prediction placed', claim: 'winnings collected', tick: 'round settled', settle: 'round settled',
        withdraw_fees: 'fees to treasury', fund_house: 'house funded', withdraw_house: 'house withdrawal' };
      label = 'Rounds · ' + (map[exec.key] || humanKey(exec.key));
      group = 'rounds';
    } else if (c === 'bond') {
      label = 'TCO buyback · TCO bought on the bonding curve';
      group = 'circuit';
    } else if (c === 'circuit-rewards') {
      label = 'Circuit rewards · ' + humanKey(exec.key);
      group = 'circuit';
    } else if (c === 'council') {
      label = 'Council multisig · ' + humanKey(exec.key);
      group = 'treasury';
    } else if (/^circuit:/i.test(memo)) {
      const p = memo.split(':');
      const n = Number(p[p.length - 1]) || 0;
      label = 'Circuit · ' + (n ? n + (n === 1 ? ' zone' : ' zones') + ' bought' : 'zones bought') + (p.length > 2 ? ' · round ' + p[1] : '');
      group = 'circuit';
    } else if (/^Circuit \S+ - /.test(memo)) {
      label = 'Circuit · ' + memo.replace(/^Circuit (\S+) - /, 'round $1 ');
      group = 'circuit';
    } else if (/^Terra Oracle Q&A/i.test(memo)) {
      const tier = (memo.match(/Q&A (Basic|Priority)/i) || [])[1];
      label = 'Q&A · ' + (tier ? tier + ' question' : 'question paid');
      group = 'qa';
    } else if (send && A[send.to] && A[send.to].n === 'Protocol Treasury' && !isProto(send.from)
               && Math.abs(inn - 5000e6) <= 5000e6 * 0.08) {
      label = 'DAO Chat · message';
      group = 'qa';
    } else if (edges.length && edges.every((e) => e.dir === 'move' && /\(old\)|v0\.1/.test(who(e.from)))) {
      // Key rotation (24 Oct 2026) and the move of the pools to contracts (31 Aug 2026)
      const e0 = edges[0];
      label = (/migrate/i.test(memo) ? 'Migration · ' : 'Key rotation · ') + who(e0.from) + ' → ' + who(e0.to);
      group = A[e0.to].g;
    } else if (send && isProto(send.from) && A[send.to] && A[send.to].op) {
      label = who(send.from) + ' · gas for ' + who(send.to);
      group = A[send.from].g;
    } else if (send && isProto(send.to) && A[send.from] && A[send.from].op) {
      label = /\(old\)/.test(who(send.from))
        ? 'Key rotation · leftover gas from ' + who(send.from).replace(' (old)', '')
        : who(send.from) + ' · returned to ' + who(send.to);
      group = A[send.to].g;
    } else if (send && isProto(send.from) && isProto(send.to)) {
      const f = who(send.from), t = who(send.to);
      if (f === 'Protocol Treasury' && /Rewards|Reserve|Liquidity|Development/.test(t)) label = 'Treasury split · to ' + t;
      else if (f === 'Reserve' && /Weekly/.test(t)) label = 'Streak bonus · Reserve funds Weekly entries';
      else label = 'Internal · ' + f + ' → ' + t;
      group = A[send.from].g;
    } else if (send && isProto(send.from) && !isProto(send.to)) {
      const f = who(send.from);
      label = f === 'REP Rewards' ? 'REP rewards · payout' : f + ' · payment out';
      group = A[send.from].g;
      unknown = f !== 'REP Rewards' && !memo;
    } else if (send && isProto(send.to)) {
      label = 'Transfer in · to ' + who(send.to);
      group = A[send.to].g;
      unknown = true;
    } else {
      label = exec ? 'Contract call · ' + humanKey(exec.key) : 'Transaction';
      const e0 = edges[0];
      group = (A[e0.to] && isProto(e0.to) ? A[e0.to].g : A[e0.from] ? A[e0.from].g : 'treasury');
      unknown = true;
    }

    // The draw's 10% to the treasury and the prize to the winner sit in one
    // settle tx - make that visible in the label too.
    if (group === 'draw' && !label.includes('settled') && edges.some((e) => /pool/.test(who(e.from)) && e.dir === 'out'))
      label += ' · prize paid';

    return {
      hash: resp.txhash, ts: resp.timestamp ? Date.parse(resp.timestamp) : 0,
      label, group, memo, edges, inn, out, internal, unknown, failed: !!resp.code,
    };
  }

  // ── fetching ─────────────────────────────────────────────────────────────
  async function lcdTxs(query, limit) {
    for (const base of LCD) {
      try {
        const url = `${base}/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(query)}&pagination.limit=${limit}&order_by=2`;
        const r = await fetch(url, { signal: AbortSignal.timeout(12000) });
        if (!r.ok) continue;
        const d = await r.json();
        return (d.tx_responses || []).map((resp, i) => ({ resp, body: (d.txs || [])[i] && d.txs[i].body }));
      } catch (e) { /* next node */ }
    }
    return [];
  }

  async function pool(tasks, n) {
    const res = []; let i = 0;
    await Promise.all(Array.from({ length: n }, async () => {
      while (i < tasks.length) { const k = i++; res[k] = await tasks[k](); }
    }));
    return res;
  }

  async function load(limit = 10) {
    const feeds = Object.keys(A).filter((a) => A[a].feed);
    const tasks = [];
    for (const a of feeds) {
      tasks.push(() => lcdTxs(`transfer.recipient='${a}'`, limit));
      tasks.push(() => lcdTxs(`transfer.sender='${a}'`, limit));
    }
    const lists = await pool(tasks, 4);
    const seen = new Set(), rows = [];
    for (const { resp, body } of lists.flat()) {
      if (!resp || seen.has(resp.txhash)) continue;
      seen.add(resp.txhash);
      if (resp.code) continue; // failed txs moved nothing
      const row = classify(resp, body);
      if (row) rows.push(row);
    }
    rows.sort((a, b) => b.ts - a.ts);
    return { rows, empty: lists.every((l) => !l.length) };
  }

  // ── rendering ────────────────────────────────────────────────────────────
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const when = (ts) => {
    if (!ts) return '';
    const d = new Date(ts);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };
  let state = { rows: [], tab: 'all' };

  function amountCell(r) {
    const net = r.inn - r.out;
    if (r.inn && r.out) {
      return `<span class="trl-amt ${net >= 0 ? 'in' : 'out'}">${net >= 0 ? '+' : '−'}${esc(fmt(Math.abs(net)))}</span><span class="trl-amt-sub">in ${esc(fmt(r.inn))} · out ${esc(fmt(r.out))}</span>`;
    }
    // Money that stayed inside the protocol (a draw's 10% to the treasury,
    // a market's fee to the pools) is shown under the main figure.
    const kept = r.internal ? `<span class="trl-amt-sub">${esc(fmt(r.internal))} kept in the protocol</span>` : '';
    if (r.inn) return `<span class="trl-amt in">+${esc(fmt(r.inn))}</span>${kept}`;
    if (r.out) return `<span class="trl-amt out">−${esc(fmt(r.out))}</span>${kept}`;
    return `<span class="trl-amt move">⇄ ${esc(fmt(r.internal))}</span>`;
  }

  function rowHtml(r) {
    const tag = (GROUPS.find((g) => g[0] === r.group) || [, r.group])[1];
    const edges = r.edges.map((e) =>
      `<li class="${e.dir}"><span>${esc(who(e.from))}</span><i>→</i><span>${esc(who(e.to))}</span><b>${esc(fmt(e.amt))}</b></li>`).join('');
    const memo = r.memo && !/^(circuit:|Circuit \S+ - |Terra Oracle Q&A)/i.test(r.memo)
      ? `<div class="trl-memo">“${esc(r.memo.slice(0, 140))}”</div>` : '';
    return `<details class="trl-row" data-g="${esc(r.group)}">
      <summary>
        <span class="trl-dot g-${esc(r.group)}"></span>
        <span class="trl-main"><b>${esc(r.label)}</b><span>${esc(when(r.ts))} · ${esc(tag)}</span></span>
        <span class="trl-right">${amountCell(r)}</span>
      </summary>
      <div class="trl-detail">
        <ul class="trl-edges">${edges}</ul>${memo}
        <a href="https://finder.terraport.finance/mainnet/tx/${encodeURIComponent(r.hash)}" target="_blank" rel="noopener">Transaction ${esc(r.hash.slice(0, 10))}… ↗</a>
      </div>
    </details>`;
  }

  function draw() {
    const el = document.getElementById('t-recent-txs');
    if (!el) return;
    const rows = state.rows.filter((r) => state.tab === 'all' || r.group === state.tab).slice(0, 40);
    const counts = {};
    state.rows.forEach((r) => { counts[r.group] = (counts[r.group] || 0) + 1; });
    const tabs = GROUPS.map(([k, l]) => {
      const n = k === 'all' ? state.rows.length : (counts[k] || 0);
      return `<button type="button" data-tab="${k}" class="${state.tab === k ? 'on' : ''}">${esc(l)}<em>${n}</em></button>`;
    }).join('');
    el.innerHTML = `<div class="trl-tabs">${tabs}</div>` +
      (rows.length ? `<div class="trl-list">${rows.map(rowHtml).join('')}</div>`
                   : '<div class="trv-empty">No movements in this section yet</div>');
    el.querySelectorAll('.trl-tabs button').forEach((b) =>
      b.addEventListener('click', () => { state.tab = b.dataset.tab; draw(); }));
  }

  async function render() {
    const el = document.getElementById('t-recent-txs');
    if (!el) return;
    if (!state.rows.length) el.innerHTML = '<div class="trv-empty">Loading movements…</div>';
    try {
      const { rows, empty } = await load();
      if (empty && !rows.length) { el.innerHTML = '<div class="trv-empty">Chain nodes are not responding - try Refresh</div>'; return; }
      state.rows = rows;
      draw();
    } catch (e) {
      console.warn('[ledger]', e);
      el.innerHTML = '<div class="trv-empty">Could not load movements</div>';
    }
  }

  const api = { A, MODULES, edgesOf, msgsOf, classify, load, render };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else {
    root.TLedger = api;
    // treasury.js calls tLoadRecentTxs() from loadTreasuryData
    root.tLoadRecentTxs = render;
  }
})(typeof window !== 'undefined' ? window : globalThis);
