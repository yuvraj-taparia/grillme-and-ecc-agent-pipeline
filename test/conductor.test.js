import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { conduct } from '../src/conductor.js';
import { createRun, loadRun, paths } from '../src/store.js';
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
    dir, said, go: (more = {}) => conduct(dir, { say: (m) => said.push(m), tools, input: { isTTY: false }, ...more }),
    scene: (s) => fs.writeFileSync(file('scene.json'), JSON.stringify(s)),
    calls: () => fs.readFileSync(file('calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)),
    github: () => read('state.json'), vercel: () => read('vercel.json'), report: () => fs.readFileSync(paths(dir).report, 'utf8'),
  };
}
const statuses = (run) => Object.fromEntries(run.tickets.map((x) => [x.id, x.status]));

describe('conductor', { concurrency: 4 }, () => {
test('one idea becomes a released product with a private preview', async (t) => {
  const s = await setup(t);
  const run = await s.go();
  assert.equal(run.stage, 'done');
  assert.deepEqual(statuses(run), { T1: 'done', T2: 'done', T3: 'done', D1: 'done' });
  for (const f of ['README.md', 'docs/spec.md', 'docs/research.md', 'docs/decisions.md', '.github/workflows/ci.yml', 'src/T2.js']) assert.ok(fs.existsSync(path.join(s.dir, f)), f);
  assert.deepEqual(s.github().prs.map((p) => p.state), ['merged', 'merged', 'merged', 'merged']);
  assert.equal(s.github().releases[0].tag, 'v0.1.0');
  assert.ok(s.vercel().deploys.every((d) => !d.domain), 'nothing went to the public address');
  assert.equal(s.vercel().deploys.at(-1).files.includes('.ideamill'), false);
  const report = s.report();
  assert.match(report, /ready/i);
  assert.match(report, /Who is it for\?[\s\S]*Everyone/);
  assert.match(report, /Only you can open/);
  assert.match(report, /ideamill publish/);
  assert.match(report, /\$0\.\d\d of \$50\.00/);
});

test('works with nothing but git: no GitHub, no Vercel', async (t) => {
  const s = await setup(t, {}, { host: 'local', preview: 'local' });
  const run = await s.go();
  assert.equal(run.stage, 'done');
  assert.deepEqual([s.github().log, s.vercel().deploys], [[], []]);
  assert.match(s.report(), /npm run preview/);
  assert.equal(fs.existsSync(path.join(s.dir, '.github')), false);
});

test('bugs the customer finds become tickets, get fixed, and are looked at again', async (t) => {
  const s = await setup(t, { bugs: [['high', 'medium'], []] }, { host: 'local', preview: 'local' });
  const run = await s.go();
  assert.deepEqual([run.tickets.find((x) => x.id === 'B1').status, run.tickets.find((x) => x.id === 'B2').status], ['done', 'done']);
  assert.equal(s.calls().filter((c) => c.role === 'tester').length, 2);
  assert.equal(run.check.passed, true);
});

test('serious bugs that will not go away stop the release, not the report', async (t) => {
  const s = await setup(t, { bugs: [['high'], ['high'], ['high'], ['high'], ['high']] });
  const run = await s.go();
  assert.equal(run.check.passed, false);
  assert.equal(s.calls().filter((c) => c.role === 'tester').length, 3);
  assert.equal(s.github().releases.length, 0);
  assert.match(s.report(), /not ready/i);
  assert.match(s.report(), /Bug high 0/);
});

test('what was found but not fixed is in the report', async (t) => {
  const s = await setup(t, { security: ['medium', 'low'], review: ['medium'] }, { host: 'local', preview: 'local' });
  const run = await s.go();
  assert.equal(run.check.passed, true);
  for (const words of [/\(medium\) security medium/, /\(low\) security low/, /review medium/]) assert.match(s.report(), words);
});

test('a tester that never opened the product does not count as a pass', async (t) => {
  const s = await setup(t, { lazyTester: true }, { host: 'local', preview: 'local' });
  await assert.rejects(s.go(), /never opened/);
  assert.equal(loadRun(s.dir).stage, 'check');
});

test('failing automated checks on GitHub stop the release', async (t) => {
  const s = await setup(t);
  const state = path.join(path.dirname(s.dir), 'state.json');
  fs.writeFileSync(state, JSON.stringify({ ...s.github(), runs: [{ status: 'completed', conclusion: 'failure' }] }));
  await s.go();
  assert.equal(s.github().releases.length, 0);
  assert.match(s.report(), /not ready/i);
});

test('running out of money pauses with a report, and a bigger limit carries on from there', async (t) => {
  const s = await setup(t, { cost: 1 }, { budget: 9, host: 'local', preview: 'local' });
  await assert.rejects(s.go(), /spending limit/);
  const paused = loadRun(s.dir);
  assert.ok(paused.spend.total <= 9);
  assert.match(s.report(), /paused/i);
  const before = s.calls().length;
  const landed = paused.tickets.filter((x) => x.status === 'done').map((x) => x.id);
  const run = await s.go({ options: { budget: 60 } });
  assert.equal(run.stage, 'done');
  const after = s.calls().slice(before);
  assert.ok(!after.some((c) => ['interviewer', 'decider', 'scout', 'planner'].includes(c.role)));
  for (const id of landed) assert.ok(!after.some((c) => c.role === 'builder' && c.prompt.includes(`# ${id}:`)));
});

test('stopping mid-build saves everything, and carrying on lands each ticket once', async (t) => {
  const s = await setup(t, { slow: 400 }, { host: 'local', preview: 'local' });
  const stop = new AbortController();
  await assert.rejects(s.go({ signal: stop.signal, say: (m) => m.startsWith('T2 started') && setTimeout(() => stop.abort(), 100) }), /Stopped/);
  assert.equal(fs.existsSync(paths(s.dir).lock), false);
  s.scene({});
  const run = await s.go();
  assert.deepEqual(statuses(run), { T1: 'done', T2: 'done', T3: 'done', D1: 'done' });
});

test('a bad plan is sent back once with what is wrong', async (t) => {
  const s = await setup(t, { badPlans: 1 }, { host: 'local', preview: 'local' });
  await s.go();
  const plans = s.calls().filter((c) => c.role === 'planner');
  assert.equal(plans.length, 2);
  assert.match(plans[1].prompt, /T9, which does not exist/);
});

test('if even the first version cannot be built it says so instead of shipping nothing', async (t) => {
  const s = await setup(t, { brokenScaffold: true });
  await assert.rejects(s.go(), /first version/);
  assert.equal(s.vercel().deploys.length, 0);
  s.scene({});
  assert.equal((await s.go({ options: { retry: true } })).stage, 'done');
});

test('agents cannot slip in their own GitHub automation', async (t) => {
  const s = await setup(t, { sneakyWorkflow: true });
  const run = await s.go();
  assert.equal(run.tickets.find((x) => x.id === 'T2').status, 'aside');
  assert.deepEqual(fs.readdirSync(path.join(s.dir, '.github/workflows')), ['ci.yml']);
  assert.match(s.report(), /Not finished[\s\S]*T2|Add T2/);
});
});
