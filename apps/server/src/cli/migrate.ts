import { migrate } from '../db/migrate.ts';
import { withDatabase } from './database.ts';

await withDatabase(async (pool) => {
  const applied = await migrate(pool);
  console.log(applied.length > 0 ? `Applied ${applied.join(', ')}.` : 'Already up to date.');
});
