# Progress

What has been checked, how, and what is still open, as of 26 December 2026.

**Pass** means that the command ran and showed what the row says. The checks below ran on one Windows laptop
with Node 25.5 and PostgreSQL 18. Nothing has been tested over the internet, and no real AI provider has
been called yet. Tests that need one use a stand-in that speaks the same protocol.

[GitHub Actions](https://github.com/hyperlinken/krikbuzz-live/actions/runs/51988378740) then ran all the tests on Linux with Node 24, with a real Redis. It also built the
Docker image and started the whole Docker setup: two app instances, Redis, PostgreSQL and HTTPS. All of it passed.

## The brief, point by point

<!-- REQUIREMENTS -->
| Point                 | Status                                                  | Checked with                                        | What it showed                                                                                                 |
| --------------------- | ------------------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Contract              | **pass**                                                | `contract.test.ts`                                  | Paths, field names and codes as in the brief, over real HTTP and a plain WebSocket                             |
| M1 Accounts and roles | **pass**                                                | `auth.test.ts`                                      | `simulate` gives a guest 401, a fan 403 and an admin 200. A `role` sent at sign-up is ignored                  |
| M2 Live feed          | **pass**                                                | `engine.test.ts`, `pnpm test:history`               | 36,000 balls in 146 games, no gap. Adding every innings up again found 0 wrong scores                          |
| M3 Realtime           | **pass** here, **not run** online                       | `pnpm test:live`, `pnpm test:replay`                | 5,000 of 5,000 deliveries, the slowest after 6.7 ms. Every fan who dropped out got every missed ball, in order |
| M4 Predictions        | **pass**                                                | `predictions.test.ts`                               | 20 picks sent at once leave one. A pick that races the first ball counts or is refused, never both             |
| M5 Chat               | **pass** with a stand-in, **not run** with real AI      | `chat.test.ts`                                      | The 6th message in 10 seconds gets 429, also across two instances. Abuse gets 422 and reaches nobody           |
| M6 AI                 | **pass** with a stand-in, **not run** with real AI      | `ask.test.ts`, `worker.test.ts`, `pnpm test:outage` | One line for every ball, even when a worker dies. Answers match the stored balls, or Ask refuses               |
| M7 The site           | **pass**                                                | `pnpm test:e2e`                                     | 18 browser tests, phone and desktop. Usable by keyboard alone. No errors from the axe checker                  |
| G1 Two instances      | **pass**, also with a real Redis                        | `pnpm test:replicas`                                | 50 of 50 fans got every ball once and in order while Redis went away and both instances were killed in turn    |
| G2 Summaries          | **pass** with a stand-in, **not run** with real AI      | `worker.test.ts`, `summary.test.ts`                 | Three different highlights for each innings, with figures from the stored balls                                |
| Bonus: offline        | **pass**                                                | `offline.spec.ts`                                   | With the network off the page still opens with the scorecard, then catches up without a gap                    |
| Bonus: voice          | **pass** with a stand-in, **not run** with a microphone | `voice.spec.ts`                                     | The spoken question waits in the box until the fan sends it. The answer is read aloud                          |
| Bonus: push           | **not built**                                           |                                                     | [Why not](../ARCHITECTURE.md#not-built-push-notifications-for-wickets)                                         |
<!-- /REQUIREMENTS -->

## Measurements

Each report in [evidence/](evidence/) names the commit it tested, says when it ran and holds the raw
numbers. The 300-ball run was done on `3d20237`, before the last fix to the replay code. The others ran on
`8a574aa`. After them, one label on the page changed (`fb98465`), and manual balls got a lower limit.

<!-- MEASUREMENTS -->
| What                                                     | Result                                                                                                                           | Report                                                                                                    |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 50 fans, 100 balls                                       | 5,000 of 5,000 arrived. Half within 3.0 ms, 99% within 5.8 ms, the slowest after 6.7 ms. 0 missing, 0 repeated, 0 out of order   | [live-run](evidence/live-run.json), [every receipt](evidence/live-run-receipts.csv)                       |
| 50 fans, 300 balls, into the next game (earlier version) | 15,000 of 15,000 arrived, the slowest after 16 ms. The server used 108 MB at most, and nothing waited for a database connection  | [soak-run](evidence/soak-run.json), [every receipt](evidence/soak-run-receipts.csv)                       |
| Time between balls in those two runs                     | 2.53 s at most. The brief allows 3 s                                                                                             | the same reports                                                                                          |
| 10 fans gone for 12 seconds                              | Each missed 5 balls and got them all, in order, before the next live one. The slowest had them after 6.9 ms                      | [replay-run](evidence/replay-run.json)                                                                    |
| Nobody connected for 3 minutes                           | 75 balls, 2.41 s between them at most                                                                                            | [idle-run](evidence/idle-run.json)                                                                        |
| A day of balls (36,000)                                  | The first view is 51 kB and takes 21 ms. The whole history is 26 MB and takes 0.69 s. Stored: 28 MB                              | [history-check](evidence/history-check.json)                                                              |
| AI provider silent for 15 seconds                        | 50 of 50 fans got every ball, 1.21 s apart at most, with one due every 1.20 s. Afterwards every ball got its AI line within 10 s | [ai-outage-drill](evidence/ai-outage-drill.json)                                                          |
| Redis down, then two instances killed                    | No ball lost. Without Redis the slowest one took 258 ms to reach a fan                                                           | [replica-drill](evidence/replica-drill.json), [with a real Redis](evidence/replica-drill-real-redis.json) |
<!-- /MEASUREMENTS -->

## Still to check

These need something that was not available here. Nothing below has been tried.

- [ ] **The live address.** `pnpm test:live`, `pnpm test:replay` and `pnpm test:idle` with `--base`.
- [ ] **A real AI provider.** `pnpm check:ai`. Then one friendly message, one insult and one question by hand.
- [ ] **The Render blueprint**, if Render becomes the host.
- [ ] **A real phone**, with flight mode on and a question asked by voice.

**Next step:** choose a host and an AI provider, then follow [deploy.md](deploy.md).

## Problems found while testing

| What happened                                                                                                                            | What I did                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Fans coming back with an old position cost one query each for the newest block of old balls, on the few connections the ball timer needs | Every block is shared now (`638566d`). The test had missed it by using a round number of balls  |
| Ask could answer a question about one player or side with a true fact about another                                                      | It uses every name in the question or refuses (`4c5b0c1`)                                       |
| The AI outage drill failed although the app was right. It counted a line for a ball bowled just before its fans joined                   | Fixed the count (`418b46b`)                                                                     |
| Two browser tests failed on a busy laptop, because they raced the match                                                                  | They wait for the right moment now (`b7ce09a`)                                                  |
| Two balls came 3.2 and 3.9 seconds after the one before, while a full browser run kept the laptop busy                                   | Not a fault in the code. A slow host can set `BALL_INTERVAL_MS=2000`                            |
| No browser on this laptop could get a push subscription                                                                                  | Push notifications are [not built](../ARCHITECTURE.md#not-built-push-notifications-for-wickets) |

## Which commit did what

| Phase of the plan          | Commits                                                          |
| -------------------------- | ---------------------------------------------------------------- |
| 0 Setup                    | `5fe8fd5`, `5d38a91`, `99f082f`, `8a574aa`                       |
| 1 Rules and ball timer     | `6fdf2a8`, `34a3819`                                             |
| 2 Live feed and replay     | `962487c`, `05bb408`, `638566d`                                  |
| 3 Accounts and predictions | `3042fb1`                                                        |
| 4 Chat                     | `50fc6d0`                                                        |
| 5 AI                       | `16bbd32`, `83a51f4`, `4c5b0c1`                                  |
| 6 The site                 | `5df3d34`, `1fb97bd`, `15a40e2`, `e31b3a6`, `fb98465`            |
| 7 Evidence                 | `d883c07`, `fcc5334`, `d895e39`, `b7ce09a`, `3d20237`, `418b46b` |
| 8 Offline scorecard        | `df0d543`                                                        |
| 9 Innings summaries        | `16bbd32`                                                        |
| 10 Several instances       | `962487c`, `560056c`                                             |
| 11 Voice questions         | `15a40e2`, `73e2ea1`                                             |
