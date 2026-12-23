// `npm run test:module -- <key>` (§21.6): runs one module's tests (src/modules/<key>/**) with the unit project.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { MODULE_KEYS, type ModuleKey } from '../../src/contracts/vocab.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const [key, ...rest] = process.argv.slice(2);
if (!key || !(MODULE_KEYS as readonly string[]).includes(key)) {
  console.error(`uso: npm run test:module -- <${MODULE_KEYS.join('|')}> [opciones de vitest]`);
  process.exit(2);
}
const moduleKey = key as ModuleKey;
const vitest = path.join(root, 'node_modules', 'vitest', 'vitest.mjs');
const r = spawnSync(process.execPath, [vitest, 'run', '--project', 'unit', `src/modules/${moduleKey}/`, ...rest], {
  cwd: root, stdio: 'inherit', env: { ...process.env, NODE_ENV: 'test' },
});
process.exit(r.status ?? 1);
