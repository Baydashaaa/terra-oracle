// Публичная карточка участника: OracleProfile.open('terra1...'),
// или клик по любому элементу с data-profile="terra1...".
//
// Открывается окном поверх страницы и работает без подключённого кошелька:
// всё берётся из публичных данных.
//   REP и ранг   /rep/scores           onchain = all-time REP, от него ранг
//                                      (как на странице профиля после фикса 2026-08-08)
//   Q&A          /questions            вопросы, ответы, принятые, апвоуты
//   Circuit      /circuit/history + /circuit/state (текущий раунд), blocks[].wallet
//   розыгрыши    winners.json          запись раунда содержит адрес победителя
//   NFT          NFT-контракт          owner_tokens с метаданными (tier, pool, minted_at)
//   чат, стрик   /chat/count, /streak  те же ручки, что у старой карточки в chat.js
//   прогнозы     позиции из контрактов Markets и oracle-rounds. Сколько из них
//                угадано, видит только владелец подключённого кошелька
// Строки ленты рисует side-activity.js (OracleActivity.rows) - вид один.
// Ссылка /?u=terra1... открывает карточку сразу.
// Ранги НЕ дублируем: берём getRank / getRankBadgeHTML / RANKS из profile.js.
(function () {
  'use strict';

  var Q_WORKER    = 'https://terra-oracle-questions.vladislav-baydan.workers.dev';
  var DRAW_WORKER = 'https://oracle-draw.vladislav-baydan.workers.dev';
  var DATA_ORIGIN = 'https://draw.terraoracle.io';
  var LCD         = 'https://terra-classic-lcd.publicnode.com';
  var NFT         = 'terra1hcsq79vmcqxr97sv720yw6scvyknssx62ufsa4rwlmv02gyft43s46uaqx';
  var ICONS       = 'assets/img/icons/';

  var EXPLORER    = 'https://finder.terraport.finance/mainnet/address/';

  var modal = null, feed = [], current = '';
  var A = function () { return window.OracleActivity || {}; };

  function getJSON(url) {
    return fetch(url, { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; });
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function num(n) { return Math.round(Number(n) || 0).toLocaleString('en-US'); }

  function lunc(n) {
    n = Number(n) || 0;
    if (n >= 1e6) return (n / 1e6).toFixed(n < 1e7 ? 2 : 1).replace(/\.?0+$/, '') + 'M';
    if (n >= 1e5) return Math.round(n / 1e3) + 'K';
    if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
    return String(Math.round(n));
  }

  function mine(w) {
    return typeof globalWalletAddress !== 'undefined' && !!globalWalletAddress && globalWalletAddress === w;
  }
  function plural(n, one, many) { return num(n) + ' ' + (n === 1 ? one : many || one + 's'); }
  function place(n) { return n + (n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'); }

  function short(a) { a = String(a || ''); return a.length > 16 ? a.slice(0, 8) + '\u2026' + a.slice(-4) : a; }

  function nftTokens(owner) {
    var out = [];
    function page(after) {
      var q = { extension: { msg: { owner_tokens: { owner: owner, limit: 100 } } } };
      if (after) q.extension.msg.owner_tokens.start_after = after;
      var b64 = encodeURIComponent(btoa(JSON.stringify(q)));
      return getJSON(LCD + '/cosmwasm/wasm/v1/contract/' + NFT + '/smart/' + b64).then(function (r) {
        var t = (r && r.data && r.data.tokens) || [];
        out = out.concat(t);
        return t.length === 100 ? page(t[t.length - 1].token_id) : out;
      });
    }
    return page(null).catch(function () { return out; });
  }

  // ─── ранги из profile.js ─────────────────────────────────────

  function rankInfo(score) {
    var info = { name: '', badge: '', next: null, pct: 100, color: '#a78bfa', bar: '#7c5cff' };
    try {
      if (typeof getRankBadgeHTML === 'function') info.badge = getRankBadgeHTML(score);
      if (typeof getRank === 'function') {
        var r = getRank(score) || {};
        info.name = r.name || r.title || r.label || '';
        info.color = r.color || info.color; info.bar = r.bar || info.bar;
        if (typeof RANKS !== 'undefined') {
          var nx = RANKS.find(function (x) { return x.minScore > score; });
          if (nx) {
            var base = r.minScore || 0;
            info.next = { name: nx.name || nx.title || nx.label || '', need: nx.minScore - score };
            info.pct = Math.max(0, Math.min(100, Math.round((score - base) / (nx.minScore - base) * 100)));
          }
        }
      }
    } catch (e) {}
    return info;
  }

  // ─── прогнозы ────────────────────────────────────────────────
  // Число, сумма и точность - из состояния контрактов: поиск по транзакциям
  // на публичных узлах неполный. Транзакции нужны только ленте, для времени.
  // null - узел не ответил, блок тогда не показываем.

  function side(yes, no, winYes) { return winYes ? yes > no : no > yes; }

  function marketCalls(w) {
    if (typeof loadProphecyMarkets !== 'function' || typeof prophecyQuery !== 'function') return Promise.resolve([]);
    return Promise.resolve(loadProphecyMarkets()).then(function (ms) {
      return Promise.all((ms || []).map(function (m) {
        return Promise.resolve(prophecyQuery({ position: { market_id: m.id, address: w } })).then(function (p) {
          var y = Number(p && p.yes) || 0, n = Number(p && p.no) || 0;
          if (!y && !n) return null;
          var done = m.status === 'settled' && typeof m.outcome === 'boolean';
          return { kind: 'm', staked: (y + n) / 1e6, done: done, hit: done && side(y, n, m.outcome) };
        });
      }));
    }).then(function (l) { return l.filter(Boolean); }).catch(function () { return null; });
  }

  function roundCalls(w) {
    if (!A().roundsLcd) return Promise.resolve([]);
    return Promise.all(A().roundAssets.map(function (a) {
      return A().roundsLcd({ positions: { address: w, asset: a, limit: 30 } });
    })).then(function (res) {
      var out = [];
      res.forEach(function (list) {
        (list || []).forEach(function (p) {
          var u = Number(p.up) || 0, d = Number(p.down) || 0;
          if (!u && !d) return;
          var done = p.outcome === 'up' || p.outcome === 'down';
          out.push({ kind: 'r', asset: p.asset, staked: (u + d) / 1e6, done: done, hit: done && side(u, d, p.outcome === 'up'),
            up: u, down: d, ts: Number(p.epoch) * 300 });
        });
      });
      return out;
    }).catch(function () { return []; });
  }

  function marketBets(w) {
    if (!A().txEvents || typeof PROPHECY_CONTRACT === 'undefined' || typeof loadProphecyMarkets !== 'function') return Promise.resolve([]);
    return Promise.all([A().txEvents(PROPHECY_CONTRACT, 'bet'), loadProphecyMarkets()]).then(function (res) {
      var byId = {};
      (res[1] || []).forEach(function (m) { byId[m.id] = m; });
      return res[0].filter(function (e) { return e.w === w; }).map(function (e) {
        var m = byId[Number(e.a.market_id)], t = A().topic(m && m.question), yes = e.a.side === 'yes';
        return { type: 'markets', view: 'markets', target: { m: Number(e.a.market_id) }, ts: e.ts, ic: t.ic, coin: t.coin,
          title: m ? A().brief(m.question) : 'Market #' + e.a.market_id, full: m ? m.question : '',
          note: 'Prediction', tag: yes ? 'YES' : 'NO', tone: yes ? 'up' : 'dn',
          val: Number(e.a.amount || 0) / 1e6, g: 'm' + e.a.market_id, noun: 'predictions' };
      });
    }).catch(function () { return []; });
  }

  // ─── сбор данных ─────────────────────────────────────────────

  function collect(w) {
    return Promise.all([
      getJSON(Q_WORKER + '/rep/scores'),
      getJSON(Q_WORKER + '/questions'),
      getJSON(DRAW_WORKER + '/circuit/history?limit=50'),
      getJSON(DATA_ORIGIN + '/winners.json?t=' + Math.floor(Date.now() / 3600000)),
      nftTokens(w),
      getJSON(Q_WORKER + '/chat/count?wallet=' + encodeURIComponent(w)),
      getJSON(Q_WORKER + '/streak?wallet=' + encodeURIComponent(w)),
      getJSON(DRAW_WORKER + '/circuit/state'),
      marketCalls(w), roundCalls(w), marketBets(w)
    ]).then(function (res) {
      var sc = res[0] || {};
      var rep = (sc.onchain && sc.onchain[w] != null) ? Number(sc.onchain[w]) : Number((sc.scores || {})[w]) || 0;

      // место в рейтинге - по тому же all-time REP, что и Leaderboard
      var board = Object.keys(sc.onchain || {}).map(function (k) { return Number(sc.onchain[k]) || 0; })
        .filter(function (x) { return x > 0; });
      var pos = rep > 0 && sc.onchain && sc.onchain[w] != null ? board.filter(function (x) { return x > rep; }).length + 1 : 0;

      var st = { rep: rep, pos: pos, of: board.length, calls: res[8] ? res[8].concat(res[9] || []) : null, asked: 0, answers: 0, accepted: 0, upvotes: 0,
                 zones: 0, zonesPaid: 0, wins: 0, won: 0, nft: [], alias: '',
                 chat: Number(res[5] && res[5].total) || 0,
                 streak: Number(res[6] && res[6].currentStreak) || 0 };
      var items = [], months = {};
      // Покупки зон и минты идут десятками подряд - собираем за месяц.
      var bucket = function (kind, ts, make, add) {
        var t = new Date(ts * 1000), k = kind + t.getFullYear() + '-' + t.getMonth(), it = months[k];
        if (!it) { it = months[k] = make(); it.kind = kind; it.count = 0; it.ts = 0; items.push(it); }
        it.count++;
        it.ts = Math.max(it.ts, ts);
        add(it);
      };

      ((res[1] && res[1].questions) || []).forEach(function (q) {
        if (q.wallet === w) {
          st.asked++;
          if (q.alias) st.alias = q.alias;
          if (q.createdAt) items.push({ type: 'questions', view: 'board', target: { q: q.id }, ts: q.createdAt,
            ic: 'ask.webp', title: q.text || 'Question', full: q.text, note: 'Asked', val: Number(q.paymentAmount) || 0 });
        }
        (q.answers || []).forEach(function (a) {
          if (a.wallet !== w) return;
          var acc = q.chosenAnswerId && q.chosenAnswerId === a.id;
          st.answers++;
          st.upvotes += Number(a.votes) || 0;
          if (acc) st.accepted++;
          if (a.createdAt) items.push({ type: 'answers', view: 'board', target: { q: q.id, a: a.id }, ts: a.createdAt,
            ic: acc ? 'reputation.webp' : 'p-answers.webp', title: q.text || 'Answer', full: q.text,
            note: acc ? 'Answer accepted' : 'Answered' + (a.votes ? ' \u00b7 ' + plural(Number(a.votes), 'upvote') : ''), amt: acc ? '+60 REP' : '' });
        });
      });

      // Закрытые раунды плюс текущий. Покупки из недобравшего раунда
      // переносятся в следующий и бывают в обоих - считаем их один раз.
      var cRounds = ((res[2] && res[2].rounds) || []).slice(), cSeen = {};
      if (res[7] && res[7].blocks) cRounds.push(res[7]);
      cRounds.forEach(function (r) {
        (r.blocks || []).forEach(function (b) {
          if (b.wallet !== w) return;
          var ck = b.txHash || (b.from + ':' + b.to + ':' + b.at);
          if (cSeen[ck]) return;
          cSeen[ck] = 1;
          var z = (Number(b.to) - Number(b.from) + 1) || 1;
          st.zones += z;
          st.zonesPaid += (Number(b.paid) || 0) / 1e6;
          if (b.at) bucket('circuit', Math.floor(b.at / 1000), function () {
            return { type: 'circuit', view: 'draw', target: { tab: 'circuit' }, ic: 't-circuit.webp', zones: 0, val: 0 };
          }, function (it) { it.zones += z; it.val += (Number(b.paid) || 0) / 1e6; });
        });
      });

      // У Weekly несколько победителей с местами, у Daily один.
      ['daily', 'weekly'].forEach(function (pool) {
        ((res[3] && res[3][pool]) || []).forEach(function (r) {
          if (r.skipped) return;
          var hit = (r.winners || []).find(function (x) { return x.address === w; });
          if (!hit && r.winner !== w) return;
          var prize = Number(hit ? hit.amount_lunc : r.prize_lunc) || 0;
          st.wins++;
          st.won += prize;
          var ts = Math.floor(Date.parse(r.date + 'T20:00:00Z') / 1000);
          if (isFinite(ts)) items.push({ type: 'draws', view: 'draw', target: { tab: pool }, ts: ts, cls: 'gold',
            ic: 'n-won.webp', title: 'Won the ' + (pool === 'weekly' ? 'Weekly' : 'Daily') + ' draw',
            note: hit && hit.place ? place(hit.place) + ' place' : 'Winner', val: prize });
        });
      });

      (res[4] || []).forEach(function (t) {
        var m = t.metadata || t.extension || {};
        var tier = String(m.tier || String(t.token_id).split('-')[0]).toLowerCase();
        var pool = String(m.pool || '').toLowerCase();
        st.nft.push({ id: t.token_id, tier: tier, pool: pool });
        if (m.minted_at) bucket('nft', Number(m.minted_at), function () {
          return { type: 'nft', view: 'nft', target: {}, ic: 'nft.webp', tiers: {} };
        }, function (it) { it.tiers[tier] = (it.tiers[tier] || 0) + 1; });
      });

      items.forEach(function (it) {
        if (it.kind === 'circuit') {
          it.title = 'Circuit \u00b7 ' + plural(it.zones, 'zone');
          it.note = plural(it.count, 'claim');
        } else if (it.kind === 'nft') {
          it.title = plural(it.count, 'NFT') + ' minted';
          it.note = TIER_ORDER.filter(function (t) { return it.tiers[t]; })
            .map(function (t) { return it.tiers[t] + ' ' + cap(t); }).join(' \u00b7 ');
        }
      });
      (res[9] || []).forEach(function (p) {
        var up = p.up >= p.down;
        items.push({ type: 'rounds', view: 'markets', target: { r: p.asset }, ts: p.ts, coin: p.asset, title: A().roundName(p.asset),
          note: 'Prediction', tag: up ? 'UP' : 'DOWN', tone: up ? 'up' : 'dn', val: p.staked,
          g: 'r' + p.asset + A().day(p.ts), noun: 'predictions' });
      });
      items = items.concat(res[10] || []);

      var now = Math.floor(Date.now() / 1000) + 300;
      items = items.filter(function (a) { return a.ts && a.ts <= now; });
      items.sort(function (a, b) { return b.ts - a.ts; });
      return { st: st, items: items };
    });
  }

  // ─── отрисовка ───────────────────────────────────────────────

  var TIER_ORDER = ['legendary', 'epic', 'rare', 'common'];
  function cap(t) { return t.charAt(0).toUpperCase() + t.slice(1); }

  function avatarCore(w, rep) {
    var src = '';
    try { if (typeof getProfileAvatar === 'function') src = getProfileAvatar(w) || ''; } catch (e) {}
    if (src) return '<img class="wp-ava" src="' + esc(src) + '" alt="">';
    // no picture of their own: the rank symbol, as on the profile page
    try { if (typeof rankSymbolHTML === 'function' && typeof getRank === 'function') return '<span class="wp-ava">' + rankSymbolHTML(getRank(rep || 0).name) + '</span>'; } catch (e) {}
    try { if (typeof walletAvatar === 'function') { var a = walletAvatar(w); if (a) return '<span class="wp-ava">' + a + '</span>'; } } catch (e) {}
    return '<span class="wp-ava wp-ava-empty"></span>';
  }
  // The same rank frame as in chat: animated from ADEPT up, a coloured ring below.
  function avatarHTML(w, rep) {
    var core = avatarCore(w, rep);
    var fr = null, ring = null;
    try { if (typeof rankFrame === 'function') fr = rankFrame(rep || 0); } catch (e) {}
    if (fr) {
      return '<span class="wp-ava-fr framed"><span class="wp-frame" aria-hidden="true"><span class="' + fr.cls + '" style="display:block;width:46px;height:46px">' +
        fr.fx + '</span></span>' + core + '</span>';
    }
    try { if (typeof getRankRingCSS === 'function') ring = getRankRingCSS(rep || 0); } catch (e) {}
    return '<span class="wp-ava-fr" style="--rc:' + ((ring && ring.border) || 'rgba(124,58,237,.5)') + ';--rs:' + ((ring && ring.shadow) || 'none') + '">' + core + '</span>';
  }

  function nameOf(w, alias) {
    try { if (typeof getProfileNickname === 'function') { var n = getProfileNickname(w); if (n) return n; } } catch (e) {}
    return alias || short(w);
  }

  function tile(ic, v, label, sub, cls) {
    return '<div class="wp-tile ' + (cls || '') + '"><img src="' + ICONS + ic + '" alt="" width="96" height="96">' +
      '<div><b>' + v + '</b><span>' + label + '</span>' + (sub ? '<em>' + sub + '</em>' : '') + '</div></div>';
  }
  function line(name, parts) {
    parts = parts.filter(Boolean);
    return parts.length ? '<div class="wp-line"><b>' + name + '</b><span>' + parts.map(function (x) { return '<u>' + x + '</u>'; }).join('<i></i>') + '</span></div>' : '';
  }

  function body(w, d) {
    var st = d.st, rk = rankInfo(st.rep), own = mine(w), tiers = {};
    st.nft.forEach(function (n) { tiers[n.tier] = (tiers[n.tier] || 0) + 1; });

    var calls = st.calls || [];
    var staked = calls.reduce(function (t, c) { return t + c.staked; }, 0);
    var done = calls.filter(function (c) { return c.done; });
    var hits = done.filter(function (c) { return c.hit; }).length;
    var nM = calls.filter(function (c) { return c.kind === 'm'; }).length, nR = calls.length - nM;

    // Нули не показываем: плитка есть, только если есть что показать.
    var tiles = [
      st.wins ? tile('n-won.webp', st.won ? lunc(st.won) : num(st.wins), st.won ? 'LUNC won in draws' : 'Draw wins',
        st.won ? plural(st.wins, 'win') : '', 'gold') : '',
      calls.length ? tile('markets.webp', num(calls.length), calls.length === 1 ? 'Prediction' : 'Predictions', lunc(staked) + ' LUNC') : '',
      st.zones ? tile('t-circuit.webp', num(st.zones), 'Circuit zones', st.zonesPaid ? lunc(st.zonesPaid) + ' LUNC' : '') : '',
      st.asked + st.answers ? tile('ask.webp', num(st.asked + st.answers), 'Questions and answers', st.accepted ? num(st.accepted) + ' accepted' : '') : ''
    ].join('');

    var nft = TIER_ORDER.filter(function (t) { return tiers[t]; }).map(function (t) {
      var img = t === 'epic' ? ICONS + 'nft.webp' : 'draw-app/nfts/' + t + '-md.webp';
      return '<div class="wp-mask ' + t + '"><img src="' + img + '" alt="" loading="lazy"><div><b>\u00d7' + num(tiers[t]) + '</b><span>' + cap(t) + '</span></div></div>';
    }).join('');

    var details = [
      line('Predictions', nM && nR ? [plural(nM, 'market'), plural(nR, '5-min round')] : []),
      line('Q&amp;A', [st.asked ? plural(st.asked, 'question') : '', st.answers ? plural(st.answers, 'answer') : '',
        st.accepted ? num(st.accepted) + ' accepted' : '', st.upvotes ? plural(st.upvotes, 'upvote') : '']),
      line('Community', [st.chat ? plural(st.chat, 'chat message') : '', st.streak ? st.streak + '-day streak' : ''])
    ].join('');

    var acc = own && done.length
      ? '<div class="wp-own"><div class="wp-ring" style="--p:' + Math.round(hits / done.length * 100) + '"><b>' + Math.round(hits / done.length * 100) + '%</b></div>' +
        '<div><b>' + hits + ' of ' + done.length + ' called right</b><span>Finished markets and rounds. Only you see this.</span></div></div>' : '';

    feed = (A().group ? A().group(d.items) : []).slice(0, 30);
    var rows = feed.length ? A().rows(feed)
      : '<li><div class="act-m"><div class="act-l"><b>No activity yet</b></div></div></li>';

    return '' +
      '<div class="wp-top" style="--rk:' + esc(rk.color) + ';--rkb:' + esc(rk.bar) + '">' + avatarHTML(w, st.rep) +
        '<div class="wp-id">' +
          '<div class="wp-name"><b>' + esc(nameOf(w, st.alias)) + '</b>' + (own ? '<i>YOU</i>' : '') + '</div>' +
          (nameOf(w, st.alias) === short(w) ? '' : '<div class="wp-addr">' + esc(short(w)) + '</div>') +
          '<div class="wp-act">' +
            '<button type="button" title="Copy address" data-copy="' + esc(w) + '">' + SVG.copy + '<span>Copy</span></button>' +
            '<button type="button" title="Copy link to this profile" data-copy="' + esc(location.origin + '/?u=' + w) + '">' + SVG.link + '<span>Share</span></button>' +
            '<a href="' + EXPLORER + esc(w) + '" target="_blank" rel="noopener">' + SVG.out + '<span>Explorer</span></a>' +
          '</div>' +
        '</div>' +
        '<div class="wp-rank">' +
          '<div class="wp-rep"><b>' + num(st.rep) + '</b><small>REP</small>' + (rk.badge || esc(rk.name)) +
            (st.pos ? '<span class="wp-pos">#' + st.pos + ' <em>of ' + st.of + '</em></span>' : '') + '</div>' +
          '<div class="wp-bar"><i style="width:' + Math.max(rk.pct, 2) + '%"></i></div>' +
          '<div class="wp-muted">' + (rk.next ? num(rk.next.need) + ' REP to ' + esc(rk.next.name) : 'Top rank reached') + '</div>' +
        '</div>' +
      '</div>' +
      (tiles ? '<div class="wp-tiles">' + tiles + '</div>' : '') +
      acc +
      (details ? '<div class="wp-lines">' + details + '</div>' : '') +
      (nft ? '<div class="wp-h">Oracle Masks</div><div class="wp-masks">' + nft + '</div>' : '') +
      '<div class="wp-h">Activity</div>' +
      '<ul class="acts wp-feed">' + rows + '</ul>';
  }

  var svg = function (d) {
    return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
  };
  var SVG = {
    copy: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>'),
    link: svg('<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>'),
    out: svg('<path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>')
  };

  function build() {
    modal = document.createElement('div');
    modal.className = 'act-modal wp-modal';
    modal.hidden = true;
    modal.innerHTML =
      '<div class="act-dialog wp-dialog" role="dialog" aria-modal="true" aria-label="Participant profile">' +
        '<div class="act-head"><h3>Profile</h3><button type="button" class="act-x" aria-label="Close">\u00d7</button></div>' +
        '<div class="wp-body"></div>' +
      '</div>';
    document.body.appendChild(modal);

    modal.addEventListener('click', function (e) {
      if (e.target === modal || e.target.closest('.act-x')) return close();
      var cp = e.target.closest('[data-copy]');
      if (cp) {
        var v = cp.getAttribute('data-copy');
        (navigator.clipboard ? navigator.clipboard.writeText(v) : Promise.reject()).then(function () {
          var s = cp.querySelector('span'); if (s && !s.dataset.t) { s.dataset.t = s.textContent; s.textContent = 'Copied'; setTimeout(function () { s.textContent = s.dataset.t; delete s.dataset.t; }, 1500); }
        }).catch(function () {});
        return;
      }
      var li = e.target.closest('.act-go');
      if (li) go(li);
    });
    modal.addEventListener('keydown', function (e) {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('.act-go')) { e.preventDefault(); go(e.target.closest('.act-go')); }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && modal && !modal.hidden) close();
    });
  }

  function go(li) {
    var it = feed[Number(li.getAttribute('data-i'))];
    if (!it) return;
    close();
    if (window.OracleActivity && typeof window.OracleActivity.go === 'function') window.OracleActivity.go(it);
  }

  function open(w) {
    w = String(w || '').trim();
    if (!/^terra1[0-9a-z]{38,58}$/.test(w)) return;
    if (!modal) build();
    current = w;
    var b = modal.querySelector('.wp-body');
    b.scrollTop = 0;
    b.innerHTML = '<div class="wp-muted" style="padding:24px 4px">Loading\u2026</div>';
    modal.hidden = false;
    document.documentElement.classList.add('act-lock');
    modal.querySelector('.act-x').focus();

    // Ник и аватар чужого кошелька могут быть ещё не в кэше profile.js.
    var prof = (typeof loadProfileFromWorker === 'function')
      ? Promise.resolve(loadProfileFromWorker(w)).catch(function () {}) : Promise.resolve();

    Promise.all([collect(w), prof]).then(function (r) {
      if (modal.hidden || current !== w) return;      // уже закрыли или открыли другого
      b.innerHTML = body(w, r[0]);
    });
  }

  function close() {
    if (!modal) return;
    modal.hidden = true;
    document.documentElement.classList.remove('act-lock');
  }

  // Любой элемент с data-profile="terra1..." открывает карточку по клику.
  // Фаза перехвата и stopPropagation: клик по нику в карточке вопроса
  // не должен заодно раскрывать сам вопрос.
  document.addEventListener('click', function (e) {
    var el = e.target.closest && e.target.closest('[data-profile]');
    if (!el || (modal && modal.contains(el))) return;
    var w = el.getAttribute('data-profile');
    if (!/^terra1[0-9a-z]{38,58}$/.test(w)) return;
    e.preventDefault();
    e.stopPropagation();
    open(w);
  }, true);

  window.OracleProfile = { open: open, close: close };

  // Ссылка на профиль. Адрес читаем сразу: дальше навигация меняет URL.
  var deep = '';
  try { deep = new URLSearchParams(location.search).get('u') || ''; } catch (e) {}
  if (deep) {
    if (document.readyState === 'complete') open(deep);
    else window.addEventListener('load', function () { open(deep); }, { once: true });
  }
})();
