# Krikbuzz Live

A live cricket match centre for phones. A simulated match bowls a ball every 2.4 seconds, and every fan
watching gets every ball. A fan who loses signal catches up without missing one. Fans can
predict each over, chat, and ask questions that are answered from the stored balls.

**Live link:** <https://krikbuzz-live-ebon-nine.vercel.app>

It runs on free plans. When nobody is watching, the match pauses, and it goes on from the next ball as soon as
someone opens the page. [Why, and how to run it without pauses](docs/deploy.md).

| Phone                                                                                                                                 | Desktop                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| <img src="docs/evidence/phone.png" width="260" alt="The live score, the pick for the next over and the ball-by-ball feed on a phone"> | <img src="docs/evidence/desktop.png" width="560" alt="The same match on a wide screen, with chat beside the feed"> |

## Setup

You need [Node](https://nodejs.org) 24 or newer and pnpm 9 (`npm install --global pnpm@9`). There is no
database to install, because the project brings its own PostgreSQL for development. To use yours instead,
set `DATABASE_URL`.

```sh
pnpm install
pnpm dev
```

Open <http://localhost:5173>. You are a guest, and the next ball arrives within three seconds. Create an
account when you want to pick or chat. Any email works, and nothing is sent to it.

To watch the raw feed, leave that running and use a second terminal:

```sh
node -e "new WebSocket('ws://localhost:3000/ws?matchId=demo&since=0').onmessage = (m) => console.log(m.data)"
```

### Run it like production

Use this for the offline scorecard, which only works in the built app.

1. `pnpm db:up` starts the local database and prints a `DATABASE_URL=...` line.
2. Copy [.env.example](.env.example) to `.env` and put that line in it. Add an AI provider if you have a key.
3. `pnpm build`, then `pnpm start`. Open <http://localhost:3000>.

## Test logins

For the live site:

| Role  | Email                       | Password               |
| ----- | --------------------------- | ---------------------- |
| Fan   | `fan@krikbuzz.example`      | `fan-vm766q-bmjegy`    |
| Admin | `reviewer@krikbuzz.example` | `review-ktjt3b-hzcq3b` |

The admin login is made for reviewers and is public on purpose. Besides what a fan can do, an admin can only
bowl the next ball early, up to 120 in 10 minutes, and read the server's statistics.

Watching needs no login, and **Sign in** creates a fan account with any email and a password of 8 or more
characters. An admin is made with a command, never through the site:

```sh
pnpm admin:create --email you@example.com --name "Your name"
```

## Feature status

| Feature                                | Status                        | Notes                                                                                                                                                                                                                                              |
| -------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1 Accounts, fan and admin roles       | Done                          | Checked on the server for every request                                                                                                                                                                                                            |
| M2 Live feed and scoreboard            | Done                          | 36,000 balls recounted without a wrong score                                                                                                                                                                                                       |
| M3 Every ball to every fan within 1 s  | Done                          | 50 fans on the live site, 5,000 deliveries, none lost or late                                                                                                                                                                                      |
| M4 Predictions and live ranks          | Done                          | 10, 3 or 0 points, one pick per fan per over                                                                                                                                                                                                       |
| M5 Chat with rate limit and moderation | Done                          | With real models: each of the three got 12 of 12 test messages right. On the live site a friendly message was posted and an insult refused                                                                                                         |
| M6 AI commentary and Ask the match     | Done, limited by a free quota | With real models: 28 of 28 test questions read correctly, 33 of 33 test lines usable. On the live site 94 of 100 balls had an AI line when the run ended. Lines run out after about 50 minutes of watching a day, see [limits](#known-limitations) |
| M7 Phone layout, states, accessibility | Done                          | 18 browser tests, including keyboard use and an automatic checker                                                                                                                                                                                  |
| G1 Two instances with Redis            | Done                          | Tested with a real Redis in [GitHub Actions](https://github.com/hyperlinken/krikbuzz-live/actions/runs/51988378740)                                                                                                                                |
| G2 Innings summary, three highlights   | Done                          | Both innings of a game on the live site were summed up by a real model. Without one, the server writes the highlights and does not mark them AI                                                                                                    |
| Bonus: scorecard works offline         | Done                          | Installable, and catches up when the network is back                                                                                                                                                                                               |
| Bonus: voice questions                 | Done                          | In browsers with speech recognition. Not tried with a real microphone                                                                                                                                                                              |
| Bonus: push notifications for wickets  | Not built                     | [Why not](ARCHITECTURE.md#not-built-push-notifications-for-wickets)                                                                                                                                                                                |

## How it works

```mermaid
flowchart TB
  fan["Fan's phone"]
  subgraph app["App instance, one or more"]
    hub["WebSocket hub"]
    timer["Ball timer"]
    api["HTTP API"]
    worker["AI worker"]
  end
  db[("PostgreSQL")]
  llm["AI provider"]

  fan ---|"every ball, in order"| hub
  fan -->|"pick, chat, ask"| api
  hub --> db
  timer -->|"stores each ball"| db
  api --> db
  worker --> db
  api --> llm
  worker --> llm
```

- Each ball is stored in one transaction, with a number that goes up by one. The score, the over and the
  points for picks change in the same step.
- A phone that reconnects says which ball it saw last. The server sends everything after it, in order, and
  then goes on with live balls.
- The AI runs beside the match, never in front of it. If it is slow or down, balls keep coming.

[ARCHITECTURE.md](ARCHITECTURE.md) explains each part, the data model, the trade-offs and what happens when
something fails.

| Folder               | What is in it                                               |
| -------------------- | ----------------------------------------------------------- |
| `packages/cricket`   | The rules of the game, used by both the server and the site |
| `packages/contracts` | The shapes of everything sent over the network              |
| `apps/server`        | API, sockets, ball timer and AI worker                      |
| `apps/web`           | The site                                                    |
| `db/migrations`      | The database tables. They are created on the first start    |
| `tests`, `scripts`   | Tests, and the programs that measure a running server       |

## API

```sh
curl http://localhost:3000/api/health
curl "http://localhost:3000/api/matches/demo/balls?since=100"
curl -H "content-type: application/json" -d '{"question":"who is the top scorer?"}' \
  http://localhost:3000/api/matches/demo/ask
```

Every address, message type, error code and limit is in [docs/api.md](docs/api.md).

## Predictions

- Before each over, pick how many runs it will bring in total: 0–5, 6–10 or 11+. Wides and no-balls count.
- The pick closes on the first ball of that over, even if it is a wide. One pick per fan per over.
- After the over: 10 points for the right range, 3 for the one next to it, 0 otherwise.
- Ranks cover the current game. During the last over of an innings, the open pick is for over 1 of the next.
- If an innings ends early, the over in progress is scored as it stands. Picks for overs that never start
  are cancelled.

## AI

| Job           | Rule                                                                                                                                   |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Ask the match | The model only works out what is being asked. Our own queries and sentences supply every name and number, or Ask says it cannot answer |
| Commentary    | The model writes a line with blanks. The server checks each word and fills in the names. Balls never wait for it                       |
| Summaries     | Three highlights after each innings, chosen by the model, with figures filled in by the server                                         |
| Chat          | Every message is checked before anyone sees it. Abuse gets a 422                                                                       |

It is built for Gemini, Groq, OpenRouter or any service with the same API. Put the settings in `.env`, then
run `pnpm check:ai` to see whether the model you chose does all four jobs.

**Without an AI key** the match still runs. Balls show a factual line marked "Score feed", Ask handles
common questions with fixed rules, and chat refuses whatever it cannot check with a 503. Nothing is
marked "AI" unless a model wrote it.

## AI usage log

This is about AI used to build the project. What the app itself does with AI is described above.

[Claude Code](https://claude.com/claude-code), running Claude Opus 5.6, wrote the code, the tests and these
documents on 26 and 27 December 2026. It worked from the brief, a build plan and a file of test vectors. Its commits
carry a `Co-Authored-By` line.

| Part                       | What the AI did                                        | How the result was checked                                                                                                                                                                                                                                                                                               |
| -------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Rules, database, live feed | Wrote the rules engine, the tables, the hub and replay | The supplied test vectors, 36,000 balls recounted, 50 fans, drills that kill a server                                                                                                                                                                                                                                    |
| Accounts, picks, chat      | Wrote the API and its limits                           | Tests on a real PostgreSQL, such as 20 picks sent at once and a pick that races the first ball                                                                                                                                                                                                                           |
| AI features                | Wrote the prompts and the checks on what comes back    | A stand-in that also answers wrongly, slowly or not at all, then real models on Groq. The first real check failed, with 14 of 16 questions and 20 of 33 commentary lines. A later prompt got 0 of 33 and was live for eight hours before a check caught it. [All ten runs](docs/evidence/ai-provider-runs.json) are kept |
| The site                   | Wrote the pages, the styles and the offline part       | 18 browser tests, an accessibility checker, screenshots at several sizes                                                                                                                                                                                                                                                 |
| Documents                  | Wrote them, with figures taken from the saved reports  | Every step of this README followed in a fresh copy                                                                                                                                                                                                                                                                       |

What it got wrong on the way, and how that came out:

- Ask could answer a question about one side with a true fact about the other. Trying everyday questions
  showed it, and Ask now uses every name in a question or refuses (`4c5b0c1`).
- Returning fans each cost a database query for the newest old balls. Reading the code again showed it, and
  the test that should have caught it was extended (`638566d`).
- The first version on Vercel turned some fans away when 50 came at once, because every server copy opened its
  own database connections. The load test showed it, and they share a pooler now (`3655078`).
- Two browser tests and one measuring script were wrong while the app was right (`b7ce09a`, `418b46b`).

## Tests

| Command                 | What it checks                                                                                |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| `pnpm check`            | Style, types and unit tests                                                                   |
| `pnpm test:integration` | API, sockets, database and worker, on a real PostgreSQL that it starts itself                 |
| `pnpm test:e2e`         | The site in a real browser, phone and desktop. Uses Edge, or Chrome with `E2E_BROWSER=chrome` |
| `pnpm test:live`        | 50 fans on a running server: does every ball reach every fan within a second?                 |
| `pnpm test:replay`      | 10 fans who drop out and come back: is anything missing or out of order?                      |
| `pnpm test:idle`        | Does the match go on when nobody is watching?                                                 |
| `pnpm test:pause`       | On a host that sleeps: does the match stop cleanly and go on with the next ball?              |
| `pnpm test:replicas`    | Two instances, while Redis goes away and one of them crashes                                  |
| `pnpm test:outage`      | An AI provider that stops answering for 15 seconds                                            |
| `pnpm test:history`     | A day of balls: is it all still there, and is the first view still small?                     |
| `pnpm check:ai`         | The AI provider you configured                                                                |

`test:live`, `test:replay` and `test:idle` take `--base https://your-host` to test a deployed site.
`test:pause` is for a host that sleeps, like the live one.

<!-- RESULTS -->

435 unit and integration tests and 18 browser tests pass. These were measured on the live site, over the internet, from
one laptop in India:

| Question                                         | Result on the live site                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------ |
| Does every ball reach every fan within a second? | Yes. 50 fans, 100 balls, 5,000 deliveries, with AI on. The slowest took 658 ms |
| Does a returning fan get every missed ball?      | Yes. 10 fans were gone for 12 seconds and got all 5 balls each, in order       |
| Does the match go on with nobody watching?       | No, it pauses. The next fan got the next ball of the same game after 0.56 s    |

And these on the laptop itself, where the server never sleeps:

| Question                                         | Result on one laptop                                                                |
| ------------------------------------------------ | ----------------------------------------------------------------------------------- |
| Does every ball reach every fan within a second? | Yes. 50 fans, 100 balls, 5,000 deliveries. The slowest took 6.7 ms                  |
| Does a returning fan get every missed ball?      | Yes. 10 fans were gone for 12 seconds and got all 5 balls each, in order            |
| Does the match go on with nobody watching?       | Yes. 75 balls in 3 minutes, at most 2.41 s apart                                    |
| Do balls keep coming while the AI hangs?         | Yes. At most 1.21 s apart, with one due every 1.20 s                                |
| Is a day of history still complete?              | Yes. 36,000 balls without a gap or a wrong score, and the first view stays at 51 kB |

The raw reports are in [docs/evidence](docs/evidence), and [docs/progress.md](docs/progress.md) goes through the
brief point by point.
<!-- /RESULTS -->

## Settings

Set them in `.env` or in the environment. Only `DATABASE_URL` is always needed, and `pnpm dev` provides
that one by itself.

| Name                   | Default                 | Meaning                                                                                   |
| ---------------------- | ----------------------- | ----------------------------------------------------------------------------------------- |
| `DATABASE_URL`         |                         | PostgreSQL address. A direct connection, unless `DATABASE_POOLED` is `true`               |
| `DATABASE_POOLED`      | `false`                 | `true` if the address is a transaction pooler. Needs `RUN_MIGRATIONS=false`               |
| `NODE_ENV`             | `development`           | `production` turns on HTTPS-only cookies and requires `PUBLIC_ORIGIN`                     |
| `PUBLIC_ORIGIN`        |                         | The address fans use. Render and Vercel provide it                                        |
| `HOST`, `PORT`         | `0.0.0.0`, `3000`       | Where the server listens                                                                  |
| `TRUST_PROXY`          | `0`                     | How many proxies are in front, so that each fan gets their own rate limit                 |
| `WS_ALLOWED_ORIGINS`   |                         | Other sites whose pages may open the socket, separated by commas                          |
| `WS_MAX_CONNECTIONS`   | `5000`                  | Sockets one instance accepts                                                              |
| `WS_MAX_AGE_SECONDS`   | `0`                     | Asks each fan to reconnect after this long, for hosts that cut long connections           |
| `IDLE_PAUSE_MINUTES`   | `0`                     | Pages nobody has touched for this long disconnect until someone returns                   |
| `REDIS_URL`            |                         | Only useful with two or more instances                                                    |
| `BALL_INTERVAL_MS`     | `2400`                  | Time between balls, 3000 at most                                                          |
| `SIMULATOR_ENABLED`    | `true`                  | `false` for an instance that should not bowl                                              |
| `WORKER_INLINE`        | `true`                  | `false` if you run `pnpm worker` separately                                               |
| `RUN_MIGRATIONS`       | `true`                  | `false` if you run `pnpm db:migrate` yourself                                             |
| `DATABASE_POOL_SIZE`   | `10`                    | Connections for the API. The feed uses 4 more and the worker 3                            |
| `AI_PROVIDER`          | `none`                  | `gemini`, `groq`, `openrouter` or `custom`                                                |
| `AI_API_KEY`           |                         | The key for it                                                                            |
| `AI_MODEL`             |                         | One model, or several separated by commas that are tried in that order                    |
| `AI_MODEL_CHAT`        | same as `AI_MODEL`      | Models for checking chat, in order. Chat refuses what it cannot check, so give it its own |
| `AI_MODEL_COMMENTARY`  | same as `AI_MODEL`      | A separate model for commentary, so that it does not use up the quota chat needs          |
| `AI_BASE_URL`          |                         | For `custom`: the address of an OpenAI-compatible API                                     |
| `AI_REASONING_EFFORT`  | depends on the provider | Passed on to the model                                                                    |
| `AI_TIMEOUT_MS`        | `4000`                  | How long a fan waits for moderation or for a question to be understood                    |
| `AI_COMMENTARY_ALWAYS` | `true`                  | `false` writes lines only while someone is watching                                       |
| `AI_COMMENTARY_RPM`    | `10`                    | Commentary requests per minute, all instances together. Each covers all new balls         |
| `AI_COMMENTARY_BATCH`  | `12`                    | The most balls in one request                                                             |
| `LOG_LEVEL`            | `info`                  | `debug`, `info`, `warn`, `error`, `fatal` or `silent`                                     |

## What breaks first at 100,000 fans

Sending. One ball is close to 1 kB on the wire, so 100,000 copies are about 100 MB that should all leave
within a second, which takes roughly 800 Mbit/s. Storing that ball is one small transaction. The first
step would be more instances that only hold connections. After that comes the rush of picks just before an
over, because they wait for the same row lock as the ball. These are estimates: 50 fans is what has been
measured. [More on this](ARCHITECTURE.md#what-breaks-first-at-100000-fans).

## Known limitations

- **The live match pauses when nobody is watching.** The brief asks for one that never stops. The free host
  only runs code while someone is connected. On a host that keeps a process alive, the same code never pauses.
- **The live site has a monthly allowance.** It covers about 180 hours with one server copy running, and a
  crowd uses several. If it runs out, the host takes the site offline. Unused pages disconnect themselves to save it.
- **Connections are renewed every 4.5 minutes** on the live site, because the host cuts them at 5. The page does this
  unnoticed. Your own client has to reconnect with its last `seq`.
- **Measured with 50 fans at most**, all from one place.
- **The free AI quota is small.** Groq allows this key 100 requests a day for each model. Chat has its own
  model and two spares, and refuses messages with 503 once all three are used up. Ask then follows fixed
  rules. Commentary makes two requests a minute while somebody watches, so it lasts about 50 minutes a day;
  after that most balls keep their factual line, marked "Score feed".
- **Not tried yet:** Railway and the Render blueprint.
- **Chat needs AI.** Without a working provider it refuses ordinary messages.
- **Voice questions** use the browser's own speech service, which some browsers do not have. They were
  tested with a stand-in, not with a real microphone.
- **No push notifications.** [Why not](ARCHITECTURE.md#not-built-push-notifications-for-wickets).
- **Simple cricket.** A ball is a dot, 1, 2, 3, 4, 6, a wide, a no-ball or bowled. There are no catches,
  run-outs, byes or leg-byes.
- **Simple accounts.** No email check and no password reset.
- **History only grows.** The brief asks for every ball after `since`, so `since=0` returns all of them:
  about 25 MB for each day the match has run. A client that only wants live balls leaves `since` out, or
  starts from `lastSeq` in `GET /api/matches`.
- **An overloaded computer bowls late.** It happened twice here, with 3.2 and 3.9 seconds between balls
  while a full browser test ran beside the match.

## More

- [ARCHITECTURE.md](ARCHITECTURE.md): diagrams, data model, trade-offs and what happens when something fails
- [docs/progress.md](docs/progress.md): what has been checked, how, and what is still open
- [docs/requirements.md](docs/requirements.md): each point of the brief, where it lives and which test covers it
- [docs/walkthrough.md](docs/walkthrough.md): a three-minute demo and answers to likely questions
