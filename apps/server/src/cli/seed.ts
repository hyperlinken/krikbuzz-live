import { DEMO_MATCH_ID } from '@krikbuzz/contracts';
import { seedMatch } from '../match/seed.ts';
import { withDatabase } from './database.ts';

await withDatabase(async (pool) => {
  const created = await seedMatch(pool, DEMO_MATCH_ID);
  console.log(created ? 'Created the demo match.' : 'The demo match already exists. No change.');
});
