// ─── HASHTAG LOGIC ────────────────────────────────────────────
let currentTags = [];

function renderTagPills() {
  const pillsEl = document.getElementById('tag-pills');
  if (!pillsEl) return;
  pillsEl.innerHTML = currentTags.map(t =>
    `<span class="tag-pill">#${t}<button onclick="removeTag('${t}')">✕</button></span>`
  ).join('');
  document.getElementById('tags-hidden').value = currentTags.join(',');
}

function addTag(raw) {
  if (currentTags.length >= 5) return;
  const tag = raw.replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 20);
  if (!tag || currentTags.includes(tag)) return;
  currentTags.push(tag);
  renderTagPills();
}

function addTagSuggestion(tag) {
  addTag(tag);
  document.getElementById('tag-raw-input').focus();
}

function removeTag(tag) {
  currentTags = currentTags.filter(t => t !== tag);
  renderTagPills();
}

document.addEventListener('DOMContentLoaded', () => {
  // Removes the temporary <style id="fouc-fix"> injected at the very top of
  // <body> (see index.html) that forces the correct page visible on first
  // paint before this script has a chance to run. It uses !important, which
  // - if left in place - permanently overrides every later class-based page
  // switch: clicking any nav tab would keep showing whatever page the user
  // had originally loaded/refreshed on, since #id{display:...!important}
  // always beats .page.active{display:block} regardless of which page later
  // gets the "active" class. Must be called exactly once, right after the
  // real routing below has taken over - never left in the DOM permanently.
  function removeFoucFix() {
    const el = document.getElementById('fouc-fix');
    if (el) el.remove();
  }

  // Restore page from pathname or hash (404.html redirect)
  const pathParts = location.pathname.replace(/^\//, '').split('/');
  const hashPart = location.hash.replace(/^#/, '');
  let savedPage = null;
  if (pathParts[0] && pathParts[0] !== '') {
    savedPage = pathParts[0] === 'reputation' ? 'reputation:' + (pathParts[1] || 'leaderboard') : pathParts[0];
  } else if (hashPart) {
    savedPage = hashPart.replace(/\//, ':'); // convert hash/tab to page:tab format
  }
  if (!savedPage) { try { savedPage = sessionStorage.getItem('currentPage'); } catch(e) {} }
  // Clean URL
  const cleanUrl = savedPage ? '/' + savedPage.replace(/:/g, '/') : '/home';
  if (history.replaceState) history.replaceState({ page: savedPage || 'home' }, '', cleanUrl);
  if (savedPage === 'treasury') {
    if (typeof showPage_treasury === 'function') showPage_treasury(null, null, true);
    removeFoucFix();
  } else if (savedPage && savedPage.startsWith('reputation')) {
    const tab = savedPage.split(':')[1] || 'leaderboard';
    if (typeof showRepPage === 'function') showRepPage(tab, true);
    removeFoucFix();
  } else if (savedPage === 'profile') {
    // profile.js loads after app.js - wait for openProfile to be defined
    if (typeof openProfile === 'function') {
      openProfile(true);
      removeFoucFix();
    } else {
      const t = setInterval(() => {
        if (typeof openProfile === 'function') { clearInterval(t); openProfile(true); removeFoucFix(); }
      }, 50);
      setTimeout(() => { clearInterval(t); removeFoucFix(); }, 3000); // safety timeout
    }
  } else {
    showPage(savedPage || 'home', null, true);
    removeFoucFix();
  }
  const input = document.getElementById('tag-raw-input');
  if (!input) return;
  input.addEventListener('keydown', function(e) {
    if (e.key === 'Enter' || e.key === ',' || e.key === ' ') {
      e.preventDefault();
      addTag(this.value);
      this.value = '';
    } else if (e.key === 'Backspace' && this.value === '' && currentTags.length) {
      currentTags.pop();
      renderTagPills();
    }
  });
  input.addEventListener('input', function() {
    if (this.value.endsWith(',') || this.value.endsWith(' ')) {
      addTag(this.value);
      this.value = '';
    }
  });
});

// ─── FILTER & SORT ──────────────────────────────────────────
function setBoardSearch(val) {
  boardSearch = val.trim().toLowerCase();
  document.getElementById('search-clear').style.display = boardSearch ? 'block' : 'none';
  renderBoard();
}

function clearSearch() {
  boardSearch = '';
  document.getElementById('board-search').value = '';
  document.getElementById('search-clear').style.display = 'none';
  renderBoard();
}

// ─── BOARD FILTERS ────────────────────────────────────────────
// Категории Board = категории формы Ask. Второго списка нет: чипы строятся
// из кнопок [data-cat] формы, поэтому новая категория в Ask сама
// появляется на Board, и разойтись им больше нельзя. Раньше тут были
// группы (Security / Tech / ...), и формулировки в двух местах не совпадали.
// Вопросы со старыми категориями, которых в форме уже нет, видны в Other.
// Цвета разведены по кругу так, чтобы соседние не путались; второй признак -
// значок, он у каждой категории свой.
const BOARD_CAT_COLORS = {
  'Governance': '160,92,255', 'Protocol Bug': '30,224,236', 'Validator Issue': '52,120,255',
  'Security / Vulnerability': '255,66,74', 'Community': '52,211,110', 'Proposal / Idea': '255,226,64',
  'Partnership / Collaboration': '255,120,205', 'Fraud / Manipulation': '255,145,30', 'Other': '150,160,185',
};
const BOARD_CAT_ICONS = {
  'all': '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>',
  'Governance': '<path d="M12 4v16M8 20h8M5 7h14M5 7l-2.5 6h5zM19 7l-2.5 6h5z"/>',
  'Protocol Bug': '<rect x="8" y="8" width="8" height="11" rx="4"/><path d="M9.5 8a2.5 2.5 0 0 1 5 0M4 13h4M16 13h4M5 7l3 2.5M19 7l-3 2.5M5 19l3-2.5M19 19l-3-2.5"/>',
  'Validator Issue': '<rect x="4" y="4" width="16" height="6.5" rx="2"/><rect x="4" y="13.5" width="16" height="6.5" rx="2"/><path d="M8 7.25h.01M8 16.75h.01"/>',
  'Security / Vulnerability': '<path d="M12 3l7.5 3v5.5c0 4.5-3 7.8-7.5 9.5-4.500-1.700-7.500-5-7.500-9.500V6z"/><path d="M12 8.500v4M12 16h.01"/>',
  'Community': '<circle cx="9" cy="8.500" r="3.500"/><path d="M2.500 20c0-3.600 2.900-6 6.500-6s6.500 2.400 6.500 6M16 5.300a3.500 3.500 0 0 1 0 6.400M18 14.600c2.200.800 3.500 2.800 3.500 5.400"/>',
  'Proposal / Idea': '<path d="M9 17.500h6M10 21h4M12 3a6.500 6.500 0 0 0-4 11.600c.700.600 1 1.300 1 2.100v.800h6v-.800c0-.800.300-1.500 1-2.100A6.500 6.500 0 0 0 12 3z"/>',
  'Partnership / Collaboration': '<path d="M10 13.500a4.500 4.500 0 0 0 6.500.300l3-3a4.500 4.500 0 0 0-6.400-6.400L11.700 5.800M14 10.500a4.500 4.500 0 0 0-6.500-.300l-3 3a4.500 4.500 0 0 0 6.400 6.400l1.400-1.400"/>',
  'Fraud / Manipulation': '<path d="M12 4L2.800 19.500h18.400zM12 10v4.500M12 17h.01"/>',
  'Other': '<g fill="currentColor" stroke="none"><circle cx="5.5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="18.5" cy="12" r="2"/></g>',
};
function boardCatIcon(c) {
  return '<svg class="cat-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    (BOARD_CAT_ICONS[c] || BOARD_CAT_ICONS.Other) + '</svg>';
}

// Category of a question as one of the Board categories. Old questions may
// carry an emoji prefix ("⚙️ Validator Issue") or a retired name: those map to
// the clean name or to Other.
function boardCatOf(raw) {
  const c = String(raw || '').replace(/^[^A-Za-z]+/, '').trim();
  return BOARD_CAT_COLORS[c] ? c : 'Other';
}

function boardCategories() {
  return Array.from(document.querySelectorAll('#page-ask [data-cat]'))
    .map(b => b.getAttribute('data-cat'))
    .filter((v, i, a) => v && a.indexOf(v) === i);
}

function boardMatchesFilter(q) {
  return boardFilter === 'all' || boardCatKey(q) === boardFilter;
}

// Категория вопроса для фильтра и счётчиков: та же, что на плашке. Раньше
// вопрос с эмодзи в категории носил плашку Validator Issue, а фильтр
// относил его в Other.
function boardCatKey(q) {
  const c = String(q.category || '').replace(/^[^A-Za-z]+/, '').trim();
  return boardCategories().indexOf(c) >= 0 ? c : boardCatOf(q.category);
}

// Состояние вопроса: solved - автор принял ответ, answered - ответы есть,
// waiting - ответов ещё нет.
let boardStatus = 'all';
const BOARD_STATUS = {
  solved:   { label: 'Solved' },
  answered: { label: 'Answered' },
  waiting:  { label: 'Needs an answer' },
};
function questionStatus(q) {
  if (q.chosenAnswerId && q.answers.some(a => a.id === q.chosenAnswerId)) return 'solved';
  return q.answers.length ? 'answered' : 'waiting';
}
function setBoardStatus(s) {
  boardStatus = BOARD_STATUS[s] ? s : 'all';
  renderBoard();
}
function paintBoardStatus(pool) {
  const n = { all: pool.length, solved: 0, answered: 0, waiting: 0 };
  pool.forEach(q => { n[questionStatus(q)]++; });
  document.querySelectorAll('#page-board [data-status]').forEach(b => {
    const k = b.getAttribute('data-status'), on = k === boardStatus;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    const c = b.querySelector('em'); if (c) c.textContent = n[k];
  });
}

function markBoardFilter() {
  document.querySelectorAll('#page-board [data-filter]').forEach(b =>
    b.classList.toggle('active', b.getAttribute('data-filter') === boardFilter));
}

function renderBoardCategories() {
  const box = document.querySelector('#page-board .bd-side .bd-card .bd-chips');
  if (!box || box.dataset.built) return;
  const cats = boardCategories();
  if (!cats.length) return;
  box.dataset.built = '1';
  box.innerHTML = '<button type="button" class="bd-cat" data-filter="all"><i>' + boardCatIcon('all') + '</i><span>All categories</span><em></em></button>' +
    cats.map(c => `<button type="button" class="bd-cat" data-filter="${escHtml(c)}" style="--c:${BOARD_CAT_COLORS[c] || BOARD_CAT_COLORS.Other}"><i>${boardCatIcon(c)}</i><span>${escHtml(c)}</span><em></em></button>`).join('');
  markBoardFilter();
}

function paintBoardCatCounts() {
  const n = {};
  questions.forEach(q => { const k = boardCatKey(q); n[k] = (n[k] || 0) + 1; });
  document.querySelectorAll('#page-board .bd-cat').forEach(b => {
    const k = b.getAttribute('data-filter'), v = k === 'all' ? questions.length : (n[k] || 0);
    b.querySelector('em').textContent = v;
    b.classList.toggle('zero', !v);
  });
}

function setBoardFilter(cat) {
  boardFilter = cat;
  markBoardFilter();
  renderBoard();
}

document.addEventListener('click', e => {
  const b = e.target.closest('#page-board [data-filter]');
  if (b) setBoardFilter(b.getAttribute('data-filter'));
  const st = e.target.closest('#page-board [data-status]');
  if (st) setBoardStatus(st.getAttribute('data-status'));
});

function resetBoardFilters() {
  boardFilter = 'all'; boardStatus = 'all';
  markBoardFilter();
  clearSearch();
}

function setBoardSort(s) {
  if (s === 'unanswered') { setBoardStatus('waiting'); return; }   // раньше это была сортировка
  boardSort = s;
  document.querySelectorAll('[id^="sort-"]').forEach(b => b.classList.remove('active'));
  document.getElementById('sort-' + s)?.classList.add('active');
  renderBoard();
}

// ─── RENDER BOARD ────────────────────────────────────────────
// Poll status. A question lives 7 days (expiresAt, set by the worker), and
// the poll closes with it. Before this the card showed only the creation
// date, so a click on a closed poll looked like a broken button.
function pollState(q) {
  const now = Math.floor(Date.now() / 1000);
  const end = Number(q.expiresAt) || 0;
  const closed = end > 0 && now >= end;
  const voted = q.myPollVote !== undefined && q.myPollVote !== null;
  return { closed, voted, end, left: end - now };
}

function pollLeftText(sec) {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  if (d > 0) return d + 'd ' + h + 'h';
  if (h > 0) return h + 'h ' + m + 'm';
  return Math.max(1, m) + 'm';
}

// Раскрытые закрытые опросы - по id вопроса.
const _pollOpen = new Set();
function togglePoll(qid) {
  if (_pollOpen.has(qid)) _pollOpen.delete(qid); else _pollOpen.add(qid);
  renderBoard();
}

function boardDate(ts) {
  const d = new Date(Number(ts) * 1000);
  return isNaN(d) || !ts ? '' : d.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });
}

// Опрос. Идущий показан целиком: в нём голосуют. Закрытый в ленте свёрнут
// в одну строку с итогом и раскрывается по клику; в окне вопроса раскрыт.
function renderPoll(q, qi, full) {
  const poll = q.poll;
  const total = poll.reduce((n, o) => n + (o.votes || 0), 0);
  const pctOf = o => total > 0 ? Math.round((o.votes || 0) / total * 100) : 0;
  const st = pollState(q);
  const myVote = st.voted ? q.myPollVote : null;   // -1 = voted, option unknown on this device
  const locked = st.closed || st.voted;
  const top = Math.max.apply(null, poll.map(o => o.votes || 0));
  const lead = poll.filter(o => (o.votes || 0) === top);
  const votes = total + ' vote' + (total !== 1 ? 's' : '');
  const qid = escHtml(String(q.id));
  const chev = '<svg class="pl-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

  if (st.closed && !full && !_pollOpen.has(String(q.id))) {
    const result = !total ? '<span class="pl-res none">No votes</span>'
      : lead.length > 1 ? '<span class="pl-res">Tie at ' + pctOf(lead[0]) + '%</span>'
      : '<span class="pl-res"><b>' + pctOf(lead[0]) + '%</b> ' + escHtml(lead[0].text) + '</span>';
    return '<button type="button" class="pl pl-strip" aria-expanded="false" data-poll-toggle="' + qid + '">' +
      '<span class="pl-k">Poll result</span>' + result +
      '<span class="pl-mini" aria-hidden="true">' + (total ? poll.map(o => '<i class="' + (o === lead[0] && lead.length === 1 ? 'top' : '') + '" style="flex:' + (o.votes || 0) + '"></i>').join('') : '') + '</span>' +
      '<span class="pl-n">' + votes + '</span>' + chev + '</button>';
  }

  const state = st.closed
    ? '<span class="pl-st">Closed' + (st.end ? ' ' + boardDate(st.end) : '') + '</span>'
    : '<span class="pl-st open"><i></i>Open' + (st.end ? ' - ' + pollLeftText(st.left) + ' left' : '') + '</span>';

  return '<div class="pl pl-full poll-section' + (st.closed ? ' closed' : '') + '">' +
    '<div class="pl-h"><span class="pl-k">' + (st.closed ? 'Poll result' : 'Community poll') + '</span>' + state +
    (st.voted ? '<span class="pl-you">&#10003; You voted</span>' : '') +
    '<span class="pl-n">' + votes + '</span>' +
    (st.closed && !full ? '<button type="button" class="pl-hide" aria-expanded="true" aria-label="Collapse poll" data-poll-toggle="' + qid + '">' + chev + '</button>' : '') +
    '</div>' +
    poll.map((o, oi) => {
      const cls = (st.closed && total && lead.length === 1 && o === lead[0] ? ' top' : '') + (myVote === oi ? ' mine' : '');
      return '<button type="button" class="pl-o' + cls + '" onclick="votePoll(' + qi + ',' + oi + ')"' + (locked ? ' disabled' : '') +
        ' title="' + (st.closed ? 'This poll is closed' : st.voted ? 'You already voted' : 'Vote for this option') + '">' +
        '<span class="pl-f" style="width:' + pctOf(o) + '%"></span>' +
        '<span class="pl-t">' + escHtml(o.text) + '</span><span class="pl-v"><b>' + pctOf(o) + '%</b>' + (o.votes || 0) + '</span></button>';
    }).join('') + '</div>';
}

document.addEventListener('click', e => {
  const b = e.target.closest('[data-poll-toggle]');
  if (b) togglePoll(b.getAttribute('data-poll-toggle'));
});

async function votePoll(qi, optionIdx) {
  if (!(globalWalletAddress || connectedAddress)) { alert('Connect wallet to vote'); return; }
  const q = questions[qi];
  if (!q || !q.poll) return;
  const st = pollState(q);
  if (st.closed) { renderBoard(); return; }   // button is disabled; guard for a stale card
  if (st.voted) return; // already voted
  if (q._pollVoting) return; // guard against double-click
  q._pollVoting = true;

  // Optimistic update
  q.myPollVote = optionIdx;
  q.poll[optionIdx].votes = (q.poll[optionIdx].votes || 0) + 1;
  localStorage.setItem('poll_vote_' + q.id, String(optionIdx));
  renderBoard();

  try {
    const res = await fetch(`${WORKER_URL}/poll-vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questionId: q.id, optionIdx, ...(await voteSession()) }),
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) { q._pollVoting = false; return; }
    let err = {}; try { err = await res.json(); } catch(e) {}
    q._pollVoting = false;
    if (err.error === 'Already voted') return; // already on server
    // Roll back
    q.myPollVote = null;
    q.poll[optionIdx].votes = Math.max(0, (q.poll[optionIdx].votes || 1) - 1);
    localStorage.removeItem('poll_vote_' + q.id);
    renderBoard();
    // Show the worker's own reason (closed, expired, ...) instead of a guess.
    alert(err.error ? 'Vote not accepted: ' + err.error : 'Your poll vote could not be submitted. Please try again.');
  } catch(e) {
    q._pollVoting = false;
    q.myPollVote = null;
    q.poll[optionIdx].votes = Math.max(0, (q.poll[optionIdx].votes || 1) - 1);
    localStorage.removeItem('poll_vote_' + q.id);
    renderBoard();
    alert('Your poll vote could not be submitted (network issue). Please try again.');
  }
}

// ── Priority pin countdown ───────────────────────────────────────────────────
// The remaining pin time is what makes a Priority question read as a paid,
// expiring slot rather than a static badge. Only the text nodes are updated on
// each tick - a full renderBoard() happens once, when a pin actually expires.
function pinTimeLeft(sec) {
  if (sec <= 0) return '';
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}
let _pinTickerId = null;

// Какие вопросы раскрыты и недописанные ответы - по id вопроса, а не в
// самих объектах. Список questions перезагружается целиком, и флаг
// q.open пропадал вместе со старыми объектами: ветка сама закрывалась,
// а набранный ответ стирался.
const _boardOpen = new Set();
const _boardDrafts = {};
function startPinTicker() {
  if (_pinTickerId) return;
  _pinTickerId = setInterval(() => {
    const els = document.querySelectorAll('.pin-time[data-pin-until]');
    if (!els.length) { clearInterval(_pinTickerId); _pinTickerId = null; return; }
    const now = Math.floor(Date.now() / 1000);
    let expired = false;
    els.forEach(el => {
      const left = (parseInt(el.dataset.pinUntil, 10) || 0) - now;
      if (left <= 0) expired = true; else el.textContent = pinTimeLeft(left);
    });
    if (expired) { clearInterval(_pinTickerId); _pinTickerId = null; renderBoard(); }
  }, 30000);
}

function renderBoard() {
  const list = document.getElementById('questions-list');
  const count = document.getElementById('board-count');
  renderBoardCategories();
  renderPopularTags();
  document.querySelectorAll('#qmodal textarea[id^="atext-"]').forEach(t => {
    const sec = t.closest('.answers-section');
    if (sec && sec.dataset.qid) _boardDrafts[sec.dataset.qid] = t.value;
  });
  _renderQModal();
  _tryDeepQuestion();

  paintBoardCatCounts();
  let filtered = questions.filter(boardMatchesFilter);

  if (boardSearch) {
    const searchTag = boardSearch.startsWith('#') ? boardSearch.slice(1) : null;
    filtered = filtered.filter(q =>
      q.text.toLowerCase().includes(boardSearch) ||
      q.category.toLowerCase().includes(boardSearch) ||
      q.id.toLowerCase().includes(boardSearch) ||
      (searchTag && q.tags && q.tags.some(t => t.toLowerCase() === searchTag.toLowerCase())) ||
      (q.tags && q.tags.some(t => ('#'+t).includes(boardSearch) || t.includes(boardSearch))) ||
      q.answers.some(a => a.text.toLowerCase().includes(boardSearch))
    );
  }

  // счётчики статусов - по тому, что осталось после категории и поиска
  paintBoardStatus(filtered);
  if (boardStatus !== 'all') filtered = filtered.filter(q => questionStatus(q) === boardStatus);

  if (boardSort === 'hot') filtered.sort((a,b) => (b.votes + b.answers.length*2) - (a.votes + a.answers.length*2));
  else filtered.sort((a,b) => (b.createdAt||0) - (a.createdAt||0));

  // Priority questions float to the top while their 24h pin is still live.
  // Done AFTER the chosen sort, so ordering inside each group is preserved and
  // the pin expires on its own without any cleanup job.
  const _nowSec  = Math.floor(Date.now() / 1000);
  const isPinned = q => (q.pinnedUntil || 0) > _nowSec;
  filtered = [...filtered.filter(isPinned), ...filtered.filter(q => !isPinned(q))];
  startPinTicker();

  const _solved = questions.filter(q => questionStatus(q) === 'solved').length;
  const _wait = questions.filter(q => questionStatus(q) === 'waiting').length;
  count.textContent = questions.length + ' question' + (questions.length !== 1 ? 's' : '') +
    (_solved ? ' \u00b7 ' + _solved + ' solved' : '') +
    (_wait ? ' \u00b7 ' + _wait + ' waiting for an answer' : '');

  if (filtered.length === 0) {
    const why = boardSearch ? 'No questions match \u201c' + escHtml(boardSearch) + '\u201d'
      : boardStatus === 'waiting' ? 'Every question here has an answer'
      : questions.length ? 'No questions with these filters' : 'No questions yet';
    list.innerHTML = '<div class="bd-empty"><b>' + why + '</b>' +
      (questions.length ? '<button type="button" onclick="resetBoardFilters()">Show all questions</button>'
        : '<button type="button" onclick="showPage(\'ask\')">Ask the first one</button>') + '</div>';
    return;
  }

  // Раскрытие: одно действие на вопрос. Раскрытая ветка сразу показывает
  // и ответы, и форму ответа.
  questions.forEach(q => {
    const id = String(q.id);
    if (q.open) _boardOpen.add(id);
    q.open = _boardOpen.has(id);
    q.formOpen = q.open;
  });

  // Сохраняем недописанные ответы и фокус до перерисовки.
  let _focusQid = null, _selA = 0, _selB = 0;
  document.querySelectorAll('#questions-list textarea[id^="atext-"], #qmodal textarea[id^="atext-"]').forEach(t => {
    const sec = t.closest('.answers-section');
    const qid = sec && sec.dataset.qid;
    if (!qid) return;
    _boardDrafts[qid] = t.value;
    if (document.activeElement === t) { _focusQid = qid; _selA = t.selectionStart; _selB = t.selectionEnd; }
  });

  list.innerHTML = filtered.map((q, qi) => _qCardHTML(q, qi, questions.indexOf(q), 'list')).join('');

  // Возвращаем недописанные ответы и курсор.
  _restoreBoardDrafts(list, _focusQid, _selA, _selB);
}

// Шаблон карточки вопроса. mode 'list' - строка списка, 'modal' - страница
// вопроса в окне: ветка всегда раскрыта, принятый ответ сверху, вместо
// стрелки кнопка Copy link. Пока вопрос открыт в окне, в списке его ветку
// не рисуем: иначе id формы ответа (atext-N и т.п.) оказались бы дважды.
function _qCardHTML(q, qi, realQi, mode) {
  const _nowSec  = Math.floor(Date.now() / 1000);
  const isPinned = x => (x.pinnedUntil || 0) > _nowSec;
  const inModal = mode === 'modal';
  const skipThread = !inModal && _modalQid === String(q.id);
  const answersView = inModal
    ? q.answers.map((a, ai) => [a, ai]).sort((x, y) => (y[0].id === q.chosenAnswerId) - (x[0].id === q.chosenAnswerId))
    : q.answers.map((a, ai) => [a, ai]);
  const status = questionStatus(q);
  const best = status === 'solved' ? q.answers.find(a => a.id === q.chosenAnswerId) : null;
  const paid = Number(q.paymentAmount) || 0;
  return `
    <div class="q-card qc2 st-${status}${isPinned(q) ? ' q-card--pinned' : ''}${(q.open || inModal) ? ' is-open' : ''}${inModal ? ' qc2-modal' : ''}" id="${inModal ? 'qmodal-card' : 'qcard-' + qi}" data-qi="${realQi}" style="--qc:${BOARD_CAT_COLORS[boardCatOf(q.category)]}">
      <!-- Левый столбец: голос. Стрелка одна - в модели вопроса только
           счётчик votes и флаг voted, минуса нет. Рисовать неработающую
           стрелку вниз не стали. -->
      <div class="qc2-vote">
        <button class="qc2-up ${q.voted ? 'voted' : ''}" onclick="voteQuestion(${realQi})" aria-label="Upvote">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 14l6-6 6 6"/></svg>
        </button>
        <b>${q.votes}</b>
      </div>

      <div class="qc2-body">
        <div class="qc2-chips">
          ${isPinned(q) ? `<span class="badge-pin">Priority</span><span class="pin-timer"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.2V12l3.4 2"/></svg><span class="pin-time" data-pin-until="${q.pinnedUntil}">${pinTimeLeft(q.pinnedUntil - _nowSec)}</span></span>` : ''}
          <span class="q-category">${boardCatIcon(boardCatOf(q.category))}${escHtml(String(q.category || '').replace(/^[^A-Za-z]+/, '') || 'Other')}</span>
          ${q.tags && q.tags.length ? q.tags.map(t => `<span class="q-tag ${boardSearch === '#'+t || boardSearch === t ? 'active-tag' : ''}" data-q-tag="${escHtml(t)}">#${escHtml(t)}</span>`).join('') : ''}
          <span class="qc2-st">${status === 'solved' ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>' : ''}${BOARD_STATUS[status].label}</span>
        </div>

        <div class="qc2-title">${(() => {
          const safe = escHtml(q.text);
          if (!boardSearch) return safe;
          const needle = escHtml(boardSearch).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          return safe.replace(new RegExp('(' + needle + ')', 'gi'), '<mark>$1</mark>');
        })()}</div>

        ${(() => {
          const u = q.evidence ? safeUrl(q.evidence) : null;
          if (!u) return '';
          const shown = u.replace(/^https?:\/\//, '').replace(/\/$/, '');
          return `<a class="qc2-sub qc2-ev" href="${escHtml(u)}" target="_blank" rel="noopener nofollow">${escHtml(shown.length > 58 ? shown.slice(0, 58) + '\u2026' : shown)}</a>`;
        })()}

        ${best && !inModal && !q.open ? `<div class="qc2-best">
          <span class="qc2-best-h">Accepted answer by <b data-profile="${escHtml(best.wallet || '')}">${best.isAdmin ? 'Admin' : _getDisplayName(best.wallet, best.alias)}</b></span>
          <p>${escHtml(best.text)}</p></div>` : ''}

        <div class="qc2-meta">
          ${q.isAdmin ? `<span class="badge-admin">\u{1F6E1}\uFE0F Admin</span>` : `${_getProfileAvatar(q.wallet) ? `<img class="qc2-ava" src="${getProfileAvatar(q.wallet)}" alt="">` : ''}<span class="q-alias" data-profile="${escHtml(q.wallet || '')}">${_getDisplayName(q.wallet, q.alias)}</span>`}
          ${!q.isAdmin && q.wallet && window._walletScores ? getRankBadgeHTML(window._walletScores[q.wallet] || 0) : (q.title && !q.isAdmin ? `<span class="badge-title">${escHtml(q.title)}</span>` : '')}
          <span class="qc2-time">${boardDate(q.createdAt) || escHtml(q.time)}</span>
          ${paid ? `<span class="qc2-paid" title="Paid on chain for this question"><img src="assets/img/lunc.webp" alt="" width="14" height="14">${paid.toLocaleString('en-US')} LUNC</span>` : ''}
          ${inModal ? `<span class="qc2-id">${escHtml(q.id)}</span>` : ''}

          <${inModal ? 'span' : 'button type="button" onclick="toggleAnswers(' + realQi + ')"'} class="qc2-answers${q.answers.length ? ' has' : ''}" title="${inModal ? q.answers.length + ' answers' : 'Show answers here'}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.4 8.4 0 0 1-8.5 8.4 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8A8.5 8.5 0 0 1 12.5 3 8.5 8.5 0 0 1 21 11.5z"/></svg>
            ${!q.answers.length && !inModal ? '<span class="qc2-ans-l">Write the first answer</span>' : `<b>${q.answers.length}</b><span class="qc2-ans-l">${q.answers.length === 1 ? 'answer' : 'answers'}</span>`}
          </${inModal ? 'span' : 'button'}>
        </div>

        ${q.poll && q.poll.length >= 2 && !skipThread ? renderPoll(q, realQi, inModal) : ''}
      </div>

      <!-- Одно действие "открыть вопрос": стрелка, клик по карточке или по
           счётчику ответов. Форма ответа живёт внутри раскрытой ветки. -->
      <div class="qc2-side">
        ${inModal ? `<button type="button" class="qc2-open qc2-link" data-copy-q="${escHtml(q.id)}" aria-label="Copy link" title="Copy link">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg>
        </button>` : `<button type="button" class="qc2-open" onclick="openQuestionModal(${realQi})" aria-label="Open question page" title="Open question">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
        </button>`}
      </div>
      ${skipThread ? '' : `<div class="answers-section ${(q.open || inModal) ? 'open' : ''}" id="answers-${realQi}" data-qid="${escHtml(String(q.id || ''))}">
        ${q.answers.length === 0 ? `<div style="font-size:12px;color:var(--muted);padding:8px 0;">No answers yet - be the first!</div>` : ''}
        ${answersView.map(([a, ai]) => `
          <div class="answer-item ${a.isAdmin ? 'admin-answer' : ''}" data-answer-id="${escHtml(String(a.id || ''))}">
            <div class="answer-meta">
              ${a.isAdmin ? `<span class="badge-admin">🛡️ Admin</span>` : `${_getProfileAvatar(a.wallet) ? `<img src="${getProfileAvatar(a.wallet)}" style="width:18px;height:18px;border-radius:50%;object-fit:cover;vertical-align:middle;margin-right:4px;">` : ''}<span class="q-alias" data-profile="${escHtml(a.wallet || '')}">${_getDisplayName(a.wallet, a.alias)}</span>`}
              ${!a.isAdmin && a.wallet && window._walletScores ? getRankBadgeHTML(window._walletScores[a.wallet] || 0) : (a.title && !a.isAdmin ? `<span class="badge-title">${escHtml(a.title)}</span>` : '')}
              ${a.id === q.chosenAnswerId ? `<span class="ans-ok">&#10003; Accepted</span>` : ''}
            </div>
            ${a.replyTo ? `<div style="margin-bottom:8px;padding:6px 10px;background:rgba(84,147,247,0.07);border-left:2px solid var(--accent);border-radius:0 6px 6px 0;">
              <div style="font-size:10px;color:var(--accent);font-weight:700;margin-bottom:2px;display:flex;align-items:center;gap:4px;"><span>&#x21A9;&#xFE0E;</span>${escHtml(a.replyTo.author)}</div>
              <div style="font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(a.replyTo.text)}</div>
            </div>` : ''}
            <div class="answer-text">${escHtml(a.text)}</div>
            <div class="answer-votes" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <button class="vote-btn ${a.voted ? 'voted' : ''}" onclick="voteAnswer(${realQi},${ai})"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;filter:drop-shadow(0 0 4px currentColor);"><path d="M12 19.6V5.4"/><path d="M6.2 11.2 12 5.4l5.8 5.8"/></svg> ${a.votes}</button>
              <button
                data-board-reply-qi="${realQi}"
                data-board-reply-id="${escHtml(a.id)}"
                data-board-reply-author="${escHtml(_getDisplayName(a.wallet, a.alias))}"
                data-board-reply-text="${escHtml(String(a.text).replace(/\n/g,' ').slice(0,80))}"
                style="background:none;border:none;color:var(--muted);font-size:11px;font-family:'Exo 2',sans-serif;cursor:pointer;padding:2px 0;display:inline-flex;align-items:center;gap:4px;"
                onmouseover="this.style.color='var(--accent)'" onmouseout="this.style.color='var(--muted)'">
                <span style="font-style:normal;font-size:12px;line-height:1;">&#x21A9;&#xFE0E;</span> Reply
              </button>
              ${(() => {
                const me = globalWalletAddress || connectedAddress;
                // Only the person who asked, only once, and never their own
                // answer - the fee for a question would not cover what REP
                // converts into.
                if (!me || me !== q.wallet || q.chosenAnswerId || !a.wallet || a.wallet === me) return '';
                return `<button
                  onclick="acceptAnswer('${q.id}','${a.id}')"
                  style="background:none;border:none;color:rgba(102,255,170,0.6);font-size:11px;font-family:'Exo 2',sans-serif;cursor:pointer;padding:2px 0;display:inline-flex;align-items:center;gap:4px;"
                  onmouseover="this.style.color='#66ffaa'" onmouseout="this.style.color='rgba(102,255,170,0.6)'">
                  &#10003; Accept this answer
                </button>`;
              })()}
              ${a.wallet && a.wallet === (globalWalletAddress || connectedAddress) ? `
              <button
                data-delete-qi="${realQi}"
                data-delete-aid="${a.id}"
                style="background:none;border:none;color:rgba(255,96,96,0.5);font-size:11px;font-family:'Exo 2',sans-serif;cursor:pointer;padding:2px 0;display:inline-flex;align-items:center;gap:4px;margin-left:auto;"
                onmouseover="this.style.color='#ff6060'" onmouseout="this.style.color='rgba(255,96,96,0.5)'">
                🗑 Delete
              </button>` : ''}
            </div>
          </div>
        `).join('')}
        <div class="answer-form ${(q.formOpen || inModal) ? 'open' : ''}" id="aform-${realQi}">
          <div class="answer-form-title">Write an answer</div>
          <div id="board-reply-block-${realQi}" style="display:none;align-items:flex-start;gap:8px;margin-bottom:12px;padding:8px 10px;background:rgba(84,147,247,0.06);border:1px solid rgba(84,147,247,0.15);border-radius:8px;">
            <div style="flex:1;padding:4px 8px;background:rgba(84,147,247,0.07);border-left:2px solid var(--accent);border-radius:0 5px 5px 0;">
              <div style="font-size:10px;color:var(--accent);font-weight:700;margin-bottom:2px;display:flex;align-items:center;gap:4px;"><span>&#x21A9;&#xFE0E;</span><span class="board-reply-author"></span></div>
              <div class="board-reply-text" style="font-size:11px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"></div>
            </div>
            <button onclick="clearBoardReply(${realQi})" style="background:none;border:none;color:var(--muted);font-size:15px;cursor:pointer;padding:2px 6px;line-height:1;flex-shrink:0;">✕</button>
          </div>
          <div class="form-group">
            <label>Your Answer</label>
            <textarea id="atext-${realQi}" placeholder="Share your knowledge..." rows="4"></textarea>
          </div>
          <div style="display:flex;gap:10px;align-items:center;margin-top:4px;">
            <button class="btn btn-primary btn-sm" onclick="submitAnswer(${realQi})">Post Answer</button>
          </div>
        </div>
      </div>`}
    </div>
  `;
}

function _restoreBoardDrafts(root, focusQid, a, b) {
  root.querySelectorAll('textarea[id^="atext-"]').forEach(t => {
    const sec = t.closest('.answers-section');
    const qid = sec && sec.dataset.qid;
    if (qid && _boardDrafts[qid]) t.value = _boardDrafts[qid];
    if (qid && qid === focusQid) { t.focus({ preventScroll: true }); try { t.setSelectionRange(a, b); } catch (e) {} }
  });
}

// ─── Страница вопроса (окно) ─────────────────────────────────────
// Стрелка на карточке открывает вопрос целиком: опрос, все ответы
// (принятый сверху), форма ответа и Copy link. Ссылка вида /?q=ID
// открывает этот вопрос сразу при загрузке сайта.
let _modalQid = null;
const _deepQ = (() => { try { return new URLSearchParams(location.search).get('q'); } catch (e) { return null; } })();
let _deepQDone = false;

function _qModalEl() {
  let ov = document.getElementById('qmodal');
  if (ov) return ov;
  ov = document.createElement('div');
  ov.id = 'qmodal';
  ov.className = 'qm-overlay';
  ov.hidden = true;
  ov.innerHTML = '<div class="qm-dialog" role="dialog" aria-modal="true" aria-label="Question">' +
    '<button type="button" class="qm-x" aria-label="Close">\u00d7</button><div class="qm-body"></div></div>';
  // Внутри #page-board, чтобы на карточку действовали стили Board.
  (document.getElementById('page-board') || document.body).appendChild(ov);
  ov.addEventListener('click', e => {
    if (e.target === ov || e.target.closest('.qm-x')) closeQuestionModal();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !ov.hidden) closeQuestionModal();
  });
  return ov;
}

function _renderQModal() {
  if (!_modalQid) return;
  const realQi = questions.findIndex(q => String(q.id) === _modalQid);
  const ov = _qModalEl();
  if (realQi < 0) { closeQuestionModal(); return; }
  const body = ov.querySelector('.qm-body');
  let focusQid = null, a = 0, b = 0;
  const t = body.querySelector('textarea[id^="atext-"]');
  if (t && document.activeElement === t) { focusQid = _modalQid; a = t.selectionStart; b = t.selectionEnd; }
  body.innerHTML = _qCardHTML(questions[realQi], -1, realQi, 'modal');
  _restoreBoardDrafts(body, focusQid, a, b);
}

function openQuestionModal(realQi, answerId) {
  const q = questions[realQi];
  if (!q) return;
  _modalQid = String(q.id);
  const ov = _qModalEl();
  ov.hidden = false;
  document.documentElement.classList.add('qm-lock');
  renderBoard();
  const body = ov.querySelector('.qm-body');
  ov.scrollTop = 0;
  if (answerId) {
    const el = body.querySelector('[data-answer-id="' + CSS.escape(String(answerId)) + '"]');
    if (el) setTimeout(() => {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.remove('act-flash'); void el.offsetWidth; el.classList.add('act-flash');
    }, 60);
  }
}

function openQuestionById(id, answerId) {
  const i = questions.findIndex(q => String(q.id) === String(id));
  if (i >= 0) openQuestionModal(i, answerId);
  return i >= 0;
}
window.openQuestionById = openQuestionById;

function closeQuestionModal() {
  const ov = document.getElementById('qmodal');
  _modalQid = null;
  if (ov) { ov.hidden = true; ov.querySelector('.qm-body').innerHTML = ''; }
  document.documentElement.classList.remove('qm-lock');
  renderBoard();
}

// Copy link: адрес, который сразу открывает этот вопрос.
document.addEventListener('click', e => {
  const b = e.target.closest('[data-copy-q]');
  if (!b) return;
  const url = location.origin + '/?q=' + encodeURIComponent(b.getAttribute('data-copy-q'));
  const done = () => { b.classList.add('copied'); b.title = 'Link copied'; setTimeout(() => { b.classList.remove('copied'); b.title = 'Copy link'; }, 1600); };
  if (navigator.clipboard) navigator.clipboard.writeText(url).then(done, () => prompt('Copy this link:', url));
  else prompt('Copy this link:', url);
});

// Ссылка /?q=ID: как только вопросы загрузились, открываем Board и вопрос.
function _tryDeepQuestion() {
  if (!_deepQ || _deepQDone || !questions.length) return;
  const i = questions.findIndex(q => String(q.id) === _deepQ);
  _deepQDone = true;
  if (i < 0) return;
  if (typeof showPage === 'function') { try { showPage('board'); } catch (e) {} }
  setTimeout(() => openQuestionModal(i), 50);
}

// Popular tags в боковой панели Board: считаются по всем вопросам, топ-10.
// Клик ставит поиск по тегу (#tag), повторный клик снимает.
function renderPopularTags() {
  const box = document.getElementById('bd-tags');
  const card = document.getElementById('bd-tags-card');
  if (!box || !card) return;
  const cnt = {};
  questions.forEach(q => (q.tags || []).forEach(t => {
    const k = String(t).toLowerCase();
    cnt[k] = (cnt[k] || 0) + 1;
  }));
  const top = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a] || a.localeCompare(b)).slice(0, 10);
  card.hidden = !top.length;
  box.innerHTML = top.map(t =>
    `<button type="button" class="bd-tag${boardSearch === '#' + t ? ' on' : ''}" data-bd-tag="${escHtml(t)}">#${escHtml(t)}<em>${cnt[t]}</em></button>`
  ).join('');
}

document.addEventListener('click', function (e) {
  const b = e.target.closest('[data-bd-tag]');
  if (!b) return;
  const t = '#' + b.getAttribute('data-bd-tag');
  if (boardSearch === t) { clearSearch(); return; }
  const inp = document.getElementById('board-search');
  if (inp) inp.value = t;
  setBoardSearch(t);
});

function toggleAnswers(qi) {
  const q = questions[qi];
  if (!q) return;
  const id = String(q.id);
  if (_boardOpen.has(id)) { _boardOpen.delete(id); q.open = false; }
  else { _boardOpen.add(id); q.open = true; }
  renderBoard();
}
// Старое имя оставлено: его могут звать другие места. Теперь то же, что раскрыть.
function toggleAnswerForm(qi) {
  const q = questions[qi];
  if (!q) return;
  if (!_boardOpen.has(String(q.id))) toggleAnswers(qi);
}

// Клик по пустому месту карточки тоже раскрывает вопрос. Кнопки, ссылки,
// теги, ник автора, опрос и сама ветка ответов живут своей жизнью.
document.addEventListener('click', function (e) {
  const card = e.target.closest('#questions-list .qc2');
  if (!card) return;
  if (e.target.closest('button, a, input, textarea, select, label, .q-tag, [data-profile], .answers-section, .qc2-poll, .poll, .poll-section, [onclick]')) return;
  if (window.getSelection && String(window.getSelection()).length) return;   // выделяли текст
  const qi = Number(card.dataset.qi);
  if (isFinite(qi)) toggleAnswers(qi);
});

document.addEventListener('click', function(e) {
  const btn = e.target.closest('[data-delete-qi]');
  if (!btn) return;
  const qi = parseInt(btn.getAttribute('data-delete-qi'));
  const aid = btn.getAttribute('data-delete-aid');
  deleteAnswer(qi, aid);
});

// Marks the answer that helped. Permanent on purpose: a changeable choice
// would grant REP twice, and taking it back from someone already credited is
// worse than living with a mistake.
async function acceptAnswer(questionId, answerId) {
  if (!confirm('Accept this answer? This cannot be undone, and the author receives REP for it.')) return;
  try {
    const res = await fetch(`${WORKER_URL}/answer/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questionId, answerId, ...(await signAction('answer/accept', questionId + ':' + answerId)) }),
    });
    if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || 'Failed'); }
    const q = questions.find(x => x.id === questionId);
    if (q) { q.chosenAnswerId = answerId; q.status = 'answered'; }
    renderBoard();
  } catch (e) {
    alert('Could not accept: ' + e.message);
  }
}

async function deleteAnswer(qi, aid) {
  if (!confirm('Delete your answer? This cannot be undone.')) return;
  const q = questions[qi];
  const answerIdx = q.answers.findIndex(a => a.id === aid);
  if (answerIdx === -1) return;
  try {
    const res = await fetch(`${WORKER_URL}/answer/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Подпись привязана и к вопросу, и к конкретному ответу: подписав
      // удаление одного, нельзя удалить соседний.
      body: JSON.stringify({ questionId: q.id, answerId: aid, ...(await signAction('answer/delete', q.id + ':' + aid)) }),
    });
    if (!res.ok) { const e = await res.json(); throw new Error(e.error || 'Failed'); }
    questions[qi].answers.splice(answerIdx, 1);
    renderBoard();
  } catch(e) {
    alert('Failed to delete: ' + e.message);
  }
}

// ─── BOARD ANSWER REPLY ───────────────────────────────────────
window._boardReplyTo = {};

window.setBoardReply = function(qi, answerId, author, text) {
  window._boardReplyTo[qi] = { answerId, author, text };
  const block = document.getElementById('board-reply-block-' + qi);
  if (block) {
    block.style.display = 'flex';
    const nameEl = block.querySelector('.board-reply-author');
    const textEl = block.querySelector('.board-reply-text');
    if (nameEl) nameEl.textContent = author;
    if (textEl) textEl.textContent = text.slice(0, 80) + (text.length > 80 ? '...' : '');
    const textarea = document.getElementById('atext-' + qi);
    if (textarea) textarea.focus();
  }
};

window.clearBoardReply = function(qi) {
  delete window._boardReplyTo[qi];
  const block = document.getElementById('board-reply-block-' + qi);
  if (block) block.style.display = 'none';
};

// Клик по тегу. Раньше тег подставлялся прямо в inline onclick - строковая
// подстановка в JS-контекст, которую нельзя экранировать HTML-эскейпом.
document.addEventListener('click', function(e) {
  const tagEl = e.target.closest('[data-q-tag]');
  if (!tagEl) return;
  setBoardSearch('#' + tagEl.getAttribute('data-q-tag'));
});

document.addEventListener('click', function(e) {
  const btn = e.target.closest('[data-board-reply-qi]');
  if (!btn) return;
  const qi = btn.getAttribute('data-board-reply-qi');
  window.setBoardReply(qi, btn.getAttribute('data-board-reply-id'), btn.getAttribute('data-board-reply-author'), btn.getAttribute('data-board-reply-text'));
});

// Posting guard by question id: the wallet signature takes seconds, and a
// second click during it used to send the same answer twice.
const _answerPosting = new Set();

async function submitAnswer(qi) {
  const field = document.getElementById('atext-' + qi);
  const text = field ? field.value.trim() : '';
  if (!text) { alert('Please write your answer first.'); return; }
  if (!globalWalletAddress) { alert('Connect wallet to answer'); return; }
  const wallet = globalWalletAddress;
  const q = questions[qi];
  if (!q) return;
  const qid = String(q.id);
  if (_answerPosting.has(qid)) return;
  // Anti-spam: max 3 answers per question per day per wallet
  const today = new Date().toISOString().slice(0, 10);
  const todayAnswers = q.answers.filter(a => a.wallet === wallet && a.createdAt && new Date(a.createdAt * 1000).toISOString().slice(0, 10) === today);
  if (todayAnswers.length >= 3) { alert('You can only post 3 answers per question per day.'); return; }
  const replyTo = window._boardReplyTo[qi] || null;
  const btn = document.querySelector('#aform-' + qi + ' .btn-primary');
  _answerPosting.add(qid);
  if (btn) { btn.disabled = true; btn.textContent = 'Posting...'; }
  try {
    // Подпись покрывает и хеш текста с цитатой (SEC-07): перехваченная
    // подпись не годится для другого содержимого.
    const replyObj = replyTo ? { answerId: replyTo.answerId, author: replyTo.author, text: replyTo.text.slice(0,80) } : null;
    const signed = await signAction('answer', q.id, await contentHash(answerContent({ text, replyTo: replyObj })));
    const res = await fetch(`${WORKER_URL}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questionId: q.id, text, replyTo: replyObj, ...signed }),
    });
    if (!res.ok) throw new Error('Failed to post answer');
    const data = await res.json();
    questions[qi].answers.push({
      id: data.answerId,
      alias: 'Anonymous#' + wallet.slice(-4).toUpperCase(),
      isAdmin: false, wallet, text, votes: 0, voted: false,
      createdAt: Math.floor(Date.now() / 1000),
      replyTo: replyObj,
    });
    questions[qi].formOpen = false;
    questions[qi].open = true;
    // renderBoard() saves every textarea into _boardDrafts before it redraws.
    // The field still held the posted text, so deleting the draft alone was
    // not enough: it was saved back and reappeared under the new answer.
    document.querySelectorAll('textarea[id="atext-' + qi + '"]').forEach(t => { t.value = ''; });
    delete _boardDrafts[qid];
    window.clearBoardReply(qi);
    renderBoard();
  } catch(e) {
    alert('Failed to post answer: ' + e.message);
  } finally {
    _answerPosting.delete(qid);
    const b = document.querySelector('#aform-' + qi + ' .btn-primary');
    if (b) { b.disabled = false; b.textContent = 'Post Answer'; }
  }
}

async function voteQuestion(qi) {
  const q = questions[qi];
  if (q.voted) return;
  if (q._voting) return; // guard against double-click
  const _wallet = globalWalletAddress || connectedAddress;
  if (!_wallet) { alert('Connect wallet to vote'); return; }
  q._voting = true;

  // Optimistic update
  q.votes++; q.voted = true;
  const votedQ = JSON.parse(localStorage.getItem('voted_questions') || '{}');
  votedQ[q.id] = true;
  localStorage.setItem('voted_questions', JSON.stringify(votedQ));
  renderBoard();

  // Helper to undo the optimistic vote
  const rollback = () => {
    q.votes = Math.max(0, q.votes - 1); q.voted = false;
    const v = JSON.parse(localStorage.getItem('voted_questions') || '{}');
    delete v[q.id]; localStorage.setItem('voted_questions', JSON.stringify(v));
    renderBoard();
  };

  // Sync to worker - only keep the vote if the server confirms it
  try {
    const res = await fetch(`${WORKER_URL}/question-vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questionId: q.id, ...(await voteSession()) }),
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) { q._voting = false; return; } // confirmed
    // Server rejected - read reason
    let err = {}; try { err = await res.json(); } catch(e) {}
    q._voting = false;
    if (err.error === 'Already voted') return; // already counted on server - keep voted state
    rollback();
    if (err.error === 'Cannot vote your own question') alert('You cannot vote your own question');
    else alert('Your vote could not be submitted. Please try again.');
  } catch(e) {
    // Network failure - vote did NOT reach the server
    q._voting = false;
    rollback();
    alert('Your vote could not be submitted (network issue). Please try again.');
  }
}

async function voteAnswer(qi, ai) {
  const answer = questions[qi].answers[ai];
  if (answer.voted) return;
  if (answer._voting) return; // guard against double-click
  if (!(globalWalletAddress || connectedAddress)) { alert('Connect wallet to vote'); return; }
  answer._voting = true;

  // Optimistic update
  answer.votes++; answer.voted = true;
  const votedA = JSON.parse(localStorage.getItem('voted_answers') || '{}');
  votedA[answer.id] = true;
  localStorage.setItem('voted_answers', JSON.stringify(votedA));
  renderBoard();

  const rollback = () => {
    answer.votes = Math.max(0, answer.votes - 1); answer.voted = false;
    const v = JSON.parse(localStorage.getItem('voted_answers') || '{}');
    delete v[answer.id]; localStorage.setItem('voted_answers', JSON.stringify(v));
    renderBoard();
  };

  // Persist to worker - only keep if confirmed
  try {
    const res = await fetch(`${WORKER_URL}/vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questionId: questions[qi].id, answerId: answer.id, ...(await voteSession()) }),
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) { answer._voting = false; return; }
    let err = {}; try { err = await res.json(); } catch(e) {}
    answer._voting = false;
    if (err.error === 'Already voted') return; // already on server
    rollback();
    if (err.error === 'Cannot vote your own answer') alert('You cannot vote your own answer');
    else alert('Your vote could not be submitted. Please try again.');
  } catch(e) {
    answer._voting = false;
    rollback();
    alert('Your vote could not be submitted (network issue). Please try again.');
  }
}

