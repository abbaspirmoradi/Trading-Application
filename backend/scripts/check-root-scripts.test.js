import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8')).scripts ?? {};

// The root package.json has no lockfile and only wraps the two real packages,
// so a script that exists only in backend/ fails with "Missing script" when run
// from the repository root - which is where people run things. This has caught
// npm audit, verify:live and calibrate; the test exists so it stops recurring.
test('every backend script a human would run is reachable from the repository root', () => {
  const backend = read('backend/package.json');
  const rootScripts = read('package.json');
  const commands = Object.values(rootScripts).join(' | ');

  // start/dev are covered by render-start and dev:backend under other names.
  const exempt = new Set(['start', 'dev']);

  const unreachable = Object.keys(backend)
    .filter((name) => !exempt.has(name))
    .filter((name) => !commands.includes(`--prefix backend run ${name}`)
                   && !commands.includes(`--prefix backend ${name}`));

  assert.deepEqual(unreachable, [],
    `add a root delegate for: ${unreachable.map((n) => `"${n}": "npm --prefix backend run ${n}"`).join(', ')}`);
});
