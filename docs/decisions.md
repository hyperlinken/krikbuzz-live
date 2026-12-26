# Decisions

What I chose and what it costs. Points where the brief and the build plan pull in different directions
are in [requirements.md](requirements.md).

## PostgreSQL orders the match, not Redis or a queue

One locked row hands out sequence numbers. That makes gaps and double balls impossible, puts scoring in
the same transaction as the ball, and leaves one place to look when something is wrong.

It costs a ceiling: everything that changes a match goes through that row. At one ball every 2.4 seconds
that is far away. A rush of picks would reach it first.

## Being told about a ball is a hint, never the ball itself

Redis Pub/Sub drops messages when a subscriber is away, so it cannot be trusted with the only copy.
Instances only say "ball 812 is stored", and everyone reads the ball from the database. Each room also
asks for the newest number four times a second, which finds anything a lost hint would have hidden.

It costs a tiny query every 250 ms for each instance with viewers.

## Plain WebSocket, not Socket.IO

The brief fixes the address and the message format, and a test client must be able to connect with
nothing but a WebSocket.

It costs code. Reconnecting and catching up are written and tested here instead of coming from a library.

## Random tokens in the database, not JWT

Signing out and revoking work at once, and there is no signing key to leak. The page keeps its token in
memory. Staying signed in uses a second token in a cookie that scripts cannot read.

It costs one indexed lookup for each signed-in request.

## All history is kept, and none of it is hidden

The brief asks for every ball after `since`, so there is no limit on how far back that can go. The reply
is streamed in pieces, so a long one does not fill the server's memory. The site never needs it, because
it starts from a small first view.

## The model picks the query and never the numbers

Letting a model write SQL, or answer from a pasted scorecard, sounds more flexible. It also means that a
wrong number looks exactly like a right one. Here a model that misreads a question can only cause a
refusal or a true answer to a similar question.

It costs range. A question outside the 17 kinds gets "I can't answer that", even if the balls could
answer it.

## Commentary is filled-in text

The model writes "Four! {striker} finds the rope off {bowler}." Every other word has to be on a list that
fits what happened. That rules out invented names, numbers and shots.

It costs colour. The lines are correct and a little plain.

## Chat fails closed

If moderation cannot give a verdict, nothing is posted. The brief asks for moderation that blocks abuse,
and one unchecked message in front of every fan is worse than one asked to try again.

It costs availability: without a working AI key, chat is effectively closed.

## One repository, one process, one image

The API, the hub, the timer and the worker start together, so a small host is enough and there is one
thing to deploy. The worker can also run on its own (`pnpm worker` with `WORKER_INLINE=false`), and more
instances can be added without changing code.

## TypeScript without a server build

Node runs the server's TypeScript files directly. What is tested is exactly what runs, and stack traces
show real line numbers. It needs Node 24 or newer.

## A ball every 2.4 seconds

The brief allows at most 3 seconds. That leaves 0.6 seconds for a slow moment on the server. If a load
test on your host reports a longer gap, set `BALL_INTERVAL_MS=2000`.

## Not built: push notifications for wickets

They need a real push subscription from the browser vendor's service. On the machine this was built on,
neither Edge nor Chrome could get one, so I could not have shown that it works. I left it out rather than
ship it untested. The two bonus features that are built are the offline scorecard and voice questions.
