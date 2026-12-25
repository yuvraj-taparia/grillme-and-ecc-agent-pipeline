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
    go: () => {
      createRun(dir, 'Make it better', { hostName: 'app', budget: 50, host: 'local', preview: 'local', waitMinutes: 0, parallel: 3 }, 'improve');
      return conduct(dir, { tools, input: { isTTY: false } });
    },
    calls: () => fs.readFileSync(path.join(home, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)),
    report: () => fs.readFileSync(paths(dir).report, 'utf8'),
  };
}

describe('improve', { concurrency: 4 }, () => {
  test('the work is on its own branch; yours, and what you had not committed, stay as they were', async (t) => {
    const s = setup(t);
    write(s.dir, { 'src/app.js': '// half-finished\n', 'scratch.txt': 'mine' });
    const [head, state] = [s.git('rev-parse', 'HEAD'), s.git('status', '--porcelain')];
    const run = await s.go();
    assert.equal(run.stage, 'done');
    assert.deepEqual([s.git('rev-parse', 'HEAD'), s.git('branch', '--show-current'), s.git('status', '--porcelain')], [head, 'develop', state]);
    assert.match(run.branch, /^ideamill\//);
    assert.match(s.git('show', `${run.branch}:src/T1.js`), /T1/);
    assert.equal(s.git('merge-base', 'develop', run.branch), head);
    assert.equal(s.git('show', `${run.branch}:docs/spec.md`), 'my own spec');
    assert.match(s.git('show', `${run.branch}:docs/ideamill/spec.md`), /greets/);
    assert.match(s.report(), new RegExp(`git merge ${run.branch}`));
    assert.equal(run.release, undefined);
    assert.equal(s.git('tag'), '');
  });

  test('it can be done again: an old T1 in the history is not mistaken for the new one', async (t) => {
    const s = setup(t);
    const first = await s.go();
    s.git('merge', '-q', first.branch);
    write(path.dirname(s.dir), { 'scene.json': JSON.stringify({ improve: true, second: true }) });
    const again = await s.go();
    assert.notEqual(again.branch, first.branch);
    assert.match(s.git('show', `${again.branch}:src/T1.js`), /second/);
    assert.ok(fs.existsSync(path.join(paths(s.dir).root, 'past', first.id, 'report.md')));
  });

  test('agents work on what is committed, never in your folder', async (t) => {
    const s = setup(t);
    write(s.dir, { '.env': 'SECRET=1' });
    await s.go();
    assert.ok(s.calls().every((c) => c.cwd !== s.dir && !c.cwd.startsWith(`${s.dir}/`)));
  });

  test('a project with no web page goes to someone at the command line', async (t) => {
    const s = setup(t);
    await s.go();
    const roles = s.calls().map((c) => c.role);
    assert.ok(roles.includes('user') && !roles.includes('tester'));
  });

  test('a project with a web page goes to someone with a browser', async (t) => {
    const s = setup(t, { files: { 'package.json': PRODUCT['package.json'] } });
    await s.go();
    const roles = s.calls().map((c) => c.role);
    assert.ok(roles.includes('tester') && !roles.includes('user'));
  });

  for (const [name, options, message] of [
    ['no git history', { commit: false }, /commit/],
    ['no test script', { files: { 'package.json': scripts(['lint']) } }, /"test" script/],
    ['tests that already fail', { files: { 'src/app.js': `export const greet = () => 'no';\n` } }, /already fail[\s\S]*greets/],
  ]) {
    test(`${name} is refused before any money is spent`, async (t) => {
      const s = setup(t, options);
      await assert.rejects(s.go(), message);
      assert.equal(loadRun(s.dir).calls, 0);
    });
  }

  test('its own scripts are locked', async (t) => {
    const s = setup(t, { scene: { loosensLint: true } });
    const run = await s.go();
    assert.equal(run.tickets[0].status, 'aside');
    assert.match(run.tickets[0].reason, /"lint"/);
  });

  test('agents are marked, so a run on ideamill cannot start another', () => {
    assert.equal(agentEnv({ PATH: '/bin' }).IDEAMILL_INSIDE, '1');
  });
});
