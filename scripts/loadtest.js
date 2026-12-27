// The evaluators' test: N clients, every ball to every client within 1 s, then reconnect replay.
// Usage: npm run loadtest -- https://your-app.example.com 50 60
import WebSocket from 'ws';

const base = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const clients = Number(process.argv[3] || 50);
const seconds = Number(process.argv[4] || 30);
const wsBase = base.replace(/^http/, 'ws');

function connect(since, onBall) {
  const ws = new WebSocket(`${wsBase}/ws?matchId=demo${since === undefined ? '' : `&since=${since}`}`);
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    if (msg.type === 'ball') onBall(msg, Date.now());
  });
  ws.on('error', (err) => { console.error('socket error:', err.message); process.exit(1); });
  return new Promise((resolve) => ws.on('open', () => resolve(ws)));
}

const seen = Array.from({ length: clients }, () => new Map());
const sockets = await Promise.all(seen.map((map) => connect(undefined, (b, t) => map.set(b.seq, { at: b.at, t }))));
console.log(`${clients} clients connected to ${base}, listening for ${seconds}s...`);
await new Promise((r) => setTimeout(r, seconds * 1000));
sockets.forEach((ws) => ws.close());

// Compare between clients (independent of server/client clock differences).
const seqs = [...new Set(seen.flatMap((m) => [...m.keys()]))].sort((a, b) => a - b).slice(1, -1);
let missed = 0, maxSpread = 0, maxDelay = 0;
for (const seq of seqs) {
  const got = seen.map((m) => m.get(seq)).filter(Boolean);
  missed += clients - got.length;
  maxSpread = Math.max(maxSpread, Math.max(...got.map((g) => g.t)) - Math.min(...got.map((g) => g.t)));
  maxDelay = Math.max(maxDelay, ...got.map((g) => g.t - g.at));
}
console.log(`balls: ${seqs.length} | missed deliveries: ${missed} | max spread between clients: ${maxSpread} ms | max ball-to-client delay: ${maxDelay} ms (needs synced clocks)`);

const last = seqs.at(-1);
if (!last) {console.error("No complete delivery window"); process.exit(1);}
console.log('disconnected for 10 s, then resuming from seq', last);
await new Promise((r) => setTimeout(r, 10_000));
const replay = [];
const ws = await connect(last, (b) => replay.push(b.seq));
await new Promise((r) => setTimeout(r, 4000));
ws.close();
const ordered = replay.length > 0 && replay.every((s, i) => s === last + 1 + i);
console.log(`replayed ${replay.length} balls, contiguous and in order: ${ordered}`);
const pass = seqs.length > 0 && missed === 0 && maxSpread < 1000 && maxDelay < 1000 && seqs.every((s,i)=>s===seqs[0]+i) && ordered;
console.log(pass ? 'PASS' : 'FAIL');
process.exit(pass ? 0 : 1);
