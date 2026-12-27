import 'dotenv/config';
import { randomBytes } from 'node:crypto';

const env = process.env;
const num = (name, fallback) => (env[name] === undefined || env[name] === '' ? fallback : Number(env[name]));
const production = env.NODE_ENV === 'production';

if (production && (env.JWT_SECRET ?? '').length < 32) {
  throw new Error('JWT_SECRET (32+ characters) is required in production');
}

export const config = {
  port: num('PORT', 3000),
  jwtSecret: env.JWT_SECRET || randomBytes(32).toString('hex'),
  databaseUrl: env.DATABASE_URL || '',
  dataDir: env.DATA_DIR || './data/pg',
  redisUrl: env.REDIS_URL || '',
  adminEmail: env.ADMIN_EMAIL || '',
  adminPassword: env.ADMIN_PASSWORD || '',
  simulator: env.SIMULATOR !== 'off',
  ballIntervalMs: Math.min(num('BALL_INTERVAL_MS', 2500), 3000),
  trustProxy: num('TRUST_PROXY', 1),
  keepGames: num('KEEP_GAMES', 100),
  llm: {
    provider: env.LLM_PROVIDER || (env.GROQ_API_KEY ? 'groq' : env.GEMINI_API_KEY ? 'gemini' : env.OPENROUTER_API_KEY ? 'openrouter' : ''),
    apiKey: env.LLM_API_KEY || env.GROQ_API_KEY || env.GEMINI_API_KEY || env.OPENROUTER_API_KEY || '',
    baseUrl: env.LLM_BASE_URL || '',
    model: env.LLM_MODEL || '',
    commentaryPerMin: num('LLM_COMMENTARY_PER_MIN', 8),
    commentaryPerDay: num('LLM_COMMENTARY_PER_DAY', 60),
  },
  vapid: {
    publicKey: env.VAPID_PUBLIC_KEY || '',
    privateKey: env.VAPID_PRIVATE_KEY || '',
    subject: env.VAPID_SUBJECT || 'mailto:admin@example.com',
  },
};
