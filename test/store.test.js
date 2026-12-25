import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRun, loadRun, saveRun, lockRun, paths, runningPid } from '../src/store.js';
import { workFolder } from '../src/conductor.js';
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

test('a number that belongs to another program now does not count as the run', (t) => {
  const dir = tmp(t);
  createRun(dir, 'x', {});
  const release = lockRun(dir);
  assert.equal(runningPid(dir), process.pid);
  const saved = fs.readFileSync(paths(dir).lock, 'utf8');
  release();
  fs.writeFileSync(paths(dir).lock, `${saved.split('\n')[0]}\nborn at another time`);
  assert.equal(runningPid(dir), null);
  lockRun(dir)();
});

test('agents do not work under a folder that starts with a dot, unless a run from before already does', (t) => {
  const home = tmp(t);
  const kept = [process.env.HOME, process.env.XDG_CACHE_HOME];
  process.env.HOME = home;
  delete process.env.XDG_CACHE_HOME;
  try {
    assert.equal(workFolder({ id: 'app-1' }), path.join(home, 'ideamill-work', 'app-1'));
    fs.mkdirSync(path.join(home, '.cache/ideamill/app-1'), { recursive: true });
    assert.equal(workFolder({ id: 'app-1' }), path.join(home, '.cache/ideamill/app-1'));
  } finally {
    process.env.HOME = kept[0];
    if (kept[1] !== undefined) process.env.XDG_CACHE_HOME = kept[1];
  }
});
