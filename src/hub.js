// WebSocket fan-out. Each socket keeps `next`, the next seq it needs. Live
// delivery and reconnect replay are the same mechanism: never send anything but
// `next`; if a gap appears, read it from the buffer or the database first.
import { WebSocketServer } from 'ws';
import { ballsSince, getMatch } from './store.js';

const BUFFER_SIZE = 300;
const PAGE = 500;
const MAX_BACKLOG_BYTES = 2_000_000;

export function createHub({ server, db, bus }) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });
  const rooms = new Map(); // matchId -> Set<socket>
  let roundTrip = null;
  const buffers = new Map(); // matchId -> contiguous recent balls

  const send = (ws, data) => {
    if (ws.readyState !== 1) return false;
    // A client that cannot keep up is dropped; it reconnects with `since` and loses nothing.
    if (ws.bufferedAmount > MAX_BACKLOG_BYTES) {
      ws.terminate();
      return false;
    }
    ws.send(data);
    return true;
  };

  const fromBuffer = (matchId, seq) => {
    const buffer = buffers.get(matchId);
    if (!buffer?.length || seq < buffer[0].seq || seq > buffer.at(-1).seq) return null;
    return buffer.slice(seq - buffer[0].seq);
  };

  async function catchUp(ws) {
    if (ws.busy) {
      ws.dirty = true; // something new arrived mid-replay: loop once more
      return;
    }
    ws.busy = true;
    try {
      do {
        ws.dirty = false;
        let balls;
        do {
          balls = fromBuffer(ws.matchId, ws.next) ?? (await ballsSince(db, ws.matchId, ws.next - 1, PAGE));
          for (const ball of balls) {
            if (ball.seq < ws.next) continue;
            if (!send(ws, JSON.stringify(ball))) return;
            ws.next = ball.seq + 1;
          }
          if (balls.length === PAGE) await new Promise((resolve) => setImmediate(resolve));
        } while (balls.length === PAGE);
      } while (ws.dirty);
    } catch (err) {
      console.error('replay failed', err.message);
      ws.close(1011, 'replay failed');
    } finally {
      ws.busy = false;
    }
  }

  function remember(matchId, ball) {
    let buffer = buffers.get(matchId);
    if (!buffer) buffers.set(matchId, (buffer = []));
    const last = buffer.at(-1)?.seq;
    if (last !== undefined && ball.seq <= last) return;
    if (last !== undefined && ball.seq !== last + 1) buffer.length = 0;
    buffer.push(ball);
    if (buffer.length > BUFFER_SIZE) buffer.shift();
  }

  bus.subscribe(({ matchId, message }) => {
    const room = rooms.get(matchId);
    if (message.type === 'ball') remember(matchId, message);
    if (message.type === 'commentary') {
      const ball = buffers.get(matchId)?.find((b) => b.seq === message.seq);
      if (ball) Object.assign(ball, { commentary: message.text, ai: true });
    }
    if (!room?.size) return;
    const data = JSON.stringify(message); // serialise once for the whole room
    for (const ws of room) {
      if (message.type !== 'ball') send(ws, data);
      else if (!ws.busy && message.seq === ws.next) {
        if (send(ws, data)) ws.next += 1;
      } else if (message.seq >= ws.next) catchUp(ws);
    }
  });

  wss.on('connection', async (ws, req) => {
    ws.on('error', () => ws.terminate());
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; if(ws.sentAt) roundTrip = Date.now() - ws.sentAt; });
    try {
      const url = new URL(req.url, 'http://localhost');
      const matchId = url.searchParams.get('matchId') ?? '';
      const sinceParam = url.searchParams.get('since');
      const since = Number(sinceParam);
      if (sinceParam !== null && !(Number.isInteger(since) && since >= 0)) return ws.close(1008, 'invalid since');
      const match = await getMatch(db, matchId);

      ws.matchId = matchId;
      ws.busy = true; // hold live balls until the replay has been sent
      let room = rooms.get(matchId);
      if (!room) rooms.set(matchId, (room = new Set()));
      room.add(ws);
      ws.on('close', () => room.delete(ws));
      bus.markWatched();

      // Re-read after joining so nothing committed in between can be skipped.
      const { last_seq: lastSeq } = await getMatch(db, match.id);
      const ahead = sinceParam !== null && since > lastSeq; // client has data from a wiped database
      ws.next = sinceParam === null || ahead ? lastSeq + 1 : since + 1;
      send(ws, JSON.stringify({ type: 'hello', lastSeq, reset: ahead, serverTime: Date.now() }));
      ws.busy = false;
      await catchUp(ws);
    } catch (err) {
      ws.close(err.status === 404 ? 1008 : 1011, err.status === 404 ? 'unknown match' : 'server error');
    }
  });

  const heartbeat = setInterval(() => {
    if (wss.clients.size) bus.markWatched();
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.sentAt = Date.now();
      ws.ping();
    }
  }, 10_000);

  return {
    clients: () => wss.clients.size,
    ping: () => roundTrip,
    close: () => {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}
