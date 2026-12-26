# Walkthrough

## Before you start

- Run the built app, not `pnpm dev`: the offline part only works in the built one. The commands are in the
  [README](../README.md#run-it-like-production).
- Set an AI provider. Without one, chat refuses ordinary messages and no line is marked "AI".
- Open the match in two windows side by side, one of them phone-sized. Sign in on the phone-sized one.
- Have [progress.md](progress.md) open for the measurements.

## Three minutes

| Time | Do                                                                                                | Say                                                                                            |
| ---- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 0:00 | Show the phone as a guest. Wait for a ball                                                        | A fan sees the score before signing up. Every ball has a number that never restarts            |
| 0:25 | Pick a range for the next over. Show the pick locked in                                           | One pick per over. It closes on the first ball, even if that ball is a wide                    |
| 0:55 | Turn the small window's network off in the browser tools. Wait a few balls, then turn it back on  | "Back live" says what was missed, and those balls are marked in the feed. Both windows match   |
| 1:25 | Show the result of the pick, then **Ranks**                                                       | Scored in the same transaction as the last ball of the over: 10, 3 or 0                        |
| 1:40 | Post a friendly message, then an insult                                                           | The first appears in both windows. The second gets a 422 and nobody else ever sees it          |
| 1:55 | Ask "who is the top scorer?" and press **Check the scorecard**. Then ask about tomorrow's weather | The answer names its ball, and the card proves it. What the balls cannot say, it refuses       |
| 2:20 | Turn the network off again and reload the page                                                    | The scorecard still opens, with the time it was saved. Back online it catches up without a gap |
| 2:40 | Open [progress.md](progress.md)                                                                   | What was measured with 50 fans, and what has not been tested yet                               |

A new over starts about every 15 seconds. If a pick closes while you talk, make the next one.

## The three questions in the brief

**How does a reconnecting fan get missed balls?**

Every ball is stored with a number that goes up by one. The phone remembers the last one it applied and
sends it when it reconnects. The server first adds the connection to the room and only then reads the
saved balls after that number. One sender per connection writes both old and new balls. If ball 44
arrives while 41 to 43 are being sent, it waits behind them. The phone checks the numbers too, and fetches
anything that is missing before it shows a later ball.

_Where:_ `Room.join` and `Subscriber` in `apps/server/src/realtime/room.ts`, `applyBalls` in
`apps/web/src/live/feed.ts`. _Tests:_ `tests/unit/room.test.ts`, `tests/integration/replay.test.ts`.

**How do you stop the AI from inventing stats?**

It never gets to write one. For a question, the model only says which of our queries fits. The server checks
that every player and number is really in the question, runs the query over the stored balls up to one
fixed ball, and writes the sentence. For commentary, the model writes a line with blanks for the names,
and any word outside a short list for that kind of ball gets it thrown away. If the stored balls cannot
answer, the reply says so.

_Where:_ `verify` in `apps/server/src/ai/ask/intent.ts`, `answer.ts` beside it, and
`apps/server/src/ai/template.ts`. _Tests:_ `tests/unit/ask.test.ts`, `tests/integration/ask.test.ts`.

**What breaks first at 100,000 fans?**

Sending. One ball is close to a kilobyte on the wire, so 100,000 copies are roughly 100 megabytes, and
they should all leave within a second. That is about 800 megabits per second in bursts. Storing the ball
is one small transaction. I would add instances that only hold connections. The ball is already encoded
once and shared, and instances already agree through the database. Next I would watch picks: thousands of
fans picking in the last second all wait for the same row lock as the ball. That lock can be split per
over. I have measured 50 fans, and everything beyond that is an estimate.

## Other likely questions

| Question                                          | Short answer                                                                                                                                               |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Can a fan pick after the over has started?        | No. The pick and the ball take the same row lock, so one always comes first. If the ball does, the pick gets a 409                                         |
| Two requests for the same pick at once?           | The primary key allows one row. The other gets a 409. A test sends 20 at once                                                                              |
| What if the server stops in the middle of a ball? | Then the ball was never stored, and the next start bowls it. If it was stored but not announced, the check every 250 ms finds it                           |
| What if the AI is slow?                           | Balls do not wait for it. They show a factual line, and the AI line replaces it later. A drill silences the provider for 15 seconds                        |
| How does the AI line find the right ball?         | It carries the ball's number, and the database allows one line per ball                                                                                    |
| Why does chat stop working without the AI?        | Posting nothing is better than posting something unchecked. Abuse gets a 422 either way                                                                    |
| How do you make an admin?                         | With a command on the server. No web address can do it, and a `role` sent during sign-up is ignored                                                        |
| Is the match rigged for tests?                    | No. Not even an admin can choose a ball. `simulate` only bowls the next one early                                                                          |
| Why does the live match pause?                    | The free host only runs code while someone is connected. The deadline and the score are in the database, so the next visitor continues the same game       |
| Why did 50 fans break the first live version?     | Vercel started over 20 copies, each with its own database connections. Now they share a pooler, and the row lock still lets one of them bowl               |
| What did you leave out?                           | Push notifications, because no browser here could get a subscription to prove they work. Also catches, run-outs, byes and leg-byes: every wicket is bowled |
