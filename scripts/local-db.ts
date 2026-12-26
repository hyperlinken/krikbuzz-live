import pg from 'pg';
import {
  clusterUrl,
  DEV_CLUSTER,
  startCluster,
  stopCluster,
  TEST_CLUSTER,
} from './lib/local-postgres.ts';

const [action = 'up', which = 'dev'] = process.argv.slice(2);
const cluster = which === 'test' ? TEST_CLUSTER : DEV_CLUSTER;
const DATABASE = 'krikbuzz';

if (action === 'down') {
  await stopCluster(cluster);
  console.log(`Stopped the local ${cluster.name} database. Its data is kept in .local/.`);
} else {
  const started = await startCluster(cluster);
  const client = new pg.Client({ connectionString: clusterUrl(cluster, 'postgres') });
  await client.connect();
  const found = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [DATABASE]);
  if (found.rowCount === 0) await client.query(`CREATE DATABASE ${DATABASE}`);
  await client.end();
  console.log(started ? 'Started PostgreSQL.' : 'PostgreSQL is already running.');
  console.log(`DATABASE_URL=${clusterUrl(cluster, DATABASE)}`);
}
