import {forecast} from './forecast.js';
// All match data access. Writes that must agree with each other share a transaction.
import { applyDelivery, initialState, openOver, pointsFor, randomOutcome, TEAMS } from './cricket.js';
import { templateCommentary } from './ai/commentary.js';

const toBall = (row) => ({ ...row.data, commentary: row.commentary, ai: row.ai });

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function seedDemoMatch(db) {
  await db.query(
    `INSERT INTO matches (id, title, state) VALUES ('demo', $1, $2) ON CONFLICT (id) DO NOTHING`,
    [`${TEAMS[0].name} vs ${TEAMS[1].name}`, JSON.stringify(initialState())],
  );
}

export async function getMatch(db, id) {
  const { rows } = await db.query('SELECT id, title, last_seq, state FROM matches WHERE id = $1', [id]);
  if (!rows.length) throw new HttpError(404, 'Match not found');
  return rows[0];
}

export async function listMatches(db) {
  const { rows } = await db.query('SELECT id, title, last_seq, state FROM matches ORDER BY id');
  return rows;
}

export async function ballsSince(db, matchId, since, limit) {
  const { rows } = await db.query(
    'SELECT data, commentary, ai FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq LIMIT $3',
    [matchId, since, limit],
  );
  return rows.map(toBall);
}

export async function gameBalls(db, matchId, game) {
  const { rows } = await db.query(
    'SELECT data, commentary, ai FROM balls WHERE match_id = $1 AND game = $2 ORDER BY seq',
    [matchId, game],
  );
  return rows.map(toBall);
}

/**
 * Bowl one ball. The row lock on the match serialises ball writes with each
 * other and with prediction submissions, so seq has no gaps or duplicates and
 * nobody can predict an over that has already started.
 */
export async function playBall(db, matchId, force, keepGames = 100) {
  return db.tx(async (q) => {
    const { rows } = await q('SELECT last_seq, state FROM matches WHERE id = $1 FOR UPDATE', [matchId]);
    if (!rows.length) throw new HttpError(404, 'Match not found');
    const before = rows[0].state;
    const seq = rows[0].last_seq + 1;
    const { ball, state, completedOver } = applyDelivery(before, randomOutcome(Math.random, force));
    Object.assign(ball, { seq, matchId, at: Date.now(), openOver: openOver(state) });
    ball.forecast = forecast(ball);
    const commentary = templateCommentary(ball);

    await q(
      'INSERT INTO balls (match_id, seq, game, innings, over_no, data, commentary) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [matchId, seq, ball.game, ball.innings, ball.over, JSON.stringify(ball), commentary],
    );
    await q('UPDATE matches SET last_seq = $2, state = $3 WHERE id = $1', [matchId, seq, JSON.stringify(state)]);

    if (completedOver) await scoreOver(q, matchId, completedOver);
    if (ball.inningsEnd) {
      await q(
        `UPDATE predictions SET status = 'void' WHERE match_id = $1 AND game = $2 AND innings = $3 AND status = 'pending'`,
        [matchId, ball.game, ball.innings],
      );
    }
    // The demo loops forever, so old games' balls are pruned to bound storage.
    if (ball.matchEnd) await q('DELETE FROM balls WHERE match_id = $1 AND game <= $2', [matchId, ball.game - keepGames]);
    return { ball: { ...ball, commentary, ai: false }, state, completedOver };
  });
}

async function scoreOver(q, matchId, { game, innings, over, runs }) {
  // Points depend only on the bucket, so three set-based updates score any number of fans.
  for (const bucket of ['0-5', '6-10', '11+']) {
    await q(
      `UPDATE predictions SET status = 'scored', actual_runs = $5, points = $6
       WHERE match_id = $1 AND game = $2 AND innings = $3 AND over_no = $4 AND bucket = $7 AND status = 'pending'`,
      [matchId, game, innings, over, runs, pointsFor(bucket, runs), bucket],
    );
  }
}

export async function addPrediction(db, { userId, matchId, innings, over, bucket }) {
  return db.tx(async (q) => {
    const { rows } = await q('SELECT state FROM matches WHERE id = $1 FOR SHARE', [matchId]);
    if (!rows.length) throw new HttpError(404, 'Match not found');
    const open = openOver(rows[0].state);
    if (innings !== open.innings || over !== open.over) {
      throw new HttpError(409, `Predictions are open only for innings ${open.innings}, over ${open.over}`);
    }
    const inserted = await q(
      `INSERT INTO predictions (user_id, match_id, game, innings, over_no, bucket) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (user_id, match_id, game, innings, over_no) DO NOTHING RETURNING id`,
      [userId, matchId, open.game, innings, over, bucket],
    );
    if (!inserted.rows.length) throw new HttpError(409, 'You have already predicted this over');
    return { id: inserted.rows[0].id, matchId, innings, over, bucket, status: 'pending' };
  });
}

export async function myPredictions(db, userId, matchId) {
  const { rows } = await db.query(
    `SELECT game, innings, over_no AS over, bucket, status, actual_runs AS "actualRuns", points
     FROM predictions WHERE user_id = $1 AND match_id = $2 ORDER BY id DESC LIMIT 20`,
    [userId, matchId],
  );
  return rows;
}

export async function leaderboard(db, matchId) {
  const { rows } = await db.query(
    `SELECT u.id AS "userId", u.name, SUM(p.points)::int AS points,
            COUNT(*) FILTER (WHERE p.points = 10)::int AS exact, COUNT(*)::int AS predictions
     FROM predictions p JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1
     GROUP BY u.id, u.name
     ORDER BY points DESC, exact DESC, u.id LIMIT 50`,
    [matchId],
  );
  return rows.map((row, i) => ({ rank: i + 1, ...row }));
}
