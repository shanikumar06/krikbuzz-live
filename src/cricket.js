// Pure cricket rules: no database, no network. Everything here is unit-testable.

export const MAX_OVERS = 20;

export const TEAMS = [
  {
    name: 'Mumbai Mariners',
    players: [
      'Aarav Mehta',
      'Vihaan Kulkarni',
      'Ishaan Rao',
      'Kabir Shah',
      'Reyansh Iyer',
      'Arjun Naik',
      'Dev Patil',
      'Rohan Sawant',
      'Yash Thakur',
      'Nikhil Bose',
      'Sameer Khan',
    ],
  },
  {
    name: 'Bengaluru Blazers',
    players: [
      'Aditya Gowda',
      'Pranav Hegde',
      'Karthik Menon',
      'Siddharth Reddy',
      'Manav Shetty',
      'Varun Pillai',
      'Harsh Vora',
      'Tejas Murthy',
      'Imran Sheikh',
      'Gautam Das',
      'Lokesh Nair',
    ],
  },
];

const playersOf = (team) => TEAMS.find((t) => t.name === team).players;
const bowlerFor = (team, over) => playersOf(team)[6 + ((over - 1) % 5)];

export const formatOvers = (legalBalls) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
export const runRate = (runs, legalBalls) => (legalBalls ? Number(((runs * 6) / legalBalls).toFixed(2)) : 0);

function newInnings(game, innings, target) {
  // The team batting second starts the next tie-break pair.
  const home = [0, 1].includes(innings % 4);
  const battingTeam = TEAMS[home ? 0 : 1].name;
  const bowlingTeam = TEAMS[home ? 1 : 0].name;
  const [striker, nonStriker] = playersOf(battingTeam);
  return {
    game,
    innings,
    target,
    battingTeam,
    bowlingTeam,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    overDeliveries: 0,
    overRuns: 0,
    striker,
    nonStriker,
    nextBatter: 2,
    bat: {},
    bowl: {}, // running figures, so each ball can carry the current batters and bowler
  };
}

export const initialState = (game = 1) => ({ ...newInnings(game, 1, null), firstInnings: null });

/** The single over that fans may predict right now. An over locks with its first delivery. */
export function openOver(state) {
  if (state.innings > 2) return { game: state.game + 1, innings: 1, over: 1 };
  const current = Math.floor(state.legalBalls / 6) + 1;
  const over = state.overDeliveries === 0 ? current : current + 1;
  if (over <= MAX_OVERS) return { game: state.game, innings: state.innings, over };
  return state.innings === 1
    ? { game: state.game, innings: 2, over: 1 }
    : { game: state.game + 1, innings: 1, over: 1 };
}

export const bucketFor = (runs) => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');
export const BUCKETS = ['0-5', '6-10', '11+'];

export function pointsFor(predicted, actualRuns) {
  const distance = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(bucketFor(actualRuns)));
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}

/** Random delivery outcome. `force` lets the admin endpoint ask for a specific event. */
export function randomOutcome(rng = Math.random, force) {
  const table = [
    ['0', 32],
    ['1', 34],
    ['2', 8],
    ['3', 1],
    ['4', 11],
    ['6', 6],
    ['wicket', 4.5],
    ['wide', 2],
    ['noball', 0.7],
    ['legbye', 0.8],
    ['bye', 0.4],
  ];
  let key = force;
  if (!table.some(([k]) => k === key)) {
    let r = rng() * table.reduce((sum, [, w]) => sum + w, 0);
    key = table.find(([, w]) => (r -= w) <= 0)?.[0] ?? '0';
  }
  if (key === 'wide') return { extraType: 'wide', extras: 1, runsOffBat: 0 };
  if (key === 'noball') return { extraType: 'noball', extras: 1, runsOffBat: rng() < 0.5 ? 0 : 1 };
  if (key === 'bye') return { extraType: 'bye', extras: 1, runsOffBat: 0 };
  if (key === 'legbye') return { extraType: 'legbye', extras: 1, runsOffBat: 0 };
  if (key === 'wicket') {
    const dismissals = ['bowled', 'caught', 'caught', 'lbw', 'run out'];
    return { extras: 0, runsOffBat: 0, dismissal: dismissals[Math.floor(rng() * dismissals.length)] };
  }
  return { extras: 0, runsOffBat: Number(key) };
}

/**
 * Apply one delivery to the match state.
 * Returns the ball record, the next state, and the over that just finished (if any).
 */
export function applyDelivery(state, outcome) {
  const s = { ...state };
  const { extraType = null, extras = 0, runsOffBat = 0 } = outcome;
  const freeHit = Boolean(state.freeHit);
  const dismissal =
    (freeHit || extraType === 'noball') && outcome.dismissal !== 'run out' ? null : (outcome.dismissal ?? null);
  const superOver = s.innings > 2;
  const maxWickets = superOver ? 2 : 10;
  const legal = extraType !== 'wide' && extraType !== 'noball';
  s.freeHit = extraType === 'noball' || (freeHit && !legal);
  const over = Math.floor(s.legalBalls / 6) + 1;
  const ballInOver = (s.legalBalls % 6) + 1;
  const bowler = bowlerFor(s.bowlingTeam, over);
  const totalRuns = runsOffBat + extras;
  const { striker, nonStriker } = s;

  s.runs += totalRuns;
  s.overRuns += totalRuns;
  s.overDeliveries += 1;
  if (legal) s.legalBalls += 1;

  // Batters cross on an odd number of runs actually run (the one-run wide/no-ball penalty is not run).
  const face = s.bat?.[striker] ?? { runs: 0, balls: 0, fours: 0, sixes: 0 };
  s.bat = {
    ...s.bat,
    [striker]: {
      runs: face.runs + runsOffBat,
      balls: face.balls + (extraType === 'wide' ? 0 : 1),
      fours: face.fours + (runsOffBat === 4 ? 1 : 0),
      sixes: face.sixes + (runsOffBat === 6 ? 1 : 0),
    },
  };
  const spell = s.bowl?.[bowler] ?? { balls: 0, runs: 0, wickets: 0 };
  s.bowl = {
    ...s.bowl,
    [bowler]: {
      balls: spell.balls + (legal ? 1 : 0),
      runs: spell.runs + (['bye', 'legbye'].includes(extraType) ? runsOffBat : totalRuns),
      wickets: spell.wickets + (dismissal && dismissal !== 'run out' ? 1 : 0),
    },
  };

  const ran = extraType === 'wide' || extraType === 'noball' ? runsOffBat : totalRuns;
  if (ran % 2 === 1) [s.striker, s.nonStriker] = [s.nonStriker, s.striker];

  let playerOut = null;
  if (dismissal) {
    playerOut = s.striker;
    s.wickets += 1;
    s.striker = s.wickets < maxWickets ? playersOf(s.battingTeam)[s.nextBatter++] : null;
  }

  const overComplete = legal && s.legalBalls % 6 === 0;
  const chased = s.target !== null && s.runs >= s.target;
  const inningsEnd = s.wickets >= maxWickets || s.legalBalls >= (superOver ? 6 : MAX_OVERS * 6) || chased;
  const tied = inningsEnd && s.target !== null && s.runs === s.target - 1;
  const matchEnd = inningsEnd && s.target !== null && !tied;

  const batter = (name) => ({ name, ...(s.bat[name] ?? { runs: 0, balls: 0, fours: 0, sixes: 0 }) });
  const figures = s.bowl[bowler];
  const crease = {
    batters: [s.striker, s.nonStriker]
      .filter(Boolean)
      .map((name) => ({ ...batter(name), onStrike: name === (overComplete ? s.nonStriker : s.striker) })),
    bowler: {
      name: bowler,
      overs: formatOvers(figures.balls),
      runs: figures.runs,
      wickets: figures.wickets,
      economy: runRate(figures.runs, figures.balls),
    },
  };

  const ball = {
    type: 'ball',
    freeHit,
    nextFreeHit: s.freeHit && !inningsEnd,
    superOver: Math.floor((s.innings - 1) / 2),
    tied,
    game: s.game,
    innings: s.innings,
    over,
    ball: ballInOver,
    label: `${over - 1}.${ballInOver}`,
    battingTeam: s.battingTeam,
    bowlingTeam: s.bowlingTeam,
    striker,
    nonStriker,
    bowler,
    runsOffBat,
    extras,
    extraType,
    totalRuns,
    legal,
    isWicket: Boolean(dismissal),
    dismissal,
    playerOut,
    score: {
      runs: s.runs,
      wickets: s.wickets,
      overs: formatOvers(s.legalBalls),
      runRate: runRate(s.runs, s.legalBalls),
      target: s.target,
    },
    overEnd: overComplete,
    inningsEnd,
    matchEnd,
    overRuns: s.overRuns,
    crease,
    firstInnings: s.firstInnings ?? null,
  };
  if (matchEnd) ball.result = resultText(s);

  // An over is scored only if all six legal balls were bowled; otherwise predictions are void.
  const completedOver = overComplete ? { game: s.game, innings: s.innings, over, runs: s.overRuns } : null;

  if (overComplete) {
    s.overDeliveries = 0;
    s.overRuns = 0;
    [s.striker, s.nonStriker] = [s.nonStriker, s.striker];
  }

  let next = s;
  if (inningsEnd) {
    next = tied
      ? newInnings(s.game, s.innings + 1, null)
      : s.target === null
        ? {
            ...newInnings(s.game, s.innings + 1, s.runs + 1),
            firstInnings: { runs: s.runs, wickets: s.wickets, overs: formatOvers(s.legalBalls) },
          }
        : initialState(s.game + 1);
  }
  return { ball, state: next, completedOver };
}

function resultText(s) {
  if (s.innings > 2)
    return (
      (s.runs >= s.target ? s.battingTeam : s.bowlingTeam) + ' won Super Over ' + Math.floor((s.innings - 1) / 2)
    );
  if (s.runs >= s.target) return `${s.battingTeam} won by ${10 - s.wickets} wickets`;
  if (s.runs === s.target - 1) return 'Match tied';
  return `${s.bowlingTeam} won by ${s.target - 1 - s.runs} runs`;
}

/** Full batting and bowling card, rebuilt from the stored balls (the source of truth). */
export function buildScorecard(balls) {
  const innings = new Map();
  for (const b of balls) {
    if (!innings.has(b.innings)) {
      innings.set(b.innings, {
        innings: b.innings,
        battingTeam: b.battingTeam,
        bowlingTeam: b.bowlingTeam,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        extras: { total: 0, wide: 0, noball: 0, legbye: 0, bye: 0 },
        batting: new Map(),
        bowling: new Map(),
        overs: new Map(),
      });
    }
    const card = innings.get(b.innings);
    const bat = (name) => {
      if (!card.batting.has(name))
        card.batting.set(name, { name, runs: 0, balls: 0, fours: 0, sixes: 0, out: null });
      return card.batting.get(name);
    };
    const striker = bat(b.striker);
    bat(b.nonStriker);
    if (!card.bowling.has(b.bowler))
      card.bowling.set(b.bowler, { name: b.bowler, legalBalls: 0, runs: 0, wickets: 0 });
    const bowler = card.bowling.get(b.bowler);

    card.runs += b.totalRuns;
    if (b.legal) {
      card.legalBalls += 1;
      bowler.legalBalls += 1;
    }
    striker.runs += b.runsOffBat;
    if (b.extraType !== 'wide') striker.balls += 1;
    if (b.runsOffBat === 4) striker.fours += 1;
    if (b.runsOffBat === 6) striker.sixes += 1;
    if (b.extraType) {
      card.extras[b.extraType] += b.extras;
      card.extras.total += b.extras;
    }
    // Byes and leg byes are not charged to the bowler.
    bowler.runs += ['bye', 'legbye'].includes(b.extraType) ? b.runsOffBat : b.totalRuns;
    card.overs.set(b.over, (card.overs.get(b.over) ?? 0) + b.totalRuns);
    if (b.isWicket) {
      card.wickets += 1;
      bat(b.playerOut).out = b.dismissal;
      if (b.dismissal !== 'run out') bowler.wickets += 1;
    }
  }
  return [...innings.values()].map((c) => ({
    ...c,
    oversText: formatOvers(c.legalBalls),
    runRate: runRate(c.runs, c.legalBalls),
    batting: [...c.batting.values()],
    bowling: [...c.bowling.values()].map((w) => ({
      ...w,
      overs: formatOvers(w.legalBalls),
      economy: runRate(w.runs, w.legalBalls),
    })),
    overs: [...c.overs].map(([over, runs]) => ({ over, runs })),
  }));
}
