import { audioFor } from './voice.js';
import { forecast } from './forecast.js';
// Wires the pieces together. createApp() is used by the server and by the tests.
import express from 'express';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createDb } from './db.js';
import { createBus } from './bus.js';
import { createHub } from './hub.js';
import { createAuth, seedAdmin } from './auth.js';
import { createPush } from './push.js';
import { createLlm } from './ai/llm.js';
import { createCommentator } from './ai/commentary.js';
import { isAllowed } from './ai/moderation.js';
import { ask } from './ai/ask.js';
import { inningsSummary } from './ai/summary.js';
import { BUCKETS, buildScorecard, openOver } from './cricket.js';
import {
  HttpError,
  addPrediction,
  ballsSince,
  gameBalls,
  getMatch,
  leaderboard,
  listMatches,
  myPredictions,
  playBall,
  seedDemoMatch,
} from './store.js';

const publicDir = fileURLToPath(new URL('../public', import.meta.url));
const MAX_REPLAY = 5000;

const matchView = (m) => ({
  id: m.id,
  title: m.title,
  status: 'live',
  lastSeq: m.last_seq,
  state: m.state,
  openOver: openOver(m.state),
});

export async function createApp(config) {
  const db = await createDb(config);
  const bus = await createBus(config.redisUrl);
  await seedDemoMatch(db);
  await seedAdmin(db, config.adminEmail, config.adminPassword);
  const llm = createLlm(config.llm);
  const push = await createPush(db, config.vapid);
  const auth = createAuth(db, config.jwtSecret);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use((_req, res, next) => {
    res.set({
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'content-security-policy':
        "default-src 'self'; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    });
    next();
  });
  app.use(express.json({ limit: '8kb' }));
  app.use(express.static(publicDir));

  const limit = (name, max, windowMs, keyOf) => async (req, res, next) => {
    if (await bus.allow(`${name}:${keyOf(req)}`, max, windowMs)) return next();
    res.set('retry-after', String(Math.ceil(windowMs / 1000)));
    throw new HttpError(429, 'Too many requests, slow down');
  };
  // Generous per-IP limit: a whole office or a load test can share one address.
  const authLimit = limit('auth', 100, 60_000, (req) => req.ip);
  const loginLimit = limit('login', 10, 60_000, (req) => `${req.ip}:${String(req.body?.email).toLowerCase()}`);

  // ---- events that follow a ball ------------------------------------------------
  const commentate = createCommentator(llm, config.llm.commentaryPerMin, config.llm.commentaryPerDay);
  const emit = (matchId, message) => bus.publish({ matchId, message });

  const counts = { balls: 0, chat: 0, blocked: 0, watched: 0, lines: 0, fallback: 0 };
  async function enrich(ball) {
    if (!(await bus.isWatched())) return; // do not spend quota with nobody watching
    counts.watched++;
    const text = llm.enabled && (await commentate(ball));
    if (!text) {
      counts.fallback++;
      return;
    }
    counts.lines++;
    await db.query('UPDATE balls SET commentary = $3, ai = true WHERE match_id = $1 AND seq = $2', [
      ball.matchId,
      ball.seq,
      text,
    ]);
    await emit(ball.matchId, { type: 'commentary', matchId: ball.matchId, seq: ball.seq, text });
  }

  async function summarise(ball) {
    const balls = (await gameBalls(db, ball.matchId, ball.game)).filter((b) => b.innings === ball.innings);
    const data = { game: ball.game, innings: ball.innings, ...(await inningsSummary(llm, balls)) };
    await db.query(
      'INSERT INTO summaries (match_id, game, innings, data) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [ball.matchId, ball.game, ball.innings, JSON.stringify(data)],
    );
    await emit(ball.matchId, { type: 'summary', matchId: ball.matchId, ...data });
  }

  async function bowl(matchId, force) {
    const { ball, state, completedOver } = await playBall(db, matchId, force, config.keepGames);
    await emit(matchId, ball);
    counts.balls++;
    if (completedOver) await emit(matchId, { type: 'over', matchId, ...completedOver });
    // None of this is awaited: the live feed never waits for AI or push.
    const background = (p) => p.catch((err) => console.error('background task failed:', err.message));
    background(enrich(ball));
    if (ball.isWicket) background(push.notifyWicket(ball));
    if (ball.inningsEnd) background(summarise(ball));
    return { ball, state };
  }

  // Every phone asks for these at about the same moment, so one query serves them all.
  const cache = new Map();
  const cached = (key, load) => {
    const hit = cache.get(key);
    if (hit && Date.now() < hit.until) return hit.value;
    const value = load();
    cache.set(key, { value, until: Date.now() + 1000 });
    value.catch(() => cache.delete(key));
    return value;
  };
  bus.subscribe(({ matchId, message }) => {
    if (message.type === 'over') cache.delete(`board:${matchId}`);
    if (message.type === 'chat') cache.delete(`chat:${matchId}`);
  });

  // ---- routes -------------------------------------------------------------------
  const api = express.Router();
  api.get('/admin/metrics', auth.require('admin'), async (_req, res) => {
    const started = performance.now();
    await db.query('SELECT 1');
    res.set('Cache-Control', 'no-store').json({
      metrics: {
        'Uptime (s)': Math.floor(process.uptime()),
        'Connected sockets': hub.clients(),
        'Last ping (ms)': hub.ping(),
        'DB query (ms)': Math.round(performance.now() - started),
        Database: config.databaseUrl ? 'Postgres' : 'Embedded',
        'Event bus': config.redisUrl ? 'Redis' : 'Local',
        'Balls published': counts.balls,
        'Messages sent': counts.chat,
        'Messages blocked': counts.blocked,
        'Active model': llm.stats.lastModel,
        'AI provider': llm.enabled ? config.llm.provider : 'Disabled',
        'AI requests': llm.stats.requests,
        'AI responses': llm.stats.responses,
        'AI failures': llm.stats.failures,
        'Last AI error': llm.stats.lastError,
        'Watched balls': counts.watched,
        'AI lines incl. reuse': counts.lines,
        'Template fallbacks': counts.fallback,
      },
    });
  });
  api.get(
    '/matches/:id/voice/:lang/:seq',
    limit('voice', 100, 60000, (req) => req.ip),
    async (req, res) => {
      const { id, lang, seq } = req.params;
      res.type('audio/wav').send(await audioFor(db, id, Number(seq), lang));
    },
  );
  api.get('/health', (_req, res) => res.json({ status: 'ok' }));
  api.get('/config', (_req, res) => res.json({ vapidPublicKey: push.publicKey, aiEnabled: llm.enabled }));
  const cookieOptions = {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
  };
  const signIn = (action) => async (req, res) => {
    const { token, user } = await auth[action](req.body);
    res.set('Cache-Control', 'no-store').status(action === 'signup' ? 201 : 200);
    if (req.get('X-Krikbuzz') === 'browser') {
      res.cookie('kb_session', token, { ...cookieOptions, maxAge: 86400000 });
      return res.json({ user });
    }
    res.json({ user, token });
  };
  api.post('/auth/signup', authLimit, signIn('signup'));
  api.post('/auth/login', authLimit, loginLimit, signIn('login'));
  api.post('/auth/logout', auth.require(), async (req, res) => {
    await db.query('DELETE FROM sessions WHERE id=$1', [req.sessionId]);
    res.clearCookie('kb_session', cookieOptions).json({ ok: true });
  });
  api.get('/auth/me', auth.require(), (req, res) => res.json({ user: req.user }));

  api.get('/matches', async (_req, res) => res.json({ matches: (await listMatches(db)).map(matchView) }));
  api.get('/matches/:id', async (req, res) => res.json({ match: matchView(await getMatch(db, req.params.id)) }));

  api.get('/matches/:id/balls', async (req, res) => {
    const since = req.query.since === undefined ? 0 : Number(req.query.since);
    if (!Number.isInteger(since) || since < 0) throw new HttpError(400, 'since must be a non-negative integer');
    await getMatch(db, req.params.id);
    const balls = await ballsSince(db, req.params.id, since, MAX_REPLAY + 1);
    const hasMore = balls.length > MAX_REPLAY;
    if (hasMore) balls.pop();
    res.json({ balls, hasMore });
  });

  api.get('/matches/:id/history/:game', async (req, res) => {
    const game = Number(req.params.game);
    if (!Number.isSafeInteger(game) || game < 1) throw new HttpError(400, 'Invalid game');
    const balls = await gameBalls(db, req.params.id, game);
    if (!balls.length) throw new HttpError(404, 'Game unavailable');
    for (const b of balls) b.forecast ??= forecast(b);
    res.json({ balls });
  });
  api.get('/matches/:id/scorecard', async (req, res) => {
    const match = await getMatch(db, req.params.id);
    let balls = await gameBalls(db, match.id, match.state.game);
    let game = match.state.game;
    if (!balls.length && game > 1) balls = await gameBalls(db, match.id, --game);
    res.json({ game, innings: buildScorecard(balls) });
  });

  api.get('/matches/:id/summaries', async (req, res) => {
    const { rows } = await db.query(
      'SELECT data FROM summaries WHERE match_id = $1 ORDER BY game DESC, innings DESC LIMIT 4',
      [req.params.id],
    );
    res.json({ summaries: rows.map((r) => r.data) });
  });

  api.post('/matches/:id/predictions', auth.require(), async (req, res) => {
    const { innings, over, bucket } = req.body ?? {};
    if (
      ![1, 2].includes(innings) ||
      !Number.isInteger(over) ||
      over < 1 ||
      over > 20 ||
      !BUCKETS.includes(bucket)
    ) {
      throw new HttpError(400, 'Send innings (1 or 2), over (1-20) and bucket (0-5, 6-10 or 11+)');
    }
    const prediction = await addPrediction(db, {
      userId: req.user.id,
      matchId: req.params.id,
      innings,
      over,
      bucket,
    });
    res.status(201).json({ prediction });
  });
  api.get('/matches/:id/predictions/me', auth.require(), async (req, res) =>
    res.json({ predictions: await myPredictions(db, req.user.id, req.params.id) }),
  );
  api.get('/matches/:id/leaderboard', async (req, res) => {
    const { id } = req.params;
    const rows = await cached(`board:${id}`, async () => {
      await getMatch(db, id);
      return leaderboard(db, id);
    });
    res.json({ leaderboard: rows });
  });

  api.get('/matches/:id/chat', async (req, res) => {
    const messages = await cached(`chat:${req.params.id}`, async () => {
      const { rows } = await db.query(
        `SELECT c.id, c.text, c.user_id AS "userId", u.name, c.created_at AS "createdAt"
         FROM chat_messages c JOIN users u ON u.id = c.user_id
         WHERE c.match_id = $1 ORDER BY c.id DESC LIMIT 50`,
        [req.params.id],
      );
      return rows.reverse();
    });
    res.json({ messages });
  });
  api.post(
    '/matches/:id/chat',
    auth.require(),
    limit('chat', 5, 10_000, (req) => req.user.id),
    async (req, res) => {
      const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      if (!text || text.length > 280) throw new HttpError(400, 'Message must be 1 to 280 characters');
      await getMatch(db, req.params.id);
      if (!(await isAllowed(llm, text))) {
        counts.blocked++;
        throw new HttpError(422, 'Message blocked by moderation');
      }
      const { rows } = await db.query(
        'INSERT INTO chat_messages (match_id, user_id, text) VALUES ($1,$2,$3) RETURNING id, created_at AS "createdAt"',
        [req.params.id, req.user.id, text],
      );
      const message = { ...rows[0], text, userId: req.user.id, name: req.user.name };
      await emit(req.params.id, { type: 'chat', matchId: req.params.id, ...message });
      counts.chat++;
      res.status(201).json({ message });
    },
  );

  api.post(
    '/matches/:id/ask',
    auth.require(),
    limit('ask', 10, 60_000, (req) => req.user.id),
    async (req, res) => {
      const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
      if (!question || question.length > 200) throw new HttpError(400, 'Question must be 1 to 200 characters');
      const match = await getMatch(db, req.params.id);
      let balls = await gameBalls(db, match.id, match.state.game);
      // Right after a restart of the loop, keep answering about the match just finished.
      let note = '';
      if (!balls.length && match.state.game > 1) {
        balls = await gameBalls(db, match.id, match.state.game - 1);
        note = 'In the match just finished: ';
      }
      balls = balls.filter((b) => b.seq <= match.last_seq);
      const { source = balls, ...result } = await ask(llm, question, balls, match.state);
      if (result.grounded && source.length)
        result.evidence = {
          game: source[0].game,
          first: source[0].seq,
          last: source.at(-1).seq,
          checkpoints: (result.intent === 'statistics'
            ? source.slice(-3)
            : source.filter((b) => b.overEnd || b === source.at(-1)).slice(-3)
          ).map((b) => ({
            seq: b.seq,
            innings: b.innings,
            overs: b.score.overs,
            runs: b.score.runs,
            wickets: b.score.wickets,
          })),
        };
      result.providerAvailable = llm.enabled && !llm.paused();
      res.json({ ...result, answer: result.grounded ? note + result.answer : result.answer });
    },
  );

  api.post('/matches/:id/simulate', auth.require('admin'), async (req, res) => {
    const count = req.body?.count ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > 50) throw new HttpError(400, 'count must be 1 to 50');
    const balls = [];
    for (let i = 0; i < count; i++) balls.push((await bowl(req.params.id, req.body?.outcome)).ball);
    res.json({ balls });
  });

  api.post('/matches/:id/push', async (req, res) => {
    await getMatch(db, req.params.id);
    await push.subscribe(req.params.id, req.body);
    res.status(201).json({ ok: true });
  });
  api.post(
    '/matches/:id/push/test',
    limit('push-test', 3, 60000, (req) => req.ip),
    async (req, res) => {
      const { subscription, id } = req.body ?? {};
      if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(String(id)))
        throw new HttpError(400, 'Invalid test ID');
      await push.test(req.params.id, subscription, id);
      res.json({ accepted: true });
    },
  );
  api.delete('/matches/:id/push', async (req, res) => {
    await push.unsubscribe(req.body?.endpoint);
    res.json({ ok: true });
  });

  api.use(() => {
    throw new HttpError(404, 'Not found');
  });
  app.use('/api', api);
  app.use((err, _req, res, _next) => {
    const status = err.status ?? 500;
    if (status >= 500) console.error(err);
    res
      .status(status)
      .json({
        error:
          status >= 500
            ? 'Something went wrong'
            : err.type === 'entity.parse.failed'
              ? 'Invalid JSON'
              : err.message,
      });
  });

  const server = createServer(app);
  const hub = createHub({ server, db, bus });

  // ---- simulator ----------------------------------------------------------------
  let timer = null;
  let stopped = false;
  async function tick() {
    const started = Date.now();
    try {
      // With several instances, only the holder of the Redis lock bowls.
      if (await bus.isLeader(config.ballIntervalMs * 2)) await bowl('demo');
    } catch (err) {
      console.error('simulator tick failed:', err.message);
    }
    if (!stopped) timer = setTimeout(tick, Math.max(0, config.ballIntervalMs - (Date.now() - started)));
  }
  if (config.simulator) timer = setTimeout(tick, 200);

  return {
    server,
    db,
    hub,
    async close() {
      stopped = true;
      clearTimeout(timer);
      hub.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await bus.close();
      await db.close();
    },
  };
}
