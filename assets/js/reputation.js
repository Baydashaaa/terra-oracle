// ─── REPUTATION MODULE · terra-oracle ────────────────────────
// Pages: leaderboard | how it works
// Triggered by showRepPage(tab)

// ── Show reputation page ──────────────────────────────────────
let _repCurrentTab = 'leaderboard';

function showRepPage(tab, skipHistory) {
  tab = tab || _repCurrentTab;
  _repCurrentTab = tab;

  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));
  const pg = document.getElementById('page-reputation');
  if (!pg) return;
  pg.classList.add('active');
  const repTab = document.querySelector('.nav-node');
  if (repTab) repTab.classList.add('active');
  if (!skipHistory && history.pushState) history.pushState({ page: 'reputation:' + tab }, '', '/reputation/' + tab);
  try { sessionStorage.setItem('currentPage', 'reputation:' + tab); } catch(e) {}

  window.scrollTo(0, 0);
  renderRepPage(tab);

  requestAnimationFrame(() => {
    document.body.style.overflow = '';
    window.scrollTo(0, 0);
  });
}

function renderRepPage(tab) {
  const pg = document.getElementById('page-reputation');
  if (!pg) return;

  const isConnected = typeof globalWalletAddress !== 'undefined' && globalWalletAddress;

  pg.innerHTML = `
    <section class="rep-hero">
      <img class="art" src="assets/img/banner-rep-${tab === 'leaderboard' ? 'board' : tab === 'stats' ? 'stats' : 'how'}.webp"
           alt="" width="1600" height="533" loading="lazy">
      <span class="scrim"></span>
      <div class="copy">
        <p class="eyebrow">ORACLE REPUTATION</p>
        <h2>${tab === 'leaderboard' ? 'LEADER<em>BOARD</em>'
            : tab === 'stats'      ? 'YOUR <em>STATS</em>'
            :                        'HOW IT <em>WORKS</em>'}</h2>
        <p class="lead">${tab === 'leaderboard' ? 'Top contributors ranked by Oracle Reputation score'
            : tab === 'stats'      ? 'Your activity breakdown, weekly rewards and estimated payout'
            :                        'Earn REP through activity. Unlock ranks, discounts and rewards.'}</p>
      </div>
    </section>

    <div class="rep-tabs" role="tablist">
      <button role="tab" aria-selected="${tab === 'leaderboard'}" onclick="showRepPage('leaderboard')"><img class="tab-ic" src="assets/img/icons/hdr-leaderboard.webp" alt="" width="112" height="112" loading="lazy">Leaderboard</button>
      <button role="tab" aria-selected="${tab === 'stats'}" onclick="showRepPage('stats')"><img class="tab-ic" src="assets/img/icons/tab-stats.webp" alt="" width="112" height="112" loading="lazy">Your stats</button>
      <button role="tab" aria-selected="${tab === 'how'}" onclick="showRepPage('how')"><img class="tab-ic" src="assets/img/icons/tab-how.webp" alt="" width="112" height="112" loading="lazy">How it works</button>
    </div>

    <div id="rep-tab-content">
      ${tab === 'leaderboard' ? renderLeaderboardHTML()
      : tab === 'stats'      ? renderStatsHTML(isConnected)
      :                        renderHowItWorksHTML()}
    </div>
  `;

  if (tab === 'leaderboard') { loadLeaderboard(); setTimeout(updateWeeklyTimerVisibility, 50); }
  if (tab === 'stats') {
    // Poll until wallet is ready (session restore can take up to 3s)
    let attempts = 0;
    const poll = setInterval(() => {
      attempts++;
      const addr = typeof globalWalletAddress !== 'undefined' && globalWalletAddress;
      if (addr) {
        clearInterval(poll);
        loadStatsData();
      } else if (attempts >= 20) {
        clearInterval(poll); // give up after 4s - show connect prompt
      }
    }, 200);
  }
}

// ── LEADERBOARD ───────────────────────────────────────────────
function renderLeaderboardHTML() {
  return `
    <div style="display:flex;gap:8px;margin-bottom:20px;flex-wrap:wrap;align-items:center;">
      <button onclick="switchLeaderboardPeriod('weekly')" id="lb-btn-weekly" style="
        background:rgba(84,147,247,0.12);border:1px solid rgba(84,147,247,0.4);
        color:var(--accent);font-family:'Exo 2',sans-serif;font-size:10px;font-weight:700;
        letter-spacing:0.1em;padding:6px 16px;border-radius:6px;cursor:pointer;">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-0.15em;"><rect x="3.4" y="5.4" width="17.2" height="15.2" rx="2.4"/><path d="M3.4 10h17.2M8.4 3.4v4M15.6 3.4v4"/></svg> Weekly
      </button>
      <button onclick="switchLeaderboardPeriod('alltime')" id="lb-btn-alltime" style="
        background:transparent;border:1px solid var(--border);
        color:var(--muted);font-family:'Exo 2',sans-serif;font-size:10px;font-weight:700;
        letter-spacing:0.1em;padding:6px 16px;border-radius:6px;cursor:pointer;">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-0.15em;"><path d="M12 20.6c3.2 0 5.7-2.2 5.7-5.3 0-3.6-2.9-5.6-4.2-9.6-2 1.6-3 3.3-3 5 0 1.2.5 2 .5 2.9 0 .9-.7 1.6-1.6 1.6-.85 0-1.45-.55-1.65-1.45-1 1.2-1.55 2.6-1.55 4.05 0 3 2.5 4.8 5.75 4.8z"/></svg> All Time
      </button>
      <div id="lb-weekly-timer" style="display:none;margin-left:auto;align-items:center;gap:8px;
        padding:6px 14px;background:rgba(84,147,247,0.06);border:1px solid rgba(84,147,247,0.22);border-radius:8px;">
        <span style="font-size:10px;color:var(--muted);letter-spacing:0.04em;">Resets in</span>
        <span id="lb-timer-value" style="font-family:'Rajdhani',sans-serif;font-size:15px;font-weight:800;
          color:var(--accent);letter-spacing:0.04em;">-</span>
      </div>
    </div>
    <div id="leaderboard-list">
      <div style="text-align:center;padding:40px;color:var(--muted);font-size:12px;">Loading...</div>
    </div>
  `;
}

let _lbPeriod = 'weekly';

function switchLeaderboardPeriod(period) {
  _lbPeriod = period;
  const weekly  = document.getElementById('lb-btn-weekly');
  const alltime = document.getElementById('lb-btn-alltime');
  const base = "font-family:'Exo 2',sans-serif;font-size:10px;font-weight:700;letter-spacing:0.1em;padding:6px 16px;border-radius:6px;cursor:pointer;";
  const active = 'background:rgba(84,147,247,0.12);border:1px solid rgba(84,147,247,0.4);color:var(--accent);';
  const inactive = 'background:transparent;border:1px solid var(--border);color:var(--muted);';
  if (weekly)  weekly.style.cssText  = base + (period === 'weekly'  ? active : inactive);
  if (alltime) alltime.style.cssText = base + (period === 'alltime' ? active : inactive);
  updateWeeklyTimerVisibility();
  loadLeaderboard();
}

// ── Weekly reset countdown - synced with REP Rewards payout ──
// Payout runs every Tuesday 20:00 UTC (rep-rewards.js GitHub Action).
function getNextPayoutDate() {
  const now = new Date();
  // Build this week's Tuesday 20:00 UTC
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 20, 0, 0));
  const day = d.getUTCDay();            // 0=Sun, 1=Mon, 2=Tue, ...
  const daysUntilTue = (2 - day + 7) % 7; // days forward to Tuesday
  d.setUTCDate(d.getUTCDate() + daysUntilTue);
  // If it's Tuesday but already past 20:00 UTC, jump to next Tuesday
  if (d.getTime() <= now.getTime()) d.setUTCDate(d.getUTCDate() + 7);
  return d;
}

function updateWeeklyTimer() {
  const valEl = document.getElementById('lb-timer-value');
  if (!valEl) return;
  const now = Date.now();
  const target = getNextPayoutDate().getTime();
  let diff = Math.max(0, target - now);
  const d = Math.floor(diff / 86400000); diff -= d * 86400000;
  const h = Math.floor(diff / 3600000);  diff -= h * 3600000;
  const m = Math.floor(diff / 60000);    diff -= m * 60000;
  const s = Math.floor(diff / 1000);
  const pad = n => String(n).padStart(2, '0');
  valEl.textContent = (d > 0 ? d + 'd ' : '') + pad(h) + ':' + pad(m) + ':' + pad(s);
}

function updateWeeklyTimerVisibility() {
  const box = document.getElementById('lb-weekly-timer');
  if (!box) return;
  if (_lbPeriod === 'weekly') {
    box.style.display = 'flex';
    updateWeeklyTimer();
    if (!window._lbTimerInterval) {
      window._lbTimerInterval = setInterval(updateWeeklyTimer, 1000);
    }
  } else {
    box.style.display = 'none';
    if (window._lbTimerInterval) { clearInterval(window._lbTimerInterval); window._lbTimerInterval = null; }
  }
}

async function loadLeaderboard() {
  const el = document.getElementById('leaderboard-list');
  if (!el) return;
  // Load token: if the user switches period mid-load, an older (slower) request
  // must NOT overwrite the newer one. We stamp each load and check it before render.
  const myToken = (window._lbLoadToken || 0) + 1;
  window._lbLoadToken = myToken;
  const myPeriod = _lbPeriod;
  el.innerHTML = '<div style="text-align:center;padding:40px;color:var(--muted);font-size:12px;">Loading contributors...</div>';

  try {
    // Fetch all questions from worker
    const WORKER_URL = typeof window.WORKER_URL !== 'undefined'
      ? window.WORKER_URL
      : 'https://terra-oracle-questions.vladislav-baydan.workers.dev';

    const res = await fetch(`${WORKER_URL}/questions`);
    if (!res.ok) throw new Error('Worker error');
    const data = await res.json();
    const allQuestions = data.questions || [];

    // Build per-wallet stats
    const wallets = {};
    const cutoff = _lbPeriod === 'weekly'
      ? Math.floor(Date.now() / 1000) - 7 * 86400
      : 0;
    const cutoffDate = new Date(cutoff * 1000).toISOString().slice(0, 10);

    for (const q of allQuestions) {
      if (!q.wallet) continue;
      const qInPeriod = _lbPeriod !== 'weekly' || (q.createdAt || 0) >= cutoff;

      // Always register the question author (same as All Time), so they can
      // still show up via their draw/chat REP. Their question only counts
      // toward the score if it falls within the period.
      if (!wallets[q.wallet]) wallets[q.wallet] = { wallet: q.wallet, alias: q.alias || ('Anonymous#' + q.wallet.slice(-4).toUpperCase()), questions: 0, answers: 0, upvotesGiven: 0, upvotesReceived: 0 };
      if (qInPeriod) {
        wallets[q.wallet].questions++;
        // Shown as upvotes received, but not scored - see calcReputation.
        wallets[q.wallet].upvotesReceived += q.votes || 0;
      }

      for (const a of q.answers || []) {
        if (!a.wallet) continue;
        const aInPeriod = _lbPeriod !== 'weekly' || (a.createdAt || 0) >= cutoff;
        // Register the answer author always; count only if within period.
        if (!wallets[a.wallet]) wallets[a.wallet] = { wallet: a.wallet, alias: a.alias || ('Anonymous#' + a.wallet.slice(-4).toUpperCase()), questions: 0, answers: 0, upvotesGiven: 0, upvotesReceived: 0 };
        if (aInPeriod) {
          wallets[a.wallet].answers++;
          wallets[a.wallet].upvotesReceived += a.votes || 0;
        }
        // Принятый ответ: автор вопроса выбрал его, id лежит в chosenAnswerId.
        if (aInPeriod && q.chosenAnswerId && a.id && q.chosenAnswerId === a.id) {
          wallets[a.wallet].accepted = (wallets[a.wallet].accepted || 0) + 1;
        }
      }
    }

    // Always include connected wallet
    const connWallet = typeof globalWalletAddress !== 'undefined' ? globalWalletAddress : null;
    if (connWallet && !wallets[connWallet]) {
      wallets[connWallet] = { wallet: connWallet, alias: 'Anonymous#' + connWallet.slice(-4).toUpperCase(), questions: 0, answers: 0, upvotesGiven: 0, upvotesReceived: 0 };
    }

    // Include Oracle Draw participants (people who minted NFTs) so they appear
    // on the board even without connecting a wallet. For weekly, only mints
    // within the last 7 days count; for all-time, everyone who ever minted.
    try {
      const DRAW_WORKER = 'https://oracle-draw.vladislav-baydan.workers.dev';
      const drawRes = await fetch(`${DRAW_WORKER}/used-nfts`);
      if (drawRes.ok) {
        const drawData = await drawRes.json();
        const used = drawData.used || [];
        for (const n of used) {
          if (!n.wallet) continue;
          if (_lbPeriod === 'weekly') {
            const mintTs = n.usedAt ? new Date(n.usedAt).getTime() / 1000 : 0;
            if (mintTs < cutoff) continue; // older than this week - skip
          }
          if (!wallets[n.wallet]) {
            wallets[n.wallet] = { wallet: n.wallet, alias: 'Anonymous#' + n.wallet.slice(-4).toUpperCase(), questions: 0, answers: 0, upvotesGiven: 0, upvotesReceived: 0 };
          }
        }
      }
    } catch(e) {}

    // Fetch draw REP, chat REP and streak for all wallets in parallel
    const walletList = Object.values(wallets);
    const drawRepMap = {}, chatRepMap = {}, streakMap = {}, drawMintsMap = {};
    try {
      const fetches = walletList.slice(0, 50).flatMap(w => [
        fetch(`${WORKER_URL}/rep/draw?wallet=${w.wallet}`)
          .then(r => r.ok ? r.json() : { total: 0, history: [] })
          .then(d => {
            if (_lbPeriod === 'weekly') {
              drawRepMap[w.wallet] = (d.history || [])
                .filter(h => (h.date || '') >= cutoffDate)
                .reduce((s, h) => s + (h.points || 0), 0);
            } else {
              drawRepMap[w.wallet] = d.total || 0;
            }
            // Количество минтов - отдельно от REP: в таблице столбец про штуки.
            drawMintsMap[w.wallet] = (_lbPeriod === 'weekly')
              ? (d.history || []).filter(h => (h.date || '') >= cutoffDate).length
              : (d.history || []).length;
          })
          .catch(() => { drawRepMap[w.wallet] = 0; }),
        fetch(`${WORKER_URL}/chat/count?wallet=${w.wallet}`)
          .then(r => r.ok ? r.json() : { msgCount: 0, history: [] })
          .then(d => {
            if (_lbPeriod === 'weekly') {
              const weekMsgs = (d.history || []).filter(h => (h.date || '') >= cutoffDate).length;
              chatRepMap[w.wallet] = weekMsgs * 5;
            } else {
              chatRepMap[w.wallet] = (d.msgCount || 0) * 5;
            }
          })
          .catch(() => { chatRepMap[w.wallet] = 0; }),
        fetch(`${WORKER_URL}/streak?wallet=${w.wallet}`)
          .then(r => r.ok ? r.json() : { multiplier: 1.0 })
          .then(d => { streakMap[w.wallet] = d.multiplier || 1.0; })
          .catch(() => { streakMap[w.wallet] = 1.0; }),
      ]);
      await Promise.all(fetches);
    } catch(e) {}

    // REP берётся с контракта Oracle Score тем же путём, что и на Your Stats.
    // Свой пересчёт по счётчикам не знает ни лесенки ответов (1-3 по 40,
    // 4-10 по 10), ни дневного лимита апвоутов, поэтому расходился с цепью.
    let chainMap = {};
    try {
      const sr = await fetch(`${WORKER_URL}/rep/scores`);
      if (sr.ok) {
        const sd = await sr.json();
        chainMap = sd.onchain || {};
      }
    } catch(e) {}

    const ranked = Object.values(wallets).map(w => {
      const drawRep  = drawRepMap[w.wallet] || 0;
      const chatRep  = chatRepMap[w.wallet] || 0;
      const multiplier = streakMap[w.wallet] || 1.0;
      // Пожизненный счёт с цепи. Он же задаёт ранг в обоих режимах: ранг - это
      // накопленная репутация, а не результат недели.
      const chainScore = chainMap[w.wallet];
      // Периодная сумма по счётчикам. Множителя стрика тут нет: он относится к
      // доле в недельных наградах, а не к самому REP и не к рангу.
      const periodScore = Math.round(
        w.questions * 40 + w.answers * 40 + (w.upvotesReceived || 0) * 20 + chatRep + drawRep
      );
      const score = (_lbPeriod === 'weekly')
        ? periodScore
        : (chainScore !== undefined ? chainScore : periodScore);
      const forRank = (chainScore !== undefined) ? chainScore : score;
      const rank  = typeof getRank === 'function' ? getRank(forRank) : { name: 'INITIATE', icon: '◈', color: '#6b82a8', glow: 'rgba(107,130,168,0.3)' };
      return { ...w, score, drawRep, chatRep, multiplier, rank,
               drawMints: drawMintsMap[w.wallet] || 0, accepted: w.accepted || 0 };
    }).filter(w => w.score > 0).sort((a, b) => b.score - a.score).slice(0, 50);

    // If a newer load started (user switched period), discard this stale result
    if (window._lbLoadToken !== myToken || _lbPeriod !== myPeriod) return;

    const myWallet = typeof globalWalletAddress !== 'undefined' ? globalWalletAddress : null;
    window._lbRanked   = ranked;
    window._lbMyWallet = myWallet;
    renderLeaderboardPage(0);

  } catch(e) {
    const el2 = document.getElementById('leaderboard-list');
    if (el2) el2.innerHTML = '<div style="text-align:center;padding:40px;color:var(--muted);font-size:12px;">Could not load leaderboard</div>';
  }
}

function renderLeaderboardPage(page) {
  const el = document.getElementById('leaderboard-list');
  if (!el) return;
  const ranked    = window._lbRanked   || [];
  const myWallet  = window._lbMyWallet || null;
  const PAGE_SIZE = 20;
  const totalPages = Math.max(1, Math.ceil(ranked.length / PAGE_SIZE));
  page = Math.max(0, Math.min(page, totalPages - 1));
  window._lbPage = page;

  const slice = ranked.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  // Render a fixed number of slots so the board looks full even with few
  // contributors. Empty slots show an inviting "open spot" - NOT a loading skeleton.
  const VISUAL_MIN_SLOTS = 10;
  const slotCount = page === 0 ? Math.max(VISUAL_MIN_SLOTS, slice.length) : slice.length;
  const slots = Array.from({ length: slotCount }, (_, i) => {
    const globalIdx = page * PAGE_SIZE + i;
    const w = slice[i] || null;
    const medalColor = globalIdx < 3 ? '#fff' : 'var(--muted)';

    // Top-3 medal styling (gold / silver / bronze)
    const MEDAL_STYLES = [
      { c: '#ffc828', rgba: '255,200,40' },   // gold
      { c: '#c8d2e1', rgba: '200,210,225' },  // silver
      { c: '#cd7f32', rgba: '205,127,50' },   // bronze
    ];
    const ms = globalIdx < 3 ? MEDAL_STYLES[globalIdx] : null;
    // Медаль рисуется вектором с номером места внутри - цвет берётся из
    // MEDAL_STYLES, поэтому определение переехало сюда, ниже него.
    // Места с 4-го остаются текстовыми (#4, #5 …), как и были.
    const medal = ms
      ? `<img class="lb-medal" src="assets/img/icons/lb-${globalIdx + 1}.webp" alt="#${globalIdx + 1}"
             width="128" height="128" loading="lazy">`
      : `#${globalIdx + 1}`;

    if (!w) {
      // Пустое место - приглашение, а не заглушка загрузки.
      return `
        <div class="lb-row empty">
          <span class="pos">${medal}</span>
          <span class="wal">Open spot - be a contributor</span>
          <span class="rnk"></span>
          <span class="num">-</span><span class="num">-</span><span class="num">-</span>
          <span class="num">-</span><span class="num">-</span><span class="num rep">-</span>
        </div>`;
    }

    const isMe = myWallet && w.wallet === myWallet;
    // Background/border: medal style for top-3, "me" highlight, or default
    const rowBg = ms
      ? `linear-gradient(100deg,rgba(${ms.rgba},0.1),rgba(14,24,48,0.4))`
      : (isMe ? 'rgba(84,147,247,0.07)' : 'var(--surface)');
    const rowBorder = ms
      ? `rgba(${ms.rgba},0.4)`
      : (isMe ? 'rgba(84,147,247,0.3)' : 'var(--border)');
    const accentBar = ms
      ? `<div style="position:absolute;left:0;top:0;bottom:0;width:3px;background:${ms.c};"></div>` : '';
    const medalSize = ms ? '25px' : '18px';
    const medalGlow = ms ? `filter:drop-shadow(0 0 6px rgba(${ms.rgba},0.5));` : '';
    const repColor = ms ? ms.c : w.rank.color;
    const repGlow  = ms ? `0 0 12px rgba(${ms.rgba},0.5)` : w.rank.glow;
    const repSize  = ms ? '24px' : '20px';
    return `
      <div class="lb-row${ms ? ' top' + (globalIdx + 1) : ''}${isMe ? ' me' : ''}" data-profile="${w.wallet || ''}" style="--m:${ms ? ms.rgba : '110,135,235'}">
        <span class="pos">${medal}</span>
        <span class="wal">${w.wallet ? w.wallet.slice(0,8) + '\u2026' + w.wallet.slice(-4) : 'Anonymous'}${isMe ? '<b class="you">YOU</b>' : ''}</span>
        <span class="rnk" style="color:${w.rank.color}">
          <img class="rank-ic sm" src="assets/img/icons/r-${w.rank.name.toLowerCase()}.webp" alt="" width="112" height="112" loading="lazy">${w.rank.name}
        </span>
        <span class="num">${w.questions}</span>
        <span class="num">${w.answers}</span>
        <span class="num">${w.upvotesReceived || 0}</span>
        <span class="num">${w.accepted || 0}</span>
        <span class="num">${w.drawMints || 0}</span>
        <span class="num rep" style="color:${repColor}">${w.score.toLocaleString()}</span>
      </div>`;
  }).join('');

  const pagination = totalPages > 1 ? `
    <div style="display:flex;align-items:center;justify-content:center;gap:12px;margin-top:16px;">
      <button onclick="renderLeaderboardPage(${page - 1})"
        ${page === 0 ? 'disabled' : ''}
        style="padding:8px 18px;border-radius:8px;border:1px solid var(--border);
          background:${page === 0 ? 'transparent' : 'var(--surface2)'};
          color:${page === 0 ? 'var(--muted)' : 'var(--text)'};
          cursor:${page === 0 ? 'default' : 'pointer'};font-size:12px;font-weight:600;
          transition:all 0.2s;">← Prev</button>
      <span style="font-size:11px;color:var(--muted);">
        Page ${page + 1} / ${totalPages}
        &nbsp;·&nbsp;
        <span style="color:var(--text);">${ranked.length} contributors</span>
      </span>
      <button onclick="renderLeaderboardPage(${page + 1})"
        ${page >= totalPages - 1 ? 'disabled' : ''}
        style="padding:8px 18px;border-radius:8px;border:1px solid var(--border);
          background:${page >= totalPages - 1 ? 'transparent' : 'var(--surface2)'};
          color:${page >= totalPages - 1 ? 'var(--muted)' : 'var(--text)'};
          cursor:${page >= totalPages - 1 ? 'default' : 'pointer'};font-size:12px;font-weight:600;
          transition:all 0.2s;">Next →</button>
    </div>` : '';

  const head = `
    <div class="lb-head">
      <span>#</span><span>Wallet</span><span>Rank</span>
      <span class="num">Questions</span><span class="num">Answers</span>
      <span class="num">Upvotes</span><span class="num">Accepted</span>
      <span class="num">Draw</span><span class="num">REP</span>
    </div>`;
  el.innerHTML = head + slots + pagination;
}
function renderStatsHTML(isConnected) {
  if (!isConnected) {
    return `
      <div style="text-align:center;padding:60px 20px;background:var(--surface);
        border:1px solid var(--border);border-radius:14px;">
        <div style="line-height:0;margin-bottom:12px;"><svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#6B82A8" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-0.15em;filter:drop-shadow(0 0 4px #6B82A888);"><rect x="4.5" y="10.4" width="15" height="9.6" rx="2.2"/><path d="M8 10.4V7.8a4 4 0 0 1 8 0v2.6"/><path d="M12 14.3v2.2"/></svg></div>
        <div style="font-size:14px;color:var(--text);margin-bottom:6px;">Connect your wallet</div>
        <div style="font-size:12px;color:var(--muted);">Connect to see your reputation analytics</div>
      </div>`;
  }

  return `
    <!-- Activity breakdown -->
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:24px;margin-bottom:16px;">
      <div style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:var(--muted);margin-bottom:16px;">
        Your Activity
      </div>
      <div id="stats-activity-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;">
        ${['questions','answers','upvotes','chat'].map(k => `
          <div style="background:var(--surface2);border:1px solid var(--border);border-radius:10px;padding:16px;
            display:flex;align-items:center;justify-content:space-between;">
            <div>
              <div style="font-size:11px;color:var(--muted);margin-bottom:4px;" id="stats-label-${k}">
                ${{questions:'<img class="act-ic" src="assets/img/icons/ask.webp" alt="" width="128" height="128" loading="lazy"> Questions',answers:'<img class="act-ic" src="assets/img/icons/chat.webp" alt="" width="128" height="128" loading="lazy"> Answers',upvotes:'<img class="act-ic" src="assets/img/icons/p-upvotes.webp" alt="" width="128" height="128" loading="lazy"> Upvotes received',chat:'<img class="act-ic" src="assets/img/icons/p-messages.webp" alt="" width="128" height="128" loading="lazy"> Chat messages'}[k]}
              </div>
              <div style="font-family:'Rajdhani',sans-serif;font-size:22px;font-weight:800;color:var(--text);" id="stats-count-${k}">…</div>
            </div>
            <div style="font-family:'Rajdhani',sans-serif;font-size:16px;font-weight:800;
              color:${{questions:'var(--accent)',answers:'#66ffaa',upvotes:'#ffd700',chat:'#c084fc'}[k]};"
              id="stats-rep-${k}">…</div>
          </div>`).join('')}
        <!-- Accepted answers -->
        <div style="background:var(--surface2);border:1px solid var(--border);border-radius:10px;padding:16px;
          display:flex;align-items:center;justify-content:space-between;">
          <div>
            <div style="font-size:11px;color:var(--muted);margin-bottom:4px;"><img class="act-ic" src="assets/img/icons/reputation.webp" alt="" width="128" height="128" loading="lazy"> Answers accepted</div>
            <div style="font-family:'Rajdhani',sans-serif;font-size:22px;font-weight:800;color:var(--text);" id="stats-count-accepted">…</div>
          </div>
          <div style="font-family:'Rajdhani',sans-serif;font-size:16px;font-weight:800;color:#66ffaa;"
            id="stats-rep-accepted">…</div>
        </div>
        <!-- Markets card -->
        <div style="background:var(--surface2);border:1px solid rgba(139,92,246,0.3);border-radius:10px;padding:16px;
          display:flex;align-items:center;justify-content:space-between;">
          <div>
            <div style="font-size:11px;color:var(--muted);margin-bottom:4px;"><img class="act-ic" src="assets/img/icons/markets.webp" alt="" width="128" height="128" loading="lazy"> Markets that played out</div>
            <div style="font-family:'Rajdhani',sans-serif;font-size:22px;font-weight:800;color:var(--text);" id="stats-count-markets">…</div>
          </div>
          <div style="font-family:'Rajdhani',sans-serif;font-size:16px;font-weight:800;color:#a78bfa;"
            id="stats-rep-markets">…</div>
        </div>
        <!-- 5-minute rounds card -->
        <div style="background:var(--surface2);border:1px solid rgba(0,212,255,0.25);border-radius:10px;padding:16px;
          display:flex;align-items:center;justify-content:space-between;">
          <div>
            <div style="font-size:11px;color:var(--muted);margin-bottom:4px;"><img class="act-ic" src="assets/img/icons/m-volume.webp" alt="" width="128" height="128" loading="lazy"> 5-minute rounds played</div>
            <div style="font-family:'Rajdhani',sans-serif;font-size:22px;font-weight:800;color:var(--text);" id="stats-count-rounds">…</div>
          </div>
          <div style="font-family:'Rajdhani',sans-serif;font-size:16px;font-weight:800;color:#00d4ff;"
            id="stats-rep-rounds">…</div>
        </div>
        <!-- Oracle Draw card -->
        <div style="background:var(--surface2);border:1px solid rgba(255,136,68,0.25);border-radius:10px;padding:16px;
          display:flex;align-items:center;justify-content:space-between;">
          <div>
            <div style="font-size:11px;color:var(--muted);margin-bottom:4px;"><img class="act-ic" src="assets/img/icons/draw.webp" alt="" width="128" height="128" loading="lazy"> Oracle Draw mints</div>
            <div style="font-family:'Rajdhani',sans-serif;font-size:22px;font-weight:800;color:var(--text);" id="stats-count-draw">…</div>
          </div>
          <div style="font-family:'Rajdhani',sans-serif;font-size:16px;font-weight:800;color:#ff8844;"
            id="stats-rep-draw">…</div>
        </div>
      </div>
      <div style="margin-top:16px;padding:14px 16px;background:var(--surface2);border:1px solid var(--border);
        border-radius:10px;display:flex;justify-content:space-between;align-items:center;">
        <span style="font-size:12px;color:var(--muted);">Total Reputation</span>
        <span style="font-family:'Rajdhani',sans-serif;font-size:24px;font-weight:800;color:var(--accent);"
          id="stats-total-rep">…</span>
      </div>
    </div>

    <!-- Oracle Draw REP -->
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:24px;margin-bottom:16px;">
      <div style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:var(--muted);margin-bottom:16px;">
        ORACLE DRAW ACTIVITY
      </div>
      <div id="stats-draw-block">
        <div style="text-align:center;padding:20px;color:var(--muted);font-size:12px;">Loading...</div>
      </div>
    </div>

    <!-- Rank + position -->
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:24px;margin-bottom:16px;">
      <div style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:var(--muted);margin-bottom:16px;">
        Your Rank
      </div>
      <div id="stats-rank-block" style="display:flex;align-items:center;gap:20px;flex-wrap:wrap;">
        <div style="font-size:12px;color:var(--muted);">Loading…</div>
      </div>
    </div>

    <!-- Weekly Rewards Pool -->
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:24px;margin-bottom:16px;">
      <div style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:var(--muted);margin-bottom:16px;">
        Weekly Rewards Pool
      </div>
      <div id="stats-pool-block">
        <div style="font-size:12px;color:var(--muted);">Loading…</div>
      </div>
    </div>

    <!-- Estimated Reward -->
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:24px;">
      <div style="font-size:11px;letter-spacing:0.15em;text-transform:uppercase;color:var(--muted);margin-bottom:16px;">
        Your Estimated Reward
      </div>
      <div id="stats-reward-block">
        <div style="font-size:12px;color:var(--muted);">Loading…</div>
      </div>
    </div>
  `;
}

async function loadStatsData() {
  const wallet = typeof globalWalletAddress !== 'undefined' ? globalWalletAddress : null;
  if (!wallet) return;

  // Re-render stats HTML if it's showing the "connect wallet" prompt
  const tabContent = document.getElementById('rep-tab-content');
  if (tabContent && tabContent.innerHTML.includes('Connect your wallet') && typeof renderStatsHTML === 'function') {
    tabContent.innerHTML = renderStatsHTML(true);
  }

  const MIN_CONTRIBUTORS = 10;

  try {
    const WORKER_URL_LOCAL = typeof window.WORKER_URL !== 'undefined'
      ? window.WORKER_URL
      : 'https://terra-oracle-questions.vladislav-baydan.workers.dev';

    const [qStats, chatStats, drawRepData, streakData, chain, marketRepData, roundsRepData] = await Promise.all([
      typeof fetchQuestionStats === 'function' ? fetchQuestionStats(wallet) : Promise.resolve({ myQuestions: [], myAnswers: [], totalUpvotes: 0 }),
      typeof fetchChatStats     === 'function' ? fetchChatStats(wallet)     : Promise.resolve({ msgCount: 0 }),
      fetch(`${WORKER_URL_LOCAL}/rep/draw?wallet=${wallet}`).then(r => r.ok ? r.json() : { total: 0, history: [] }).catch(() => ({ total: 0, history: [] })),
      fetch(`${WORKER_URL_LOCAL}/streak?wallet=${wallet}`).then(r => r.ok ? r.json() : { multiplier: 1.0 }).catch(() => ({ multiplier: 1.0 })),
      typeof fetchOnChainScore === 'function' ? fetchOnChainScore(wallet).catch(() => null) : Promise.resolve(null),
      fetch(`${WORKER_URL_LOCAL}/rep/market?wallet=${wallet}`).then(r => r.ok ? r.json() : { total: 0, history: [] }).catch(() => ({ total: 0, history: [] })),
      // 5-минутные раунды: суточные гранты scripts/rounds-rep.js
      fetch(`${WORKER_URL_LOCAL}/rep/rounds?wallet=${wallet}`).then(r => r.ok ? r.json() : { total: 0, history: [] }).catch(() => ({ total: 0, history: [] })),
    ]);

    const { myQuestions = [], myAnswers = [], totalUpvotes = 0, answerUpvotes } = qStats;
    const scoredUpvotes = (answerUpvotes !== undefined) ? answerUpvotes : totalUpvotes;
    const msgCount       = chatStats?.msgCount   || 0;
    const drawRepTotal   = drawRepData?.total     || 0;
    const drawRepHistory = drawRepData?.history   || [];

    // The per-category figures below are an ITEMISATION - they answer "where did
    // this come from", which the contract cannot, since it stores a balance and
    // not its provenance. They are not the source of the total.
    const repQuestions = myQuestions.length * 40;
    // Answers are capped on the contract: `answer` has daily_limit 3 and the
    // tier "first 3 of the day = 40". A flat count x 40 promised REP the chain
    // never grants (4 answers in a day showed +160, the contract gives 120).
    const _ansPerDay = {};
    for (const a of myAnswers) {
      const day = a.createdAt ? new Date(a.createdAt * 1000).toISOString().slice(0, 10) : 'unknown';
      _ansPerDay[day] = (_ansPerDay[day] || 0) + 1;
    }
    const repAnswers   = Object.values(_ansPerDay).reduce((s, n) => s + Math.min(n, 3) * 40, 0);
    const repUpvotes   = scoredUpvotes      * 20;
    const repChat      = msgCount * 5;
    const repDraw      = drawRepTotal;
    const repMarkets   = marketRepData?.total || 0;
    const marketCount  = (marketRepData?.history || []).length;
    const repRounds    = roundsRepData?.total || 0;
    const roundsCount  = (roundsRepData?.history || []).reduce((n, h) => n + (h.rounds || 0), 0);

    // The total comes from the contract. Recomputing it here is what made this
    // page disagree with the profile; the breakdown may briefly add up to more
    // while grants sit in the queue, and that is the honest state of things.
    const estimate     = Math.round(repQuestions + repAnswers + repUpvotes + repChat + repDraw + repMarkets + repRounds);
    const baseRep      = chain ? chain.rank : estimate;
    const streakMult   = streakData?.multiplier || 1.0;
    // The contract's figure as it stands. The streak multiplier belongs to
    // weekly reward shares, not to the REP total or the rank.
    const totalRep     = baseRep;

    // Update activity grid
    const set = (id, val) => { const e = document.getElementById(id); if (e) e.textContent = val; };
    const totalDrawMints = drawRepHistory.length;
    set('stats-count-questions', myQuestions.length);
    set('stats-count-answers',   myAnswers.length);
    set('stats-count-upvotes',   totalUpvotes);
    set('stats-count-chat',      msgCount);
    set('stats-count-draw',      totalDrawMints);
    set('stats-count-markets',   marketCount);
    set('stats-rep-markets',     '+' + repMarkets.toLocaleString() + ' REP');
    set('stats-count-rounds',    roundsCount);
    set('stats-rep-rounds',      '+' + repRounds.toLocaleString() + ' REP');
    set('stats-rep-questions',   '+' + repQuestions.toLocaleString() + ' REP');
    set('stats-rep-answers',     '+' + repAnswers.toLocaleString()   + ' REP');
    set('stats-rep-upvotes',     '+' + repUpvotes.toLocaleString()   + ' REP');
    set('stats-rep-chat',        '+' + Math.round(repChat) + ' REP');
    set('stats-rep-draw',        drawRepTotal > 0 ? '+' + drawRepTotal.toLocaleString() + ' REP' : '+0 REP');
    set('stats-total-rep',       totalRep.toLocaleString() + ' REP' + (streakMult > 1 ? ` · ×${streakMult} on weekly rewards` : ''));

    // Gap between activity and the contract. REP is written on-chain by the
    // hourly attestor, so fresh activity shows in the breakdown first and in
    // the total up to an hour later. Say so, instead of two numbers that
    // silently disagree.
    const pending = chain ? Math.max(0, estimate - totalRep) : 0;
    const totalBox = document.getElementById('stats-total-rep')?.parentElement;
    if (totalBox) {
      let note = document.getElementById('stats-rep-pending');
      if (!note) {
        note = document.createElement('div');
        note.id = 'stats-rep-pending';
        note.className = 'rp-pend';
        totalBox.style.flexWrap = 'wrap';
        totalBox.appendChild(note);
        injectPendingStyles();
      }
      if (pending > 0) {
        // Live "being recorded" strip: pulsing chain dot, the amount on its
        // way, and a bar + countdown to the next attestor run (:20 UTC hourly).
        note.innerHTML =
          '<div class="rp-pend-top">' +
            '<span class="rp-pend-dot"></span>' +
            '<span class="rp-pend-lbl">Recording on-chain</span>' +
            '<b class="rp-pend-amt">+' + pending.toLocaleString() + ' REP</b>' +
            '<span class="rp-pend-eta"></span>' +
          '</div>' +
          '<div class="rp-pend-bar"><i></i></div>' +
          '<div class="rp-pend-sub">New activity is written to the reputation contract every hour. ' +
            'The total above shows what is already on-chain.</div>';
        note.style.display = '';
        tickPendingEta();
        if (!window._rpPendTimer) window._rpPendTimer = setInterval(tickPendingEta, 1000);
      } else {
        note.innerHTML = '';
        note.style.display = 'none';
        clearInterval(window._rpPendTimer); window._rpPendTimer = null;
      }
    }

    // Draw REP section
    const drawEl = document.getElementById('stats-draw-block');
    if (drawEl) {
      if (drawRepTotal === 0 && drawRepHistory.length === 0) {
        drawEl.innerHTML = `<div style="font-size:12px;color:var(--muted);text-align:center;padding:16px;">
          No Oracle Draw activity yet · <a href="?v=draw" data-view="draw"
          style="color:var(--accent);text-decoration:none;">Mint your first NFT →</a></div>`;
      } else {
        // Count mints per tier
        const tierCounts = { common: 0, rare: 0, legendary: 0 };
        const tierRep    = { common: 25, rare: 125, legendary: 250 };
        for (const h of drawRepHistory) {
          const src = (h.source || '').toLowerCase();
          if (src.includes('common'))    tierCounts.common++;
          else if (src.includes('rare')) tierCounts.rare++;
          else if (src.includes('legendary')) tierCounts.legendary++;
        }
        const totalMints = tierCounts.common + tierCounts.rare + tierCounts.legendary;

        drawEl.innerHTML = `
          <div class="mint-grid">
            ${[['common','200,205,216',25],['rare','77,155,255',125],['legendary','244,191,77',250]].map(([tier, t, pts]) => `
              <div class="mint-c" style="--t:${t}">
                <img src="/draw-app/nfts/${tier}-md.webp" alt="" loading="lazy">
                <div class="k">${tier.toUpperCase()}</div>
                <div class="v"><b>${tierCounts[tier]}</b><span>mints &middot; +${(tierCounts[tier]*pts).toLocaleString()} REP</span></div>
              </div>`).join('')}
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 16px;
            background:var(--surface2);border:1px solid var(--border);border-radius:10px;">
            <span style="font-size:12px;color:var(--muted);">${totalMints} total mints</span>
            <span style="font-family:'Rajdhani',sans-serif;font-size:18px;font-weight:800;color:#ff8844;">+${drawRepTotal.toLocaleString()} REP</span>
          </div>
          ${drawRepHistory.length > 0 ? `
          <div style="margin-top:10px;">
            <div style="font-size:10px;letter-spacing:0.12em;text-transform:uppercase;color:var(--muted);margin-bottom:8px;">Recent activity</div>
            ${drawRepHistory.slice(0, 5).map(h => {
              const src = h.source || '';
              const tier = src.includes('legendary') ? 'Legendary' : src.includes('rare') ? 'Rare' : 'Common';
              const pool = src.includes('weekly') ? 'Weekly' : 'Daily';
              const pts  = h.points || 0;
              const color = tier === 'Legendary' ? '#fb923c' : tier === 'Rare' ? '#60a5fa' : '#9ca3af';
              const date  = h.ts ? new Date(h.ts * 1000).toLocaleDateString([], {month:'short',day:'numeric'}) : '';
              return `<div style="display:flex;align-items:center;justify-content:space-between;
                padding:8px 12px;background:var(--surface2);border:1px solid var(--border);
                border-radius:8px;margin-bottom:6px;">
                <div>
                  <span style="font-size:11px;font-weight:700;color:${color};">${tier}</span>
                  <span style="font-size:10px;color:var(--muted);margin-left:8px;">${pool} Draw</span>
                  ${date ? `<span style="font-size:10px;color:var(--muted);margin-left:8px;">${date}</span>` : ''}
                </div>
                <span style="font-size:11px;font-weight:700;color:#ff8844;">+${pts} REP</span>
              </div>`;
            }).join('')}
          </div>` : ''}`;
      }
    }

    // Rank block
    const rank     = typeof getRank     === 'function' ? getRank(totalRep)     : null;
    const nextRank = typeof getNextRank === 'function' ? getNextRank(totalRep) : null;
    const rankEl   = document.getElementById('stats-rank-block');
    if (rankEl && rank) {
      const pct = nextRank
        ? Math.round(((totalRep - rank.minScore) / (nextRank.minScore - rank.minScore)) * 100)
        : 100;
      rankEl.innerHTML = `
        <div style="flex:1;">
          <div style="font-size:20px;font-weight:800;color:${rank.color};
            text-shadow:0 0 12px ${rank.glow};margin-bottom:8px;letter-spacing:0.08em;">
            <img class="rank-ic" src="assets/img/icons/r-${rank.name.toLowerCase()}.webp" alt="" width="112" height="112" loading="lazy">${rank.name}
          </div>
          ${nextRank ? `
            <div style="font-size:10px;color:var(--muted);margin-bottom:6px;">
              Progress to <span style="color:${nextRank.color};font-weight:700;"><img class="rank-ic sm" src="assets/img/icons/r-${nextRank.name.toLowerCase()}.webp" alt="" width="112" height="112" loading="lazy">${nextRank.name}</span>
              · need <strong style="color:var(--text);">${(nextRank.minScore - totalRep).toLocaleString()}</strong> more REP
            </div>
            <div style="background:rgba(255,255,255,0.06);border-radius:6px;height:8px;overflow:hidden;">
              <div style="height:100%;width:${pct}%;background:linear-gradient(90deg,${rank.bar},${nextRank.bar});
                border-radius:6px;box-shadow:0 0 8px ${rank.glow};transition:width 0.8s ease;"></div>
            </div>` : `
            <div style="font-size:11px;color:${rank.color};font-weight:700;letter-spacing:0.06em;">
              MAX RANK ACHIEVED
            </div>`}
        </div>
        <div style="text-align:right;flex-shrink:0;">
          <div style="font-size:10px;color:var(--muted);margin-bottom:4px;letter-spacing:0.08em;">REWARD MULTIPLIER</div>
          <div style="font-family:'Rajdhani',sans-serif;font-size:28px;font-weight:800;
            color:${rank.color};text-shadow:0 0 10px ${rank.glow};">x${rank.multiplier}</div>
        </div>`;
    }

    // Fetch all questions for weekly scoring
    const WORKER_URL = typeof window.WORKER_URL !== 'undefined'
      ? window.WORKER_URL
      : 'https://terra-oracle-questions.vladislav-baydan.workers.dev';

    const res = await fetch(`${WORKER_URL}/questions`);
    const data = await res.json();
    const allQuestions = data.questions || [];

    // Принятые ответы. Флаг тот же, что читают уведомления: автор вопроса
    // выбрал ответ, и его id лежит в chosenAnswerId.
    const myAnswerIds = new Set(myAnswers.map(a => a.id).filter(Boolean));
    const acceptedCount = allQuestions.filter(
      q => q.chosenAnswerId && myAnswerIds.has(q.chosenAnswerId)).length;
    const setAcc = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    setAcc('stats-count-accepted', acceptedCount);
    setAcc('stats-rep-accepted', '+' + (acceptedCount * 60).toLocaleString('en-US') + ' REP');

    // Build 7-day scores per wallet
    const cutoff7d      = Math.floor(Date.now() / 1000) - 7 * 86400;
    const weeklyScores  = {};
    for (const q of allQuestions) {
      if (!q.wallet || (q.createdAt || 0) < cutoff7d) continue;
      if (!weeklyScores[q.wallet]) weeklyScores[q.wallet] = 0;
      // A question scores 40 flat. Its upvotes are not REP anywhere else in the
      // system, so they must not be here either.
      weeklyScores[q.wallet] += 40;
      for (const a of q.answers || []) {
        if (!a.wallet) continue;
        if (!weeklyScores[a.wallet]) weeklyScores[a.wallet] = 0;
        weeklyScores[a.wallet] += 40 + (a.votes || 0) * 20;
      }
    }
    // Include current user's 7d score
    const myWeeklyScore = weeklyScores[wallet] || Math.round(
      myQuestions.filter(q => (q.createdAt||0) >= cutoff7d).length * 40 +
      myAnswers.filter(a => (a.createdAt||0) >= cutoff7d).length * 40
    );
    if (!weeklyScores[wallet]) weeklyScores[wallet] = myWeeklyScore;

    const allWeeklyEntries  = Object.entries(weeklyScores).sort((a, b) => b[1] - a[1]);
    const totalContributors = allWeeklyEntries.length;
    const myPosition        = allWeeklyEntries.findIndex(([w]) => w === wallet) + 1;
    const top20pct          = Math.ceil(totalContributors * 0.2);
    const inTop20           = myPosition > 0 && myPosition <= top20pct;
    const poolActive        = totalContributors >= MIN_CONTRIBUTORS;

    // Fetch REP Rewards wallet balance directly (already 25% of treasury)
    const REP_REWARDS_WALLET = 'terra10gf6zq5f0nrpcx0k2zlsrv79ec28p320fezq9q';
    let poolLunc = 0;
    try {
      const tRes  = await fetch(`https://terra-classic-lcd.publicnode.com/cosmos/bank/v1beta1/balances/${REP_REWARDS_WALLET}`);
      const tData = await tRes.json();
      const uluna = parseInt(tData.balances?.find(b => b.denom === 'uluna')?.amount || '0');
      poolLunc    = Math.round(uluna / 1_000_000);
    } catch(e) {}

    // Pool block
    const poolEl = document.getElementById('stats-pool-block');
    if (poolEl) {
      poolEl.innerHTML = `
        ${!poolActive ? `
          <div style="padding:14px 16px;background:rgba(255,165,0,0.06);border:1px solid rgba(255,165,0,0.2);
            border-radius:10px;margin-bottom:16px;">
            <div style="font-size:10px;color:rgba(255,165,0,0.9);font-weight:700;margin-bottom:6px;
              letter-spacing:0.1em;text-transform:uppercase;">Pool Inactive - Rollover Mode</div>
            <div style="font-size:12px;color:var(--muted);line-height:1.7;margin-bottom:12px;">
              Weekly rewards activate when <strong style="color:var(--text);">${MIN_CONTRIBUTORS} contributors</strong>
              are active. The pool accumulates and carries over each week until the threshold is reached.
            </div>
            <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--muted);margin-bottom:6px;">
              <span>Contributors this week</span>
              <span style="color:var(--text);font-weight:700;">${totalContributors} / ${MIN_CONTRIBUTORS}</span>
            </div>
            <div style="background:rgba(255,255,255,0.06);border-radius:4px;height:5px;overflow:hidden;">
              <div style="height:100%;width:${Math.min(100, (totalContributors/MIN_CONTRIBUTORS)*100)}%;
                background:linear-gradient(90deg,rgba(255,165,0,0.5),rgba(255,165,0,0.85));border-radius:4px;"></div>
            </div>
          </div>` : ''}
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;">
          <div style="background:var(--surface2);border:1px solid var(--border);border-radius:10px;padding:16px;text-align:center;">
            <div style="font-size:10px;color:var(--muted);margin-bottom:6px;letter-spacing:0.1em;text-transform:uppercase;">Weekly Pool</div>
            <div style="font-family:'Rajdhani',sans-serif;font-size:22px;font-weight:800;color:#66ffaa;">
              ${poolLunc > 0 ? poolLunc.toLocaleString() + ' LUNC' : '-'}
            </div>
            <div style="font-size:10px;color:var(--muted);margin-top:4px;">REP Rewards Pool balance</div>
            <div style="font-size:9px;color:rgba(255,255,255,0.2);margin-top:3px;font-family:monospace;">terra1ty6...x4ce</div>
          </div>
          <div style="background:var(--surface2);border:1px solid var(--border);border-radius:10px;padding:16px;text-align:center;">
            <div style="font-size:10px;color:var(--muted);margin-bottom:6px;letter-spacing:0.1em;text-transform:uppercase;">Your Status</div>
            <div style="font-family:'Rajdhani',sans-serif;font-size:15px;font-weight:800;
              color:${!poolActive ? 'rgba(255,165,0,0.9)' : inTop20 ? '#66ffaa' : 'var(--muted)'};">
              ${!poolActive ? 'Pending threshold' : inTop20 ? 'Top 20%' : 'Not eligible'}
            </div>
            <div style="font-size:10px;color:var(--muted);margin-top:4px;">
              ${myPosition > 0 ? 'Rank #' + myPosition + ' of ' + totalContributors : 'No activity this week'}
            </div>
          </div>
          <div style="background:var(--surface2);border:1px solid var(--border);border-radius:10px;padding:16px;text-align:center;">
            <div style="font-size:10px;color:var(--muted);margin-bottom:6px;letter-spacing:0.1em;text-transform:uppercase;">Your Weekly REP</div>
            <div style="font-family:'Rajdhani',sans-serif;font-size:22px;font-weight:800;color:var(--accent);">
              ${myWeeklyScore.toLocaleString()}
            </div>
            <div style="font-size:10px;color:var(--muted);margin-top:4px;">Last 7 days</div>
          </div>
        </div>`;
    }

    // Estimated reward
    const rewardEl = document.getElementById('stats-reward-block');
    if (rewardEl) {
      let estimatedLunc = 0;
      if (poolActive && inTop20 && poolLunc > 0 && rank) {
        const myWeighted = myWeeklyScore * rank.multiplier;
        const totalWeighted = allWeeklyEntries.slice(0, top20pct)
          .reduce((s, [w, score]) => {
            const r = typeof getRank === 'function' ? getRank(weeklyScores[w] || 0) : { multiplier: 1 };
            return s + score * r.multiplier;
          }, 0);
        if (totalWeighted > 0) estimatedLunc = Math.round(poolLunc * (myWeighted / totalWeighted));
      }

      rewardEl.innerHTML = !poolActive ? `
        <div style="text-align:center;padding:20px;">
          <div style="font-size:13px;color:var(--muted);line-height:1.7;">
            The pool is accumulating. Rewards will be distributed once
            <strong style="color:var(--text);">${MIN_CONTRIBUTORS} active contributors</strong> are reached.
            Current pool: <strong style="color:#66ffaa;">${poolLunc > 0 ? poolLunc.toLocaleString() + ' LUNC' : '-'}</strong>
          </div>
        </div>` : inTop20 ? `
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:16px;">
          <div>
            <div style="font-family:'Rajdhani',sans-serif;font-size:36px;font-weight:800;color:#ffd700;
              text-shadow:0 0 16px rgba(255,215,0,0.4);">
              ~${estimatedLunc > 0 ? estimatedLunc.toLocaleString() : '-'} LUNC
            </div>
            <div style="font-size:11px;color:var(--muted);margin-top:4px;">
              ${myWeeklyScore.toLocaleString()} weekly REP x${rank?.multiplier || 1} multiplier
            </div>
          </div>
          <div style="font-size:11px;color:var(--muted);max-width:260px;line-height:1.7;">
            Full pool distributed to top 20% contributors · proportional to 7-day REP × rank multiplier.
          </div>
        </div>` : `
        <div style="text-align:center;padding:20px;">
          <div style="font-size:13px;color:var(--muted);margin-bottom:8px;">
            You need to be in the <strong style="color:var(--text);">top 20%</strong> to earn weekly rewards
          </div>
          <div style="font-size:12px;color:var(--muted);">
            Current rank: <strong style="color:var(--text);">#${myPosition || '-'}</strong> of ${totalContributors} ·
            Top <strong style="color:var(--text);">${top20pct}</strong> qualify this week
          </div>
        </div>`;
    }

  } catch(err) {
    console.warn('loadStatsData error:', err);
  }
}

// ── HOW IT WORKS ──────────────────────────────────────────────
function renderHowItWorksHTML() {
  const ranks = typeof RANKS !== 'undefined' ? RANKS : [];

  // Способы заработать REP, по группам. Числа сверены с конфигом контракта
  // oracle-score (запрос actions, веса в микроединицах) и с константами
  // scripts/rounds-rep.js для раундов.
  //
  // Каждая карточка строится одинаково: иконка и крупная цифра REP сверху,
  // название, одно правило простыми словами, внизу чипы с лимитами. Правило
  // видно всегда, а не по наведению: на телефоне наведения нет.
  // span - сколько колонок занимает карточка в сетке из четырёх, чтобы
  // каждая группа заполняла ряд целиком.
  const EARN_GROUPS = [
    { title: 'Questions & answers', note: 'The core of Oracle: ask, answer, help others', items: [
      { k: 'Ask a question', big: '+40', ic: 'assets/img/icons/ask.webp', c: '168,85,247',
        rule: 'Basic and Priority earn the same. The tier changes the price and draw entries, not the REP.' },
      { k: 'Answer a question', big: '+40', ic: 'assets/img/icons/chat.webp', c: '34,211,238',
        rule: 'For each of your first 3 answers of the UTC day. Answers 4 to 10 earn +10, later ones 0.',
        tags: ['3 per question a day'] },
      { k: 'Answer accepted', big: '+60', ic: 'assets/img/icons/reputation.webp', c: '34,197,94',
        rule: 'When the person who asked marks your answer as the one that helped.' },
      { k: 'Upvote received', big: '+20', ic: 'assets/img/icons/p-upvotes.webp', c: '245,197,66',
        rule: 'For upvotes on your answers from wallets with paid on-chain history.',
        tags: ['Answers only', '20 votes a day per voter'] },
    ] },
    // Рынки - керпер рынков через Worker (порог MARKET_REP_MIN_LOSING);
    // раунды - суточный грант scripts/rounds-rep.js.
    { title: 'Predictions & games', note: 'Markets, 5-minute rounds and Circuit', items: [
      { k: '5-minute rounds', big: '+1', unit: 'REP per 50K LUNC', ic: 'assets/img/icons/m-volume.webp', c: '0,212,255', span: 2,
        rule: 'For volume in rounds that played out to UP or DOWN. Refunded rounds and the house\'s stakes do not count. A streak counts one-sided calls of 10,000+ LUNC. Credited the next day.',
        tiers: [
          ['Volume, up to 20 a day', '+1 / 50K'],
          ['Streak: 5 correct in a row', '+10'],
          ['Daily maximum', '30 REP'],
        ] },
      { k: 'Market that played out', big: '+40', ic: 'assets/img/icons/markets.webp', c: '139,92,246',
        rule: 'To the creator, when the market settles with predictions on both sides.',
        tags: ['300K+ LUNC on the losing side'] },
      { k: 'Circuit round', big: '+2-6.5', ic: 'assets/img/icons/t-circuit.webp', c: '56,217,208',
        rule: 'For taking part in a round that drew, not for winning it: 2 for the round plus 0.5 for each of your first 5 zones and 0.2 for the next 10.',
        tags: ['Round must reach 20 zones'] },
    ] },
    { title: 'Community & Oracle Draw', note: 'Paid actions that fund the protocol', items: [
      { k: 'Chat message', big: '+5', ic: 'assets/img/icons/p-messages.webp', c: '76,125,255',
        rule: 'Every message is written on chain and costs 5,000 LUNC.', tags: ['No daily limit'] },
      { k: 'Oracle Draw mint', ic: 'assets/img/icons/draw.webp', c: '244,191,77', span: 3,
        rule: 'Every Oracle Mask you mint earns REP by tier and enters the draw you choose.',
        tiers: [
          ['Common', '+25', '/draw-app/nfts/common-sm.webp', '200,205,216'],
          ['Rare', '+125', '/draw-app/nfts/rare-sm.webp', '77,155,255'],
          ['Legendary', '+250', '/draw-app/nfts/legendary-sm.webp', '244,191,77'],
        ] },
    ] },
  ];

  const earnCard = (it) =>
    '<div class="ec' + (it.span ? ' s' + it.span : '') + '" style="--c:' + it.c + '">' +
      '<div class="ec-top"><img src="' + it.ic + '" alt="" loading="lazy">' +
        (it.big ? '<div class="ec-big">' + it.big + '<small>' + (it.unit || 'REP') + '</small></div>' : '') +
      '</div>' +
      '<div class="ec-k">' + it.k + '</div>' +
      '<p class="ec-r">' + it.rule + '</p>' +
      (it.tiers ? '<div class="ec-tiers">' + it.tiers.map(([n, v, img, c]) =>
        '<div class="ec-tier" style="--t:' + (c || it.c) + '">' + (img ? '<img src="' + img + '" alt="" loading="lazy">' : '') +
        '<span>' + n + '</span><b>' + v + (img ? ' REP' : '') + '</b></div>').join('') + '</div>' : '') +
      (it.tags ? '<div class="ec-tags">' + it.tags.map((t) => '<span>' + t + '</span>').join('') + '</div>' : '') +
    '</div>';

  const earn = EARN_GROUPS.map((g) =>
    '<div class="eg"><div class="eg-h"><b>' + g.title + '</b><span>' + g.note + '</span></div>' +
    '<div class="eg-grid">' + g.items.map(earnCard).join('') + '</div></div>').join('');

  // Лестница рангов. INITIATE пропускаем - это стартовое состояние, а не ступень.
  const asc = ranks.slice(1).map(r =>
    '<div class="asc" style="--c:' + hexToRgbTriple(r.color) + '">' +
    '<img src="assets/img/icons/r-' + r.name.toLowerCase() + '.webp" alt="" loading="lazy">' +
    '<div class="nm">' + r.name + '</div>' +
    '<div class="at">' + Number(r.minScore).toLocaleString('en-US') + ' REP</div>' +
    '<div class="mu">&times;' + Number(r.multiplier).toFixed(1) + '</div>' +
    '<div class="di">' + (r.discount ? r.discount + '% off questions' : 'no discount') + '</div></div>').join('');

  // Витрина рамок: все семь по порядку, у каждой то, что она делает.
  const frames = (typeof rankFramePreview === 'function') ? ranks.map(r =>
    '<div class="rfs-it" style="--c:' + hexToRgbTriple(r.color) + '">' + rankFramePreview(r, 64) +
    '<div class="rfs-nm" style="color:' + r.color + '">' + r.name + '</div>' +
    '<div class="rfs-at">' + (r.minScore ? Number(r.minScore).toLocaleString('en-US') + ' REP' : 'Start') + '</div>' +
    '<div class="rfs-d">' + ((window.RANK_FRAME_TEXT || {})[r.name] || '') + '</div></div>').join('') : '';

  return `
    <section class="card">
      <h3 class="sec inline">What is Oracle Reputation</h3>
      <p class="rep-p">Oracle Reputation (REP) measures your contribution to the protocol. It is
        <b>not a token and not a balance</b> - it reflects activity, quality and engagement across
        every module. REP accumulates over time and unlocks ranks, fee discounts and weekly rewards.</p>
    </section>

    <section class="card">
      <h3 class="sec inline">How REP is earned <span>REP is recorded on chain in the Oracle Score contract</span></h3>
      <div class="earn-groups">${earn}</div>
    </section>

    <section class="card">
      <h3 class="sec inline">Anti-abuse limits</h3>
      <ul class="rep-list">
        <li>Answers are limited to 3 per question per day.</li>
        <li>Answer REP is progressive per day: answers 1-3 earn +40, answers 4-10 earn +10, later ones earn 0. Only the REP stops, the answer still posts.</li>
        <li>Upvotes grant REP only from a wallet with paid on-chain history.</li>
        <li>Voting is capped at 20 votes per day per wallet.</li>
        <li>Self-votes on your own questions and answers are blocked.</li>
        <li>5-minute rounds earn REP for volume, not for each prediction: the house always takes the empty side, so REP per prediction could be farmed with the minimum stake.</li>
      </ul>
    </section>

    <section class="card">
      <h3 class="sec inline">Oracle ascension <span>Each rank unlocks a fee discount and a reward multiplier</span></h3>
      <div class="asc-line">${asc}</div>
    </section>

    ${frames ? `<section class="card">
      <h3 class="sec inline">Rank frames <span>Your avatar frame in chat and on your profile grows with your rank</span></h3>
      <div class="rfs-row">${frames}</div>
    </section>` : ''}

    <section class="card">
      <h3 class="sec inline">Weekly rewards pool</h3>
      <p class="rep-p">Each week <b>25% of protocol treasury income</b> moves to the REP Rewards Pool
        wallet, and the full balance is paid out to the <b>top 20% of contributors</b> ranked by REP
        earned in the last 7 days.</p>
      <div class="two-col">
        <div class="sub-card">
          <div class="sc-h">REWARD FORMULA</div>
          <p>Your share = <b>(your 7-day REP &times; rank multiplier)</b> divided by the total weighted
            REP of the top 20%, multiplied by the weekly pool.</p>
        </div>
        <div class="sub-card">
          <div class="sc-h">SCORING PERIOD</div>
          <p>Only the last 7 days count toward weekly rewards. All-time REP still decides your rank
            and your fee discount.</p>
        </div>
      </div>
      <div class="warn-card">
        <b>ACTIVATION THRESHOLD</b>
        Weekly rewards only activate when at least 10 unique contributors are active that week.
        Below that the pool carries over and keeps accumulating.
      </div>
    </section>

    <section class="card">
      <h3 class="sec inline">REP persistence</h3>
      <div class="two-col">
        <div class="sub-card">
          <div class="sc-h">ALL-TIME REP</div>
          <p>Accumulates forever. Decides your rank and your fee discount. Never resets.</p>
        </div>
        <div class="sub-card">
          <div class="sc-h">WEEKLY REP</div>
          <p>Only the last 7 days. Resets each week. Used solely for reward distribution.</p>
        </div>
      </div>
    </section>
  `;
}

// Цвета рангов в RANKS заданы шестнадцатеричными, а разметка прототипа
// ждёт тройку каналов для rgba() в переменной --c.
function hexToRgbTriple(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return '168,85,247';
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255].join(',');
}

// ── fetchChatStats ─────────────────────────────────────────────
// Fetches the total number of chat messages a wallet has sent.
// Used by Your Stats (reputation:stats) to compute Chat REP (msgCount × 5).
async function fetchChatStats(wallet) {
  try {
    const WORKER_URL = typeof window.WORKER_URL !== 'undefined'
      ? window.WORKER_URL
      : 'https://terra-oracle-questions.vladislav-baydan.workers.dev';
    const res = await fetch(`${WORKER_URL}/chat/count?wallet=${wallet}`);
    if (!res.ok) return { msgCount: 0 };
    const data = await res.json();
    return { msgCount: data.msgCount || data.total || 0 };
  } catch (e) {
    console.warn('fetchChatStats failed:', e);
    return { msgCount: 0 };
  }
}
window.fetchChatStats = fetchChatStats;

// ── "Recording on-chain" strip (Your stats) ─────────────────────────────────
// The attestor workflow runs at minute 20 of every hour, UTC. GitHub may start
// a scheduled run late, so past the slot the strip says "any minute now"
// instead of counting into the negative.
function nextAttestRun() {
  const now = new Date();
  const t = new Date(now); t.setUTCMinutes(20, 0, 0);
  if (t <= now) t.setUTCHours(t.getUTCHours() + 1);
  return t;
}
function tickPendingEta() {
  const note = document.getElementById('stats-rep-pending');
  if (!note || note.style.display === 'none') return;
  const eta = note.querySelector('.rp-pend-eta'), bar = note.querySelector('.rp-pend-bar i');
  if (!eta || !bar) return;
  const left = nextAttestRun() - Date.now();          // 0 .. 60 min
  const frac = 1 - left / 3600e3;
  bar.style.width = (Math.max(0.02, frac) * 100).toFixed(1) + '%';
  const m = Math.floor(left / 60000), sec = Math.floor(left / 1000) % 60;
  eta.textContent = left > 58 * 60e3 ? 'next write any minute'
    : 'next write in ' + (m ? m + 'm ' : '') + String(sec).padStart(2, '0') + 's';
}
function injectPendingStyles() {
  if (document.getElementById('rp-pend-css')) return;
  const st = document.createElement('style');
  st.id = 'rp-pend-css';
  st.textContent = `
.rp-pend{flex-basis:100%;margin-top:12px;padding:12px 14px;border-radius:12px;position:relative;overflow:hidden;
  background:linear-gradient(180deg,rgba(3,5,14,.7),rgba(10,10,30,.55));
  box-shadow:inset 0 2px 5px rgba(0,0,0,.55),inset 0 0 0 1px rgba(168,85,247,.28)}
.rp-pend::before{content:'';position:absolute;inset:0;pointer-events:none;
  background:linear-gradient(100deg,transparent 30%,rgba(168,85,247,.14) 50%,transparent 70%);
  transform:translateX(-100%);animation:rp-sweep 3.2s ease-in-out infinite}
@keyframes rp-sweep{to{transform:translateX(100%)}}
.rp-pend-top{display:flex;align-items:center;gap:10px;flex-wrap:wrap;position:relative}
.rp-pend-dot{width:9px;height:9px;border-radius:50%;background:#a855f7;flex:none;animation:rp-ping 1.6s infinite}
@keyframes rp-ping{0%{box-shadow:0 0 0 0 rgba(168,85,247,.75)}80%,100%{box-shadow:0 0 0 9px rgba(168,85,247,0)}}
.rp-pend-lbl{font:600 10.5px/1 'Space Grotesk',sans-serif;letter-spacing:.18em;text-transform:uppercase;color:#d9c6ff}
.rp-pend-amt{font:700 15px/1 'Chakra Petch',sans-serif;color:#86efac;text-shadow:0 0 12px rgba(134,239,172,.55);animation:rp-float 2.4s ease-in-out infinite}
@keyframes rp-float{0%,100%{transform:translateY(0);opacity:1}50%{transform:translateY(-3px);opacity:.75}}
.rp-pend-eta{margin-left:auto;font:500 11.5px/1 'Space Grotesk',sans-serif;color:#aab3e0;font-variant-numeric:tabular-nums}
.rp-pend-bar{position:relative;height:6px;margin:10px 0 8px;border-radius:99px;background:rgba(0,0,0,.45);overflow:hidden}
.rp-pend-bar i{display:block;height:100%;width:0;border-radius:99px;transition:width 1s linear;
  background:linear-gradient(90deg,#7c3aed,#a855f7,#c4a5ff);box-shadow:0 0 10px rgba(168,85,247,.8);
  background-size:200% 100%;animation:rp-flow 2s linear infinite}
@keyframes rp-flow{to{background-position:-200% 0}}
.rp-pend-sub{position:relative;font-size:11.5px;line-height:1.55;color:#9aa3cf}
@media (prefers-reduced-motion:reduce){.rp-pend::before,.rp-pend-dot,.rp-pend-amt,.rp-pend-bar i{animation:none}}
@media (max-width:600px){.rp-pend-eta{margin-left:0;flex-basis:100%}}`;
  document.head.appendChild(st);
}
