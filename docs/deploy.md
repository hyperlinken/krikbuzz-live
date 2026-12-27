# Putting it online

The live site runs on Vercel, with a free Neon database. It costs nothing, and it has one drawback you
should know about: **the match pauses when nobody is watching.** Options B to D keep it going day and
night. The same code runs on all of them.

| Option             | Price, December 2026   | Match with nobody watching        | Tried                                                                                              |
| ------------------ | ---------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------- |
| A: Vercel and Neon | Free                   | Pauses, then goes on where it was | Yes, this is the live site                                                                         |
| B: Railway         | From $5 a month        | Goes on                           | No                                                                                                 |
| C: Render          | About $15 a month      | Goes on                           | No                                                                                                 |
| D: a Docker server | Whatever the server is | Goes on                           | [On GitHub's machines](https://github.com/hyperlinken/krikbuzz-live/actions/runs/51988378740) only |

## Option A: Vercel and Neon, free

```sh
vercel link
vercel integration add neon --billing-plan free_v3 --meta region=sin1 --meta auth=false -e production
vercel env add AI_API_KEY production --sensitive
vercel deploy --prod
```

The other AI settings from [.env.example](../.env.example) are added in the same way as `AI_API_KEY`. Leave
all of them out to start without AI. The function and the database both have to be in Singapore. For
another region, set `FUNCTION_REGION` for the build.

`scripts/build-vercel.ts` builds the site and the server, then creates or updates the tables.

What Vercel changes, and what the app does about it:

| On Vercel                                      | What the app does                                                                                                            |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Code only runs while someone is connected      | The match pauses about a minute after the last visitor and continues from the next ball. Nothing is made up for the pause    |
| Every connection is cut after 5 minutes        | The server ends it after 4.5 minutes, with code 4000. The page reconnects at once and no ball is lost                        |
| A crowd is spread over dozens of server copies | They share the database through Neon's pooler. The row lock still lets only one of them bowl each ball                       |
| Open pages use up the free monthly allowance   | A page that nobody has touched for 30 minutes, or that has been hidden for a minute, disconnects until someone returns to it |

The free allowance is 360 GB-hours a month. One server copy uses 2 of them per hour, so that is about 180
hours with a single copy running. If it is used up, Vercel takes the site offline. The numbers are under **Usage** in
the Vercel dashboard.

## Option B: Railway, from $5 a month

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

## Option C: Render, about $15 a month

Prices as of December 2026: $7 for the smallest web service that stays awake, $6 for the smallest paid
database and $1.50 for its 5 GB of storage.

1. Push the repository to GitHub.
2. In Render, choose **New > Blueprint** and pick the repository. It reads [render.yaml](../render.yaml).
3. Fill in the AI settings it asks for. Leave them empty to start without AI.
4. Wait until `https://<your-app>.onrender.com/api/ready` says `ready`.

Tables and the demo match are created on the first start.

## Option D: any server with Docker

This runs two app instances with Redis, PostgreSQL and automatic HTTPS. Point a domain at the server,
open ports 80 and 443, and then:

```sh
cp .env.example .env      # set SITE_ADDRESS, POSTGRES_PASSWORD and the AI settings
docker compose up --build --detach
```

## Choosing an AI provider

Set `AI_PROVIDER`, `AI_API_KEY` and `AI_MODEL`, then run `pnpm check:ai`. It sends about 45 invented
samples through the real prompts and says whether the model does all four jobs well enough. `.env.example`
suggests settings for free Groq and Gemini keys. The live site runs on the Groq ones. The Gemini ones come from
its documentation and have not been tried.

Free keys count requests for each model: Groq allowed 100 a day in December 2026. So give chat its own
model with `AI_MODEL_CHAT`, use another one for commentary, and set `AI_COMMENTARY_ALWAYS=false`. Otherwise
commentary for a match nobody watches uses up the quota that chat needs. Balls bowled to an empty room
then show their factual line. With a paid key, leave it at `true` and every ball gets an AI line.

## Making yourself an admin

No web address can create an admin. It takes a command on the server itself: `railway ssh` on Railway,
the **Shell** tab of the web service on Render, or `docker compose exec app sh` with Docker. There, run:

```sh
node apps/server/src/cli/create-admin.ts --email you@example.com --name "Your name"
```

On Vercel there is no server to log in to. Run it on your own computer, in the linked folder:

```sh
vercel env run -e production -- node apps/server/src/cli/create-admin.ts --email you@example.com --name "Your name"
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
- `test:idle` leaves the site alone for 20 minutes and checks that the match kept going. On Vercel it
  fails, because the match pauses there.

Then, on a phone: sign up, make a pick, post a message, ask a question, turn on flight mode and reload.

If the log says `set TRUST_PROXY`, raise that number to what it reports. Until then all fans share one
rate limit.

## Keeping it running

- **Watch** `/api/ready`, but not on Vercel, where every check would wake the match and use up the free
  allowance. `/api/health` wakes nothing. `/api/ready` fails when the database is unreachable or the match has stood still for ten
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
