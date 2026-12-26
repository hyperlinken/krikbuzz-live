import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Response } from 'express';
import type { Pool } from '../db/pool.ts';
import { UnknownMatchError } from './advance.ts';
import { readHead, readStoredBalls } from './balls.ts';

const CHUNK = 500;

async function* writeBalls(pool: Pool, matchId: string, since: number, head: number) {
  yield '{"balls":[';
  for (let from = since + 1; from <= head; from += CHUNK) {
    const balls = await readStoredBalls(pool, matchId, from, Math.min(head, from + CHUNK - 1));
    yield (from === since + 1 ? '' : ',') + balls.map((ball) => JSON.stringify(ball)).join(',');
  }
  yield ']}';
}

/**
 * Sends every ball after `since`, however many there are, without holding them all in memory or
 * keeping a database connection between chunks. If a read fails the response is cut off, so a
 * client can never mistake part of the history for all of it.
 */
export async function sendHistory(
  pool: Pool,
  response: Response,
  matchId: string,
  since: number,
): Promise<void> {
  const head = await readHead(pool, matchId);
  if (head === null) throw new UnknownMatchError(matchId);
  response.type('application/json');
  await pipeline(Readable.from(writeBalls(pool, matchId, since, head)), response).catch(
    (error: NodeJS.ErrnoException) => {
      // The fan closed the tab. There is nobody left to tell.
      if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw error;
    },
  );
}
