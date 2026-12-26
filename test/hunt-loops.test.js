import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { conduct, hasLaterWork, publishRun } from '../src/conductor.js';
import { handOver } from '../src/handover.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { isAlive } from '../src/alive.js';
import { createRun, loadRun, paths, saveRun } from '../src/store.js';
import { fake, here, tmp } from './helpers.js';

/** The whole machine, with stand-ins for claude, gh and vercel. `scene` changes how the team behaves. */
async function setup(t, scene = {}, { budget = 50, host = 'github', preview = 'vercel' } = {}) {
  const home = tmp(t);
  const page = http.createServer((q, r) => { r.statusCode = 401; r.end(); });
  await new Promise((ok) => page.listen(0, ok));
  t.after(() => page.close());
  const file = (name) => path.join(home, name);
  fs.writeFileSync(file('vercel.json'), JSON.stringify({ signedIn: true, deploys: [], url: `http://localhost:${page.address().port}` }));
  fs.writeFileSync(file('state.json'), JSON.stringify({ log: [], issues: [], prs: [], releases: [], labels: [], runs: [{ status: 'completed', conclusion: 'success' }] }));
  fs.writeFileSync(file('scene.json'), JSON.stringify(scene));
  const env = { ...process.env, FAKE_CLAUDE: path.join(here, 'fakes/team.mjs'), FAKE_SCENE: file('scene.json'), FAKE_CALLS_FILE: file('calls.jsonl'), FAKE_GITHUB: home, FAKE_VERCEL: home };
  delete env.NODE_TEST_CONTEXT;
  const dir = file('app');
  createRun(dir, 'A greeting app', { hostName: 'app', budget, host, preview, waitMinutes: 0, parallel: 3 });
  const said = [];
  const tools = { claude: fake('claude.js'), gh: fake('gh.js'), vercel: fake('vercel.js'), env, worktrees: file('trees'), retryMs: 1, retryDelays: [1, 1] };
  const read = (name) => JSON.parse(fs.readFileSync(file(name), 'utf8'));
  return {
    dir, said, tools, go: (more = {}) => conduct(dir, { say: (m) => said.push(m), tools, input: { isTTY: false }, ...more }),
    scene: (s) => fs.writeFileSync(file('scene.json'), JSON.stringify(s)),
    calls: () => fs.readFileSync(file('calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)),
    github: () => read('state.json'), vercel: () => read('vercel.json'), report: () => fs.readFileSync(paths(dir).report, 'utf8'),
  };
}
const statuses = (run) => Object.fromEntries(run.tickets.map((x) => [x.id, x.status]));
import { proveMain } from '../src/prove.js';
import { createGit } from '../src/git.js';
import { createHost } from '../src/host.js';
import { newTicket } from '../src/plan.js';
import { readScripts } from '../src/gates.js';
import { PRODUCT, clean, crew, write } from './helpers.js';
const local = { host: 'local', preview: 'local' };
const count = (s, role) => s.calls().filter((c) => c.role === role).length;

test('a customer that cannot finish leaves the look undone instead of stopping the run', { timeout: 300_000 }, async (t) => {
  const s = await setup(t, { costs: { tester: 2 }, unfinished: 'tester' }, local);
  const seen = [];
  for (let i = 0; i < 3; i += 1) {
    const e = await s.go().then(() => null, (x) => x);
    const run = loadRun(s.dir);
    seen.push({ error: e?.message, stage: run.stage, testers: count(s, 'tester'), security: count(s, 'security'), spent: run.spend.total, looks: run.check?.looks });
    if (!e) break;
  }
  assert.equal(seen[0].stage, 'done');
});

test('no second look at a product nothing was changed in', { timeout: 300_000 }, async (t) => {
  const s = await setup(t, { costs: { planner: 19.2, tester: 2, security: 1 }, bugs: [['medium'], ['medium'], ['medium']] }, { ...local, budget: 30 });
  const run = await s.go();
  assert.equal(count(s, 'tester'), 1);
});

test('carrying on after the look was finished does not pay for it again', { timeout: 300_000 }, async (t) => {
  const s = await setup(t, { limit: 'Not logged in', limitFor: 'D1' }, local);
  await assert.rejects(s.go());
  const before = { testers: count(s, 'tester'), stage: loadRun(s.dir).stage };
  s.scene({});
  const run = await s.go();
  assert.equal(count(s, 'tester'), 1);
});

test('an unclear last proof with no money to ask again still ends the run', { timeout: 300_000 }, async (t) => {
  const s = await setup(t, { costs: { prover: 1, tester: 2, security: 1, writer: 0.8 }, proofs: ['pass', 'pass', 'novisit', 'novisit'] }, { ...local, budget: 7 });
  const seen = [];
  for (let i = 0; i < 2; i += 1) {
    const e = await s.go().then(() => null, (x) => x);
    const r = loadRun(s.dir);
    seen.push({ e: e?.message, stage: r.stage, spent: r.spend.total, provers: count(s, 'prover'), verdict: r.verdict });
    if (!e) break;
  }
  assert.equal(seen[0].stage, 'done');
});

test('checks that fail once by chance do not write off a product that works', { timeout: 300_000 }, async (t) => {
  const home = tmp(t), dir = path.join(home, 'app');
  const run = createRun(dir, 'idea', { hostName: 'app' });
  const flag = path.join(home, 'failed-once');
  write(dir, { ...PRODUCT, 'src/flaky.test.js': `import test from 'node:test'; import fs from 'node:fs';\ntest('flaky', () => { if (!fs.existsSync(${JSON.stringify(flag)})) { fs.writeFileSync(${JSON.stringify(flag)}, ''); throw new Error('timing'); } });\n` });
  const git = createGit(dir, { worktrees: path.join(home, 'trees') });
  await git.init(); await git.commitAll(dir, 'start');
  Object.assign(run, { spec: 'x', locked: readScripts(dir), mainJob: [{ id: 'M1', do: 'open', see: 'hello' }],
    tickets: [newTicket({ id: 'T1', title: 'a', kind: 'scaffold', what: 'a', testThrough: 'f', criteria: ['a'], main: true, status: 'done' })] });
  const agent = crew({ reviewer: clean, debugger: () => ({ summary: 'it all passes here', concerns: [] }),
    prover: async ({ task }) => { await (await fetch(task.match(/http:\/\/localhost:\d+\//)[0])).text(); return { opened: true, steps: [{ id: 'M1', passed: true, saw: 'hello' }], shows_in_a_test: true, verdict: 'ok' }; } });
  const ctx = { run, agent, git, say: () => {}, parallel: 3 };
  ctx.host = createHost('local', ctx);
  const ok = await proveMain(ctx);
  assert.equal(ok, true);
});
