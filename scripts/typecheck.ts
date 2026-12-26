/** Checks the server, the web app and the tests, side by side. */
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const projects = [
  'tsconfig.json',
  'apps/web/tsconfig.json',
  'apps/web/tsconfig.worker.json',
  'tests/e2e/tsconfig.json',
];
const codes = await Promise.all(
  projects.map(async (project) => {
    const args = ['node_modules/typescript/bin/tsc', '-p', project];
    const [code] = await once(spawn(process.execPath, args, { stdio: 'inherit' }), 'exit');
    return Number(code);
  }),
);
process.exit(codes.some((code) => code !== 0) ? 1 : 0);
