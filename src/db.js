// One small interface over two drivers: a Postgres server (DATABASE_URL) or
// PGlite, real Postgres compiled to WebAssembly, for zero-setup local runs.
import { mkdirSync } from 'node:fs';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  id UUID PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  state JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS balls (
  match_id TEXT NOT NULL REFERENCES matches(id),
  seq INTEGER NOT NULL,
  game INTEGER NOT NULL,
  innings SMALLINT NOT NULL,
  over_no SMALLINT NOT NULL,
  data JSONB NOT NULL,
  commentary TEXT NOT NULL,
  ai BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (match_id, seq)
);
CREATE INDEX IF NOT EXISTS balls_game ON balls (match_id, game, innings, seq);
CREATE TABLE IF NOT EXISTS predictions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  match_id TEXT NOT NULL REFERENCES matches(id),
  game INTEGER NOT NULL,
  innings SMALLINT NOT NULL,
  over_no SMALLINT NOT NULL,
  bucket TEXT NOT NULL CHECK (bucket IN ('0-5','6-10','11+')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','scored','void')),
  actual_runs INTEGER,
  points INTEGER NOT NULL DEFAULT 0,
  UNIQUE (user_id, match_id, game, innings, over_no)
);
CREATE INDEX IF NOT EXISTS predictions_over ON predictions (match_id, game, innings, over_no);
CREATE TABLE IF NOT EXISTS chat_messages (
  id SERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_match ON chat_messages (match_id, id);
CREATE TABLE IF NOT EXISTS summaries (
  match_id TEXT NOT NULL REFERENCES matches(id),
  game INTEGER NOT NULL,
  innings SMALLINT NOT NULL,
  data JSONB NOT NULL,
  PRIMARY KEY (match_id, game, innings)
);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id),
  subscription JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value JSONB NOT NULL);
`;

export async function createDb({ databaseUrl, dataDir }) {
  if (databaseUrl) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 20 });
    pool.on('error', (err) => console.error('postgres pool error', err.message));
    const tx = async (fn) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn((sql, params) => client.query(sql, params));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    };
    // Advisory lock: two instances booting together must not race on CREATE TABLE.
    await tx(async (q) => {
      await q('SELECT pg_advisory_xact_lock(727001)');
      await q(SCHEMA);
    });
    return { query: (sql, params) => pool.query(sql, params), tx, close: () => pool.end() };
  }

  const { PGlite } = await import('@electric-sql/pglite');
  if (!dataDir.startsWith('memory://')) mkdirSync(dataDir, { recursive: true });
  const lite = await PGlite.create(dataDir);
  await lite.exec(SCHEMA);
  return {
    query: (sql, params) => lite.query(sql, params),
    tx: (fn) => lite.transaction((t) => fn((sql, params) => t.query(sql, params))),
    close: () => lite.close(),
  };
}
