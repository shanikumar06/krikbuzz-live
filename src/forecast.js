// Common random paths keep adjacent estimates stable. Each sample gives
// remaining runs for any starting wicket count and balls remaining.
import { randomOutcome, MAX_OVERS } from './cricket.js';
const length = MAX_OVERS * 6;
let seed = 919;
function random() {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  return seed / 4294967296;
}
function path() {
  const totals = new Uint16Array(length + 1),
    outs = [0];
  let runs = 0,
    legal = 0;
  while (legal < length) {
    const b = randomOutcome(random);
    runs += b.extras + b.runsOffBat;
    if (['wide', 'noball'].includes(b.extraType)) continue;
    totals[++legal] = runs;
    if (b.dismissal) outs.push(legal);
  }
  return (left, wickets) => totals[Math.min(left, outs[10 - wickets] ?? length)];
}
const trials = Array.from({ length: 1024 }, () => [path(), path()]);
export function forecast(b) {
  const { runs, wickets, overs, target } = b.score;
  const [whole, part] = overs.split('.').map(Number);
  const cap=b.innings>2?6:length;
  const offset=b.innings>2?8:0;
  const left = cap - whole * 6 - part;
  let wins = 0,
    ties = 0;
  for (const [future, opposition] of trials) {
    const final = runs + (b.inningsEnd ? 0 : future(left, offset+wickets));
    const battingMargin = target==null ? final-opposition(cap,offset) : final-target+1;
    const margin=[0,1].includes(b.innings%4)?battingMargin:-battingMargin;
    if (margin > 0) wins++;
    if (margin === 0) ties++;
  }
  const home = Math.round((100 * wins) / trials.length),
    tie = Math.min(100 - home, Math.round((100 * ties) / trials.length));
  return { home, tie, away: 100 - home - tie };
}
