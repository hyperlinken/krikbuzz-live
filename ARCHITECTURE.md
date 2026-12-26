# Architecture

One Node process serves the site, the API and the sockets, bowls the match and runs the AI worker.
PostgreSQL holds everything that matters. You can run several of these processes side by side. Redis
is optional and only makes them a little faster at noticing each other's balls.

**On this page:** [the path of a ball](#one-ball-from-the-timer-to-a-phone) ·
[missed balls](#why-a-returning-fan-misses-nothing) · [picks](#picks) · [chat](#chat) · [AI](#ai) ·
[data model](#data-model) · [failures](#when-something-fails) ·
[100,000 fans](#what-breaks-first-at-100000-fans) · [trade-offs](#trade-offs)

```mermaid
flowchart TB
  fan["Fan's phone<br/>React app, works offline"]
  subgraph app["App instance, one or more"]
    hub["WebSocket hub"]
    timer["Ball timer"]
    api["HTTP API"]
    worker["AI worker"]
  end
  redis(["Redis, optional"])
  db[("PostgreSQL")]
  llm["AI provider"]

  fan ---|"balls, chat, ranks, lines"| hub
  fan -->|"sign in, pick, chat, ask"| api
  hub -.-|"wake-up calls"| redis
  hub -->|"reads new rows"| db
  timer -->|"one transaction per ball"| db
  api --> db
  worker --> db
  api -->|"moderation, reading questions"| llm
  worker -->|"commentary, summaries"| llm
```

## One ball, from the timer to a phone

1. The timer sleeps until the time stored in the match row, then opens a transaction and locks that row
   (`apps/server/src/match/advance.ts`).
2. The rules engine (`packages/cricket`) works out what the ball does to the score, the strike and the
   over. It is plain code with no database or clock, and the phone runs the same code to draw the card.
3. The same transaction stores the ball with `seq = last_seq + 1`, updates the over and the innings,
   scores the picks if the over ended, and queues one AI job. Everything commits together or not at all.
4. The hub turns the stored ball into bytes once and hands the same bytes to every socket in the room.
5. Later, the AI worker writes a line for the ball and sends it as a separate message. A slow or broken
   AI provider cannot delay a ball, because no ball ever waits for it.

`seq` is a counter in the locked row, not a database sequence. A ball that fails to commit therefore
leaves no hole.

## Why a returning fan misses nothing

The phone remembers the last ball it applied and reconnects with it as `since`.

1. The server adds the socket to the room **before** it reads anything. A ball bowled from this moment
   on either raises the target for this socket or is already part of what gets read.
2. Each socket has one sender (`Subscriber` in `apps/server/src/realtime/room.ts`). It sends ball after
   ball, from `since + 1` up to the target. A live ball that arrives during the replay just raises the
   target, so it waits its turn behind the older ones.
3. The newest 256 balls come from memory. Older ones are read from PostgreSQL in blocks of 256, and a
   block is shared by everyone who asks for it. A thousand fans coming back together cost one query per
   block.
4. When the sender has caught up, it sends `sync` and the phone shows what was missed.

Being told about a new ball is only ever a hint. Every 250 ms each room also asks the database for the
newest `seq`, so a lost hint, a Redis outage or a crash right after a commit costs at most a moment.

The phone does its own checks. It applies balls strictly in order, ignores repeats, and fetches any gap
over HTTP before showing a later ball (`apps/web/src/live/feed.ts`).

## Picks

- A pick takes the same row lock as the ball writer. A pick and the first ball of its over always happen
  one after the other, so there is no moment in which both could win.
- The primary key of `predictions` is match, game, innings, over and fan. Twenty simultaneous attempts
  leave one row.
- The transaction of the ball that ends an over also scores it: 10 points for the right range, 3 for the
  one next to it, 0 otherwise. It only touches picks that are still pending, so repeating it changes
  nothing.
- The leaderboard is added up from the scored picks each time. There is no separate counter to go wrong.
- An over cut short by the end of an innings is scored on the runs it had. Picks for overs that never
  started are voided.

## Chat

1. Lock the fan's row and count their messages in the last 10 seconds. The sixth gets 429.
2. Check a short list of unmistakable abuse, then ask the model. Abuse gets 422.
3. Only then store the message and send it to everyone.

If the model gives no usable verdict within four seconds, the reply is 503 and nothing is posted.
Unchecked messages are never shown.

## AI

The model never supplies a number.

| Job        | What the model gets                   | What it may return                                    | What our code does with it                                                                        |
| ---------- | ------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Ask        | The question and the two squads       | Which of our 17 questions it is, and about whom       | Checks every name and number against the question, runs our own query, writes the sentence        |
| Commentary | What each ball was, such as "four"    | A line with `{striker}` and `{bowler}` as blanks      | Accepts only known words that fit the ball, then fills in the names                               |
| Summary    | The facts of the innings, with blanks | The three best facts, each with a line and its blanks | Fills in names and figures. After three failed tries it writes the lines itself, not marked as AI |
| Moderation | The message                           | Allow or block, and why                               | Anything unclear counts as no verdict, and nothing is posted                                      |

An answer is pinned to one ball when the question arrives. All its figures come from balls up to that
one, even if the match moves on while the model is thinking.

If a question names a player, a side, an over or an earlier game, the query must use it. Otherwise Ask
refuses. That stops an answer from being true but about something else.

Without a provider, or when it fails, Ask reads common questions by fixed rules, and every ball shows a
factual line marked "Score feed". Text is only ever marked "AI" if the model wrote it.

Jobs wait in a table, are leased for 45 seconds and are tried up to six times. A worker that dies in
the middle of one loses nothing. Commentary, Ask and moderation each have their own queue, so a backlog
in one cannot block another.

## Several instances

Any instance can bowl the next ball. They all try, the row lock lets one through, and the others see
that the ball has been bowled and wait for the next deadline. If the instance that was bowling dies,
another takes over a fraction of a second after that deadline.

Redis carries messages like "ball 812 is stored", without the ball itself. The others then read it from
PostgreSQL. Chat, commentary and summaries go through an ordered log in the database in the same way, so
every fan sees them whichever instance they are on.

### On Vercel

The live site runs on Vercel, which starts copies of the server when requests come in and freezes them
when they are idle. `apps/server/src/vercel.ts` is the entry for it, and the rest is the same code.

- **Nothing may be frozen halfway.** A copy that froze inside a transaction would keep the match row locked
  for everyone. So a copy opens the database for its first visitor, and closes everything properly soon
  after the last one: it finishes the ball, then the AI work, then the connections. Only then may it be
  frozen (`on-demand.ts`).
- **The match pauses with nobody there.** The deadline for the next ball is in the database, so the next
  visitor starts the same game again from the next ball.
- **Connections are renewed.** Vercel cuts them after 5 minutes. The server closes each one a little
  earlier with code 4000, and the page reconnects with its last ball. It is ordinary replay, so nothing can be lost.
- **50 fans arrive at about 30 copies.** PostgreSQL has some 100 connections, and each copy could want 12.
  They go through a pooler, which lends a connection for one transaction at a time. That works because the
  app keeps nothing in a connection between transactions. The migrations do, so they run at build time
  over a direct connection.
- **AI requests are limited together.** The database remembers the last one, so 30 copies do not use up a
  free quota 30 times as fast.

## Data model

```mermaid
erDiagram
  matches ||--|{ cycles : "plays, one game after another"
  cycles ||--o{ innings : has
  innings ||--o{ overs : has
  innings ||--o{ balls : has
  balls ||--o| commentary : "may get an AI line"
  innings ||--o| summaries : "ends with"
  cycles ||--o{ predictions : "is predicted in"
  users ||--o{ predictions : makes
  users ||--o{ chat_messages : writes
  users ||--o{ sessions : "signs in with"

  matches {
    text id PK
    bigint last_seq "the last number given out"
    jsonb state "what the next ball needs"
    timestamptz next_due_at "when it is due"
  }
  balls {
    text match_id PK
    bigint seq PK "1, 2, 3 and so on, never restarts"
    int cycle_id FK
    int innings FK
    int over_no
    text kind "legal, wide, no_ball or bowled"
    int bat_runs
    int runs_after "the score after this ball"
  }
  predictions {
    text match_id PK
    int cycle_id PK
    int innings PK
    int over_no PK
    uuid user_id PK
    text bucket "0-5, 6-10 or 11+"
    int points "10, 3 or 0"
  }
```

A `cycle` is one game. The demo match never ends: when a game is over, the next cycle starts, and `seq`
goes on counting. The diagram shows the columns that matter most. The full definition, with every check, is
in [db/migrations](db/migrations).

The rules that must never break are in the database, not only in the code:

| Rule                                 | What enforces it                                                                       |
| ------------------------------------ | -------------------------------------------------------------------------------------- |
| No ball is numbered twice or skipped | `PRIMARY KEY (match_id, seq)`, and the number comes from the locked `matches` row      |
| Stored balls never change            | A trigger refuses every `UPDATE` and `DELETE` on `balls`                               |
| A ball makes sense                   | Checks: a wide or no-ball is not legal and adds one run, a free hit cannot be a wicket |
| One pick per fan per over            | The primary key of `predictions`                                                       |
| An over is scored once               | Only `pending` picks get points, in the transaction of the last ball                   |
| One AI line per ball                 | The primary key of `commentary`                                                        |

### Every table

| Table                                                | Holds                                                                |
| ---------------------------------------------------- | -------------------------------------------------------------------- |
| `balls`                                              | Every ball ever bowled. The database refuses to change or delete one |
| `matches`, `cycles`, `innings`, `overs`              | The current state, and totals that can be rebuilt from `balls`       |
| `predictions`                                        | One row per fan per over                                             |
| `chat_messages`                                      | Messages that passed moderation. Blocked ones are not kept           |
| `commentary`, `summaries`                            | What the model wrote, and which model it was                         |
| `ai_jobs`, `match_events`, `chat_attempts`, counters | Working data, trimmed after between a minute and a day               |
| `users`, `sessions`                                  | Argon2id password hashes, and only the SHA-256 digest of each token  |

## When something fails

| What happens                      | What fans notice                                                                          |
| --------------------------------- | ----------------------------------------------------------------------------------------- |
| A phone loses signal              | The last score stays on screen, marked as old. On return, the missed balls and a recap    |
| A phone is too slow for the feed  | Its queue is capped at 512 kB. After 10 seconds it is disconnected and resumes by `since` |
| The AI provider is slow or down   | Balls keep coming, with factual lines. Ask uses its rules. Chat says to try again         |
| Redis is down                     | Nothing. Balls bowled on another instance arrive about a quarter of a second later        |
| An app instance crashes           | Its fans reconnect to another and resume. With only one instance, the match waits         |
| The whole app is down for an hour | The same game continues from the next ball. Nothing is made up for the lost hour          |
| PostgreSQL is down                | The match pauses and signing in fails. The page keeps the last score                      |

## What breaks first at 100,000 fans

Sending, not storing. One ball is about 660 bytes, or close to 1 kB with everything the network wraps
around it. For 100,000 fans that is about 100 MB. Sending it within a second takes roughly 800 Mbit/s,
and that is before chat. Storing the same ball is one small transaction every 2.4 seconds. These are
estimates. What has been measured is 50 fans ([docs/progress.md](docs/progress.md)).

| Pressure, in the order I expect it | What helps                                                                                       |
| ---------------------------------- | ------------------------------------------------------------------------------------------------ |
| Outgoing bandwidth and CPU         | Many gateway instances with a few thousand sockets each. A ball is already encoded only once     |
| Memory for sockets                 | The same split. `WS_MAX_CONNECTIONS` turns fans away before an instance fails                    |
| Everyone reconnecting at once      | Already there: random retry delays, balls in memory, shared history blocks, shared first views   |
| A rush of picks before an over     | They queue on the match row, and the ball writer queues with them. Use one lock per over instead |
| Chat                               | A room of 100,000 cannot read one chat. Split it, and limit how fast it scrolls                  |
| Scoring an over with 100,000 picks | Score in batches after the over, and show "scoring" meanwhile                                    |

## Trade-offs

What was chosen, and what it costs. Points where the brief and the build plan pull in different directions
are in [docs/requirements.md](docs/requirements.md).

### PostgreSQL orders the match, not Redis or a queue

One locked row hands out sequence numbers. That makes gaps and double balls impossible, puts scoring in
the same transaction as the ball, and leaves one place to look when something is wrong.

It costs a ceiling: everything that changes a match goes through that row. At one ball every 2.4 seconds
that is far away. A rush of picks would reach it first.

### Being told about a ball is a hint, never the ball itself

Redis Pub/Sub drops messages when a subscriber is away, so it cannot be trusted with the only copy.
Instances only say "ball 812 is stored", and everyone reads the ball from the database. Each room also
asks for the newest number four times a second, which finds anything a lost hint would have hidden.

It costs a tiny query every 250 ms for each instance with viewers. It is also why the site runs on
Vercel without any Redis.

### Plain WebSocket, not Socket.IO

The brief fixes the address and the message format, and a test client must be able to connect with
nothing but a WebSocket.

It costs code. Reconnecting and catching up are written and tested here instead of coming from a library.

### Random tokens in the database, not JWT

Signing out and revoking work at once, and there is no signing key to leak. The page keeps its token in
memory. Staying signed in uses a second token in a cookie that scripts cannot read.

It costs one indexed lookup for each signed-in request.

### All history is kept, and none of it is hidden

The brief asks for every ball after `since`, so there is no limit on how far back that can go. The reply
is streamed in pieces, so a long one does not fill the server's memory. The site never needs it, because
it starts from a small first view.

### The model picks the query and never the numbers

Letting a model write SQL, or answer from a pasted scorecard, sounds more flexible. It also means that a
wrong number looks exactly like a right one. Here a model that misreads a question can only cause a
refusal or a true answer to a similar question.

It costs range. A question outside the 17 kinds gets "I can't answer that", even if the balls could
answer it.

### Commentary is filled-in text

The model writes "Four! {striker} finds the rope off {bowler}." Every other word has to be on a list that
fits what happened. That rules out invented names, numbers and shots.

It costs colour. The lines are correct and a little plain.

### Chat fails closed

If moderation cannot give a verdict, nothing is posted. The brief asks for moderation that blocks abuse,
and one unchecked message in front of every fan is worse than one asked to try again.

It costs availability: without a working AI key, chat is effectively closed.

### A free host that sleeps

Vercel costs nothing and needs no looking after. The price is that the match stops when nobody is watching,
although the brief asks for one that never does. Every fan who is there still gets a ball every 2.4 seconds.
The same code runs without pauses on any host that keeps a process alive
([docs/deploy.md](docs/deploy.md)).

### One repository, one process, one image

The API, the hub, the timer and the worker start together, so a small host is enough and there is one
thing to deploy. The worker can also run on its own (`pnpm worker` with `WORKER_INLINE=false`), and more
instances can be added without changing code.

### TypeScript without a server build

Node runs the server's TypeScript files directly. What is tested is exactly what runs, and stack traces
show real line numbers. It needs Node 24 or newer.

### A ball every 2.4 seconds

The brief allows at most 3 seconds. That leaves 0.6 seconds for a slow moment on the server. If a load
test on your host reports a longer gap, set `BALL_INTERVAL_MS=2000`.

### Not built: push notifications for wickets

They need a real push subscription from the browser vendor's service. On the machine this was built on,
neither Edge nor Chrome could get one, so nothing could have shown that it works. It was left out rather
than shipped untested. The two bonus features that are built are the offline scorecard and voice questions.
