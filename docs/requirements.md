# Requirement to test map

The brief is the authority. The build plan adds detail and test IDs (T01 to T15). What each check showed
is in [progress.md](progress.md).

| Req      | What the brief asks for                                                                                               | Where it lives                                               | How it is checked                                                                        |
| -------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| Contract | Exact paths, field names and codes                                                                                    | `packages/contracts`, `apps/server/src/http`                 | T03 `tests/integration/contract.test.ts`                                                 |
| M1       | Sign-up, log-in, roles enforced on the server                                                                         | `apps/server/src/auth`                                       | T02 `tests/integration/auth.test.ts`                                                     |
| M2       | Every ball stored with a sequence number, score correct to the ball                                                   | `packages/cricket`, `db/migrations`, `apps/server/src/match` | T01, T04, T05 `tests/unit`, `tests/integration/engine-store.test.ts`                     |
| M3       | Every ball to every fan within 1 s, gap-free ordered replay                                                           | `apps/server/src/realtime`                                   | T06 `tests/integration/replay.test.ts`, T13 `pnpm test:live`, `test:replay`, `test:idle` |
| M4       | Next-over picks, locked at the first ball, one per fan, 10/3/0, live ranks                                            | `apps/server/src/predictions`                                | T07 `tests/integration/predictions.test.ts`                                              |
| M5       | Live chat, 5 messages per 10 s, abuse blocked with 422                                                                | `apps/server/src/chat`                                       | T08, T09 `tests/integration/chat.test.ts`                                                |
| M6       | AI line for every ball, grounded answers, honest refusals                                                             | `apps/server/src/ai`                                         | T10, T11 `ask.test.ts` (unit and integration), `worker.test.ts`, `pnpm check:ai`         |
| M7       | Mobile UI, loading, empty and error states, keyboard and screen reader                                                | `apps/web`                                                   | T12 `pnpm test:e2e`                                                                      |
| G1       | Two hub instances with Redis Pub/Sub                                                                                  | `apps/server/src/realtime/bus.ts`                            | T14 `pnpm test:replicas`                                                                 |
| G2       | Innings summary with three highlights                                                                                 | `apps/server/src/ai/summary.ts`                              | T14 `tests/integration/worker.test.ts`                                                   |
| Bonus    | Offline scorecard. Voice Ask. Wicket push is [not built](../ARCHITECTURE.md#not-built-push-notifications-for-wickets) | `apps/web/src`                                               | `tests/e2e/offline.spec.ts`, `tests/e2e/voice.spec.ts`                                   |

## Conflicts and how they were settled

| Point                                                              | Decision                                                                                                                                              |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| The brief wants every ball after `since`, and the demo never stops | History is never capped. `since=0` streams all of it in chunks. The app itself starts from a small snapshot.                                          |
| The plan bans fake AI outside tests, and a fresh clone has no key  | Without a key the feed shows factual lines marked "Score feed", Ask uses fixed rules, and chat returns 503 for anything the abuse rule cannot settle. |
| The plan lists an extra index on `balls`                           | The unique key already starts with the same columns, so a second index would only cost writes.                                                        |
| "Next over" is unclear at the end of an innings                    | Over 20 offers over 1 of the next innings or game. The target is computed once, on the server.                                                        |
| An over cut short by the end of an innings                         | It is scored on the runs it produced. Picks for overs that never started are voided.                                                                  |
| Leaderboard lifetime is not specified                              | Ranks cover the current game. `?cycleId=` reads an earlier one.                                                                                       |
