import test from 'node:test';
import assert from 'node:assert/strict';
import { forecast } from '../src/forecast.js';
import { createLlm } from '../src/ai/llm.js';

test('completed chases include ties and never predict another delivery', () => {
  const outcome = (runs) =>
    forecast({ innings: 2, inningsEnd: true, score: { target: 151, runs, wickets: 5, overs: '20.0' } });
  assert.equal(outcome(151).away, 100);
  assert.equal(outcome(150).tie, 100);
  assert.equal(outcome(149).home, 100);
});

test('Gemini parses native responses and backs off when credentials are rejected', async (t) => {
  const llm = createLlm({ provider: 'gemini', apiKey: 'test-only' });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls++;
    assert.ok(url.endsWith(':generateContent'));
    assert.equal(options.headers['x-goog-api-key'], 'test-only');
    return calls === 1
      ? Response.json({ candidates: [{ content: { parts: [{ text: 'Four!' }] } }] })
      : Response.json({ error: { message: 'API key rejected' } }, { status: 401 });
  });
  assert.equal(await llm.complete('test', 'test'), 'Four!');
  assert.equal(await llm.complete('test', 'test'), null);
  assert.equal(await llm.complete('test', 'test'), null);
  assert.equal(calls, 2);
  assert.equal(llm.stats.lastError, 'HTTP 401 key rejected');
});
