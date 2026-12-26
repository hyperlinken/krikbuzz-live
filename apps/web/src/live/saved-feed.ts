import type { DBSchema } from 'idb';
import { openDB } from 'idb';
import type { LiveMatchDeps, SavedFeed } from './live-match.ts';

/** Raise this when the shape of a saved feed changes. Older records are then ignored. */
const VERSION = 1;
/** Enough rows to look alive offline. The scorecard itself is always complete. */
const SAVED_BALLS = 60;

interface Schema extends DBSchema {
  feeds: { key: string; value: SavedFeed & { version: number } };
}

/**
 * One record per match holds the score, the recent balls and the cursor they belong to. Writing
 * them together means a reload can never pair an old score with a newer cursor.
 */
export function savedFeed(matchId: string): LiveMatchDeps['store'] {
  const database = openDB<Schema>('krikbuzz', 1, {
    upgrade: (db) => {
      db.createObjectStore('feeds');
    },
  });
  // Private windows can refuse storage. The app then simply has nothing saved.
  database.catch(() => {});
  return {
    load: async () => {
      const saved = await (await database).get('feeds', matchId);
      return saved?.version === VERSION ? saved : null;
    },
    save: async ({ feed, asOf }) => {
      const trimmed = { ...feed, balls: feed.balls.slice(-SAVED_BALLS) };
      await (await database).put('feeds', { version: VERSION, feed: trimmed, asOf }, matchId);
    },
  };
}
