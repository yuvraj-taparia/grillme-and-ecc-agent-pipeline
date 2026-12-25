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

describe('improve', { concurrency: 4 }, () => {
  test('the work is on its own branch; yours, and what you had not committed, stay as they were', async (t) => {
    const s = setup(t);
    write(s.dir, { 'src/app.js': '// half-finished\n', 'scratch.txt': 'mine' });
    const [head, state] = [s.git('rev-parse', 'HEAD'), s.git('status', '--porcelain')];
    const run = await s.go();
    assert.equal(run.stage, 'done');
    assert.deepEqual([s.git('rev-parse', 'HEAD'), s.git('branch', '--show-current'), s.git('status', '--porcelain')], [head, 'develop', state]);
    assert.match(run.branch, /^ideamill-/);
    assert.match(s.git('show', `${run.branch}:src/T1.js`), /T1/);
    assert.equal(s.git('merge-base', 'develop', run.branch), head);
    assert.equal(s.git('show', `${run.branch}:docs/spec.md`), 'my own spec');
    assert.match(s.git('show', `${run.branch}:docs/ideamill/spec.md`), /greets/);
    assert.match(s.git('show', `${run.branch}:docs/ideamill/spec.md`), /## Main job\n\n- M1: Open the page/);
    assert.match(s.report(), new RegExp(`git merge ${run.branch}`));
    assert.equal(run.release, undefined);
    assert.equal(s.git('tag'), '');
  });

  test('if later work breaks the main job, a branch holds the proved version and yours is untouched', async (t) => {
    const s = setup(t, { scene: { proofs: ['pass'], proof: 'fail' } });
    write(s.dir, { 'src/app.js': '// half-finished\n', 'scratch.txt': 'mine' });
    const [head, state] = [s.git('rev-parse', 'HEAD'), s.git('status', '--porcelain')];
    const run = await s.go();
    const works = run.branch.replace(/result$/, 'works');
    assert.equal(run.verdict, 'Works, with parts missing');
    assert.equal(s.git('rev-parse', works), run.proof.commit);
    assert.match(s.git('ls-tree', '-r', '--name-only', works), /src\/T1\.js/);
    assert.doesNotMatch(s.git('ls-tree', '-r', '--name-only', works), /src\/T2\.js/);
    assert.match(s.git('ls-tree', '-r', '--name-only', run.branch), /src\/T2\.js/);
    assert.ok(s.report().includes(`git merge ${works}\``));
    assert.ok(!s.report().includes(`git merge ${run.branch}\``));
    assert.match(s.report(), /## Removed from what you were given\n\n- Add T2\n/);
    assert.deepEqual([s.git('rev-parse', 'HEAD'), s.git('branch', '--show-current'), s.git('status', '--porcelain')], [head, 'develop', state]);
  });

  test('commits you made on the branch you were given are never thrown away', async (t) => {
    const s = setup(t, { scene: { proofs: ['pass'], proof: 'fail' } });
    const run = await s.go();
    const { branch } = run.works;
    s.git('checkout', '-q', branch);
    write(s.dir, { 'mine.txt': 'my own work\n' });
    s.git('add', 'mine.txt');
    s.git('-c', 'user.name=me', '-c', 'user.email=me@me', 'commit', '-qm', 'mine');
    const mine = s.git('rev-parse', 'HEAD');
    s.git('checkout', '-q', 'develop');
    write(path.dirname(s.dir), { 'scene.json': JSON.stringify({ improve: true }) });
    const again = await s.resume({ retry: true });
    assert.equal(again.verdict, 'Ready');
    assert.equal(s.git('rev-parse', branch), mine);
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
    assert.ok(roles.includes('prover-cli') && !roles.includes('prover'));
    assert.match(s.report(), /^# Greeter: Ready\n[\s\S]*visits could not be counted/);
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
  test('branches of yours that happen to be called ticket/T1, check or ideamill are safe', async (t) => {
    const s = setup(t);
    for (const name of ['ticket/T1', 'ticket/D1', 'check', 'reading', 'ideamill']) {
      s.git('checkout', '-q', '-b', name);
      s.git('-c', 'user.name=me', '-c', 'user.email=me@me', 'commit', '-q', '--allow-empty', '-m', `work on ${name}`);
      s.git('checkout', '-q', 'develop');
    }
    const before = s.git('branch', '--format=%(refname) %(objectname)');
    const run = await s.go();
    const after = s.git('branch', '--format=%(refname) %(objectname)').split('\n').filter((l) => !l.includes(run.branch));
    assert.deepEqual(after, before.split('\n'));
  });

  test('a script of yours that looks pointless is still yours', async (t) => {
    const pkg = JSON.parse(scripts(['test', 'lint']));
    pkg.scripts.build = 'echo no build step';
    const run = await setup(t, { files: { 'package.json': JSON.stringify(pkg) } }).go();
    assert.deepEqual(run.tickets.map((x) => x.status), ['done', 'done', 'done']);
  });

  test('after fixing what stopped it, both resume and improve carry on from the fix', async (t) => {
    for (const again of ['resume', 'improve']) {
      const s = setup(t, { files: { 'src/app.js': `export const greet = () => 'no';\n` } });
      await assert.rejects(s.go(), /already fail/);
      write(s.dir, { 'src/app.js': PRODUCT['src/app.js'] });
      s.git('add', '-A');
      s.git('-c', 'user.name=me', '-c', 'user.email=me@me', 'commit', '-qm', 'fixed');
      assert.equal((await (again === 'resume' ? s.resume() : s.go())).stage, 'done', again);
    }
  });

  test('a preview that picks its own port is found at the address it prints', async (t) => {
    const own = `import http from 'node:http'; const s = http.createServer((q, r) => r.end('hi')); s.listen(0, () => console.log('  Local:   http://localhost:' + s.address().port + '/'));\n`;
    const s = setup(t, { files: { 'package.json': PRODUCT['package.json'], 'serve.js': own } });
    const run = await s.go();
    assert.ok(s.calls().some((c) => c.role === 'tester'));
    assert.equal(run.check.passed, true);
  });

  test('a folder inside a bigger repository is refused, not mixed up with it', async (t) => {
    const s = setup(t);
    const inner = path.join(s.dir, 'packages/web');
    write(inner, { 'package.json': scripts(['test']) });
    await assert.rejects(s.go(inner), /top folder/);
  });

  test('your git settings do not get in the way', async (t) => {
    const s = setup(t);
    for (const [k, v] of [['merge.ff', 'only'], ['tag.gpgsign', 'true'], ['commit.gpgsign', 'true'], ['gpg.program', '/bin/false'], ['diff.external', '/bin/true'], ['log.showSignature', 'true']]) s.git('config', k, v);
    assert.deepEqual((await s.go()).tickets.map((x) => x.status), ['done', 'done', 'done']);
  });
});
