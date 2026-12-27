export function studio({ $, h, api, session }) {
  let catchup = Infinity;
  const el = (id) => $('#' + id);
  const history = new Map();
  let replayBalls = [],
    live,
    active = '',
    index = 0,
    timer,
    frames = [],
    request = 0;
  function plot(series, max, caption) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 400 130');
    svg.setAttribute('class', 'plot');
    svg.setAttribute('aria-label', caption);
    svg.setAttribute('role', 'img');
    const draw = (kind, attrs) => {
      const node = document.createElementNS(svg.namespaceURI, kind);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      svg.append(node);
      return node;
    };
    for (const y of [0, 55, 110]) {
      draw('line', { x1: 40, x2: 395, y1: y + 7, y2: y + 7, stroke: 'var(--line)' });
      draw('text', { x: 2, y: y + 12, fill: 'currentColor', 'font-size': 11 }).textContent =
        Math.round(max * (1 - y / 110) * 10) / 10;
    }
    const count = Math.max(1, ...series.map((a) => a.length - 1));
    series.forEach((a, j) => {
      if (!a.length) return;
      const points = a.map((n, i) => [40 + (i * 350) / count, 117 - (110 * n) / max]);
      const stroke = ['#3984ee', '#e39615'][j];
      draw('polyline', { points: points.join(' '), stroke, fill: 'none', 'stroke-width': 2.5 });
      const [cx, cy] = points.at(-1);
      draw('circle', { cx, cy, r: 4, fill: stroke });
    });
    return h('div', {}, svg, h('small', { class: 'hint' }, caption));
  }
  function insights() {
    const balls = history.get(live?.game);
    if (!balls?.length) return;
    const f = balls.at(-1).forecast;
    if (f) {
      el('odds').textContent = 'Mumbai ' + f.home + '% · Bengaluru ' + f.away + '% · Tie ' + f.tie + '%';
      el('trend').replaceChildren(
        plot(
          ['home', 'away'].map((k) => balls.filter((b) => b.forecast).map((b) => b.forecast[k])),
          100,
          'Win % by delivery · Blue Mumbai / Gold Bengaluru',
        ),
      );
    }
    analytics(balls);
  }
  async function fetchGame(game) {
    const data = await api('/matches/demo/history/' + game);
    const tail = (history.get(game) || []).filter((b) => b.seq > data.balls.at(-1).seq);
    history.set(game, data.balls.concat(tail));
  }
  function pause() {
    clearInterval(timer);
    timer = null;
    el('play').textContent = 'Play';
  }
  function show(n) {
    index = Math.min(frames.length - 1, Math.max(0, n));
    const b = frames[index];
    el('seek').value = Math.max(index, 0);
    el('frame').textContent = b
      ? (b.superOver ? 'Super Over ' + b.superOver + ' · ' : '') +
        b.battingTeam +
        ' · ' +
        b.score.runs +
        '/' +
        b.score.wickets +
        ' (' +
        b.score.overs +
        ') · #' +
        b.seq +
        ' — ' +
        b.commentary +
        (b.result ? ' · ' + b.result : '')
      : 'No matching deliveries';
    el('snapshot').replaceChildren();
    if (b)
      for (const group of innings(replayBalls.filter((x) => x.seq <= b.seq)))
        el('snapshot').append(figures(group));
    if (index >= frames.length - 1) pause();
  }
  function filter() {
    pause();
    const mode = el('filter').selectedIndex;
    replayBalls = history.get(+el('games').value) || [];
    frames = replayBalls.filter((b) => [true, b.isWicket, b.runsOffBat === 4, b.runsOffBat === 6][mode]);
    el('seek').max = Math.max(0, frames.length - 1);
    show(0);
  }
  async function replay() {
    pause();
    const id = ++request;
    frames = [];
    show(0);
    el('frame').textContent = 'Loading game…';
    try {
      await fetchGame(+el('games').value);
      if (id === request) filter();
    } catch (e) {
      if (id === request) el('frame').textContent = e.message;
    }
  }
  el('games').onchange = replay;
  el('filter').onchange = filter;
  el('seek').oninput = (e) => {
    pause();
    show(+e.target.value);
  };
  el('prev').onclick = () => show(index - 1);
  el('next').onclick = () => show(index + 1);
  el('quick').onclick = () => el('tab-insights').click();
  el('back').onclick = () => el('tab-live').click();
  el('play').onclick = () => {
    if (timer) return pause();
    if (frames.length < 2) return;
    if (index === frames.length - 1) show(0);
    el('play').textContent = 'Pause';
    timer = setInterval(() => show(index + 1), 2500 / parseInt(el('speed').value));
  };
  el('speed').onchange = () => {
    if (timer) {
      pause();
      el('play').click();
    }
  };
  const innings = (balls) =>
    [...new Set(balls.map((b) => b.innings))]
      .map((i) => balls.filter((b) => b.innings === i))
      .filter((a) => a.length);
  function figures(group) {
    const last = group.at(-1),
      bat = new Map(),
      bowl = new Map(),
      stands = [],
      falls = [];
    let partnership = 0;
    for (const b of group) {
      for (const name of [b.striker, b.nonStriker]) if (!bat.has(name)) bat.set(name, [0, 0, 'not out']);
      const batter = bat.get(b.striker);
      batter[0] += b.runsOffBat;
      if (b.extraType !== 'wide') batter[1]++;
      if (!bowl.has(b.bowler)) bowl.set(b.bowler, [0, 0, 0]);
      const spell = bowl.get(b.bowler);
      spell[0] += Number(b.legal);
      spell[1] += ['bye', 'legbye'].includes(b.extraType) ? 0 : b.totalRuns;
      partnership += b.totalRuns;
      if (b.isWicket) {
        bat.get(b.playerOut)[2] = b.dismissal;
        if (b.dismissal !== 'run out') spell[2]++;
        falls.push(b.score.runs + '/' + b.score.wickets + ' (' + b.score.overs + ')');
        stands.push(partnership);
        partnership = 0;
      }
    }
    if (!last.isWicket || last.score.wickets < 10) stands.push(partnership);
    function table(labels, rows) {
      const row = (tag, values) => h('tr', {}, ...values.map((v) => h(tag, {}, v)));
      return h(
        'div',
        { class: 'table-wrap' },
        h('table', {}, h('thead', {}, row('th', labels)), h('tbody', {}, ...rows.map((r) => row('td', r)))),
      );
    }
    return h(
      'div',
      { class: 'box' },
      h(
        'h2',
        {},
        (last.superOver ? 'Super Over ' + last.superOver + ' · ' : '') +
          last.battingTeam +
          ' · ' +
          last.score.runs +
          '/' +
          last.score.wickets +
          ' (' +
          last.score.overs +
          ')',
      ),
      table(
        ['Batter', 'R', 'B', 'Status'],
        Array.from(bat, ([n, a]) => [n, ...a]),
      ),
      table(
        ['Bowler', 'O', 'R', 'W', 'Econ'],
        Array.from(bowl, ([n, [l, r, w]]) => [
          n,
          Math.floor(l / 6) + '.' + (l % 6),
          r,
          w,
          l ? ((6 * r) / l).toFixed(2) : '–',
        ]),
      ),
      h('p', {}, 'Partnerships in runs · ' + stands.join(' / ')),
      h('small', {}, 'Fall of wickets · ' + (falls.join(' · ') || 'None')),
    );
  }
  function analytics(balls) {
    const groups = innings(balls);
    const charts = [
      ['Score comparison', (b) => b.score.runs],
      ['Run rate', (b) => b.score.runRate],
      ['Runs per over', (b) => b.overRuns],
    ];
    const cards = charts.map(([name, get], i) => {
      const data = groups.slice(0, 2).map((a) => a.filter((b) => i !== 2 || b.overEnd || b === a.at(-1)).map(get));
      return h(
        'div',
        { class: 'box' },
        h('h2', {}, name),
        plot(
          data,
          Math.max(1, ...data.flat()),
          (i === 2 ? 'By over' : 'By delivery') + ' · Blue Mumbai / Gold Bengaluru',
        ),
      );
    });
    for (const a of groups) {
      const count = (fn) => a.filter(fn).length;
      const dots = count((b) => b.legal && !b.totalRuns),
        legal = count((b) => b.legal);
      const card = figures(a);
      card.firstChild.after(
        h(
          'p',
          {},
          count((b) => b.runsOffBat === 4) +
            ' fours · ' +
            count((b) => b.runsOffBat === 6) +
            ' sixes · ' +
            dots +
            ' dots (' +
            (legal ? Math.round((100 * dots) / legal) : 0) +
            '% of legal balls)',
        ),
      );
      cards.push(card);
    }
    el('stats').replaceChildren(...cards);
  }
  const synth = window.speechSynthesis;
  let listening = false;
  const player = new Audio();
  let useServer = false;
  function stream(b) {
    if (!listening) return;
    const lang = el('language').value;
    player.src = '/api/matches/demo/voice/' + lang + '/' + b.seq;
    player.playbackRate = parseFloat(el('rate').value);
    player
      .play()
      .then(() => {
        if (listening)
          el('speechStatus').textContent = lang === 'hi' ? 'हिन्दी · Server voice' : 'English · Server voice';
      })
      .catch((e) => {
        if (listening && e.name !== 'AbortError') stop('Audio unavailable. Check device settings and try again.');
      });
  }
  function stop(message = '') {
    listening = false;
    player.pause();
    synth?.cancel();
    el('listen').textContent = 'Listen live';
    el('listen').setAttribute('aria-pressed', 'false');
    el('speechStatus').textContent = message;
  }
  function speak(b) {
    if (!listening || !b) return;
    const hi = el('language').value === 'hi';
    const voices = synth?.getVoices() ?? [];
    const voice = voices.find((v) => v.lang.toLowerCase().startsWith(hi ? 'hi' : 'en'));
    if (!voice || useServer || !window.SpeechSynthesisUtterance) return stream(b);
    const event = b.isWicket
      ? 'विकेट! ' + b.playerOut + ' आउट'
      : b.extraType
        ? { wide: 'वाइड', noball: 'नो बॉल', legbye: 'लेग बाई', bye: 'बाई' }[b.extraType] +
          ' पर ' +
          b.totalRuns +
          ' रन'
        : { 0: 'कोई रन नहीं', 4: 'चौका!', 6: 'छक्का!' }[b.runsOffBat] || b.totalRuns + ' रन';
    const speech = new SpeechSynthesisUtterance(
      hi ? b.bowler + ' की गेंद, ' + b.striker + ', ' + event : b.commentary,
    );
    speech.lang = hi ? 'hi-IN' : 'en-IN';
    if (voice) speech.voice = voice;
    speech.rate = parseFloat(el('rate').value);
    speech.pitch = b.isWicket || b.runsOffBat === 6 ? 1.2 : 1;
    speech.onerror = (e) => {
      if (!['canceled', 'interrupted'].includes(e.error)) {
        useServer = true;
        stream(b);
      }
    };
    speech.onstart = () => {
      if (listening) el('speechStatus').textContent = voice.name + ' · ' + voice.lang;
    };
    if (synth.pending) synth.cancel();
    synth.speak(speech);
  }
  el('listen').onclick = () => {
    if (listening) return stop();
    useServer = false;
    listening = true;
    el('listen').textContent = 'Mute';
    el('listen').setAttribute('aria-pressed', 'true');
    speak(live);
  };
  el('language').onchange = () => {
    if (listening) {
      player.pause();
      synth?.cancel();
      useServer = false;
      speak(live);
    }
  };
  let monitoring;
  function account() {
    clearInterval(monitoring);
    const admin = session()?.user.role === 'admin';
    el('monitor').hidden = !admin;
    el('metrics').replaceChildren();
    if (!admin) {
      el('monitor').open = false;
      return;
    }
    async function refresh() {
      const owner = session();
      try {
        const { metrics } = await api('/admin/metrics');
        if (owner === session())
          el('metrics').replaceChildren(
            ...Object.entries(metrics).map(([k, v]) => h('li', {}, k, h('strong', {}, String(v ?? '–')))),
          );
      } catch (e) {
        if (owner === session()) el('metrics').textContent = e.message;
      }
    }
    if (el('monitor').open) {
      refresh();
      monitoring = setInterval(refresh, 5000);
    }
  }
  el('monitor').ontoggle = account;
  async function init() {
    if (!live) return;
    const game = live.game;
    if (active === 'tab-replay') {
      el('games').replaceChildren(
        ...Array.from({ length: Math.min(100, game) }, (_, i) =>
          h('option', { value: game - i }, 'Game ' + (game - i)),
        ),
      );
      return replay();
    }
    if (active === 'tab-insights') {
      try {
        await fetchGame(game);
        insights();
      } catch (e) {
        el('odds').textContent = e.message;
      }
    }
  }
  return {
    account,
    tab(id) {
      active = id;
      pause();
      init();
    },
    ball(b) {
      const changed = live?.game !== b.game;
      live = b;
      if (changed) {
        for (const key of history.keys()) if (key !== +el('games').value) history.delete(key);
        history.set(b.game, []);
      }
      const a = history.get(b.game);
      if (!a.length || a.at(-1).seq < b.seq) a.push(b);
      if (changed && active === 'tab-insights') init();
      else if (active === 'tab-insights') insights();
      if (active === 'tab-replay' && !el('games').options.length) init();
      if (b.forecast)
        el('quick').textContent =
          'Win estimate · MUM ' +
          b.forecast.home +
          '% · BLR ' +
          b.forecast.away +
          '% · Tie ' +
          b.forecast.tie +
          '% →';
      if (b.seq > catchup) speak(b);
    },
    hello(seq) {
      catchup = seq;
    },
  };
}
