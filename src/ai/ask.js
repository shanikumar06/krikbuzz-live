// "Ask the match". The model never writes an answer. It can only choose one of
// the intents below; code then computes the answer from the stored balls.
// So every number shown is a number we calculated.
import { TEAMS, buildScorecard } from '../cricket.js';
import { parseJson } from './llm.js';
import { METRICS, checkQuery, runQuery } from './query.js';

export const REFUSAL = "I can't answer that from this match's data. Try the score, run rate, top scorer, wickets, a player's runs, extras or the last over.";

const OUT_OF_SCOPE = /\b(ipl|career|history|ever|yesterday|tomorrow|last (match|game|season|year)|previous (match|game|season)|weather|pitch|toss|odds|bet|will|would|should|predict\w*|world cup|salary|age|captain|coach|umpire|why)\b/;

// Words the rule router understands. Anything else (an unknown player, a new
// kind of question) is left to the LLM router, or refused.
const VOCABULARY = new Set(`a about all and any are at bat batsman batsmen batter batters batting be been best boundaries boundary bowl bowled bowler
bowling bowled by chase current currently did do does economy extras far fell fours get got has have he highest hit hits how in innings is it last latest leading
many match me most much need needed needs now of on out over overs rate required run runs score scored scorer scoring second first
sixes so take taken taker takes target team tell than the their them this to top total who whos what whats wicket wickets win with you
please game today facing strike striker crease playing just far made make there was wides balls ball faced
took gets give us number can you so were`.split(/\s+/));

const PLAYERS = TEAMS.flatMap((t) => t.players);

function findPlayers(question) {
  return PLAYERS.filter((name) => name.toLowerCase().split(' ').some((part) => new RegExp(`\\b${part}(s)?\\b`).test(question)));
}

export function routeByRules(raw) {
  const q = raw.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!q || OUT_OF_SCOPE.test(q)) return { intent: 'refuse', final: true };
  const players = findPlayers(q);
  const nameParts = new Set(players.flatMap((n) => n.toLowerCase().split(' ')));
  const teamParts = new Set(TEAMS.flatMap((t) => t.name.toLowerCase().split(' ')));
  const unknown = q.split(' ').filter((w) => !VOCABULARY.has(w) && !nameParts.has(w) && !nameParts.has(w.replace(/s$/, '')) && !teamParts.has(w));
  // A specific over number or a team filter is not supported: do not answer a different question.
  if (unknown.length || /\d/.test(q) || players.length > 1 || [...teamParts].some((p) => q.includes(p))) return { intent: null };

  const innings = /first innings/.test(q) ? 1 : /second innings/.test(q) ? 2 : null;
  const result = (intent) => ({ intent, innings, player: players[0] ?? null });
  // "Who hit the most sixes" asks for a ranking, which the fixed intents below do not give.
  if (/\b(most|least|fewest)\b/.test(q) && /six|four|boundar|extras|wides|balls|economy/.test(q)) return { intent: null };
  if (players.length) {
    if (/\bwickets?\b|economy|bowl/.test(q)) return result('player_bowling');
    if (/runs|score|scored|fours|sixes|boundar|balls|bat|made|make/.test(q)) return result('player_batting');
    return { intent: null };
  }
  if (/top (scorer|run)|highest (scorer|score|run)|most runs|leading (run ?)?scorer|best (batter|batsman)|who (has )?scored (the )?most/.test(q)) return result('top_scorer');
  if (/most wickets|top (wicket|bowler)|best bowler|leading (wicket|bowler)|wicket ?taker/.test(q)) return result('top_bowler');
  if (/last wicket|who (got|was|is) out|latest wicket|fell/.test(q)) return result('last_wicket');
  if (/last over/.test(q)) return result('last_over');
  if (/run rate/.test(q)) return result('run_rate');
  if (/target|need|required|chase/.test(q)) return result('target');
  if (/extras|wides/.test(q)) return result('extras');
  if (/six|four|boundar/.test(q)) return result('boundaries');
  if (/who.*(batting|at the crease|on strike|striker|facing)/.test(q)) return result('batters');
  if (/who.*bowl/.test(q)) return result('bowler');
  if (/\bscore\b|how many (runs|wickets|overs)|total/.test(q)) return result('score');
  return { intent: null };
}

const INTENTS = ['score', 'run_rate', 'target', 'top_scorer', 'top_bowler', 'player_batting', 'player_bowling', 'extras',
  'boundaries', 'last_wicket', 'last_over', 'batters', 'bowler', 'refuse'];

async function routeByLlm(llm, question) {
  const system = `Classify a question about the cricket match being played now. Reply with JSON only: {"intent": "...", "player": "..."|null}.
intents: ${INTENTS.join(', ')}, query. players: ${PLAYERS.join(', ')}. teams: ${TEAMS.map((t) => t.name).join(', ')}.
Use a named intent only if it answers the question exactly, including every filter in it.
Otherwise, if it is a statistic of this match, use {"intent":"query","query":{"metric": one of ${METRICS.join('|')},
"side":"batting"|"bowling", "player":name|null, "team":name|null, "innings":1|2|null, "overFrom":int|null, "overTo":int|null,
"rank":"most"|"least"|null}}. "powerplay" means overs 1 to 6. Set every filter the question states.
Use "refuse" if neither can express it exactly (opinions, predictions, other matches, anything not listed).
The question may be in English, Hindi or Hinglish. Never answer the question.`;
  const out = parseJson(await llm.complete(system, JSON.stringify({ question }), { timeoutMs: 8000 }));
  if (out?.intent === 'query') {
    const query = checkQuery(out.query, question);
    return query && { intent: 'query', query };
  }
  if (!out || !INTENTS.includes(out.intent) || out.intent === 'refuse') return null;
  const needsPlayer = out.intent.startsWith('player_');
  if (needsPlayer && !PLAYERS.includes(out.player)) return null;
  // Guard against the model swapping in a player the fan never mentioned.
  if (needsPlayer && !findPlayers(question.toLowerCase()).includes(out.player)) return null;
  return { intent: out.intent, player: needsPlayer ? out.player : null, innings: null };
}

const list = (names) => names.join(' and ');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Deterministic answers from the current game's balls. */
export function answerFrom(route, balls, state) {
  if (!balls.length) return 'This match has just started and no ball has been bowled yet.';
  const all = buildScorecard(balls);
  const cards = route.innings ? all.filter((c) => c.innings === route.innings) : all;
  if (!cards.length) return 'That innings has not started yet.';
  const current = cards.at(-1);
  const last = balls.filter((b) => b.innings === current.innings).at(-1);
  const scoreLine = (c) => `${c.battingTeam} ${c.runs}/${c.wickets} in ${c.oversText} overs`;
  const batting = cards.flatMap((c) => c.batting);
  const bowling = cards.flatMap((c) => c.bowling);
  const sum = (items, key) => items.reduce((total, item) => total + item[key], 0);
  const notStartedChase = state.target!=null && state.innings===current.innings+1 && !route.innings;

  switch (route.intent) {
    case 'score':
      return `${cards.map(scoreLine).join('; ')}.`;
    case 'run_rate':
      return `${current.battingTeam}'s run rate is ${current.runRate.toFixed(2)} (${scoreLine(current)}).`;
    case 'target':
      if (notStartedChase) return `${state.battingTeam} need ${state.target} to win.`;
      if(last.score.target==null)return 'There is no chase target yet.';
      return last.score.target > current.runs
        ? `The target is ${last.score.target}. ${current.battingTeam} need ${plural(last.score.target - current.runs, 'run')} from ${plural((current.innings>2?6:120) - current.legalBalls, 'ball')}.`
        : `The target of ${last.score.target} has been reached.`;
    case 'top_scorer': {
      const best = Math.max(...batting.map((p) => p.runs));
      if (best === 0) return 'No batter has scored a run yet.';
      const top = batting.filter((p) => p.runs === best);
      return `${list(top.map((p) => `${p.name} (${p.runs} off ${p.balls})`))} ${top.length > 1 ? 'share the top score' : 'is the top scorer'}.`;
    }
    case 'top_bowler': {
      const best = Math.max(...bowling.map((p) => p.wickets));
      if (best === 0) return 'No bowler has taken a wicket yet.';
      const top = bowling.filter((p) => p.wickets === best);
      return `${list(top.map((p) => `${p.name} (${p.wickets}/${p.runs})`))} ${top.length > 1 ? 'share the most wickets' : 'has taken the most wickets'}.`;
    }
    case 'player_batting': {
      const p = batting.find((x) => x.name === route.player);
      if (!p) return `${route.player} has not batted in this match yet.`;
      return `${p.name} has ${plural(p.runs, 'run')} off ${plural(p.balls, 'ball')} (${plural(p.fours, 'four')}, ${p.sixes} ${p.sixes === 1 ? 'six' : 'sixes'}), ${p.out ? `out ${p.out}` : 'not out'}.`;
    }
    case 'player_bowling': {
      const p = bowling.find((x) => x.name === route.player);
      if (!p) return `${route.player} has not bowled in this match yet.`;
      return `${p.name}: ${plural(p.wickets, 'wicket')} for ${plural(p.runs, 'run')} in ${p.overs} overs (economy ${p.economy.toFixed(2)}).`;
    }
    case 'extras':
      return cards.map((c) => `${c.battingTeam} have received ${plural(c.extras.total, 'extra')} (wides ${c.extras.wide}, no balls ${c.extras.noball}, leg byes ${c.extras.legbye}, byes ${c.extras.bye})`).join('; ') + '.';
    case 'boundaries':
      return `${cards.map((c) => `${c.battingTeam}: ${plural(sum(c.batting, 'fours'), 'four')} and ${sum(c.batting, 'sixes')} ${sum(c.batting, 'sixes') === 1 ? 'six' : 'sixes'}`).join('; ')}.`;
    case 'last_wicket': {
      const wicket = balls.filter((b) => b.isWicket && (!route.innings || b.innings === route.innings)).at(-1);
      return wicket ? `Last wicket: ${wicket.playerOut}, ${wicket.dismissal}${wicket.dismissal === 'run out' ? '' : ` (bowler ${wicket.bowler})`}, at ${wicket.label} overs (${wicket.score.runs}/${wicket.score.wickets}).` : 'No wicket has fallen yet.';
    }
    case 'last_over': {
      const finished = balls.filter((b) => b.overEnd && (!route.innings || b.innings === route.innings)).at(-1);
      if (!finished) return 'No over has been completed yet.';
      const overBalls = balls.filter((b) => b.innings === finished.innings && b.over === finished.over);
      return `Over ${finished.over} by ${finished.bowler} went for ${plural(overBalls.reduce((t, b) => t + b.totalRuns, 0), 'run')}.`;
    }
    case 'batters': {
      if (notStartedChase) return `${state.striker} and ${state.nonStriker} are about to open the chase.`;
      const at = [state.striker, state.nonStriker].filter(Boolean)
        .map((name) => batting.find((p) => p.name === name) ?? { name, runs: 0, balls: 0 });
      return `At the crease: ${list(at.map((p) => `${p.name} ${p.runs} (${p.balls})`))}.`;
    }
    case 'bowler':
      return `${last.bowler} bowled the latest ball.`;
    default:
      return REFUSAL;
  }
}

export async function ask(llm, question, balls, state) {
  const q=question.toLowerCase().trim().replace(/[?!.।]+$/,'')
  const last=balls.at(-1)
  if(last){
    const group=balls.filter(b=>b.innings===last.innings)
    const answer=(text,source)=>({answer:text,grounded:true,intent:'statistics',source})
    if(/^(what is the |what's the )?(current )?partnership$/.test(q)){
      const since=group.slice(group.findLastIndex(b=>b.isWicket)+1)
      if(last.inningsEnd)return answer('The innings is over.',[last])
      return answer('Current partnership: '+since.reduce((s,b)=>s+b.totalRuns,0)+' runs from '+since.filter(b=>b.legal).length+' legal balls.',since.length?since:[last])
    }
    if(/^(how many )?dot balls( were bowled)?( this innings)?$/.test(q))
      return answer(group.filter(b=>b.legal&&!b.totalRuns).length+' dot balls this innings.',group)
    if(/^(how many )?runs( were scored)? in (the )?last (three|3) overs$/.test(q)){
      const overs=group.filter(b=>b.overEnd).slice(-3)
      return answer(overs.length?overs.reduce((s,b)=>s+b.overRuns,0)+' runs in the last '+overs.length+' completed overs. '+overs.map(b=>'Over '+b.over+' — '+b.overRuns).join(', '):'No completed overs yet.',overs.length?overs:[last])
    }
    if(/^(स्कोर क्या है|कितने रन हुए)$/.test(q))return answer(last.battingTeam+' का स्कोर '+last.score.runs+' रन, '+last.score.wickets+' विकेट, '+last.score.overs+' ओवर।',[last])
  }
  let route = routeByRules(question);
  if (route.intent === null) route = (await routeByLlm(llm, question)) ?? { intent: 'refuse' };
  if (route.intent === 'refuse') return { answer: REFUSAL, grounded: false, intent: 'refuse' };
  const answer = route.intent === 'query' ? runQuery(route.query, balls) : answerFrom(route, balls, state);
  return { answer, grounded: true, intent: route.intent };
}
