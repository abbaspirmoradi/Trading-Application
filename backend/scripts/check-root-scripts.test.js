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

// A gap through a stop must fill at the open, not the stop. The rule was
// implemented four separate times across the engine and the calibration
// script, and the fourth was missed - which quietly left the drawdown figures
// assuming perfect fills. This fails if a fifth copy appears unguarded.
test('every stop fill in the backend accounts for gaps', () => {
  const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const files = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith('.js')) files.push(full);
    }
  }(backend));

  const offenders = [];
  for (const file of files) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      // Lines that detect a stop touch AND settle a price on the same line.
      if (!/low\s*<=\s*stop|low\s*<=\s*trade\.stopPrice/.test(line)) return;
      const settlesPrice = /exitPrice|strat\.push|returnPct/.test(line);
      if (settlesPrice && !/Math\.min/.test(line)) {
        offenders.push(`${path.relative(backend, file)}:${i + 1}`);
      }
    });
  }

  assert.deepEqual(offenders, [],
    `these book a stop fill without a gap guard (use Math.min(bar.open, stop)): ${offenders.join(', ')}`);
});
