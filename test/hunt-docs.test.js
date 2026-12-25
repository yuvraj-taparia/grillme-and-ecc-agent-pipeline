import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { conduct } from '../src/conductor.js';
import { createRun, loadRun, paths } from '../src/store.js';
import { agentEnv } from '../src/proc.js';
import { PRODUCT, fake, here, tmp, write } from './helpers.js';

const scripts = (keep) => {
  const pkg = JSON.parse(PRODUCT['package.json']);
  return JSON.stringify({ ...pkg, scripts: Object.fromEntries(Object.entries(pkg.scripts).filter(([k]) => keep.includes(k))) });
};

function setup(t, { files = {}, scene = {}, commit = true } = {}) {
  const home = tmp(t);
  const dir = path.join(home, 'app');
  write(dir, { ...PRODUCT, '.gitignore': 'node_modules/\ndist/\n', 'package.json': scripts(['test', 'lint']), 'docs/spec.md': 'my own spec\n', ...files });
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
  if (commit) {
    git('init', '-q', '-b', 'develop');
    git('add', '-A');
    git('-c', 'user.name=me', '-c', 'user.email=me@me', 'commit', '-qm', 'mine');
  }
  write(home, { 'scene.json': JSON.stringify({ improve: true, ...scene }) });
  const env = { ...process.env, FAKE_CLAUDE: path.join(here, 'fakes/team.mjs'), FAKE_SCENE: path.join(home, 'scene.json'), FAKE_CALLS_FILE: path.join(home, 'calls.jsonl') };
  delete env.NODE_TEST_CONTEXT;
  const tools = { claude: fake('claude.js'), env, worktrees: path.join(home, 'trees'), retryDelays: [1, 1] };
  return {
    dir, git,
    go: (where = dir) => {
      createRun(where, 'Make it better', { hostName: 'app', budget: 50, host: 'local', preview: 'local', waitMinutes: 0, parallel: 3 }, 'improve');
      return conduct(where, { tools, input: { isTTY: false } });
    },
    resume: (options = {}) => conduct(dir, { tools, input: { isTTY: false }, options }),
    calls: () => fs.readFileSync(path.join(home, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)),
    report: () => fs.readFileSync(paths(dir).report, 'utf8'),
  };
}

import { createGit } from '../src/git.js';
import { spawn } from 'node:child_process';

test('killed between committing the docs and landing them: they still land', async (t) => {
  const s = setup(t);
  // stop at the exact point: the docs are committed in the reading folder, nothing has landed
  createRun(s.dir, 'Make it better', { hostName: 'app', budget: 50, host: 'local', preview: 'local', waitMinutes: 0, parallel: 3 }, 'improve');
  const stop = new AbortController();
  const home = path.dirname(s.dir);
  const env = { ...process.env, FAKE_CLAUDE: path.join(here, 'fakes/team.mjs'), FAKE_SCENE: path.join(home, 'scene.json'), FAKE_CALLS_FILE: path.join(home, 'calls.jsonl') };
  delete env.NODE_TEST_CONTEXT;
  const tools = { claude: fake('claude.js'), env, worktrees: path.join(home, 'trees'), retryDelays: [1, 1] };
  // "Greeter: 2 tickets." is said after the plan is saved and before the docs are committed
  await assert.rejects(conduct(s.dir, { tools, input: { isTTY: false }, signal: stop.signal, say: (m) => /tickets\.$/.test(m) && stop.abort() }), /Stopped/);
  const run = loadRun(s.dir);
  assert.equal(run.stage, 'critique');
  const git = createGit(s.dir, { trunk: run.branch, runId: run.id.split('-').at(-1), worktrees: path.join(home, 'trees') });
  // what the program had done when it died: the commit, and not yet the landing
  await git.commitAll(git.treeOf('reading'), 'docs');
  const after = await s.resume();
  assert.equal(after.stage, 'done');
  assert.match(s.git('show', `${after.branch}:docs/ideamill/spec.md`), /greets/);
});
