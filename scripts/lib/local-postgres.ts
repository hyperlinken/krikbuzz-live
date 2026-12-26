import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

/**
 * A private PostgreSQL cluster under .local/, for machines without Docker or a system install.
 * The binaries come from the embedded-postgres dev dependency. It listens on loopback only.
 */
const run = promisify(execFile);
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const USER = 'krikbuzz';

export interface ClusterOptions {
  name: 'dev' | 'test';
  port: number;
  settings: Record<string, string>;
}

export const DEV_CLUSTER: ClusterOptions = {
  name: 'dev',
  port: 54329,
  settings: { shared_buffers: '32MB', max_connections: '60' },
};

/** Durability is off: a crash loses test data and nothing else. */
export const TEST_CLUSTER: ClusterOptions = {
  name: 'test',
  port: 54330,
  settings: {
    shared_buffers: '32MB',
    max_connections: '100',
    fsync: 'off',
    synchronous_commit: 'off',
    full_page_writes: 'off',
  },
};

const dataDir = (cluster: ClusterOptions) => path.join(ROOT, '.local', `pg-${cluster.name}`);

export const clusterUrl = (cluster: ClusterOptions, database: string) =>
  `postgres://${USER}@127.0.0.1:${cluster.port}/${database}`;

async function binaries(): Promise<{ initdb: string; pg_ctl: string }> {
  const platform = process.platform === 'win32' ? 'windows' : process.platform;
  const fromWrapper = createRequire(createRequire(import.meta.url).resolve('embedded-postgres'));
  const entry = fromWrapper.resolve(`@embedded-postgres/${platform}-${process.arch}`);
  return import(pathToFileURL(entry).href);
}

export async function isRunning(cluster: ClusterOptions): Promise<boolean> {
  if (!existsSync(path.join(dataDir(cluster), 'PG_VERSION'))) return false;
  const { pg_ctl } = await binaries();
  return run(pg_ctl, ['-D', dataDir(cluster), 'status']).then(
    () => true,
    () => false,
  );
}

/** Starts the cluster, creating it on first use. Returns false if it was already running. */
export async function startCluster(cluster: ClusterOptions): Promise<boolean> {
  if (await isRunning(cluster)) return false;
  const { initdb, pg_ctl } = await binaries();
  const dir = dataDir(cluster);
  if (!existsSync(path.join(dir, 'PG_VERSION'))) {
    mkdirSync(path.dirname(dir), { recursive: true });
    await run(initdb, ['-D', dir, '-U', USER, '-A', 'trust', '-E', 'UTF8', '--locale=C', '-N']);
  }
  const settings = {
    listen_addresses: '127.0.0.1',
    port: String(cluster.port),
    ...cluster.settings,
  };
  const flags = Object.entries(settings)
    .map(([key, value]) => `-c ${key}=${value}`)
    .join(' ');
  // The server inherits pg_ctl's stdio. Piping it would keep this process waiting forever.
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(
      pg_ctl,
      [
        '-D',
        dir,
        '-l',
        path.join(ROOT, '.local', `pg-${cluster.name}.log`),
        '-o',
        flags,
        '-w',
        'start',
      ],
      { stdio: 'ignore', windowsHide: true },
    );
    child.once('error', reject);
    child.once('exit', resolve);
  });
  if (code !== 0) throw new Error(`PostgreSQL did not start. See .local/pg-${cluster.name}.log`);
  return true;
}

export async function stopCluster(cluster: ClusterOptions): Promise<void> {
  if (!(await isRunning(cluster))) return;
  const { pg_ctl } = await binaries();
  await run(pg_ctl, ['-D', dataDir(cluster), '-m', 'fast', '-w', 'stop']);
}
