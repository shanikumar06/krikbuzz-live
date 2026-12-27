import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDelivery, buildScorecard, initialState, openOver, pointsFor, randomOutcome } from '../src/cricket.js';

const run = (outcomes, state = initialState()) => {
  const balls = [];
  const overs = [];
  for (const o of outcomes) {
    const r = applyDelivery(state, o);
    state = r.state;
    balls.push(r.ball);
    if (r.completedOver) overs.push(r.completedOver);
  }
  return { state, balls, overs };
};
const dot = { runsOffBat: 0, extras: 0 };
const one = { runsOffBat: 1, extras: 0 };
const wide = { runsOffBat: 0, extras: 1, extraType: 'wide' };
const out = { runsOffBat: 0, extras: 0, dismissal: 'bowled' };

test('wides and no balls add runs but not legal balls', () => {
  const { state, balls, overs } = run([wide, one, wide, one, one, one, one, one]);
  assert.equal(state.runs, 8);
  assert.equal(state.legalBalls, 6);
  assert.equal(balls.at(-1).score.overs, '1.0');
  assert.equal(balls.at(-1).score.runRate, 8);
  assert.deepEqual(overs, [{ game: 1, innings: 1, over: 1, runs: 8 }]);
});

test('strike changes on odd runs and at the end of an over', () => {
  const start = initialState();
  assert.equal(run([one]).state.striker, start.nonStriker);
  assert.equal(run([dot, dot, dot, dot, dot, dot]).state.striker, start.nonStriker);
  assert.equal(run([wide]).state.striker, start.striker);
});

test('predictions lock once the first delivery of an over is bowled, even a wide', () => {
  assert.equal(openOver(initialState()).over, 1);
  assert.equal(openOver(run([wide]).state).over, 2);
  assert.equal(openOver(run([dot, dot, dot, dot, dot, dot]).state).over, 2);
  assert.equal(openOver(run([dot, dot, dot, dot, dot, dot, dot]).state).over, 3);
});

test('10 points for the exact bucket, 3 for an adjacent one', () => {
  assert.equal(pointsFor('0-5', 5), 10);
  assert.equal(pointsFor('6-10', 5), 3);
  assert.equal(pointsFor('11+', 5), 0);
  assert.equal(pointsFor('6-10', 10), 10);
  assert.equal(pointsFor('11+', 11), 10);
});

test('ten wickets end the innings and set the target; the second innings ends the game', () => {
  const first = run([one, ...Array(10).fill(out)]);
  assert.equal(first.balls.at(-1).inningsEnd, true);
  assert.equal(first.state.innings, 2);
  assert.equal(first.state.target, 2);
  const second = run([{ runsOffBat: 4, extras: 0 }], first.state);
  assert.equal(second.balls[0].matchEnd, true);
  assert.match(second.balls[0].result, /won by 10 wickets/);
  assert.equal(second.state.game, 2);
  assert.equal(second.state.runs, 0);
});

test('scorecard always agrees with the live score over thousands of random balls', () => {
  let state = initialState();
  let balls = [];
  for (let i = 0; i < 5000; i++) {
    const r = applyDelivery(state, randomOutcome());
    state = r.state;
    balls.push(r.ball);
    const card = buildScorecard(balls).at(-1);
    assert.equal(card.runs, r.ball.score.runs);
    assert.equal(card.wickets, r.ball.score.wickets);
    assert.equal(card.oversText, r.ball.score.overs);
    assert.equal(card.batting.reduce((t, p) => t + p.runs, 0) + card.extras.total, card.runs);
    if (r.ball.matchEnd) balls = [];
  }
});

test('the batters and bowler on each ball agree with the full scorecard', () => {
  let state = initialState();
  let balls = [];
  for (let i = 0; i < 3000; i++) {
    const r = applyDelivery(state, randomOutcome());
    state = r.state;
    balls.push(r.ball);
    const card = buildScorecard(balls).at(-1);
    for (const { onStrike, name, ...figures } of r.ball.crease.batters) {
      const row = card.batting.find((p) => p.name === name) ?? { runs: 0, balls: 0, fours: 0, sixes: 0 };
      assert.deepEqual(figures, { runs: row.runs, balls: row.balls, fours: row.fours, sixes: row.sixes });
    }
    const w = card.bowling.find((p) => p.name === r.ball.bowler);
    assert.deepEqual([r.ball.crease.bowler.runs, r.ball.crease.bowler.wickets, r.ball.crease.bowler.overs], [w.runs, w.wickets, w.overs]);
    if (r.ball.inningsEnd) balls = [];
  }
});

test('byes rotate strike and are not charged to the bowler',()=>{
 const r=run([randomOutcome(Math.random,'bye')]);
 const c=buildScorecard(r.balls)[0];
 assert.equal(c.extras.bye,1);
 assert.equal(c.bowling[0].runs,0);
 assert.equal(r.state.striker,initialState().nonStriker);
 assert.equal(r.state.legalBalls,1);
});
test('free hit survives a wide, prevents bowled but allows run out',()=>{
 const nb=randomOutcome(()=>0,'noball');
 const r=run([nb,wide,out,out]);
 assert.equal(r.balls[2].freeHit,true);
 assert.equal(r.balls[2].isWicket,false);
 assert.equal(r.balls[3].isWicket,true);
 assert.equal(run([nb,{...out,dismissal:'run out'}]).state.wickets,1);
});
test('tied games alternate Super Overs, with two wickets or six balls per innings',()=>{
 const tie=run(Array(20).fill(out));
 assert.equal(tie.state.innings,3);
 assert.equal(tie.balls.at(-1).matchEnd,false);
 assert.equal(tie.state.battingTeam,tie.balls.at(-1).battingTeam);
 const second=run([out,out,...Array(6).fill(dot)],tie.state);
 assert.equal(second.state.innings,5);
 assert.notEqual(second.state.battingTeam,tie.state.battingTeam);
 const win=run([...Array(6).fill(dot),one],second.state);
 assert.equal(win.balls.at(-1).matchEnd,true);
 assert.match(win.balls.at(-1).result,/won Super Over 2/);
 assert.equal(win.state.game,2);
});
