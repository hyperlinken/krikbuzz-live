-- Accounts -------------------------------------------------------------------

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE CHECK (email = lower(email) AND char_length(email) <= 254),
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  password_hash text NOT NULL,
  role          text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Tokens are random and opaque. Only their SHA-256 digest is stored.
CREATE TABLE sessions (
  token_digest bytea PRIMARY KEY CHECK (octet_length(token_digest) = 32),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('access', 'refresh')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz
);
CREATE INDEX sessions_by_user ON sessions (user_id, expires_at);
CREATE INDEX sessions_by_expiry ON sessions (expires_at);

-- Match state ----------------------------------------------------------------

-- One row per match. Locking it serialises balls and picks, and it owns the sequence:
-- the next seq is last_seq + 1, so a rolled-back ball leaves no gap.
-- The low fill factor leaves room for in-place updates, since this row changes every ball.
CREATE TABLE matches (
  id           text PRIMARY KEY CHECK (id ~ '^[a-z0-9-]{1,40}$'),
  last_seq     bigint NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  state        jsonb NOT NULL,
  active_cycle integer NOT NULL GENERATED ALWAYS AS ((state ->> 'cycleId')::integer) STORED,
  generator    text NOT NULL,
  next_due_at  timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now()
) WITH (fillfactor = 50);

-- A game. A row can exist before its first ball so that fans can predict its first over.
CREATE TABLE cycles (
  match_id  text NOT NULL REFERENCES matches (id),
  cycle_id  integer NOT NULL CHECK (cycle_id >= 1),
  status    text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'live', 'complete')),
  teams     jsonb NOT NULL,
  names     jsonb NOT NULL,
  start_seq bigint,
  end_seq   bigint,
  result    jsonb,
  PRIMARY KEY (match_id, cycle_id),
  CHECK ((status = 'complete') = (result IS NOT NULL AND end_seq IS NOT NULL))
);
COMMENT ON COLUMN cycles.names IS 'Player id to name, frozen when the game was created';

CREATE TABLE innings (
  match_id     text NOT NULL,
  cycle_id     integer NOT NULL,
  innings      smallint NOT NULL CHECK (innings IN (1, 2)),
  batting_team text NOT NULL,
  bowling_team text NOT NULL,
  target       integer CHECK (target > 0),
  runs         integer NOT NULL DEFAULT 0 CHECK (runs >= 0),
  wickets      smallint NOT NULL DEFAULT 0 CHECK (wickets BETWEEN 0 AND 10),
  legal_balls  smallint NOT NULL DEFAULT 0 CHECK (legal_balls BETWEEN 0 AND 120),
  first_seq    bigint NOT NULL,
  final_seq    bigint,
  PRIMARY KEY (match_id, cycle_id, innings),
  FOREIGN KEY (match_id, cycle_id) REFERENCES cycles (match_id, cycle_id),
  CHECK ((innings = 2) = (target IS NOT NULL))
);

-- The authoritative history. Every score on screen can be rebuilt from these rows.
-- The unique key also serves over and innings breakdowns, since it starts with their columns.
CREATE TABLE balls (
  match_id            text NOT NULL,
  seq                 bigint NOT NULL CHECK (seq >= 1),
  cycle_id            integer NOT NULL,
  innings             smallint NOT NULL,
  over_no             smallint NOT NULL CHECK (over_no BETWEEN 1 AND 20),
  delivery_in_over    smallint NOT NULL CHECK (delivery_in_over >= 1),
  striker_id          text NOT NULL,
  non_striker_id      text NOT NULL,
  bowler_id           text NOT NULL,
  kind                text NOT NULL CHECK (kind IN ('legal', 'wide', 'no_ball', 'bowled')),
  bat_runs            smallint NOT NULL CHECK (bat_runs IN (0, 1, 2, 3, 4, 6)),
  extra_runs          smallint NOT NULL,
  legal               boolean NOT NULL,
  wicket              boolean NOT NULL,
  free_hit            boolean NOT NULL,
  runs_after          integer NOT NULL,
  wickets_after       smallint NOT NULL,
  legal_after         smallint NOT NULL,
  over_runs           smallint NOT NULL,
  over_closed         boolean NOT NULL,
  next_striker_id     text,
  next_non_striker_id text,
  next_free_hit       boolean NOT NULL,
  phase               text NOT NULL CHECK (phase IN ('live', 'innings_over', 'cycle_over')),
  occurred_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (match_id, seq),
  UNIQUE (match_id, cycle_id, innings, over_no, delivery_in_over),
  FOREIGN KEY (match_id, cycle_id, innings) REFERENCES innings (match_id, cycle_id, innings),
  CHECK (legal = (kind IN ('legal', 'bowled'))),
  CHECK (wicket = (kind = 'bowled')),
  CHECK (extra_runs = CASE WHEN kind IN ('wide', 'no_ball') THEN 1 ELSE 0 END),
  CHECK (kind IN ('legal', 'no_ball') OR bat_runs = 0),
  CHECK (NOT (wicket AND free_hit))
);

CREATE FUNCTION refuse_ball_rewrite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'balls are append-only';
END;
$$;
CREATE TRIGGER balls_are_append_only
  BEFORE UPDATE OR DELETE ON balls
  FOR EACH ROW EXECUTE FUNCTION refuse_ball_rewrite();

CREATE TABLE overs (
  match_id      text NOT NULL,
  cycle_id      integer NOT NULL,
  innings       smallint NOT NULL,
  over_no       smallint NOT NULL CHECK (over_no BETWEEN 1 AND 20),
  first_seq     bigint NOT NULL,
  last_seq      bigint NOT NULL,
  legal_balls   smallint NOT NULL CHECK (legal_balls BETWEEN 0 AND 6),
  total_runs    smallint NOT NULL CHECK (total_runs >= 0),
  status        text NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'settled')),
  actual_bucket text CHECK (actual_bucket IN ('0-5', '6-10', '11+')),
  settled_at    timestamptz,
  PRIMARY KEY (match_id, cycle_id, innings, over_no),
  FOREIGN KEY (match_id, cycle_id, innings) REFERENCES innings (match_id, cycle_id, innings),
  CHECK ((status = 'settled') = (actual_bucket IS NOT NULL AND settled_at IS NOT NULL))
);

-- Predictions ----------------------------------------------------------------

-- The primary key is the "one pick per fan per over" rule.
CREATE TABLE predictions (
  match_id     text NOT NULL,
  cycle_id     integer NOT NULL,
  innings      smallint NOT NULL CHECK (innings IN (1, 2)),
  over_no      smallint NOT NULL CHECK (over_no BETWEEN 1 AND 20),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  bucket       text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scored', 'void')),
  points       smallint CHECK (points IN (0, 3, 10)),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  settled_at   timestamptz,
  PRIMARY KEY (match_id, cycle_id, innings, over_no, user_id),
  FOREIGN KEY (match_id, cycle_id) REFERENCES cycles (match_id, cycle_id),
  CHECK ((status = 'scored') = (points IS NOT NULL))
);
CREATE INDEX predictions_by_fan ON predictions (match_id, cycle_id, user_id);

-- Room events ----------------------------------------------------------------

-- Chat, commentary and summaries reach every replica through this log. Each writer bumps
-- last_event_id under a row lock held to commit, so ids become visible in order and a reader
-- that remembers its last id can never skip one. Old rows are only transport and are trimmed.
CREATE TABLE match_feeds (
  match_id      text PRIMARY KEY REFERENCES matches (id),
  last_event_id bigint NOT NULL DEFAULT 0
) WITH (fillfactor = 50);

CREATE TABLE match_events (
  match_id   text NOT NULL REFERENCES matches (id),
  id         bigint NOT NULL,
  payload    json NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, id)
);
CREATE INDEX match_events_by_age ON match_events (created_at);

CREATE TABLE chat_messages (
  match_id   text NOT NULL REFERENCES matches (id),
  id         bigint NOT NULL,
  cycle_id   integer NOT NULL,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  text       text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 280),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, id)
);

-- Admitted attempts only. A rejected sixth message leaves no row, so it cannot extend the wait.
CREATE TABLE chat_attempts (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  attempted_at timestamptz NOT NULL
);
CREATE INDEX chat_attempts_window ON chat_attempts (user_id, attempted_at);

-- Fixed-window counters for sign-in, Ask and admin steps, shared by every replica.
-- Unlogged because losing them in a crash only resets a limit.
CREATE UNLOGGED TABLE rate_counters (
  bucket       text NOT NULL,
  window_start timestamptz NOT NULL,
  hits         integer NOT NULL DEFAULT 1,
  PRIMARY KEY (bucket, window_start)
);
CREATE INDEX rate_counters_by_age ON rate_counters (window_start);

-- AI work --------------------------------------------------------------------

CREATE TABLE ai_jobs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('commentary', 'summary')),
  match_id    text NOT NULL REFERENCES matches (id),
  subject_key text NOT NULL,
  seq         bigint NOT NULL,
  status      text NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'leased', 'done', 'failed')),
  attempts    smallint NOT NULL DEFAULT 0,
  next_try_at timestamptz NOT NULL DEFAULT now(),
  lease_owner text,
  lease_until timestamptz,
  last_error  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (kind, match_id, subject_key)
);
CREATE INDEX ai_jobs_queue ON ai_jobs (kind, seq DESC) WHERE status IN ('pending', 'leased');
CREATE INDEX ai_jobs_finished ON ai_jobs (finished_at) WHERE status IN ('done', 'failed');

-- Model-written lines only. A ball without a row shows its factual description instead.
CREATE TABLE commentary (
  match_id   text NOT NULL,
  ball_seq   bigint NOT NULL,
  text       text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 200),
  model      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, ball_seq),
  FOREIGN KEY (match_id, ball_seq) REFERENCES balls (match_id, seq)
);

CREATE TABLE summaries (
  match_id    text NOT NULL,
  cycle_id    integer NOT NULL,
  innings     smallint NOT NULL,
  through_seq bigint NOT NULL,
  headline    text NOT NULL,
  highlights  jsonb NOT NULL CHECK (jsonb_array_length(highlights) = 3),
  source      text NOT NULL CHECK (source IN ('ai', 'feed')),
  model       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, cycle_id, innings),
  FOREIGN KEY (match_id, cycle_id, innings) REFERENCES innings (match_id, cycle_id, innings)
);
