# API

One address serves the site, `/api` and `/ws`. Bodies and replies are JSON. The demo match is called
`demo`, and everything that only reads is open to guests.

## The contract from the brief

| Request                                  | Who    | Body                                                                  | Reply                                                                |
| ---------------------------------------- | ------ | --------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `GET /api/health`                        | anyone |                                                                       | `{ "status": "ok" }`                                                 |
| `POST /api/auth/signup`                  | anyone | `email`, `password` (8 to 128 characters), `name` (1 to 40)           | 201 `{ "token", "user" }`                                            |
| `POST /api/auth/login`                   | anyone | `email`, `password`                                                   | `{ "token", "user" }`                                                |
| `GET /api/matches`                       | anyone |                                                                       | `{ "matches": [...] }`                                               |
| `GET /api/matches/:id/balls?since=<seq>` | anyone |                                                                       | `{ "balls": [...] }`, every ball after `seq`, however many there are |
| `/ws?matchId=<id>&since=<seq>`           | anyone |                                                                       | every ball after `seq`, then live balls                              |
| `POST /api/matches/:id/predictions`      | fan    | `innings` (1 or 2), `over` (1 to 20), `bucket` (`0-5`, `6-10`, `11+`) | 201 `{ "prediction": {...} }`                                        |
| `GET /api/matches/:id/leaderboard`       | anyone |                                                                       | `{ "leaderboard": [...], "cycleId", "asOfSeq" }`                     |
| `POST /api/matches/:id/chat`             | fan    | `text` (1 to 280)                                                     | 201 `{ "message": {...} }`                                           |
| `POST /api/matches/:id/ask`              | anyone | `question` (1 to 300)                                                 | `{ "answer": "..." }`                                                |
| `POST /api/matches/:id/simulate`         | admin  | ignored                                                               | `{ "ball": {...} }`                                                  |

Fans and admins send `Authorization: Bearer <token>`. A token lasts 24 hours.

`simulate` bowls the next ball early, through the same code as the timer. Nobody can choose what
happens in the match, not even an admin.

## Try it

```sh
# Watch raw balls arrive. since=0 replays the whole history first.
node -e "new WebSocket('ws://localhost:3000/ws?matchId=demo&since=0').onmessage = (m) => console.log(m.data)"

# Ask a question. The X-As-Of-Seq header names the ball the answer is true up to.
curl -i -H "content-type: application/json" -d '{"question":"who is the top scorer?"}' \
  http://localhost:3000/api/matches/demo/ask
```

The site itself runs on port 5173 during `pnpm dev`. The API and the socket are on port 3000, and
5173 passes both through.

## A ball

Live and replayed balls are the same bytes. Over HTTP a ball also carries its `commentary`.

```json
{
  "type": "ball",
  "matchId": "demo",
  "cycleId": 8,
  "seq": 1765,
  "innings": 1,
  "over": 1,
  "deliveryInOver": 4,
  "legal": false,
  "battingTeam": "MUM",
  "bowlingTeam": "DEL",
  "strikerId": "mum-02",
  "striker": "Neel",
  "nonStrikerId": "mum-01",
  "nonStriker": "Aarav",
  "bowlerId": "del-07",
  "bowler": "Yash",
  "kind": "wide",
  "batRuns": 0,
  "extras": 1,
  "totalRuns": 1,
  "wicket": false,
  "freeHit": false,
  "score": { "runs": 4, "wickets": 0, "legalBalls": 3, "overs": "0.3", "runRate": 8 },
  "overRuns": 4,
  "overClosed": false,
  "target": null,
  "next": { "strikerId": "mum-02", "nonStrikerId": "mum-01", "freeHit": false },
  "phase": "live",
  "result": null,
  "openPrediction": { "cycleId": 8, "innings": 1, "over": 2 },
  "occurredAt": "2026-12-26T17:18:09.580Z"
}
```

- `seq` goes up by one with every ball and never restarts, not even when a new game begins.
- `cycleId` numbers the games. The next one starts on the ball after the last one ends.
- `kind` is `legal`, `wide`, `no_ball` or `bowled`. `openPrediction` is the over fans can pick now.

## The socket

A client only listens. Anything it sends is ignored, and a message over 1 kB ends the connection.
Leave `since` out to get live balls only.

| `type`            | When                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------- |
| `ball`            | Every ball after `since`, in order, then each new one                                     |
| `sync`            | When the replay has caught up. `throughSeq` is the last ball sent                         |
| `commentary`      | An AI line for `ballSeq`, some time after the ball                                        |
| `chat`            | A message that passed moderation                                                          |
| `leaderboard`     | New ranks, after every over                                                               |
| `innings_summary` | A headline and three highlights, after an innings                                         |
| `reset`           | `since` is ahead of the match, so the client's saved position is wrong. The socket closes |

Everything except `ball` is sent only to clients that have caught up. The others can read it over
HTTP after `sync`.

| Close code | Meaning                                                                                                  |
| ---------- | -------------------------------------------------------------------------------------------------------- |
| 1012       | The server is restarting. Reconnect with the last `seq` you applied                                      |
| 1013       | This connection fell too far behind. Reconnect with the last `seq` you applied                           |
| 4000       | This connection has reached its age limit, where the host has one. Reconnect at once with the last `seq` |
| 4409       | Follows `reset`. Forget the saved position and load the match again                                      |

## Errors

Every error has the same shape, and the message is written for fans:

```json
{
  "error": {
    "code": "OVER_LOCKED",
    "message": "This over has started. Over 6 of innings 1 is open now."
  }
}
```

| Status | Codes                                                                                                  |
| ------ | ------------------------------------------------------------------------------------------------------ |
| 400    | `INVALID_INPUT`, `INVALID_JSON`, `INVALID_CURSOR`                                                      |
| 401    | `UNAUTHENTICATED`, `INVALID_CREDENTIALS`                                                               |
| 403    | `FORBIDDEN`                                                                                            |
| 404    | `NOT_FOUND`, `MATCH_NOT_FOUND`                                                                         |
| 409    | `EMAIL_TAKEN`, `DUPLICATE_PICK`, `OVER_LOCKED`, `OVER_NOT_OPEN`, `STALE_CYCLE`                         |
| 413    | `PAYLOAD_TOO_LARGE`, above 8 kB                                                                        |
| 422    | `MESSAGE_BLOCKED`, when moderation refuses a chat message                                              |
| 429    | `RATE_LIMITED`, with `Retry-After` in seconds                                                          |
| 503    | `MODERATION_UNAVAILABLE`, when a message cannot be checked. `UNAVAILABLE`, when the server is too busy |

## Limits

| What         | Limit                                                                                     |
| ------------ | ----------------------------------------------------------------------------------------- |
| Chat         | 5 messages in any 10 seconds per account. A refused message does not make the wait longer |
| Ask          | 30 questions a minute per address                                                         |
| Sign-up      | 120 in 10 minutes per address                                                             |
| Log-in       | 150 in 5 minutes per address, and 15 for the same email from the same address             |
| Manual balls | 120 in 10 minutes per admin                                                               |

All of them are counted in PostgreSQL, so they hold across several app instances.

## What the site uses besides

| Request                                            | What it is for                                                                         |
| -------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `GET /api/matches/:id/state`                       | One consistent first view: scorecard, the last 60 balls, the open pick                 |
| `GET /api/matches/:id/scorecard?atSeq=<seq>`       | The card exactly as it stood after one ball, shown as evidence for an Ask answer       |
| `GET /api/matches/:id/predictions/me`              | The fan's own picks, points and rank                                                   |
| `GET /api/matches/:id/chat?after=<id>`             | The latest 50 messages, or those after one the client has                              |
| `GET /api/matches/:id/innings/:n/summary?cycleId=` | An innings summary                                                                     |
| `POST /api/auth/refresh`, `POST /api/auth/logout`  | Staying signed in across a reload, with a cookie that scripts cannot read              |
| `GET /api/ready`                                   | 200 only if the database answers, migrations are done and the match is moving          |
| `GET /api/time`                                    | The database clock, which the load test compares with its own                          |
| `GET /api/admin/diagnostics`                       | Admin only: memory, event loop delay, sockets, job queue, how many balls have AI lines |

A pick may carry an `X-Expected-Cycle` header with the game it was meant for. If a new game has begun
since, the reply is 409 `STALE_CYCLE` and nothing is stored.
