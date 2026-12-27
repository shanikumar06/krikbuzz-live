// Flexible statistics. The model describes WHAT to count; this code does the
// counting, so free-form questions still never produce an invented number.
import { TEAMS } from '../cricket.js';

export const METRICS = ['runs', 'wickets', 'balls', 'fours', 'sixes', 'dots', 'extras', 'strike_rate', 'economy', 'run_rate'];
const NAMES = TEAMS.flatMap((t) => t.players);
const LABEL = {
  runs: 'runs', wickets: 'wickets', balls: 'balls', fours: 'fours', sixes: 'sixes', dots: 'dot balls',
  extras: 'extras', strike_rate: 'strike rate', economy: 'economy', run_rate: 'run rate',
};

const mentions = (question, name) => name.toLowerCase().split(' ').some((part) => new RegExp(`\\b${part}(s)?\\b`).test(question));
// Map.groupBy needs Node 21+, and this project supports Node 20.
const groupBy = (items, key) => items.reduce((map, item) => map.set(key(item), [...(map.get(key(item)) ?? []), item]), new Map());
const overNo = (v) => (Number.isInteger(v) && v >= 1 && v <= 20 ? v : null);

/** Returns a safe query, or null if it does not faithfully match the question. */
export function checkQuery(raw, question) {
  const q = question.toLowerCase();
  if (!raw || !METRICS.includes(raw.metric) || !['batting', 'bowling'].includes(raw.side)) return null;
  const query = {
    metric: raw.metric, side: raw.side,
    player: raw.player ?? null, team: raw.team ?? null,
    innings: [1, 2].includes(raw.innings) ? raw.innings : null,
    overFrom: overNo(raw.overFrom), overTo: overNo(raw.overTo),
    rank: ['most', 'least'].includes(raw.rank) ? raw.rank : null,
  };
  query.overFrom ??= query.overTo;
  query.overTo ??= query.overFrom;
  if (query.player && !(NAMES.includes(query.player) && mentions(q, query.player))) return null;
  if (query.team && !(TEAMS.some((t) => t.name === query.team) && mentions(q, query.team))) return null;
  if (query.player && query.rank) return null;
  if (query.metric === 'strike_rate' && query.side !== 'batting') return null;
  if (query.metric === 'economy' && query.side !== 'bowling') return null;
  if (query.metric === 'run_rate' && (query.player || query.rank)) return null;
  if (query.metric === 'wickets' && query.side === 'batting' && (query.player || query.rank)) return null;
  // A number in the question that the query ignores would mean answering something else.
  const used = [query.overFrom, query.overTo, query.innings];
  if ((q.match(/\d+/g) ?? []).some((n) => !used.includes(Number(n)))) return null;
  return query;
}

function measure(balls, { metric, side }, onePlayer) {
  const count = (test) => balls.filter(test).length;
  const add = (value) => balls.reduce((total, b) => total + value(b), 0);
  const legal = count((b) => b.legal);
  const offBat = add((b) => b.runsOffBat);
  const total = add((b) => b.totalRuns);
  const conceded = add((b) => (['bye','legbye'].includes(b.extraType) ? b.runsOffBat : b.totalRuns));
  const faced = count((b) => b.extraType !== 'wide');
  switch (metric) {
    case 'runs': return !onePlayer ? total : side === 'batting' ? offBat : conceded;
    case 'wickets': return count((b) => b.isWicket && (side === 'batting' || b.dismissal !== 'run out'));
    case 'balls': return side === 'batting' && onePlayer ? faced : legal;
    case 'fours': return count((b) => b.runsOffBat === 4);
    case 'sixes': return count((b) => b.runsOffBat === 6);
    case 'dots': return count((b) => b.legal && b.totalRuns === 0);
    case 'extras': return add((b) => b.extras);
    case 'strike_rate': return faced ? Number(((offBat * 100) / faced).toFixed(1)) : 0;
    case 'economy': return legal ? Number(((conceded * 6) / legal).toFixed(2)) : 0;
    default: return legal ? Number(((total * 6) / legal).toFixed(2)) : 0;
  }
}

export function runQuery(query, allBalls) {
  const { metric, side, player, team, innings, overFrom, overTo, rank } = query;
  const person = side === 'batting' ? 'striker' : 'bowler';
  const teamKey = side === 'batting' ? 'battingTeam' : 'bowlingTeam';
  const balls = allBalls.filter((b) =>
    (!innings || b.innings === innings) && (!team || b[teamKey] === team) &&
    (!overFrom || (b.over >= overFrom && b.over <= overTo)) && (!player || b[person] === player));

  // The answer repeats the filters, so a fan can see how the question was read.
  const overs = !overFrom ? '' : overFrom === overTo ? `, over ${overFrom}` : `, overs ${overFrom}-${overTo}`;
  const scope = `${overs}${innings ? `, innings ${innings}` : ''}`;
  if (!balls.length) return `There are no balls${player ? ` for ${player}` : team ? ` for ${team}` : ''}${scope} in this match yet.`;

  if (rank) {
    const groups = groupBy(balls, (b) => b[person]);
    const isRate = metric === 'strike_rate' || metric === 'economy';
    const rows = [...groups].filter(([, list]) => !isRate || list.length >= 6).map(([name, list]) => [name, measure(list, query, true)]);
    if (!rows.length) return 'Nobody has played enough balls (6) to compare that yet.';
    const best = (rank === 'most' ? Math.max : Math.min)(...rows.map(([, v]) => v));
    const names = rows.filter(([, v]) => v === best).map(([name]) => name);
    const word = isRate ? (rank === 'most' ? 'Highest' : 'Lowest') : (rank === 'most' ? 'Most' : 'Fewest');
    return `${word} ${LABEL[metric]} (${side}${team ? `, ${team}` : ''}${scope}): ${names.join(', ')} with ${best}${isRate ? ' (minimum 6 balls)' : ''}.`;
  }

  if (player) return `${player}, ${side} ${LABEL[metric]}${scope}: ${measure(balls, query, true)}.`;
  // Team or match totals: never add the two innings together.
  return [...groupBy(balls, (b) => b.innings).values()]
    .map((list) => `${list[0][teamKey]}, ${side} ${LABEL[metric]}${overs}: ${measure(list, query, false)}.`)
    .join(' ');
}
