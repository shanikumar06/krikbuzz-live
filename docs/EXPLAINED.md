# The project in simple words (for your walkthrough)

## How I approached it
1. **Read the marking table first.** Realtime (20), AI (18), predictions (15) and engineering (15) are
   worth the most, so correctness there came before looks.
2. **Made one source of truth.** Every ball is a numbered row in the database. Score, scorecard,
   leaderboard and AI answers are all worked out from it.
3. **Kept cricket rules in one pure file** (`src/cricket.js`) so they can be tested without a server.
4. **Built in order:** rules, storage, API, WebSocket, AI, web app, tests, load test.
5. **Made every outside service optional**, so the app still runs if Redis or the AI is missing.

## Which file does what
| File | Job |
|---|---|
| `src/cricket.js` | overs, strike, wickets, points, scorecard |
| `src/store.js` | database work: bowl a ball, save a prediction, leaderboard |
| `src/hub.js` | WebSocket: send balls, replay missed ones |
| `src/bus.js` | share events and rate limits (memory or Redis) |
| `src/auth.js` | password hashing, login token, roles |
| `src/app.js` | all API routes and the simulator |
| `src/ai/` | commentary, moderation, ask, summary |
| `public/` | the phone web app and offline support |
| `test/`, `scripts/loadtest.js` | proof that it works |

## Words you should be able to explain
- **seq:** ball number that only goes up. It is how a phone says "give me everything after 120".
- **WebSocket:** a connection that stays open so the server can push.
- **Transaction and row lock:** several database changes happen together, one writer at a time.
- **JWT:** a signed login token. The role is read from the database, so editing the token does nothing.
- **bcrypt:** slow password hashing, so stolen hashes are hard to crack.
- **Pub/sub:** instance A publishes a ball, instance B receives it and sends it to its own fans.
- **Leader lock:** with two instances only one bowls; if it stops, the other takes over.
- **Grounding:** the AI may choose or decorate, but facts and numbers come from our data.

## Practice questions
- *Why not let the AI answer directly?* It can invent numbers. Code cannot make up a score.
- *Two taps on predict at once?* The database unique rule keeps one and returns 409 for the other.
- *AI is slow or down?* The ball is already sent with a template line. The AI line replaces it later.
- *Redis goes down?* Balls are still saved. When messages flow again, the hub sees the gap in seq and
  fills it from the database.
- *Why plain JavaScript instead of React?* One screen, no build step, fast on a cheap phone.

Before the walkthrough, open each file, run `npm test`, and break one rule on purpose to see which
test fails.
