# Putting it online

**Not done yet.** The Docker setup has been [built and started](https://github.com/hyperlinken/krikbuzz-live/actions/runs/51988378740) on GitHub's machines. No public host has run it.

## What the host has to offer

- A process that never sleeps. The match must go on with nobody watching, so most free plans are out.
- WebSockets on the same address as the site, over HTTPS.
- PostgreSQL that is not deleted after a trial.
- A place near your fans. Singapore or Mumbai for India.

## Why not Vercel

Vercel runs code when a request comes in and pauses it afterwards. On its free plan, as of December 2026:

- Every WebSocket is cut after 5 minutes. Phones would reconnect and catch up, but the interruption stays.
- The match would stop whenever nobody is watching. Vercel's background process, still in beta, could keep it
  going, but its monthly allowance is used up after about 17 days.
- An open page uses up the free allowance even when idle. Once that is gone, the site goes offline.

## Option A: Railway, from $5 a month

Prices as of December 2026: the Hobby plan costs $5 a month and includes $5 of usage. The app and its
database should use about that much, judging by the memory they need here. Anything above it is charged on top. Hobby services stay awake, and a
database can grow to 5 GB. The free plan is too small: its 0.5 GB would be full within weeks.

1. In a new project, add a PostgreSQL database.
2. Add a service from the GitHub repository. Railway builds it with the [Dockerfile](../Dockerfile).
3. Pick Singapore as the region for both, and create a public domain for the service.
4. Set these variables on the service, plus the AI settings from [.env.example](../.env.example):

   ```sh
   DATABASE_URL=${{Postgres.DATABASE_URL}}
   PUBLIC_ORIGIN=https://${{RAILWAY_PUBLIC_DOMAIN}}
   TRUST_PROXY=1
   ```

5. Wait until `https://<your-domain>/api/ready` says `ready`.

## Option B: Render, about $15 a month

Prices as of December 2026: $7 for the smallest web service that stays awake, $6 for the smallest paid
database and $1.50 for its 5 GB of storage.

1. Push the repository to GitHub.
2. In Render, choose **New > Blueprint** and pick the repository. It reads [render.yaml](../render.yaml).
3. Fill in the AI settings it asks for. Leave them empty to start without AI.
4. Wait until `https://<your-app>.onrender.com/api/ready` says `ready`.

Tables and the demo match are created on the first start.

## Option C: any server with Docker

This runs two app instances with Redis, PostgreSQL and automatic HTTPS. Point a domain at the server,
open ports 80 and 443, and then:

```sh
cp .env.example .env      # set SITE_ADDRESS, POSTGRES_PASSWORD and the AI settings
docker compose up --build --detach
```

## Choosing an AI provider

Set `AI_PROVIDER`, `AI_API_KEY` and `AI_MODEL`, then run `pnpm check:ai`. It sends about 35 invented
samples through the real prompts and says whether the model does all four jobs well enough. `.env.example`
suggests settings for free Groq and Gemini keys. They come from the providers' documentation and have not
been tried.

With a free key, use a different model for commentary and set `AI_COMMENTARY_ALWAYS=false`. Otherwise
commentary for a match nobody watches uses up the quota that chat needs. Balls bowled to an empty room
then show their factual line. With a paid key, leave it at `true` and every ball gets an AI line.

## Making yourself an admin

No web address can create an admin. It takes a command on the server itself: `railway ssh` on Railway,
the **Shell** tab of the web service on Render, or `docker compose exec app sh` with Docker. There, run:

```sh
node apps/server/src/cli/create-admin.ts --email you@example.com --name "Your name"
```

It asks for a password without showing it. For the match on your own computer, the same command is
`pnpm admin:create --email ... --name ...`.

## Checking the live site

```sh
pnpm test:live   --base https://your-host --out docs/evidence/live-run.json
pnpm test:replay --base https://your-host --out docs/evidence/replay-run.json
pnpm test:idle   --base https://your-host --out docs/evidence/idle-run.json
```

- `test:live` connects 50 fans and measures 100 balls, in about 4 minutes. It fails if a single ball
  reaches a single fan later than one second.
- `test:replay` drops 10 fans for 12 seconds and compares what they get back with the stored balls.
- `test:idle` leaves the site alone for 20 minutes and checks that the match kept going.

Then, on a phone: sign up, make a pick, post a message, ask a question, turn on flight mode and reload.

If the log says `set TRUST_PROXY`, raise that number to what it reports. Until then all fans share one
rate limit.

## Keeping it running

- **Watch** `/api/ready`. It fails when the database is unreachable or the match has stood still for ten
  seconds. Hosts should restart on `/api/health` instead, since restarting does not fix a database.
- **Look inside** with `/api/admin/diagnostics` as an admin: memory, sockets, waiting AI jobs, and how
  many of the last 1,000 balls have an AI line.
- **Logs** are one JSON object per line. They hold no email addresses, tokens, questions or messages.
- **Updating** disconnects everyone for a moment. Phones reconnect by themselves and replay what they
  missed. With two instances, replace them one at a time.
- **Going back** to an older version is safe as long as no newer migration has run. Migrations only add.
  Never repair one by deleting history.
- **Disk space** goes at about 28 MB a day for balls alone, so 5 GB last about half a year. Render
  suspends a database with a full disk, and the match with it. Raise `diskSizeGB` in time.
- **Back up** the database with your host's snapshots or `pg_dump`, and try a restore once.
