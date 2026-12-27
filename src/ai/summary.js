// Innings summary: three highlights computed by code, plus an optional LLM
// headline that is discarded if it contains any number not in those highlights.
import { buildScorecard } from '../cricket.js';

export function inningsHighlights(balls) {
  const card = buildScorecard(balls)[0];
  const batter = [...card.batting].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
  const bowler = [...card.bowling].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  const over = [...card.overs].sort((a, b) => b.runs - a.runs)[0];
  return {
    total: `${card.battingTeam} finished on ${card.runs}/${card.wickets} in ${card.oversText} overs.`,
    highlights: [
      `${batter.name} top-scored with ${batter.runs} off ${batter.balls} balls.`,
      `${bowler.name} was the pick of the bowlers with ${bowler.wickets}/${bowler.runs}.`,
      `The biggest over was over ${over.over}, worth ${over.runs} runs.`,
    ],
  };
}

export async function inningsSummary(llm, balls) {
  const facts = inningsHighlights(balls);
  const source = [facts.total, ...facts.highlights].join(' ');
  const line = await llm.complete(
    'Write one short headline (max 18 words) for this cricket innings using only these facts. Plain text.',
    source,
    { timeoutMs: 6000 },
  );
  const known = new Set(source.match(/\d+/g));
  const safe = line && line.length <= 160 && (line.match(/\d+/g) ?? []).every((n) => known.has(n));
  return { headline: safe ? line : facts.total, highlights: facts.highlights, total: facts.total };
}
