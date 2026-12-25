import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRun, loadRun, saveRun, lockRun, paths } from '../src/store.js';
import { tmp } from './helpers.js';

const IDEA = `A "quote" app; $(touch pwned) \`x\`\nsecond line 🎉`;

test('a run comes back exactly as saved', (t) => {
  const dir = path.join(tmp(t), 'app');
  const run = createRun(dir, IDEA, { budget: 7 });
  run.stage = 'plan';
  saveRun(run);
  const again = loadRun(dir);
  assert.equal(again.idea, IDEA);
  assert.equal(again.stage, 'plan');
  assert.equal(again.options.budget, 7);
  assert.equal(again.dir, dir);
});

test('will not start on top of an existing run', (t) => {
  const dir = path.join(tmp(t), 'app');
  createRun(dir, 'x', {});
  assert.throws(() => createRun(dir, 'y', {}), /already has a run/);
});

test('missing and damaged state files are explained', (t) => {
  const dir = tmp(t);
  assert.throws(() => loadRun(dir), /No ideamill run in/);
  const run = createRun(dir, 'x', {});
  fs.writeFileSync(paths(run.dir).state, '{"half":');
  assert.throws(() => loadRun(dir), /is damaged/);
});

test('only one conductor at a time, and a dead one does not block', (t) => {
  const dir = tmp(t);
  createRun(dir, 'x', {});
  const release = lockRun(dir);
  assert.throws(() => lockRun(dir), /already running/);
  release();
  fs.writeFileSync(paths(dir).lock, '999999999');
  lockRun(dir)();
});
