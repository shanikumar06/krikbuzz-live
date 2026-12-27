// Commentary. A template line is written with the ball (instant, always correct);
// an LLM line may replace it a moment later, but only if it passes the fact check.
import { TEAMS } from '../cricket.js';

const pick = (list, seq) => list[seq % list.length];

export function templateCommentary(b) {
  const who = `${b.bowler} to ${b.striker}`;
  if (b.isWicket) return `${who}: OUT! ${b.playerOut} is ${b.dismissal}.`;
  if (b.extraType === 'wide') return `${who}: wide, one extra.`;
  if (b.extraType === 'noball') return `${who}: no ball${b.runsOffBat ? `, and they take ${b.runsOffBat}` : ''}.`;
  if (b.extraType === 'bye') return who + ': one bye.';
  if (b.extraType === 'legbye') return `${who}: off the pads for a leg bye.`;
  const lines = {
    0: ['dot ball.', 'defended, no run.', 'beaten! No run.'],
    1: ['nudged for a single.', 'one run, strike rotates.'],
    2: ['pushed into the gap for two.', 'good running, two runs.'],
    3: ['they run three!'],
    4: ['FOUR! Races to the rope.', 'FOUR! Beautifully timed.'],
    6: ['SIX! Into the stands!', 'SIX! That is massive.'],
  };
  return `${who}: ${pick(lines[b.runsOffBat], b.seq)}`;
}

const NUMBER_WORDS = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};
// Claims that need match history, which the model was never given.
const HISTORY_CLAIMS =
  /\b(fifty|hundred|century|half[- ]century|hat[- ]?trick|milestone|record|consecutive|another|again|back[- ]to[- ]back|partnership|chase|target|win|wins|won)\b/i;
const ALL_PLAYERS = TEAMS.flatMap((t) => t.players);

/** Returns true only if the line says nothing the ball data does not support. */
export function isGrounded(line, b) {
  if (!line || line.length > 180 || line.includes('\n')) return false;
  const text = line.toLowerCase();
  // Reject unsupported delivery detail, even when the score itself is right.
  if (
    /\b(slower|fastest|yorker|bouncer|googly|inswing|outswing|length|pace|kmph|mph|spin|swing|seam|cover|midwicket|fine leg|third man|off side|leg side|dropped|review|appeal|free hit|misfield|edged?|sweeps?|pulls?|stumps)\b/.test(
      text,
    )
  )
    return false;
  const claims = [
    [/\b(dot|no runs?|nothing|scoreless|runless)\b/, 0],
    [/\b(a couple|couple|double|pair|brace|second run)\b/, 2],
    [/\b(triple|third run)\b/, 3],
    [/\b(rope|boundary|maximum|stands)\b/, b.runsOffBat === 6 ? 6 : 4],
  ];
  if (claims.some(([pattern, n]) => pattern.test(text) && n !== b.totalRuns)) return false;
  if (/\b(wide|wides)\b/.test(text) && b.extraType !== 'wide') return false;
  if (/\bno[- ]?ball/.test(text) && b.extraType !== 'noball') return false;
  if (/\bbyes?\b/.test(text) && !['bye', 'legbye'].includes(b.extraType)) return false;
  if (/\b(gone|dismissed|run out|stumped|catch|breakthrough)\b/.test(text) && !b.isWicket) return false;
  for (const method of ['caught', 'lbw', 'run out', 'stumped']) {
    if (text.includes(method) && method !== b.dismissal) return false;
  }
  if (b.isWicket && /\bbowled\b/.test(text) && b.dismissal !== 'bowled') return false;
  if (
    !b.isWicket &&
    !b.extraType &&
    ![
      /\b(dot|no runs?|nothing|zero|0|scoreless)\b/,
      /\b(single|one|1)\b/,
      /\b(two|2|couple|double)\b/,
      /\b(three|3|triple)\b/,
      /\b(four|4|boundary|rope)\b/,
      null,
      /\b(six|6|maximum)\b/,
    ][b.runsOffBat]?.test(text)
  )
    return false;
  if (HISTORY_CLAIMS.test(text)) return false;

  const allowed = new Set(b.extraType ? [b.runsOffBat, b.totalRuns, b.extras] : [b.totalRuns]);
  const digits = text.match(/\d+/g) ?? [];
  if (digits.some((d) => !allowed.has(Number(d)))) return false;
  for (const [word, value] of Object.entries(NUMBER_WORDS)) {
    if (word === 'zero' && b.totalRuns !== 0 && !b.extraType && /\bzero\b/.test(text)) return false;
    if (new RegExp(`\\b${word}s?\\b`).test(text) && !allowed.has(value)) return false;
  }
  if (/\b(boundary)\b/.test(text) && ![4, 6].includes(b.runsOffBat)) return false;
  if (/\bmaximum\b/.test(text) && b.runsOffBat !== 6) return false;
  if (/\bsingle\b/.test(text) && b.totalRuns !== 1) return false;
  if (/\bdot\b/.test(text) && b.totalRuns !== 0) return false;
  if (!b.isWicket && /\b(out|wicket|bowled him|caught|lbw|dismiss\w*|departs)\b/.test(text)) return false;
  if (b.isWicket && !/\b(out|wicket|bowled|caught|lbw|dismiss\w*|departs|gone)\b/.test(text)) return false;

  const involved = [b.striker, b.bowler, b.playerOut].filter(Boolean);
  const involvedParts = new Set(involved.flatMap((name) => name.toLowerCase().split(' ')));
  return !ALL_PLAYERS.filter((name) => !involved.includes(name))
    .flatMap((name) => name.toLowerCase().split(' '))
    .some((part) => !involvedParts.has(part) && new RegExp(`\\b${part}\\b`).test(text));
}

const SYSTEM = `You are a cricket commentator. Write ONE lively line (max 20 words) about the single delivery in the JSON.
Include the exact run outcome or dismissal and full player names. Avoid shot descriptions, field positions and delivery types. Use only facts in the JSON. No scores, totals, milestones, history or predictions. Plain text, no quotes.`;

export async function aiCommentary(llm, b) {
  const facts = {
    bowler: b.bowler,
    batter: b.striker,
    runsOffBat: b.runsOffBat,
    extra: b.extraType,
    extraRuns: b.extras,
    wicket: b.isWicket,
    dismissal: b.dismissal,
    playerOut: b.playerOut,
  };
  const line = (await llm.complete(SYSTEM, JSON.stringify(facts), { timeoutMs: 6500 }))?.replace(
    /^["']|["']$/g,
    '',
  );
  return isGrounded(line, b) ? line : null;
}

const outcomeKey = (b) => [b.runsOffBat, b.extraType, b.dismissal].join('|');
const SLOTS = ['bowler', 'striker', 'playerOut'];

/**
 * AI commentary within a request budget. Each verified line is also kept as a
 * template for the same kind of delivery, so when the free-tier budget or quota
 * runs out, balls still get an AI-written line with the right names.
 */
export function createCommentator(llm, perMin, perDay = Infinity) {
  const pool = new Map(); // outcome -> templates
  let window = { start: 0, used: 0 };
  let day = { start: 0, used: 0 };

  function reuse(b) {
    const templates = pool.get(outcomeKey(b));
    if (!templates) return null;
    const line = SLOTS.reduce((text, slot) => text.replaceAll(`{${slot}}`, b[slot] ?? ''), pick(templates, b.seq));
    return isGrounded(line, b) ? line : null;
  }

  function remember(b, line) {
    let template = line;
    for (const slot of SLOTS) if (b[slot]) template = template.replaceAll(b[slot], `{${slot}}`);
    // Keep only templates with no leftover part of a real name.
    if (ALL_PLAYERS.some((n) => n.split(' ').some((part) => new RegExp(`\\b${part}\\b`, 'i').test(template))))
      return;
    const templates = pool.get(outcomeKey(b)) ?? [];
    pool.set(outcomeKey(b), [...templates, template].slice(-8));
  }

  return async (b) => {
    if (Date.now() - window.start > 60_000) window = { start: Date.now(), used: 0 };
    if (Date.now() - day.start > 86_400_000) day = { start: Date.now(), used: 0 };
    if (window.used < perMin && day.used < perDay) {
      if (llm.paused?.()) return reuse(b);
      window.used += 1;
      day.used += 1;
      const line = await aiCommentary(llm, b);
      if (line) {
        remember(b, line);
        return line;
      }
    }
    return reuse(b);
  };
}
