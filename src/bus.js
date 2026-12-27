// Everything that must be shared between instances: events, rate limits,
// the "who runs the simulator" lock and the "is anyone watching" flag.
// Uses Redis when REDIS_URL is set, otherwise in-memory (single instance).
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';

const CHANNEL = 'krikbuzz:events';

function memoryBus() {
  const emitter = new EventEmitter();
  const hits = new Map();
  let watchedUntil = 0;
  const sweeper = setInterval(() => {
    const cutoff = Date.now() - 60_000;
    for (const [key, list] of hits) if (list.at(-1) < cutoff) hits.delete(key);
  }, 60_000);
  sweeper.unref();
  return {
    kind: 'memory',
    publish: async (event) => { emitter.emit('event', event); },
    subscribe: (fn) => emitter.on('event', fn),
    async allow(key, limit, windowMs) {
      const now = Date.now();
      const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
      const ok = recent.length < limit;
      if (ok) recent.push(now);
      hits.set(key, recent);
      return ok;
    },
    isLeader: async () => true,
    markWatched: async () => { watchedUntil = Date.now() + 15_000; },
    isWatched: async () => Date.now() < watchedUntil,
    close: async () => clearInterval(sweeper),
  };
}

// Atomic sliding window: count only accepted hits.
const LIMIT_LUA = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, ARGV[1] - ARGV[2])
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
redis.call('ZADD', KEYS[1], ARGV[1], ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return 1`;

// Take the lock if free, extend it if it is already ours.
const LEADER_LUA = `
if redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) then return 1 end
if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('PEXPIRE', KEYS[1], ARGV[2]) return 1 end
return 0`;

async function redisBus(url) {
  const { Redis } = await import('ioredis');
  const pub = new Redis(url);
  const sub = new Redis(url);
  for (const client of [pub, sub]) client.on('error', (err) => console.error('redis error', err.message));
  const handlers = [];
  await sub.subscribe(CHANNEL);
  sub.on('message', (_channel, raw) => {
    const event = JSON.parse(raw);
    for (const fn of handlers) fn(event);
  });
  const id = randomUUID();
  return {
    kind: 'redis',
    publish: (event) => pub.publish(CHANNEL, JSON.stringify(event)),
    subscribe: (fn) => handlers.push(fn),
    allow: async (key, limit, windowMs) =>
      (await pub.eval(LIMIT_LUA, 1, `krikbuzz:limit:${key}`, Date.now(), windowMs, limit, randomUUID())) === 1,
    isLeader: async (ttlMs) => (await pub.eval(LEADER_LUA, 1, 'krikbuzz:leader', id, ttlMs)) === 1,
    markWatched: () => pub.set('krikbuzz:watched', '1', 'PX', 15_000),
    isWatched: async () => (await pub.exists('krikbuzz:watched')) === 1,
    close: async () => { sub.disconnect(); pub.disconnect(); },
  };
}

export const createBus = (redisUrl) => (redisUrl ? redisBus(redisUrl) : memoryBus());
