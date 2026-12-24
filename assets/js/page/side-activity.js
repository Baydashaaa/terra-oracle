// Лента "Recent activity" в правой колонке + окно "View all activity".
//
// Общая, а не личная: показывает, что происходит в экосистеме, поэтому
// работает и без подключённого кошелька.
//
// В ленту попадают только события, у которых в данных ЕСТЬ ВРЕМЯ:
//   вопросы      /questions          createdAt, секунды
//   ответы       внутри вопросов     createdAt, секунды
//   зоны Circuit /circuit/history    blocks[].at, миллисекунды
//   розыгрыши    winners.json        date раунда
// У открытого раунда Circuit (/circuit/state) времени у блоков нет, и
// текущие захваты сюда не попадают - иначе пришлось бы писать "только
// что" всему, что мы не умеем датировать.
//
//   минты NFT    NFT-контракт        metadata.minted_at, секунды
// Минты читаем прямо из контракта: id токена имеет вид tier-N, поэтому
// последние - это старшие номера каждого тира. Результат кэшируется до
// тех пор, пока не изменится stats.total_minted.
//   рынки        транзакции контракта Markets
//   раунды 5 мин прогнозы - транзакции oracle-rounds, итоги - из состояния
//                контракта. Служебное (взнос и ответ казны) не показываем
//   чат          воркер oracle-chat   только факт сообщения, без текста
//
// В карточке однотипное собрано в одну строку (рынок целиком, раунды
// монеты за день), в окне "View all" каждое событие отдельно.
//
// Клик по строке открывает нужный раздел (тот же обработчик, что у
// ссылок [data-view] в меню) и пытается прокрутить к самому событию.
(function () {
  'use strict';

  var Q_WORKER    = 'https://terra-oracle-questions.vladislav-baydan.workers.dev';
  var DRAW_WORKER = 'https://oracle-draw.vladislav-baydan.workers.dev';
  var DATA_ORIGIN = 'https://draw.terraoracle.io';
  var LCD         = 'https://terra-classic-lcd.publicnode.com';
  var NFT         = 'terra1hcsq79vmcqxr97sv720yw6scvyknssx62ufsa4rwlmv02gyft43s46uaqx';
  var NFT_PER_TIER = 8;          // сколько последних токенов каждого тира читать

  var LIMIT   = 5;               // строк в карточке
  var KEEP    = 100;             // сколько последних событий каждого вида помнить
  var EVERY   = 5 * 60 * 1000;   // как часто обновлять
  var ICONS   = 'assets/img/icons/';
  var CHAT    = 'https://oracle-chat.vladislav-baydan.workers.dev';

  var cache = [];                // последние события карточки, для кликов

  function el() { return document.getElementById('actList'); }

  function getJSON(url) {
    return fetch(url, { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; });
  }

  function lunc(n) {
    n = Number(n) || 0;
    if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
    if (n >= 1e5) return Math.round(n / 1e3) + 'K';
    if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
    return String(Math.round(n));
  }

  // Время события всегда храним в секундах. Свежее - "5h ago", старше
  // недели - датой.
  function ago(sec) {
    var d = Math.floor(Date.now() / 1000) - sec;
    if (d < 60)     return 'just now';
    if (d < 3600)   return Math.floor(d / 60) + 'm ago';
    if (d < 86400)  return Math.floor(d / 3600) + 'h ago';
    if (d < 604800) return Math.floor(d / 86400) + 'd ago';
    return day(sec);
  }
  function day(sec) {
    var t = new Date(sec * 1000), o = { day: 'numeric', month: 'short' };
    if (t.getFullYear() !== new Date().getFullYear()) o.year = 'numeric';
    return t.toLocaleDateString('en-GB', o);
  }

  function me() {
    return (typeof globalWalletAddress !== 'undefined' && globalWalletAddress) || '';
  }
  function who(w) {
    if (!/^terra1[a-z0-9]{38,}$/.test(w || '')) return '';
    return w === me() ? 'You' : w.slice(0, 8) + '\u2026' + w.slice(-4);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  // ─── сбор событий ────────────────────────────────────────────
  // type нужен фильтру в окне, view/target - переходу по клику.
  // Строка: title + цветная метка tag, ниже w (адрес) и note, справа сумма
  // val (LUNC) или готовый текст amt. g - ключ группы для карточки, noun -
  // как назвать несколько таких событий.

  function fromQuestions(d) {
    var out = [];
    ((d && d.questions) || []).forEach(function (q) {
      if (q.createdAt) {
        out.push({
          type: 'questions', view: 'board', target: { q: q.id }, ts: q.createdAt,
          ic: 'ask.webp', title: short(q.text, 80) || 'New question', w: q.wallet, note: 'asked',
          val: Number(q.paymentAmount) || 0
        });
      }
      (q.answers || []).forEach(function (a) {
        if (!a.createdAt) return;
        var ok = q.chosenAnswerId && q.chosenAnswerId === a.id;
        out.push({
          type: 'answers', view: 'board', target: { q: q.id, a: a.id }, ts: a.createdAt,
          ic: ok ? 'reputation.webp' : 'p-answers.webp', title: short(q.text, 80) || 'New answer',
          w: a.wallet, note: ok ? 'answer accepted' : 'answered', amt: ok ? '+60 REP' : '', tone: 'up'
        });
      });
    });
    return out;
  }

  // Закрытые раунды (history) плюс текущий (state). Перенесённые из
  // недобравшего раунда покупки бывают в обоих - дубли убираем по хэшу.
  function fromCircuit(d, state) {
    var out = [], seen = {};
    var rounds = ((d && d.rounds) || []).slice();
    if (state && state.blocks) rounds.push(state);
    rounds.forEach(function (r) {
      (r.blocks || []).forEach(function (b) {
        if (!b.at) return;                       // без времени не берём
        var key = b.txHash || (b.wallet + ':' + b.at);
        if (seen[key]) return;
        seen[key] = 1;
        var from = Number(b.from), to = Number(b.to), n = (to - from + 1) || 1;
        var ts = Math.floor(b.at / 1000);        // здесь миллисекунды
        out.push({
          type: 'circuit', view: 'draw', target: { tab: 'circuit', zone: from }, ts: ts,
          ic: 't-circuit.webp', title: n === 1 ? 'Circuit zone claimed' : 'Circuit \u00b7 ' + n + ' zones claimed',
          w: b.wallet, val: b.paid ? b.paid / 1e6 : 0, g: 'c' + day(ts), gtitle: 'Circuit zones', noun: 'claims'
        });
      });
    });
    return out;
  }

  function fromWinners(d) {
    var out = [];
    ['daily', 'weekly'].forEach(function (pool) {
      ((d && d[pool]) || []).forEach(function (w) {
        if (w.skipped || !w.date) return;
        // В winners.json есть только дата раунда. Розыгрыш идёт в 20:00
        // UTC - берём этот час, иначе событие уехало бы на полсуток.
        var ts = Math.floor(Date.parse(w.date + 'T20:00:00Z') / 1000);
        if (!isFinite(ts)) return;
        var win = (w.winners || []);
        var paid = Number(w.prize_lunc) || win.reduce(function (s, x) { return s + (Number(x.amount_lunc) || 0); }, 0);
        out.push({
          type: 'draws', view: 'draw', target: { tab: pool }, ts: ts, ic: 'nft.webp',
          title: (pool === 'weekly' ? 'Weekly' : 'Daily') + ' draw',
          w: win.length > 1 ? '' : (w.winner || (win[0] && win[0].address)),
          note: win.length > 1 ? win.length + ' winners' : 'won', val: paid
        });
      });
    });
    return out;
  }

  // Чат: только кто и когда. Сам текст на главную не выносим.
  function fromChat(d) {
    return ((d && d.msgs) || []).map(function (m) {
      var ts = Math.floor(Date.parse(m.timestamp) / 1000);
      return { type: 'chat', view: 'chat', target: {}, ts: ts, ic: 'chat.webp', title: 'Chat message',
        w: m.sender, g: 'ch' + day(ts), gtitle: 'Chat', noun: 'messages' };
    });
  }

  // ─── минты NFT ───────────────────────────────────────────────

  function smart(msg) {
    var b64 = btoa(JSON.stringify(msg));
    return getJSON(LCD + '/cosmwasm/wasm/v1/contract/' + NFT + '/smart/' + encodeURIComponent(b64))
      .then(function (r) { return r && r.data; });
  }

  function allTokenIds() {
    var ids = [];
    function page(after) {
      var q = { all_tokens: { limit: 100 } };
      if (after) q.all_tokens.start_after = after;
      return smart(q).then(function (d) {
        var t = (d && d.tokens) || [];
        ids = ids.concat(t);
        return t.length === 100 ? page(t[t.length - 1]) : ids;
      });
    }
    return page(null);
  }

  function fromNFT() {
    return smart({ extension: { msg: { stats: {} } } }).then(function (st) {
      if (!st) return [];
      var key = 'actNft3:' + st.total_minted;
      try {
        var hit = sessionStorage.getItem(key);
        if (hit) return JSON.parse(hit);
      } catch (e) {}

      return allTokenIds().then(function (ids) {
        var byTier = {};
        ids.forEach(function (id) {
          var m = /^([a-z]+)-(\d+)$/.exec(id);
          if (!m) return;
          (byTier[m[1]] = byTier[m[1]] || []).push({ id: id, n: Number(m[2]) });
        });
        var pick = [];
        Object.keys(byTier).forEach(function (t) {
          byTier[t].sort(function (a, b) { return b.n - a.n; });
          pick = pick.concat(byTier[t].slice(0, NFT_PER_TIER));
        });
        return Promise.all(pick.map(function (p) {
          return smart({ nft_info: { token_id: p.id } }).then(function (d) {
            var m = (d && (d.extension || d.metadata)) || {};
            var tier = String(m.tier || p.id.split('-')[0]).toLowerCase();
            if (!m.minted_at) return null;
            var pool = String(m.pool || '').toLowerCase();
            pool = pool === 'weekly' || pool === 'daily' ? pool : '';
            return {
              type: 'nft', view: pool ? 'draw' : 'nft', target: pool ? { tab: pool } : { token: p.id },
              ts:   Number(m.minted_at),
              // Иконка кошелька этого пула из Treasury. Без пула это
              // просто минт маски - там остаётся общая.
              ic:   pool ? (pool === 'weekly' ? 't-weekly.webp' : 't-daily.webp') : 'nft.webp',
              title: pool ? (pool === 'weekly' ? 'Weekly' : 'Daily') + ' draw entry' : 'NFT minted',
              note: tier.charAt(0).toUpperCase() + tier.slice(1) + ' NFT',
              g: 'n' + pool + day(Number(m.minted_at)), noun: 'NFTs'
            };
          });
        }));
      }).then(function (list) {
        list = list.filter(Boolean);
        try { sessionStorage.setItem(key, JSON.stringify(list)); } catch (e) {}
        return list;
      });
    }).catch(function () { return []; });
  }


  // Рынки: создание, прогнозы, расчёт и аннулирование - из транзакций
  // контракта (у рынка нет поля "создан", время берём у транзакции).
  // Вопрос подставляем из списка рынков, чтобы строка говорила, о чём речь.
  var MK_LCD = ['https://terra-classic-lcd.publicnode.com', 'https://lcd.terra-classic.hexxagon.io'];
  // Поиск по транзакциям. За адресом публичного LCD стоит несколько узлов, и
  // часть из них отвечает 200 с пустой или неполной историей - рынки в ленте
  // то были, то пропадали. Поэтому спрашиваем повторно, ответы складываем, а
  // увиденное помним в браузере: события в цепочке не меняются.
  // Возвращает [{ h, ts, w (отправитель), a (атрибуты) }], новые первыми.
  var txMem = {};
  function txEvents(contract, action) {
    if (!contract) return Promise.resolve([]);
    var key = contract.slice(-10) + ':' + action, hit = txMem[key];
    if (hit && Date.now() - hit.at < 60000) return hit.p;
    var p = txLoad(contract, action, 'oaTx1:' + key).catch(function () { return []; });
    txMem[key] = { at: Date.now(), p: p };
    return p;
  }
  function txLoad(contract, action, store) {
    var seen = {}, known = 0, full = 0;
    var put = function (e) {
      var k = e.h + '|' + (e.a.market_id || '') + (e.a.asset || '') + (e.a.epoch || '') + (e.a.side || '') + (e.a.msg_index || '');
      if (!seen[k]) { seen[k] = e; known++; }
    };
    try { (JSON.parse(localStorage.getItem(store) || '[]') || []).forEach(put); } catch (e) {}
    var had = known;
    var q = "wasm._contract_address='" + contract + "' AND wasm.action='" + action + "'";
    var path = '/cosmos/tx/v1beta1/txs?query=' + encodeURIComponent(q) + '&order_by=ORDER_BY_DESC&pagination.limit=' + KEEP;
    return (function ask(i) {
      if (i >= 5) return Promise.resolve();
      return getJSON(MK_LCD[i % MK_LCD.length] + path).then(function (d) {
        var list = (d && d.tx_responses) || [], n = 0;
        list.forEach(function (r) {
          if (r.code) return;
          var m = r.tx && r.tx.body && r.tx.body.messages;
          var ts = Math.floor(Date.parse(r.timestamp) / 1000);
          (r.events || []).forEach(function (ev) {
            if (ev.type !== 'wasm') return;
            var a = {};
            (ev.attributes || []).forEach(function (x) { a[x.key] = x.value; });
            if (a._contract_address !== contract || a.action !== action) return;
            n++;
            put({ h: r.txhash, ts: ts, w: (m && m[0] && m[0].sender) || '', a: a });
          });
        });
        if (n) full++;
        // Хватит, если узел знает не меньше нашего; без своей памяти - после
        // двух непустых ответов.
        if (n && (had ? n >= Math.min(had, KEEP) : full >= 2)) return;
        return ask(i + 1);
      });
    })(0).then(function () {
      var out = Object.keys(seen).map(function (k) { return seen[k]; })
        .sort(function (a, b) { return b.ts - a.ts; }).slice(0, KEEP);
      try { if (out.length) localStorage.setItem(store, JSON.stringify(out)); } catch (e) {}
      return out;
    });
  }
  function short(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '\u2026' : s; }

  // "Will LUNC be above $0.0001 at 20:00 UTC on 25 Dec 2026?" не влезает в
  // колонку и обрывалась на самом важном. Для цен - "LUNC above $0.0001",
  // для остальных - вопрос без скобок. Полный вопрос - в подсказке строки.
  function brief(q) {
    q = String(q || '');
    var m = /^Will (?:the )?(\w+)(?: oracle rate in USD)? be (above|below) (\$?[\d.,]+)/.exec(q);
    if (m) return m[1] + ' ' + m[2] + ' ' + (m[3].charAt(0) === '$' ? '' : '$') + m[3];
    return q.replace(/\s*\([^)]*\)\s*$/, '');
  }
  // Иконка по теме рынка: монета, если речь о её цене, иначе раздел.
  function topic(q) {
    var m = /^Will (?:the )?(BTC|ETH|LUNC)\b/.exec(q || '');
    if (m) return { coin: m[1] };
    if (/\b(CS2|Dota|LoL|Valorant)\b/i.test(q)) return { ic: 'cat-esports.webp' };
    if (/\b(NBA|NHL|NFL|MLB|UEFA|League|Serie A|La Liga|Bundesliga)\b/i.test(q)) return { ic: 'cat-sport.webp' };
    return { ic: 'markets.webp' };
  }

  function fromMarkets() {
    if (typeof loadProphecyMarkets !== 'function' || typeof PROPHECY_CONTRACT === 'undefined') return Promise.resolve([]);
    var K = PROPHECY_CONTRACT;
    return Promise.all([
      loadProphecyMarkets().catch(function () { return []; }),
      txEvents(K, 'create'), txEvents(K, 'bet'), txEvents(K, 'settle'), txEvents(K, 'void')
    ]).then(function (res) {
      var byId = {};
      (res[0] || []).forEach(function (m) { byId[m.id] = m; });
      var out = [];
      var add = function (rs, make) {
        rs.forEach(function (r) {
          var a = r.a, id = Number(a.market_id), m = byId[id], t = topic(m && m.question);
          var it = make(a, m, r);
          it.type = 'markets'; it.view = 'markets'; it.target = { m: id }; it.ts = r.ts;
          it.ic = t.ic; it.coin = t.coin;
          it.title = m ? brief(m.question) : 'Market #' + id;
          it.full = m ? m.question : '';
          out.push(it);
        });
      };
      add(res[1], function (a, m, r) { return { w: r.w, note: 'new market', g: 'm' + a.market_id, lead: true }; });
      add(res[2], function (a, m, r) {
        var yes = a.side === 'yes';
        return { tag: yes ? 'YES' : 'NO', tone: yes ? 'up' : 'dn', w: r.w,
          val: Number(a.amount || 0) / 1e6, g: 'm' + a.market_id, noun: 'predictions' };
      });
      if (res[2].length >= KEEP && out.length) out[out.length - 1].cut = true;
      add(res[3], function (a, m) {
        var o = m && typeof m.outcome === 'boolean' ? (m.outcome ? 'YES' : 'NO') : '';
        return { tag: o, tone: o === 'YES' ? 'up' : 'dn', note: 'Settled', g: 'm' + a.market_id, lead: true };
      });
      add(res[4], function () { return { note: 'Voided, refunds open', g: 'm' + a.market_id, lead: true }; });
      return out;
    }).catch(function () { return []; });
  }

  // Раунды. Итоги читаем из состояния контракта, прогнозы - из транзакций.
  function roundName(a) { return (a === 'PAXG' ? 'Gold' : a) + ' \u00b7 5 min'; }
  function roundsLcd(msg) {
    var R = window.OracleRounds;
    if (!R || !R.contract || R.testnet) return Promise.resolve(null);
    return getJSON(LCD + '/cosmwasm/wasm/v1/contract/' + R.contract + '/smart/' + encodeURIComponent(btoa(JSON.stringify(msg))))
      .then(function (d) { return (d && d.data) || null; });
  }
  var ROUND_ASSETS = ['BTC', 'ETH', 'LUNC', 'PAXG'];
  function fromRounds() {
    var R = window.OracleRounds;
    if (!R || !R.contract || R.testnet) return Promise.resolve([]);
    return Promise.all([txEvents(R.contract, 'predict')].concat(ROUND_ASSETS.map(function (a) {
      return roundsLcd({ rounds: { asset: a, limit: 20 } });
    }))).then(function (res) {
      var out = [], ended = {};
      res.slice(1).forEach(function (list) {
        (list || []).forEach(function (r) {
          ended[r.asset + r.epoch] = r.outcome;
          if (r.outcome !== 'up' && r.outcome !== 'down') return;      // возврат - не событие для ленты
          out.push({ type: 'rounds', view: 'markets', target: { r: r.asset }, ts: Number(r.end), coin: r.asset, modalOnly: true,
            title: roundName(r.asset), tag: r.outcome.toUpperCase(), tone: r.outcome === 'up' ? 'up' : 'dn', note: 'Round closed' });
        });
      });
      res[0].forEach(function (r) {
        var a = r.a, up = a.side === 'up', e = ended[a.asset + a.epoch];
        out.push({ type: 'rounds', view: 'markets', target: { r: a.asset }, ts: r.ts, coin: a.asset,
          title: roundName(a.asset), tag: up ? 'UP' : 'DOWN', tone: up ? 'up' : 'dn', w: r.w,
          note: e === 'up' || e === 'down' ? 'closed ' + e.toUpperCase() : e ? 'refunded' : '',
          val: Number(a.amount || 0) / 1e6, g: 'r' + a.asset + day(r.ts), noun: 'predictions' });
      });
      if (res[0].length >= KEEP && out.length) out[out.length - 1].cut = true;
      return out;
    }).catch(function () { return []; });
  }

  // Карточка: события с одним ключом g - одна строка, время по последнему.
  // lead (рынок создан, рассчитан, аннулирован) прогнозом не считается: если
  // это последнее событие рынка, строка остаётся о нём, а прогнозы идут
  // числом. cut - прочитали не всю историю, число показываем с плюсом.
  function group(items) {
    var out = [], at = {};
    items.forEach(function (a) {
      if (a.modalOnly) return;
      var g = a.g && at[a.g];
      if (!g) {
        g = Object.assign({}, a, { n: 0, sides: {}, val: 0 });
        if (a.g) at[a.g] = g;
        out.push(g);
      }
      if (a.cut) g.cut = true;
      if (a.lead) return;
      g.n++;
      g.noun = a.noun;
      g.val += a.val || 0;
      if (a.tag) g.sides[a.tag] = (g.sides[a.tag] || 0) + 1;
    });
    return out;
  }

  function collect(qLimit, cLimit) {
    return Promise.all([
      getJSON(Q_WORKER + '/questions?limit=' + qLimit),
      getJSON(DRAW_WORKER + '/circuit/history?limit=' + cLimit),
      getJSON(DRAW_WORKER + '/circuit/state'),
      getJSON(DATA_ORIGIN + '/winners.json?t=' + Math.floor(Date.now() / 3600000)),
      fromNFT(),
      fromMarkets(),
      fromRounds(),
      getJSON(CHAT + '/chat-msgs?limit=40')
    ]).then(function (res) {
      var items = []
        .concat(fromQuestions(res[0]))
        .concat(fromCircuit(res[1], res[2]))
        .concat(fromWinners(res[3]))
        .concat(res[4] || [])
        .concat(res[5] || [])
        .concat(res[6] || [])
        .concat(fromChat(res[7]));

      // Свежие сверху; будущие метки отбрасываем, чтобы сбитые часы на
      // машине человека не выводили события "через 3 часа".
      var now = Math.floor(Date.now() / 1000) + 300;
      items = items.filter(function (a) { return a.ts && a.ts <= now; });
      items.sort(function (a, b) { return b.ts - a.ts; });
      return items;
    });
  }

  // ─── отрисовка ───────────────────────────────────────────────

  function icon(a) {
    var R = window.OracleRounds;
    if (a.coin && R && R.coin) return '<i class="ico">' + R.coin(a.coin, 30) + '</i>';
    return '<img class="ico" src="' + ICONS + (a.ic || 'markets.webp') + '" alt="" width="96" height="96" loading="lazy">';
  }
  function tag(t, tone) { return t ? '<i class="act-tag ' + (tone || '') + '">' + esc(t) + '</i>' : ''; }

  function rows(items) {
    return items.map(function (a, i) {
      var many = a.n > 1, sub, side = '';
      // у рынка название длинное: метка стороны - во второй строке
      var low = many || a.type === 'markets';
      var cnt = a.n + (a.cut ? '+ ' : ' ') + (a.noun || 'events');
      if (many && a.lead) {
        many = false;
        sub = a.note + ' \u00b7 ' + cnt;
        side = tag(a.tag, a.tone);
      } else if (many) {
        sub = cnt;
        side = [['YES', 'YES', 'up'], ['NO', 'NO', 'dn'], ['UP', '\u25b2', 'up'], ['DOWN', '\u25bc', 'dn']].map(function (t) {
          return a.sides[t[0]] ? tag(a.sides[t[0]] + ' ' + t[1], t[2]) : '';
        }).join('');
      } else {
        sub = [who(a.w), a.note].filter(Boolean).join(' \u00b7 ');
        side = tag(a.tag, a.tone);
      }
      var amt = a.amt || (a.val ? lunc(a.val) + ' LUNC' : '');
      return '<li class="act-go' + (a.cls ? ' ' + a.cls : '') + '" role="button" tabindex="0" data-i="' + i + '" title="' + esc((a.full ? a.full + ' \u00b7 ' : '') + new Date(a.ts * 1000).toLocaleString('en-GB')) + '">' +
        icon(a) +
        '<div class="act-m"><div class="act-l"><b>' + esc(many && a.gtitle || a.title) + '</b>' + (low ? '' : side) +
          '<strong' + (a.amt ? ' class="up"' : '') + '>' + esc(amt) + '</strong></div>' +
        '<div class="act-l"><em>' + esc(sub) + '</em>' + (low ? side : '') + '<time>' + ago(a.ts) + '</time></div></div></li>';
    }).join('');
  }

  function empty() {
    return '<li><div class="act-m"><div class="act-l"><b>No activity yet</b></div>' +
           '<div class="act-l"><em>Events will appear here</em></div></div></li>';
  }

  function render(items) {
    var box = el();
    if (!box) return;
    cache = items;
    box.innerHTML = items.length ? rows(items) : empty();
  }

  // Клик и Enter/Space по строке списка.
  function bindList(list, getItems, after) {
    function fire(li) {
      var it = getItems()[Number(li.getAttribute('data-i'))];
      if (!it) return;
      if (after) after();
      go(it);
    }
    list.addEventListener('click', function (e) {
      var li = e.target.closest('.act-go');
      if (li) fire(li);
    });
    list.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var li = e.target.closest('.act-go');
      if (li) { e.preventDefault(); fire(li); }
    });
  }

  // ─── переход к событию ───────────────────────────────────────

  function openView(view) {
    // Тот же путь, что у меню и карточек модулей: кликаем по ссылке
    // с нужным data-view, её обработчик уже умеет открывать раздел.
    var link = document.querySelector('.side [data-view="' + view + '"]:not([data-draw-tab])') ||
               document.querySelector('[data-view="' + view + '"]:not([aria-disabled="true"]):not([data-draw-tab])');
    if (link) { link.click(); return; }
    location.href = '?v=' + encodeURIComponent(view);
  }

  // Ждём, пока раздел дорисуется, и возвращаем первый видимый узел.
  function waitFor(find, cb) {
    var tries = 0;
    (function look() {
      var node = null;
      try { node = find(); } catch (e) {}
      // Скрытый узел (закрытая секция ответов) тоже годится,
      // если видна его карточка: значит раздел уже открыт.
      if (node && (node.offsetParent !== null ||
          (node.parentElement && node.parentElement.offsetParent !== null))) return cb(node);
      if (++tries < 25) setTimeout(look, 150);
    })();
  }

  function flash(node) {
    node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    node.classList.remove('act-flash');
    void node.offsetWidth;
    node.classList.add('act-flash');
    setTimeout(function () { node.classList.remove('act-flash'); }, 2600);
  }

  // Вопрос: board.js помечает секцию ответов data-qid, а ответы
  // data-answer-id. Открываем секцию через его же toggleAnswers.
  function focusQuestion(t) {
    if (!t.q) return;
    waitFor(function () {
      return document.querySelector('.answers-section[data-qid="' + CSS.escape(String(t.q)) + '"]');
    }, function (sec) {
      var qi = Number(String(sec.id).replace('answers-', ''));
      if (!sec.classList.contains('open') && typeof window.toggleAnswers === 'function' && isFinite(qi)) {
        window.toggleAnswers(qi);
      }
      setTimeout(function () {
        var s2 = document.getElementById(sec.id) || sec;   // секция могла перерисоваться
        var node = t.a && s2.querySelector('[data-answer-id="' + CSS.escape(String(t.a)) + '"]');
        flash(node || s2.parentElement || s2);
      }, 250);
    });
  }

  function go(it) {
    var t = it.target || {};
    if (t.r && window.OracleRounds && window.OracleRounds.open) { window.OracleRounds.open(t.r); return; }
    openView(it.view);
    if (it.view === 'draw' && t.tab) {
      waitFor(function () {
        return document.querySelector('#drawModes [data-t="' + t.tab + '"]');
      }, function (tab) { tab.click(); });
    }
    if (it.view === 'markets' && t.m) {
      waitFor(function () { return typeof window.openProphecyMarket === 'function' && document.getElementById('page-markets'); },
        function () { window.openProphecyMarket(t.m); });
    }
    if (it.view === 'board') {
      // Есть страница вопроса - открываем её, иначе прокрутка к карточке.
      var opened = t.q && typeof window.openQuestionById === 'function' && window.openQuestionById(t.q, t.a);
      if (!opened) focusQuestion(t);
    }
    // Модули, которые умеют больше, могут слушать это событие.
    document.dispatchEvent(new CustomEvent('oracle:focus', { detail: { type: it.type, view: it.view, target: t } }));
  }

  // ─── окно "View all activity" ────────────────────────────────

  var modal = null, allItems = [], shown = [], filter = 'all';

  var FILTERS = [
    ['all', 'All'], ['questions', 'Questions'], ['answers', 'Answers'],
    ['draws', 'Draws'], ['circuit', 'Circuit'], ['nft', 'NFT'], ['markets', 'Markets'],
    ['rounds', '5-min rounds'], ['chat', 'Chat']
  ];

  function buildModal() {
    modal = document.createElement('div');
    modal.className = 'act-modal';
    modal.hidden = true;
    modal.innerHTML =
      '<div class="act-dialog" role="dialog" aria-modal="true" aria-labelledby="actModalTitle">' +
        '<div class="act-head">' +
          '<h3 id="actModalTitle"><img class="hdr" src="' + ICONS + 'hdr-activity.webp" alt="" width="128" height="128"> All activity</h3>' +
          '<button type="button" class="act-x" aria-label="Close">\u00d7</button>' +
        '</div>' +
        '<div class="act-chips" role="tablist">' +
          FILTERS.map(function (f) {
            return '<button type="button" role="tab" data-f="' + f[0] + '">' + f[1] + '</button>';
          }).join('') +
        '</div>' +
        '<ul class="acts act-all"></ul>' +
      '</div>';
    document.body.appendChild(modal);

    modal.addEventListener('click', function (e) {
      if (e.target === modal || e.target.closest('.act-x')) closeAll();
      var chip = e.target.closest('.act-chips button');
      if (chip) { filter = chip.getAttribute('data-f'); drawAll(); }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && modal && !modal.hidden) closeAll();
    });
    bindList(modal.querySelector('.act-all'), function () { return shown; }, closeAll);
  }

  function drawAll() {
    var list = modal.querySelector('.act-all');
    modal.querySelectorAll('.act-chips button').forEach(function (b) {
      var on = b.getAttribute('data-f') === filter;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    shown = filter === 'all' ? allItems : allItems.filter(function (a) { return a.type === filter; });
    list.innerHTML = shown.length ? rows(shown) : empty();
  }

  function openAll() {
    if (!modal) buildModal();
    filter = 'all';
    modal.hidden = false;
    document.documentElement.classList.add('act-lock');
    var list = modal.querySelector('.act-all');
    list.innerHTML = '<li><div class="act-m"><div class="act-l"><b>Loading\u2026</b></div></div></li>';
    modal.querySelector('.act-x').focus();
    collect(100, 30).then(function (items) {
      allItems = items;
      drawAll();
    });
  }

  function closeAll() {
    if (!modal) return;
    modal.hidden = true;
    document.documentElement.classList.remove('act-lock');
  }

  // Переход к событию нужен и поиску в шапке.
  // Карточка участника (wallet-profile.js) рисует свою ленту теми же строками
  // и берёт прогнозы из тех же источников.
  window.OracleActivity = {
    go: go, reload: load, rows: rows, group: group, day: day, lunc: lunc, brief: brief, topic: topic,
    txEvents: txEvents, roundsLcd: roundsLcd, roundAssets: ROUND_ASSETS, roundName: roundName
  };

  // Ссылки с data-draw-tab (например, карточка Circuit на главной) ведут
  // не просто на Draw, а сразу на нужную вкладку. Перехват в фазе capture,
  // чтобы обычный обработчик data-view не успел открыть Draw на Daily.
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('[data-draw-tab]');
    if (!a) return;
    e.preventDefault();
    e.stopPropagation();
    go({ type: 'nav', view: 'draw', target: { tab: a.getAttribute('data-draw-tab') } });
  }, true);

  // ─── запуск ──────────────────────────────────────────────────

  function load() {
    if (!el()) return;
    collect(12, 6).then(function (items) { render(group(items).slice(0, LIMIT)); });
  }

  function start() {
    var box = el();
    if (!box) return;
    bindList(box, function () { return cache; });
    var btn = box.closest('section') && box.closest('section').querySelector('.wide');
    if (btn) btn.addEventListener('click', openAll);

    load();
    // свой адрес в строках - "You": кошелёк подключили или сменили
    window.addEventListener('oracle:wallet', function () { if (cache.length) render(cache); });
    setInterval(function () {
      // Спящая вкладка не обновляется: запросы к воркерам считаются
      // по квоте, и держать их вхолостую незачем.
      if (document.visibilityState === 'visible') load();
    }, EVERY);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
