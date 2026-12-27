import { studio } from './studio.js';
// Mobile-first client, no build step. All dynamic text goes through textContent
// (never innerHTML), so chat messages and names cannot inject markup.
const MATCH = 'demo';
const FEED_LIMIT = 60;
const wide = matchMedia('(min-width: 900px)'); // the sidebar is visible
const $ = (selector) => document.querySelector(selector);

const h = (tag, attrs = {}, ...children) => {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs))
    if (value !== null && value !== undefined) el.setAttribute(key, value);
  el.append(...children.filter((c) => c !== null && c !== undefined && c !== ''));
  return el;
};

try {
  localStorage.removeItem('session');
} catch {}
let session = null;
let lastSeq = 0;
let open = null;
let current = null; // latest ball
let thisOver = [];
let myPicks = [];
const chatSeen = new Set();

async function api(path, { body, method = body ? 'POST' : 'GET' } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        'X-Krikbuzz': 'browser',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('You are offline. Try again when you are connected.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && session && !path.startsWith('/auth/')) setSession(null);
    throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
  }
  return data;
}

// ---- live score and feed ------------------------------------------------------
const badgeFor = (b) => {
  if (b.isWicket) return ['W', 'out'];
  if (b.extraType)
    return [`${b.totalRuns}${{ wide: 'wd', noball: 'nb', legbye: 'lb', bye: 'b' }[b.extraType]}`, ''];
  return [String(b.runsOffBat), b.runsOffBat === 4 ? 'four' : b.runsOffBat === 6 ? 'six' : ''];
};
const badge = (b, tag = 'span') => {
  const [text, kind] = badgeFor(b);
  return h(tag, { class: `badge ${kind}` }, text);
};

function renderCrease(c) {
  if (!c) return;
  const rate = (runs, balls) => (balls ? ((runs * 100) / balls).toFixed(1) : '0.0');
  const w = c.bowler;
  $('#crease').replaceChildren(
    table(
      'Batters at the crease',
      ['Batter', 'R', 'B', '4s', '6s', 'SR'],
      c.batters.map((p) => [
        `${p.name}${p.onStrike ? ' *' : ''}`,
        p.runs,
        p.balls,
        p.fours,
        p.sixes,
        rate(p.runs, p.balls),
      ]),
    ),
    table(
      'Current bowler',
      ['Bowler', 'O', 'R', 'W', 'Econ'],
      [[w.name, w.overs, w.runs, w.wickets, w.economy.toFixed(2)]],
    ),
  );
  $('#crease').hidden = false;
}

function renderScore(b) {
  const s = b.score;
  $('#team').textContent =
    (b.superOver ? 'Super Over ' + b.superOver + ' · ' : '') + `${b.battingTeam} vs ${b.bowlingTeam}`;
  $('#batName').textContent = b.battingTeam;
  $('#runs').textContent = `${s.runs}/${s.wickets}`;
  $('#overs').textContent = `(${s.overs} ov)`;
  $('#firstRow').hidden = !b.firstInnings;
  if (b.firstInnings) {
    $('#firstName').textContent = b.bowlingTeam;
    $('#firstScore').textContent = `${b.firstInnings.runs}/${b.firstInnings.wickets} (${b.firstInnings.overs} ov)`;
  }
  const parts = [`CRR ${s.runRate.toFixed(2)}`];
  if (s.target) {
    const [overs, balls] = s.overs.split('.').map(Number);
    const left = (b.superOver ? 6 : 120) - (overs * 6 + balls);
    const need = s.target - s.runs;
    if (need > 0 && left > 0)
      parts.push(`RRR ${((need * 6) / left).toFixed(2)}`, `Need ${need} from ${left} balls`);
  }
  if (b.nextFreeHit) parts.unshift('FREE HIT NEXT');
  $('#meta').textContent = b.tied
    ? 'Scores level · Super Over next'
    : (b.result ?? (b.inningsEnd ? 'Innings break' : parts.join('  •  ')));
  $('#thisOver').replaceChildren(...thisOver.map((ball) => badge(ball, 'li')));
  renderCrease(b.crease);
}

function addBall(b) {
  if (b.seq <= lastSeq) return; // duplicate
  lastSeq = b.seq;
  if (!current || current.game !== b.game || current.innings !== b.innings || current.over !== b.over)
    thisOver = [];
  thisOver.push(b);
  current = b;
  tools.ball(b);

  $('#feed').prepend(
    h(
      'li',
      { id: `ball-${b.seq}` },
      h(
        'span',
        { class: 'ball-no' },
        h('span', { class: 'over-label' }, b.label + (b.freeHit ? ' FH' : '')),
        badge(b),
      ),
      h(
        'span',
        { class: 'line' },
        h('span', { class: 'text' }, b.commentary),
        b.ai ? h('span', { class: 'tag' }, 'AI') : null,
      ),
    ),
  );
  if (b.overEnd) {
    $('#feed').prepend(
      h(
        'li',
        { class: 'over-end' },
        h('b', {}, `End of over ${b.over}`),
        h('span', {}, `${b.overRuns} runs`),
        h('span', {}, `${b.battingTeam} ${b.score.runs}/${b.score.wickets}`),
      ),
    );
  }
  while ($('#feed').children.length > FEED_LIMIT) $('#feed').lastChild.remove();
  $('#feedState').hidden = true;
  renderScore(b);
  setOpenOver(b.openOver);

  const fresh = Date.now() - b.at < 5000;
  if (fresh && (b.isWicket || b.runsOffBat >= 4 || b.inningsEnd)) {
    $('#announce').textContent = `${b.commentary} ${b.battingTeam} ${b.score.runs} for ${b.score.wickets}.`;
  }
  if (fresh && !$('#panel-card').hidden && (b.overEnd || b.isWicket || b.inningsEnd)) loadCard();
}

function setCommentary({ seq, text }) {
  const row = document.getElementById(`ball-${seq}`);
  if (!row) return;
  const cell = row.lastElementChild;
  cell.replaceChildren(h('span', { class: 'text' }, text), h('span', { class: 'tag' }, 'AI'));
}

function addSummary(s) {
  const id = `sum-${s.game}-${s.innings}`;
  if (document.getElementById(id)) return;
  $('#summaries').prepend(
    h(
      'div',
      { class: 'box', id },
      h('h2', {}, s.headline),
      h('ul', {}, ...s.highlights.map((line) => h('li', {}, line))),
    ),
  );
  while ($('#summaries').children.length > 1) $('#summaries').lastChild.remove();
}

// ---- WebSocket with resume ----------------------------------------------------
let retry = 0;
async function connect() {
  try {
    if (!lastSeq) {
      const { match } = await api(`/matches/${MATCH}`);
      lastSeq = Math.max(0, match.lastSeq - 30); // replay enough to fill the feed
      setOpenOver(match.openOver);
      if (!match.lastSeq) $('#team').textContent = match.title;
    }
  } catch (err) {
    return reconnect(err.message);
  }
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${scheme}://${location.host}/ws?matchId=${MATCH}&since=${lastSeq}`);
  ws.onopen = () => {
    retry = 0;
    $('#conn').textContent = '● Live';
    loadChat(); // pick up messages sent while we were away (duplicates are ignored)
  };
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.type === 'hello') tools.hello(msg.lastSeq);
    if (msg.type === 'hello' && msg.reset) {
      lastSeq = msg.lastSeq;
      current = null;
      $('#feed').replaceChildren();
    }
    if (msg.type === 'ball') addBall(msg);
    if (msg.type === 'commentary') setCommentary(msg);
    if (msg.type === 'chat') addChat(msg);
    if (msg.type === 'summary') addSummary(msg);
    // Spread the refreshes so every phone does not hit the server in the same instant.
    if (msg.type === 'over' && (!$('#panel-predict').hidden || wide.matches))
      setTimeout(refreshPredictions, 300 + Math.random() * 2000);
  };
  ws.onclose = () => reconnect('Connection lost');
}

let retryTimer;
function reconnect() {
  $('#conn').textContent = navigator.onLine ? '○ Reconnecting…' : '○ Offline';
  clearTimeout(retryTimer);
  const delay = Math.min(10_000, 500 * 2 ** retry++) + Math.random() * 500;
  retryTimer = setTimeout(connect, delay);
}

// ---- scorecard ----------------------------------------------------------------
const table = (caption, head, rows) =>
  h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      {},
      h('caption', { class: 'sr' }, caption),
      h('thead', {}, h('tr', {}, ...head.map((c) => h('th', { scope: 'col' }, c)))),
      h(
        'tbody',
        {},
        ...rows.map((r) => h('tr', {}, ...r.map((c) => h('td', {}, c instanceof Node ? c : String(c))))),
      ),
    ),
  );

async function loadCard() {
  try {
    const { innings } = await api(`/matches/${MATCH}/scorecard`);
    if (!innings.length) return $('#card').replaceChildren(h('p', { class: 'state' }, 'No balls bowled yet.'));
    $('#card').replaceChildren(
      ...innings.toReversed().flatMap((c) => [
        h(
          'h2',
          {},
          (c.innings > 2 ? 'Super Over ' + Math.floor((c.innings - 1) / 2) + ' · ' : '') +
            `${c.battingTeam} ${c.runs}/${c.wickets} (${c.oversText} ov)`,
        ),
        table(
          `${c.battingTeam} batting`,
          ['Batter', 'R', 'B', '4s', '6s'],
          c.batting.map((p) => [
            h('span', {}, p.name, h('small', {}, p.out ?? 'not out')),
            p.runs,
            p.balls,
            p.fours,
            p.sixes,
          ]),
        ),
        h(
          'p',
          { class: 'hint' },
          `Extras ${c.extras.total} (wd ${c.extras.wide}, nb ${c.extras.noball}, lb ${c.extras.legbye}, b ${c.extras.bye})`,
        ),
        table(
          `${c.bowlingTeam} bowling`,
          ['Bowler', 'O', 'R', 'W', 'Econ'],
          c.bowling.map((p) => [p.name, p.overs, p.runs, p.wickets, p.economy.toFixed(2)]),
        ),
      ]),
    );
  } catch (err) {
    $('#card').replaceChildren(h('p', { class: 'state error' }, err.message));
  }
}

// ---- predictions --------------------------------------------------------------
const sameOver = (a, b) => a && b && a.game === b.game && a.innings === b.innings && a.over === b.over;

function setOpenOver(next) {
  if (!next || sameOver(open, next)) return;
  open = next;
  renderPredict();
}

function renderPredict() {
  if (!open) return;
  $('#openOver').textContent = `Predict game ${open.game}, innings ${open.innings}, over ${open.over}`;
  const pick = myPicks.find((p) => sameOver(p, open));
  for (const button of document.querySelectorAll('[data-bucket]')) {
    button.disabled = Boolean(pick);
    button.setAttribute('aria-pressed', String(pick?.bucket === button.dataset.bucket));
  }
  $('#predictMsg').className = 'msg';
  $('#predictMsg').textContent = pick ? `Locked in: ${pick.bucket} runs.` : session ? '' : 'Log in to predict.';
}

async function refreshPredictions() {
  try {
    const [{ leaderboard }, mine] = await Promise.all([
      api(`/matches/${MATCH}/leaderboard`),
      session ? api(`/matches/${MATCH}/predictions/me`) : { predictions: [] },
    ]);
    myPicks = mine.predictions;
    $('#sideBoard').replaceChildren(
      ...(leaderboard.length
        ? leaderboard
            .slice(0, 5)
            .map((r) => h('li', {}, h('span', {}, `${r.rank}. ${r.name}`), h('b', {}, `${r.points} pts`)))
        : [h('li', {}, 'No predictions yet.')]),
    );
    $('#board').replaceChildren(
      ...(leaderboard.length
        ? leaderboard.map((r) => h('li', {}, h('span', {}, `${r.rank}. ${r.name}`), h('b', {}, `${r.points} pts`)))
        : [h('li', {}, 'No predictions yet. Be the first.')]),
    );
    $('#mine').replaceChildren(
      ...(myPicks.length
        ? myPicks
            .slice(0, 5)
            .map((p) =>
              h(
                'li',
                {},
                h('span', {}, `Inn ${p.innings}, over ${p.over}: ${p.bucket}`),
                h('b', {}, p.status === 'scored' ? `${p.actualRuns} runs · +${p.points}` : p.status),
              ),
            )
        : [h('li', {}, session ? 'No picks yet.' : 'Log in to see your picks.')]),
    );
    renderPredict();
  } catch (err) {
    $('#board').replaceChildren(h('li', {}, err.message));
  }
}

for (const button of document.querySelectorAll('[data-bucket]')) {
  button.addEventListener('click', async () => {
    if (!session) return openAuth();
    if (!open) return;
    const target = open;
    try {
      await api(`/matches/${MATCH}/predictions`, {
        body: { innings: target.innings, over: target.over, bucket: button.dataset.bucket },
      });
      await refreshPredictions();
    } catch (err) {
      await refreshPredictions();
      $('#predictMsg').className = 'msg error';
      $('#predictMsg').textContent = err.message;
    }
  });
}

// ---- chat ---------------------------------------------------------------------
function addChat(m) {
  if (chatSeen.has(m.id)) return;
  chatSeen.add(m.id);
  const list = $('#chat');
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  list.append(h('li', {}, h('b', {}, m.name), h('span', {}, m.text)));
  while (list.children.length > 100) list.firstChild.remove();
  if (atBottom) list.scrollTop = list.scrollHeight;
  $('#chatState').hidden = true;
}

async function loadChat() {
  try {
    const { messages } = await api(`/matches/${MATCH}/chat`);
    messages.forEach(addChat);
    $('#chatState').hidden = chatSeen.size > 0;
    $('#chatState').textContent = 'No messages yet. Start the chat.';
    $('#chat').scrollTop = $('#chat').scrollHeight;
  } catch (err) {
    $('#chatState').textContent = err.message;
    $('#chatState').className = 'state error';
  }
}

$('#chatForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!session) return openAuth();
  const input = $('#chatText');
  $('#chatMsg').textContent = '';
  try {
    const { message } = await api(`/matches/${MATCH}/chat`, { body: { text: input.value } });
    addChat(message);
    input.value = '';
  } catch (err) {
    $('#chatMsg').className = 'msg error';
    $('#chatMsg').textContent = err.message;
  }
});

// ---- ask the match (text and voice) --------------------------------------------
async function askMatch(question, speak = false) {
  if (!session) return openAuth();
  const answer = h('p', {}, 'Checking the match data…');
  $('#answers').prepend(h('div', { class: 'box' }, h('h2', {}, question), answer));
  try {
    const res = await api(`/matches/${MATCH}/ask`, { body: { question } });
    answer.textContent = res.answer;
    const ev = res.evidence;
    if (ev)
      answer.after(
        h(
          'details',
          { class: 'hint' },
          h('summary', {}, 'Match data · Game ' + ev.game + ' · #' + ev.first + '–' + ev.last),
          ...ev.checkpoints.map((b) =>
            h(
              'p',
              {},
              '#' + b.seq + ' · Innings ' + b.innings + ' · ' + b.overs + ' overs · ' + b.runs + '/' + b.wickets,
            ),
          ),
        ),
      );
    if (res.providerAvailable === false)
      answer.after(h('small', { class: 'hint' }, 'AI provider unavailable · Match data mode'));
    if (speak && window.speechSynthesis) speechSynthesis.speak(new SpeechSynthesisUtterance(res.answer));
  } catch (err) {
    answer.textContent = err.message;
    answer.className = 'msg error';
  }
}
$('#askForm').addEventListener('submit', (event) => {
  event.preventDefault();
  askMatch($('#askText').value.trim());
  $('#askText').value = '';
});
for (const chip of document.querySelectorAll('.chips button'))
  chip.addEventListener('click', () => askMatch(chip.textContent));

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (Recognition) {
  const button = $('#voice');
  button.hidden = false;
  button.addEventListener('click', () => {
    if (!session) return openAuth();
    const rec = new Recognition();
    rec.lang = 'en-IN';
    button.disabled = true;
    $('#askText').placeholder = 'Listening…';
    rec.onresult = (e) => askMatch(e.results[0][0].transcript, true);
    rec.onerror = () => {
      $('#askText').placeholder = 'Could not hear you. Type instead.';
    };
    rec.onend = () => {
      button.disabled = false;
    };
    rec.start();
  });
}

// ---- account ------------------------------------------------------------------
let signup = false;
const dialog = $('#authDialog');
function openAuth() {
  $('#authMsg').textContent = '';
  dialog.showModal();
}
function setSession(next) {
  session = next;
  tools.account();

  $('#account').textContent = next ? `Log out (${next.user.name})` : 'Log in';
  myPicks = [];
  refreshPredictions();
}
$('#account').addEventListener('click', async () => {
  if (!session) return openAuth();
  try {
    await api('/auth/logout', { body: {} });
    setSession(null);
  } catch (e) {
    if (e.status === 401) setSession(null);
    else alert('Logout could not be confirmed. Please retry.');
  }
});
$('#authClose').addEventListener('click', () => dialog.close());
$('#authSwitch').addEventListener('click', () => {
  signup = !signup;
  $('#authTitle').textContent = signup ? 'Create account' : 'Log in';
  $('#authSwitch').textContent = signup ? 'Have an account? Log in' : 'New here? Create an account';
  $('#nameRow').hidden = !signup;
  $('#nameRow input').required = signup;
  $('#authForm input[type=password]').minLength = signup ? 8 : 6;
});
$('#authForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const body = Object.fromEntries(new FormData(event.target));
  try {
    setSession(await api(`/auth/${signup ? 'signup' : 'login'}`, { body }));
    event.target.reset();
    dialog.close();
  } catch (err) {
    $('#authMsg').className = 'msg error';
    $('#authMsg').textContent = err.message;
  }
});

// ---- tabs (arrow keys move between them) ----------------------------------------
const tabs = [...document.querySelectorAll('[role=tab]')];
function selectTab(tab) {
  tools.tab(tab.id);
  for (const t of tabs) {
    const active = t === tab;
    t.setAttribute('aria-selected', String(active));
    t.tabIndex = active ? 0 : -1;
    document.getElementById(t.getAttribute('aria-controls')).hidden = !active;
  }
  if (tab.id === 'tab-card') loadCard();
  if (tab.id === 'tab-predict') refreshPredictions();
  if (tab.id === 'tab-chat') $('#chat').scrollTop = $('#chat').scrollHeight;
}
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const next = tabs[(i + step + tabs.length) % tabs.length];
    next.focus();
    selectTab(next);
  });
});

// ---- PWA and wicket notifications -----------------------------------------------
async function setupPwa() {
  if (!('serviceWorker' in navigator)) return;
  await navigator.serviceWorker.register('/sw.js');
  if (!('PushManager' in window)) return;
  const registration = await navigator.serviceWorker.ready;
  const button = $('#push');
  let subscription = await registration.pushManager.getSubscription();
  const test = $('#testPush'),
    status = $('#pushStatus');
  let pending, timeout;
  navigator.serviceWorker.addEventListener('message', ({ data }) => {
    if (!pending || data?.testId !== pending) return;
    clearTimeout(timeout);
    pending = null;
    status.textContent = 'Confirmed · This browser displayed the test notification.';
    test.disabled = false;
  });
  test.onclick = async () => {
    const id = (pending = crypto.randomUUID());
    test.disabled = true;
    status.textContent = 'Sending test…';
    try {
      await api('/matches/' + MATCH + '/push/test', { body: { subscription: subscription.toJSON(), id } });
      if (pending !== id) return;
      status.textContent = 'Accepted by push service. Waiting for this browser…';
      timeout = setTimeout(() => {
        status.textContent = 'No browser confirmation yet. Check notification permissions.';
        test.disabled = false;
      }, 18000);
    } catch (e) {
      status.textContent = e.message;
      test.disabled = false;
    }
  };
  const label = () => {
    test.hidden = !subscription;
    button.textContent = subscription ? 'Stop wicket notifications' : 'Notify me about wickets';
  };
  label();
  button.hidden = false;
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      if (subscription) {
        await api(`/matches/${MATCH}/push`, { method: 'DELETE', body: { endpoint: subscription.endpoint } });
        await subscription.unsubscribe();
        subscription = null;
        pending = null;
        clearTimeout(timeout);
        test.disabled = false;
        status.textContent = '';
      } else {
        const { vapidPublicKey } = await api('/config');
        const raw = atob(vapidPublicKey.replace(/-/g, '+').replace(/_/g, '/'));
        const fresh = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)),
        });
        await api(`/matches/${MATCH}/push`, { body: fresh.toJSON() });
        subscription = fresh;
      }
      label();
    } catch {
      button.textContent = 'Notifications are blocked or unavailable';
    } finally {
      button.disabled = false;
    }
  });
}

addEventListener('offline', () => {
  $('#conn').textContent = '○ Offline';
});
addEventListener('online', () => {
  $('#conn').textContent = '○ Reconnecting…';
});

const tools = studio({ $, h, api, session: () => session });
api('/auth/me')
  .then((data) => {
    if (!session) setSession(data);
  })
  .catch(() => {
    if (!session) setSession(null);
  });
connect();
api(`/matches/${MATCH}/summaries`)
  .then(({ summaries }) => summaries[0] && addSummary(summaries[0]))
  .catch(() => {});
loadCard(); // also warms the offline copy
setupPwa().catch(() => {});
