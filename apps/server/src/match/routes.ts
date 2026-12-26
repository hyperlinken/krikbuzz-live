import { askBody, chatBody, cursor, predictionBody } from '@krikbuzz/contracts/schemas';
import type { Request } from 'express';
import { Router } from 'express';
import type { AskService } from '../ai/ask/service.ts';
import { requireUser } from '../auth/guard.ts';
import type { Moderator } from '../chat/moderation.ts';
import { postMessage, readMessages } from '../chat/service.ts';
import type { Pool } from '../db/pool.ts';
import { ApiError, parse } from '../http/errors.ts';
import type { Limit } from '../http/limits.ts';
import { enforceLimit } from '../http/limits.ts';
import type { Logger } from '../log.ts';
import { readLeaderboard } from '../predictions/leaderboard.ts';
import { readOwnPicks, submitPick } from '../predictions/picks.ts';
import type { Hub } from '../realtime/hub.ts';
import { advanceMatch } from './advance.ts';
import { sendHistory } from './history.ts';
import { createSnapshotReader, listMatches, readScorecardAt, readSummaries } from './snapshot.ts';

const RANKS_SHOWN = 50;
const QUESTIONS: Limit = {
  action: 'ask',
  max: 30,
  windowSeconds: 60,
  message: 'That is a lot of questions. Please wait a moment.',
};
/** Enough to step through a whole innings, too few to run the match away or fill the disk. */
const ADMIN_STEPS: Limit = {
  action: 'simulate',
  max: 120,
  windowSeconds: 600,
  message: 'Too many manual balls. Please wait a few minutes.',
};

export interface MatchRoutesOptions {
  pool: Pool;
  hub: Hub;
  ask: AskService;
  moderator: Moderator;
  log: Logger;
  ballIntervalMs: number;
  idlePauseMinutes: number;
  /** Called whenever someone reads or uses a match. */
  onVisit: () => void;
}

/** A non-negative integer from the query string, or undefined when it is absent. */
function readCursor(request: Request, name: string): number | undefined {
  const value = request.query[name];
  if (value === undefined) return undefined;
  const parsed = cursor.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new ApiError('INVALID_CURSOR', `${name} must be a non-negative integer.`);
}

export function matchRoutes(options: MatchRoutesOptions): Router {
  const { pool, hub, ask, moderator, log, ballIntervalMs, idlePauseMinutes, onVisit } = options;
  const readSnapshot = createSnapshotReader(pool, { ballIntervalMs, idlePauseMinutes });
  const router = Router();
  router.use((_request, _response, next) => {
    onVisit();
    next();
  });

  router.get('/', async (_request, response) => {
    response.json({ matches: await listMatches(pool) });
  });

  router.get('/:id/state', async (request, response) => {
    response.json(await readSnapshot(request.params.id));
  });

  router.get('/:id/balls', async (request, response) => {
    await sendHistory(pool, response, request.params.id, readCursor(request, 'since') ?? 0);
  });

  router.get('/:id/scorecard', async (request, response) => {
    response.json(await readScorecardAt(pool, request.params.id, readCursor(request, 'atSeq')));
  });

  router.get('/:id/innings/:innings/summary', async (request, response) => {
    const cycleId = readCursor(request, 'cycleId');
    const summary = (await readSummaries(pool, request.params.id, cycleId ?? 0)).findLast(
      (entry) =>
        String(entry.innings) === request.params.innings &&
        (cycleId === undefined || entry.cycleId === cycleId),
    );
    if (!summary) throw new ApiError('NOT_FOUND', 'There is no summary for that innings yet.');
    response.json({ summary });
  });

  router.get('/:id/leaderboard', async (request, response) => {
    const cycleId = readCursor(request, 'cycleId');
    response.json(
      await readLeaderboard(pool, request.params.id, {
        limit: RANKS_SHOWN,
        ...(cycleId === undefined ? {} : { cycleId }),
      }),
    );
  });

  router.get('/:id/predictions/me', async (request, response) => {
    const user = await requireUser(pool, request);
    response.json(await readOwnPicks(pool, request.params.id, user.id));
  });

  router.post('/:id/predictions', async (request, response) => {
    const user = await requireUser(pool, request);
    const pick = parse(predictionBody, request.body);
    const expected = request.get('x-expected-cycle');
    const prediction = await submitPick(
      pool,
      request.params.id,
      user.id,
      pick,
      expected === undefined ? undefined : parse(cursor, expected),
    );
    response.status(201).json({ prediction });
  });

  router.get('/:id/chat', async (request, response) => {
    const after = readCursor(request, 'after');
    response.json({ messages: await readMessages(pool, request.params.id, after) });
  });

  router.post('/:id/chat', async (request, response) => {
    const user = await requireUser(pool, request);
    const { text } = parse(chatBody, request.body);
    const message = await postMessage({ pool, moderator }, request.params.id, user, text);
    hub.publishEvents(request.params.id);
    response.status(201).json({ message });
  });

  router.post('/:id/ask', async (request, response) => {
    const { question } = parse(askBody, request.body);
    await enforceLimit(pool, QUESTIONS, request.ip ?? '');
    const { answer, asOfSeq } = await ask.ask(request.params.id, question);
    response.set('X-As-Of-Seq', String(asOfSeq)).json({ answer });
  });

  // Bowls the next ball early through the same writer as the timer. The body is ignored:
  // nobody, admin or not, can choose what happens in the match.
  router.post('/:id/simulate', async (request, response) => {
    const admin = await requireUser(pool, request, 'admin');
    await enforceLimit(pool, ADMIN_STEPS, admin.id);
    const result = await advanceMatch(pool, request.params.id, {
      intervalMs: ballIntervalMs,
      trigger: 'admin',
    });
    if (result.status !== 'committed') throw new Error('An admin step always bowls');
    hub.publishBall(result.ball);
    log.info({ adminId: admin.id, matchId: request.params.id, seq: result.ball.seq }, 'admin step');
    response.json({ ball: result.ball });
  });

  return router;
}
