import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { signupBody } from '@krikbuzz/contracts/schemas';
import { createUser } from '../auth/accounts.ts';
import { withDatabase } from './database.ts';

/**
 * The only way to make an admin. It needs direct database access, and no HTTP route can do it.
 * Usage: pnpm admin:create --email you@example.com --name "Your name"
 * The password is asked for on the terminal, or read from KRIKBUZZ_ADMIN_PASSWORD in a script.
 */
function option(name: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? '' : (process.argv[index + 1] ?? '');
}

async function askPassword(): Promise<string> {
  const hidden = new Writable({ write: (_chunk, _encoding, done) => done() });
  const prompt = createInterface({ input: process.stdin, output: hidden, terminal: true });
  process.stdout.write('Password (at least 8 characters, not shown): ');
  const password = await prompt.question('');
  prompt.close();
  process.stdout.write('\n');
  return password;
}

const password = process.env.KRIKBUZZ_ADMIN_PASSWORD ?? (await askPassword());
const input = signupBody.safeParse({ email: option('email'), name: option('name'), password });
if (!input.success) {
  const problems = input.error.issues.map((issue) => `  ${issue.path.join('.')}: ${issue.message}`);
  console.error(`Cannot create the admin.\n${problems.join('\n')}`);
  process.exit(1);
}
await withDatabase(async (pool) => {
  const user = await createUser(pool, input.data, 'admin');
  console.log(`Created admin ${user.name}.`);
});
