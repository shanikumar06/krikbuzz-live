# Design notes

```
 phones ──HTTP──► Express API ──► Postgres (users, balls, predictions, chat)
   ▲                 │  ▲
   └──WebSocket── hub ◄─┴── bus (memory, or Redis pub/sub) ◄── simulator (one leader)
                                  AI: commentary, moderation, ask router, summary
```

## One ball, end to end
1. In one transaction: lock the match row, take `seq = last_seq + 1`, apply the cricket rules,
   insert the ball with a template commentary line, save the new state, score the over if it ended.
2. Publish the ball; every instance sends it to its sockets.
3. Only then, without blocking: ask the AI for a better line, send wicket pushes, build the summary.

## How does a reconnecting fan get missed balls?
The phone remembers the last `seq` and reconnects with `since=<seq>`. Each socket has a cursor
`next`. The hub only ever sends ball `next`; if a newer ball arrives first, it first reads the gap
from a 300-ball memory buffer, or from the database for longer gaps. Replay and live delivery are the
same code, so there are no gaps, duplicates or reordering. Clients also ignore a repeated `seq`.

## How do you stop the AI inventing stats?
- **Ask:** the model never writes the answer. Rules (or the model, for unusual phrasing) pick one of a
  fixed list of intents, or describes a statistics query (metric, player, team, overs, ranking) for
  free-form questions; code computes the numbers from stored balls. Anything else is refused. The model
  could still misread a question, so query answers repeat the filters that were used.
- **Commentary:** the model sees one ball only. Its line is rejected if it contains a number, result,
  milestone, wicket claim or player not in that ball. The template line stays instead. This is a filter,
  not a proof: a purely descriptive claim ("through covers") can still pass.
- **Summary:** highlights are computed by code; an AI headline with an unknown number is discarded.

## Prediction locking
An over locks at its first delivery (including a wide). Submitting takes a shared lock on the match
row and bowling takes an exclusive one, so a pick cannot slip in while the ball is being written.
A unique constraint allows one pick per fan per over. Overs cut short by an innings end are void.

## What breaks first at 100,000 fans?
Estimates from the design. Local load tests went to 1,000 clients only.
1. **Chat fan-out.** Every message goes to every fan: 50 messages a second is 5 million sends a
   second. Fix: split fans into chat rooms, batch messages every 500 ms, or sample.
2. **Connections and bandwidth per instance.** A ball is about 0.9 KB, so 100,000 fans is about
   90 MB per ball. Fix: many hub instances behind a load balancer (Redis pub/sub already works),
   compact messages, compression.
3. **Prediction bursts.** Thousands of picks share the match row lock that the simulator needs.
   Fix: accept picks into a queue or Redis and check the over's start time there.
4. **Leaderboard.** It sums all predictions. It is cached for 1 second now; next step is a running
   totals table or a Redis sorted set.
5. **Reconnect storms.** Short gaps come from memory; chat history is cached; long gaps hit the
   database. Clients already back off with random jitter.

## Other limits
- The T20 simulator supports byes, free hits and repeated Super Overs. It simplifies selection of batters and bowlers in tie-breaks.
- Balls older than 100 games are deleted to bound storage; prediction points are kept.
- Moderation without an AI key, or when the quota is used up, is a small word list.
- Browser sessions use HttpOnly SameSite=Strict cookies with Secure in production. A database session ID allows immediate revocation on logout.
