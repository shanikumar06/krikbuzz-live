import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import * as webpush from 'web-push';
import { createApp } from '../src/app.js';

const app = await createApp({
  databaseUrl: process.env.TEST_DATABASE_URL || '', dataDir: 'memory://', redisUrl: process.env.TEST_REDIS_URL || '',
  jwtSecret: 'test-secret-test-secret-test-secret', adminEmail: 'admin@test.io', adminPassword: 'admin-pass',
  simulator: false, ballIntervalMs: 2500, trustProxy: 1, llm: { commentaryPerMin: 0 }, vapid: { subject: 'mailto:a@b.co' },
});
await new Promise((resolve) => app.server.listen(0, resolve));
const base = `http://localhost:${app.server.address().port}`;
const run = Date.now();

async function call(path, { token, body, ip, method = body ? 'POST' : 'GET' } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body && { 'content-type': 'application/json' }),
      ...(token && { authorization: `Bearer ${token}` }),
      ...(ip && { 'x-forwarded-for': ip }),
    },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const signup = async (name, extra) =>
  (await call('/api/auth/signup', { body: { email: `${name}${run}@t.io`, password: 'secret123', name, ...extra } })).body;

function socket(since) {
  const messages = [];
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?matchId=demo${since === undefined ? '' : `&since=${since}`}`);
  ws.on('message', (raw) => messages.push(JSON.parse(raw)));
  return { ws, messages, open: new Promise((r) => ws.on('open', r)), balls: () => messages.filter((m) => m.type === 'ball') };
}
const until = async (check) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(check(), 'timed out');
};

let fan, rival, admin;
const simulate = (body = {}) => call('/api/matches/demo/simulate', { token: admin.token, body });
const predict = (who, over, bucket, innings = 1) =>
  call('/api/matches/demo/predictions', { token: who.token, body: { innings, over, bucket } });

test.after(() => app.close());

test('health and matches', async () => {
  assert.deepEqual((await call('/api/health')).body, { status: 'ok' });
  assert.equal((await call('/api/matches')).body.matches[0].id, 'demo');
  assert.equal((await call('/api/matches/nope/balls')).status, 404);
});

test('signup, login, and roles enforced on the server', async () => {
  fan = await signup('fan', { role: 'admin' });
  rival = await signup('rival');
  assert.equal(fan.user.role, 'fan', 'role in the request body is ignored');
  assert.ok(fan.token);
  assert.equal(fan.user.password_hash, undefined);
  const login = await call('/api/auth/login', { body: { email: fan.user.email, password: 'secret123' } });
  assert.equal(login.status, 200);
  assert.equal((await call('/api/auth/login', { body: { email: fan.user.email, password: 'wrong-pass' } })).status, 401);
  admin = (await call('/api/auth/login', { body: { email: 'admin@test.io', password: 'admin-pass' } })).body;
  assert.equal((await call('/api/matches/demo/simulate', { body: {} })).status, 401);
  assert.equal((await call('/api/matches/demo/simulate', { token: fan.token, body: {} })).status, 403);
  assert.equal((await call('/api/matches/demo/simulate', { token: `${fan.token}x`, body: {} })).status, 401);
});

test('predictions: one per over, locked at the first ball, scored after the over', async () => {
  assert.equal((await predict(fan, 1, '0-5')).status, 201);
  assert.equal((await predict(fan, 1, '11+')).status, 409, 'no double prediction');
  assert.equal((await predict(rival, 1, '6-10')).status, 201);
  assert.equal((await predict(fan, 2, '0-5')).status, 409, 'only the next over is open');
  assert.equal((await predict(fan, 1, '7')).status, 400);
  await simulate({ outcome: '1' });
  assert.equal((await predict(await signup('late'), 1, '0-5')).status, 409, 'locked');
  await simulate({ count: 5, outcome: '0' });
  const board = (await call('/api/matches/demo/leaderboard')).body.leaderboard;
  assert.deepEqual(board.map((r) => [r.name, r.points]), [['fan', 10], ['rival', 3]]);
});

test('concurrent identical predictions create only one', async () => {
  const results = await Promise.all(Array.from({ length: 8 }, () => predict(fan, 2, '0-5')));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
});

test('websocket: live balls, then every missed ball in order on reconnect', async () => {
  const live = socket(0);
  await until(() => live.balls().length === 6);
  await simulate({ count: 2 });
  await until(() => live.balls().length === 8);
  live.ws.close();
  await simulate({ count: 20 });

  const back = socket(8);
  await back.open;
  await Promise.all([simulate({ count: 10 }), simulate({ count: 10 })]); // live balls arrive during replay
  await until(() => back.balls().length === 40);
  assert.deepEqual(back.balls().map((b) => b.seq), Array.from({ length: 40 }, (_, i) => i + 9));
  back.ws.close();

  const rest = (await call('/api/matches/demo/balls?since=8')).body.balls;
  assert.deepEqual(rest.map((b) => b.seq), back.balls().map((b) => b.seq));
  assert.ok(rest.every((b) => b.commentary));
});

test('chat: realtime, moderation 422, 5 messages per 10 seconds', async () => {
  const watcher = socket();
  await until(() => watcher.messages.length);
  const chat = (text, who = fan) => call('/api/matches/demo/chat', { token: who.token, body: { text } });
  assert.equal((await chat('hello all')).status, 201);
  await until(() => watcher.messages.some((m) => m.type === 'chat' && m.text === 'hello all'));
  assert.equal((await chat('you idiot')).status, 422);
  for (let i = 0; i < 3; i++) assert.equal((await chat(`msg ${i}`)).status, 201);
  assert.equal((await chat('one too many')).status, 429);
  assert.equal((await chat('other fans unaffected', rival)).status, 201);
  assert.equal((await call('/api/matches/demo/chat', { body: { text: 'anon' } })).status, 401);
  watcher.ws.close();
});

test('ask returns an answer', async () => {
  const res = await call('/api/matches/demo/ask', { token: fan.token, body: { question: 'Who is the top scorer?' } });
  assert.equal(res.status, 200);
  assert.equal(typeof res.body.answer, 'string');
});

test('an innings end produces a summary with three highlights', async () => {
  for (let i = 0; i < 3; i++) await simulate({ count: 4, outcome: 'wicket' });
  let summaries = [];
  for (let i = 0; i < 50 && !summaries.length; i++) summaries = (await call('/api/matches/demo/summaries')).body.summaries;
  assert.equal(summaries[0].highlights.length, 3);
});

test('push accepts only real push services', async () => {
  const keys = { p256dh: 'x', auth: 'y' };
  const bad = await call('/api/matches/demo/push', { body: { endpoint: 'https://169.254.169.254/x', keys } });
  assert.equal(bad.status, 400);
  const good = await call('/api/matches/demo/push', { body: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys } });
  assert.equal(good.status, 201);
});

test('the push library can build a request with our VAPID keys', async () => {
  const { createECDH, randomBytes } = await import('node:crypto');
  const client = createECDH('prime256v1');
  client.generateKeys();
  const vapid = webpush.generateVAPIDKeys();
  const details = webpush.generateRequestDetails(
    { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: client.getPublicKey('base64url'), auth: randomBytes(16).toString('base64url') } },
    'hi', { vapidDetails: { subject: 'mailto:a@b.co', ...vapid }, TTL: 60 });
  assert.equal(details.method, 'POST');
});

test('monitoring is restricted to admins', async () => {
  const path = '/api/admin/metrics';
  assert.equal((await call(path)).status, 401);
  assert.equal((await call(path, { token: fan.token })).status, 403);
  const res = await call(path, { token: admin.token });
  assert.equal(res.status, 200);
  assert.equal(typeof res.body.metrics['Connected sockets'], 'number');
});

test('history is ordered, with complete forecasts and grounded question references', async () => {
  const { body } = await call('/api/matches/demo/history/1');
  assert.ok(body.balls.length);
  for (const [i,b] of body.balls.entries()) {
    assert.equal(b.seq,i+1);
    assert.equal(Object.values(b.forecast).reduce((s,x)=>s+x,0),100);
  }
  assert.equal((await call('/api/matches/demo/history/0')).status,400);
  const res = await call('/api/matches/demo/ask',{token:fan.token,body:{question:'Runs in the last three overs?'}});
  assert.ok(res.body.grounded);
  assert.ok(res.body.evidence.checkpoints.length);
});

test('browser sessions are HttpOnly, reject missing CSRF headers and revoke on logout',async()=>{
 const path=base+'/api/auth/';
 const headers={'content-type':'application/json','X-Krikbuzz':'browser'};
 const login=await fetch(path+'login',{method:'POST',headers,body:JSON.stringify({email:fan.user.email,password:'secret123'})});
 const cookie=login.headers.get('set-cookie');
 assert.match(cookie,/HttpOnly/i);
 assert.match(cookie,/SameSite=Strict/i);
 assert.equal((await login.json()).token,undefined);
 const replay={cookie:cookie.split(';')[0]};
 assert.equal((await fetch(path+'me',{headers:replay})).status,200);
 assert.equal((await fetch(path+'logout',{method:'POST',headers:replay})).status,403);
 assert.equal((await fetch(path+'logout',{method:'POST',headers:{...headers,...replay}})).status,200);
 assert.equal((await fetch(path+'me',{headers:replay})).status,401);
 assert.equal((await call('/api/auth/me',{token:fan.token})).status,200);
});
test('push tests require the matching subscription',async()=>{
 const r=await call('/api/matches/demo/push/test',{body:{id:crypto.randomUUID(),subscription:{endpoint:'https://fcm.googleapis.com/fcm/send/abc',keys:{auth:'unknown'}}}});
 assert.equal(r.status,404);
});
