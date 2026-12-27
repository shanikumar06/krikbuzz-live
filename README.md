# Krikbuzz Live

A real-time cricket match centre: live score, ball-by-ball feed, over predictions, leaderboard,
moderated fan chat, AI commentary and "Ask the match". Node.js, Express, `ws`, Postgres, Redis (optional),
plain HTML/CSS/JS client.

## Run it

Needs Node 20 or newer.

```bash
npm install
cp .env.example .env      # set ADMIN_EMAIL / ADMIN_PASSWORD, and an AI key if you have one
npm start                 # http://localhost:3000
```

With no `DATABASE_URL` it uses an embedded Postgres (PGlite) in `./data`. With no AI key, commentary,
moderation and "Ask" fall back to local rules.

Two instances with Postgres and Redis: `docker compose up --build` (ports 3000 and 3001).

## Test

```bash
npm test                                        # unit + contract tests
npm run loadtest -- http://localhost:3000 50 30  # 50 clients, delivery spread, reconnect replay
TEST_DATABASE_URL=postgres://... TEST_REDIS_URL=redis://... npm test   # use a throwaway database
```

## API

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/api/health` | - | `{"status":"ok"}` |
| POST | `/api/auth/signup` | - | `{email,password,name}` returns `{token,user}` |
| POST | `/api/auth/login` | - | `{email,password}` returns `{token,user}` |
| GET | `/api/matches`, `/api/matches/:id` | - | |
| GET | `/api/matches/:id/balls?since=<seq>` | - | up to 5000 balls, `hasMore` if there are more |
| GET | `/api/matches/:id/scorecard`, `/summaries`, `/leaderboard`, `/chat` | - | |
| POST | `/api/matches/:id/predictions` | fan | `{innings,over,bucket}`; 409 if locked or repeated |
| GET | `/api/matches/:id/predictions/me` | fan | |
| POST | `/api/matches/:id/chat` | fan | `{text}`; 422 abusive, 429 over 5 per 10 s |
| POST | `/api/matches/:id/ask` | fan | `{question}` returns `{answer}` |
| POST | `/api/matches/:id/simulate` | **admin** | `{count?,outcome?}` outcome: `0`-`6`, `wicket`, `wide`, `noball`, `legbye` |
| POST/DELETE | `/api/matches/:id/push` | - | Web Push subscription |
| WS | `/ws?matchId=<id>&since=<seq>` | - | `hello`, `ball`, `commentary`, `over`, `chat`, `summary` |

Without `since`, the socket sends only new balls. In a ball message `over` is 1-based and `label`
is cricket notation (`0.1` is the first ball).

## Deploy (Render + a hosted Postgres such as Neon)

1. Push this folder to GitHub.
2. Create a free Postgres database and copy its connection string (keep `sslmode=require`).
3. In Render choose New, Blueprint, pick the repo, and fill in `DATABASE_URL`, `ADMIN_EMAIL`,
   `ADMIN_PASSWORD` and one AI key.
4. Check `https://<your-app>/api/health`, then run the load test against that URL.

Free plan limits to know about (checked December 2026):

- Render's free web service sleeps after 15 minutes without traffic and takes about a minute to wake,
  so the match is not "always live" then. Point an uptime monitor at `/api/health` during judging.
- Neon's free plan has 100 CU-hours a month (about 400 hours of the smallest compute). Running
  non-stop uses that in about 16 days.
- Groq's free quota for the default model is small (about 100 requests a day). Commentary is capped
  (`LLM_COMMENTARY_PER_DAY`) and verified lines are reused.

## Match tools

- Open **Insights** for team curves and innings breakdowns. Each new delivery includes a forecast from 1,024 seeded Monte Carlo trials under the simulator's fixed outcome distribution. These percentages describe the demo only. The model treats both teams equally and counts ties separately.
- Open **Replay** to select a retained game and seek, filter highlights or change playback speed. Replay uses a snapshot. The header and predictions remain live. Reopen Replay to refresh. GET /api/matches/demo/history/1 returns game 1 while retained.
- **Listen live** reads new balls using the device's English or Hindi voices. Install the desired language on the device if unavailable. Hindi uses delivery facts. Playback skips reconnect backlogs.
- **Ask** includes sequence references and score checkpoints. Try “Runs in the last three overs?” or “Current partnership?”. These work without provider access.
- Sign in as an administrator and expand **Admin · Live monitoring** to poll GET /api/admin/metrics every five seconds. These counters reset per process. Ping is WebSocket round-trip time, separate from ball delivery latency.
- For Gemini set GEMINI_API_KEY on the service. Check the last provider error and response count while a fan is connected. A configured key alone does not verify successful generation. Rejected requests back off and the feed continues with templates.
- Run the load test with synchronized clocks. Both inter-client spread and observed server-to-client delay must be under 1,000 ms.

## Verification and access

- Run `npm ci && npm test`. Run `npm run browser` with Chromium installed at /usr/bin/chromium or set CHROME_PATH. It starts an isolated in-memory match with temporary admin credentials and checks both phone and desktop layouts. Set DEMO_PATH to a PNG path to capture the admin panel. Add VERIFY_AUDIO=1 to exercise playback on headless Linux without system voices. Install espeak-ng for this check. The Docker image includes it.
- For a read-only UI check against a deployment run `npm run browser -- https://your-service.example`. This skips administrator login. On the live site, sign in with the configured admin account and expand Live monitoring. Only admins can read these counters.
- To verify push on a supported HTTPS browser, enable wicket alerts and choose **Test this device**. The service worker checks for the notification and confirms the matching test ID. Provider acceptance alone is not a delivery receipt. Unsubscribe to stop alerts.
- The browser sends X-Krikbuzz with value browser. Session cookies are HttpOnly and SameSite Strict with Secure enabled in production. API clients can still obtain Bearer tokens. Both modes expire after 24 hours and POST /api/auth/logout revokes the current session. Users on the previous token format must sign in again. New passwords require at least eight characters.
- A no-ball gives a free hit that survives another illegal delivery. Byes count towards team runs only. Level scores trigger paired six-ball, two-wicket Super Overs until a winner emerges. Predictions remain for regulation overs. During tie-breaks the next prediction is for the next game. Tie estimates refer to level scores before the next tie-break.
