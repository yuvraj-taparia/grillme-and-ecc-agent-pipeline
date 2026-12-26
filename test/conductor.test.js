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

describe('conductor', { concurrency: 4 }, () => {
test('one idea becomes a released product with a private preview', async (t) => {
  const s = await setup(t);
  const run = await s.go();
  assert.equal(run.stage, 'done');
  assert.deepEqual(statuses(run), { T1: 'done', T2: 'done', T3: 'done', D1: 'done', ...(run.tickets.some((x) => x.id === 'D2') && { D2: 'done' }) });
  for (const f of ['README.md', 'docs/spec.md', 'docs/research.md', 'docs/decisions.md', '.github/workflows/ci.yml', 'src/T2.js']) assert.ok(fs.existsSync(path.join(s.dir, f)), f);
  assert.deepEqual(s.github().prs.map((p) => p.state), ['merged', 'merged', 'merged', 'merged']);
  assert.equal(s.github().releases[0].tag, 'v0.1.0');
  assert.ok(s.vercel().deploys.every((d) => !d.domain), 'nothing went to the public address');
  assert.equal(s.vercel().deploys.at(-1).files.includes('.ideamill'), false);
  const report = s.report();
  assert.match(report, /^# Greeter: Ready\n/);
  assert.ok(run.proof.visits >= 1);
  assert.deepEqual(run.proof.steps.map((x) => x.id), ['M1', 'M2']);
  assert.equal(run.verdict, 'Ready');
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
  assert.match(s.report(), /^# Greeter: Works, with parts missing\n/);
  assert.match(s.report(), /Bug high 0/);
});

test('what was found but not fixed is in the report', async (t) => {
  const s = await setup(t, { security: ['medium', 'low'], review: ['medium'] }, { host: 'local', preview: 'local' });
  const run = await s.go();
  assert.equal(run.check.passed, true);
  for (const words of [/\(medium\) security medium/, /\(low\) security low/, /review medium/]) assert.match(s.report(), words);
});

test('a tester that never opened the product is tried once more, then the look counts as not done', async (t) => {
  const s = await setup(t, { lazyTester: true }, { host: 'local', preview: 'local' });
  const run = await s.go();
  assert.equal(run.stage, 'done');
  assert.equal(s.calls().filter((c) => c.role === 'tester').length, 2);
  assert.equal(run.release, undefined);
  assert.match(s.report(), /^# Greeter: Works, with parts missing\n/);
  assert.match(s.report(), /never opened/);
});

test('failing automated checks on GitHub stop the release', async (t) => {
  const s = await setup(t);
  const state = path.join(path.dirname(s.dir), 'state.json');
  fs.writeFileSync(state, JSON.stringify({ ...s.github(), runs: [{ status: 'completed', conclusion: 'failure' }] }));
  await s.go();
  assert.equal(s.github().releases.length, 0);
  assert.match(s.report(), /^# Greeter: Works, with parts missing\n/);
});

// Running out mid-build no longer pauses: a quarter is kept back, so the run finishes a smaller product.
test('running out of money mid-build finishes a smaller product and says what was left out', async (t) => {
  const s = await setup(t, { cost: 0.5 }, { budget: 8, host: 'local', preview: 'local' });
  const run = await s.go();
  assert.equal(run.stage, 'done');
  assert.equal(run.verdict, 'Works, with parts missing');
  assert.equal(run.proof.steps.length, 2);
  assert.deepEqual(statuses(run), { T1: 'done', T2: 'done', T3: 'aside', D1: 'done' });
  assert.equal(run.tickets[2].dropped, true);
  assert.equal(run.tickets[0].cost, 1.52); // with a cent each for the stand-in's design and its test engineer
  assert.ok(run.spend.total <= 8);
  assert.match(s.report(), /## What is missing or was not checked\n\n[^#]*Not finished, not enough money: Add T3\n/);
  assert.match(s.report(), /wider look by a customer was not done/);
  assert.ok(!s.calls().some((c) => ['tester', 'security'].includes(c.role)));
});

test('the next-step command builds what was dropped, without redoing finished work', async (t) => {
  const s = await setup(t, { cost: 0.5 }, { budget: 8, host: 'local', preview: 'local' });
  await s.go();
  const [, limit] = s.report().match(/^ideamill resume ".*" --retry --budget (\d+)$/m);
  assert.ok(Number(limit) > 8);
  const before = s.calls().length;
  const run = await s.go({ options: { retry: true, budget: Number(limit) } });
  assert.deepEqual(statuses(run), { T1: 'done', T2: 'done', T3: 'done', D1: 'done', ...(run.tickets.some((x) => x.id === 'D2') && { D2: 'done' }) });
  assert.ok(!run.tickets.some((x) => x.dropped));
  const built = s.calls().slice(before).filter((c) => c.role === 'builder').map((c) => c.prompt.match(/^# (\w+):/m)[1]);
  assert.deepEqual(built, ['T3']);
});

// The README is cheap and the last checks are not, so both have to be thought of when a limit is suggested.
for (const [cost, budget] of [[1, 9], [1, 10], [0.75, 8], [0.5, 6], [0.3, 5]]) {
  test(`following the advice once is enough, at $${cost} a session and a limit of $${budget}`, async (t) => {
    const s = await setup(t, { cost }, { budget, host: 'local', preview: 'local' });
    assert.equal((await s.go()).verdict, 'Works, with parts missing');
    const [, limit] = s.report().match(/^ideamill resume ".*" --retry --budget (\d+)$/m);
    const run = await s.go({ options: { retry: true, budget: Number(limit) } });
    assert.deepEqual(statuses(run), { T1: 'done', T2: 'done', T3: 'done', D1: 'done', ...(run.tickets.some((x) => x.id === 'D2') && { D2: 'done' }) });
    assert.equal(run.verdict, 'Ready');
  });
}

test('with too little for the wider look or the README, both are listed and the main job is still proved', async (t) => {
  const s = await setup(t, { cost: 0.5 }, { budget: 5.2, host: 'local', preview: 'local' });
  const run = await s.go();
  assert.equal(run.verdict, 'Works, with parts missing');
  assert.deepEqual(statuses(run), { T1: 'done', T2: 'aside', T3: 'aside', D1: 'aside' });
  assert.match(s.report(), /not enough money: Write the README\n/);
  assert.match(s.report(), /wider look by a customer was not done/);
  assert.ok(run.spend.total <= 5.2);
});

test('when only the wider look was unaffordable, the next step gives enough money for it', async (t) => {
  const s = await setup(t, { cost: 0.5 }, { budget: 10, host: 'local', preview: 'local' });
  const first = await s.go();
  assert.deepEqual(statuses(first), { T1: 'done', T2: 'done', T3: 'done', D1: 'done' });
  assert.equal(first.verdict, 'Works, with parts missing');
  const [, limit] = s.report().match(/^ideamill resume ".*" --retry --budget (\d+)$/m);
  assert.equal((await s.go({ options: { retry: true, budget: Number(limit) } })).verdict, 'Ready');
});

test('running out inside a ticket drops it and everything less valuable, not the run', async (t) => {
  const s = await setup(t, { cost: 0.5, runsOut: 'T2' }, { budget: 8.5, host: 'local', preview: 'local' });
  const run = await s.go();
  assert.equal(run.stage, 'done');
  assert.deepEqual(statuses(run), { T1: 'done', T2: 'aside', T3: 'aside', D1: 'done' });
  assert.deepEqual(run.tickets.map((x) => Boolean(x.dropped)), [false, true, true, false]);
});

test('when a barely tried product cannot be tried again for money, what security found is still listed', async (t) => {
  const s = await setup(t, { lazyTester: true, security: ['high'], costs: { tester: 48.8 } }, { host: 'local', preview: 'local' });
  const run = await s.go();
  assert.equal(s.calls().filter((c) => c.role === 'tester').length, 1);
  assert.deepEqual(run.check.open.map((b) => b.title), ['security high']);
  assert.equal(run.check.passed, false);
  assert.match(s.report(), /security high/);
  assert.match(s.report(), /wider look by a customer was not done\. There was not enough money/);
});

test('when one of the two in the wider look runs out, what the other found is still listed', async (t) => {
  const s = await setup(t, { bugs: [['high']], costs: { security: 48 }, unfinished: 'security' }, { host: 'local', preview: 'local' });
  const run = await s.go();
  assert.deepEqual(run.check.open.map((b) => b.title), ['Bug high 0']);
  assert.match(s.report(), /Bug high 0/);
  assert.match(s.report(), /security review was not done\. There was not enough money/);
  assert.doesNotMatch(s.report(), /look by a customer was not done/);
});

test('when there is no money to look again after the fixes, the first look still counts as done', async (t) => {
  const s = await setup(t, { bugs: [['high']], security: ['medium'], costs: { tester: 46.5 } }, { host: 'local', preview: 'local' });
  const run = await s.go();
  assert.deepEqual([run.check.looks, run.check.open, run.check.stale], [[1], [], true]);
  assert.match(s.report(), /look by a customer was not repeated/);
  assert.match(s.report(), /security medium \(seen before the last fixes/);
});

test('features worked on together stay out of the last quarter, and none outlives a more valuable one', async (t) => {
  const s = await setup(t, { cost: 0.5, greedy: ['T2', 'T3'], slowFor: 'T2' }, { budget: 16, host: 'local', preview: 'local' });
  const run = await s.go();
  assert.equal(run.stage, 'done');
  assert.deepEqual(statuses(run), { T1: 'done', T2: 'aside', T3: 'aside', D1: 'done' });
  assert.ok(s.calls().some((c) => c.role === 'builder' && c.prompt.includes('# T3:')), 'T3 was worked on alongside');
  const logs = paths(s.dir).log;
  const spent = fs.readdirSync(logs).map((f) => JSON.parse(fs.readFileSync(path.join(logs, f), 'utf8')));
  const ordinary = spent.filter((c) => !['prove', 'check', 'D1'].includes(c.label)).reduce((sum, c) => sum + c.cost, 0);
  assert.ok(ordinary <= 12, `ordinary work used ${ordinary}`);
  assert.ok(run.spend.total <= 16);
});

test('running out before the first version exists stops with a report, and a bigger limit carries on', async (t) => {
  const s = await setup(t, { cost: 1 }, { budget: 5, host: 'local', preview: 'local' });
  await assert.rejects(s.go(), /spending limit/);
  assert.ok(loadRun(s.dir).spend.total <= 3.75, 'the last quarter is not for building');
  assert.match(s.report(), /^# Greeter: Not working yet\n\nIt stopped early: The spending limit/);
  const [, limit] = s.report().match(/^ideamill resume ".*" --budget (\d+)$/m);
  const before = s.calls().length;
  const run = await s.go({ options: { budget: Number(limit) } });
  assert.equal(run.stage, 'done');
  assert.ok(!s.calls().slice(before).some((c) => ['interviewer', 'decider', 'scout', 'planner'].includes(c.role)));
});

test('stopping mid-build saves everything, and carrying on lands each ticket once', async (t) => {
  const s = await setup(t, { slow: 400 }, { host: 'local', preview: 'local' });
  const stop = new AbortController();
  await assert.rejects(s.go({ signal: stop.signal, say: (m) => m.startsWith('T2 started') && setTimeout(() => stop.abort(), 100) }), /Stopped/);
  assert.equal(fs.existsSync(paths(s.dir).lock), false);
  s.scene({});
  const run = await s.go();
  assert.deepEqual(statuses(run), { T1: 'done', T2: 'done', T3: 'done', D1: 'done', ...(run.tickets.some((x) => x.id === 'D2') && { D2: 'done' }) });
});

test('a bad plan is sent back once with what is wrong', async (t) => {
  const s = await setup(t, { badPlans: 1 }, { host: 'local', preview: 'local' });
  await s.go();
  const plans = s.calls().filter((c) => c.role === 'planner');
  assert.equal(plans.length, 2);
  assert.match(plans[1].prompt, /T9, which does not exist/);
});

test('the main job is saved as numbered steps and listed in the spec document', async (t) => {
  const s = await setup(t, {}, { host: 'local', preview: 'local' });
  const run = await s.go();
  assert.deepEqual(loadRun(s.dir).mainJob, [
    { id: 'M1', do: 'Open the page', see: 'A greeting' },
    { id: 'M2', do: 'Type a name', see: 'It greets you by name' },
  ]);
  assert.deepEqual(run.tickets.filter((x) => x.kind !== 'docs').map((x) => x.main), [true, false, false]);
  assert.match(fs.readFileSync(path.join(s.dir, 'docs/spec.md'), 'utf8'), /## Main job\n\n- M1: Open the page \(you see: A greeting\)\n- M2: Type a name \(you see: It greets you by name\)\n/);
});

test('a run saved before there was a main job resumes to the end, with no planner', async (t) => {
  const s = await setup(t, { slow: 400 }, { host: 'local', preview: 'local' });
  const stop = new AbortController();
  await assert.rejects(s.go({ signal: stop.signal, say: (m) => m.startsWith('T2 started') && setTimeout(() => stop.abort(), 100) }), /Stopped/);
  const old = loadRun(s.dir);
  delete old.mainJob;
  for (const x of old.tickets) delete x.main;
  saveRun(old);
  const before = s.calls().length;
  s.scene({});
  const run = await s.go();
  assert.equal(run.stage, 'done');
  assert.ok(!s.calls().slice(before).some((c) => c.role === 'planner'));
  assert.deepEqual(run.mainJob, [{ id: 'M1', do: 'Open the product and try this', see: 'T1 works' }]);
  assert.deepEqual(run.tickets.filter((x) => x.kind !== 'docs').map((x) => x.main), [true, false, false]);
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
  test('sessions left behind by a crash are stopped and paid for', async (t) => {
    const s = await setup(t, {}, { host: 'local', preview: 'local' });
    // Like a real session, the file is an argument. A shell may replace itself with its last command and lose it.
    const wait = ['-e', 'setTimeout(() => {}, 60_000)'];
    const child = spawn(process.execPath, [...wait, path.join(s.dir, '.ideamill/prompts/builder.md')], { detached: true, stdio: 'ignore' });
    const bystander = spawn(process.execPath, [...wait, 'something else'], { detached: true, stdio: 'ignore' });
    t.after(() => { for (const c of [child, bystander]) try { process.kill(-c.pid, 'SIGKILL'); } catch { /* gone */ } });
    const run = loadRun(s.dir);
    run.holds = { 3: { cap: 5, pid: child.pid }, 4: { cap: 2, pid: bystander.pid } };
    saveRun(run);
    const done = await s.go();
    assert.equal(isAlive(child.pid), false);
    assert.equal(isAlive(bystander.pid), true);
    assert.ok(done.spend.total >= 7);
    assert.equal(done.spend.unconfirmed, 7);
    assert.deepEqual(done.holds, {});
  });

  test('a call under way is on record, so a crash cannot hide what it cost', async (t) => {
    const s = await setup(t, { slow: 1500 }, { host: 'local', preview: 'local' });
    let during;
    await s.go({ say: (m) => m.startsWith('T2 started') && setTimeout(() => (during = loadRun(s.dir).holds), 700) });
    assert.ok(Object.values(during).length >= 1);
    assert.ok(Object.values(during).every((h) => h.cap > 0 && h.pid > 0));
  });

  test('missing features mean incomplete: no release, and the report says so', async (t) => {
    const s = await setup(t, { alwaysBroken: 'T3' });
    const run = await s.go();
    assert.equal(run.tickets.find((x) => x.id === 'T3').status, 'aside');
    assert.equal(s.github().releases.length, 0);
    assert.match(s.report(), /^# Greeter: Works, with parts missing\n/);
  });

  test('a main job that stays broken gets two repair rounds, then nothing is released or previewed', async (t) => {
    const s = await setup(t, { proof: 'fail' });
    const run = await s.go();
    assert.deepEqual(run.tickets.filter((x) => x.id.startsWith('B')).map((x) => [x.id, x.main, x.severity, x.status]), [['B1', true, 'high', 'done'], ['B2', true, 'high', 'done']]);
    assert.equal(s.calls().filter((c) => c.role === 'prover').length, 3);
    assert.ok(!s.calls().some((c) => ['tester', 'writer'].includes(c.role)), 'no wider look and no docs');
    assert.deepEqual([s.github().releases.length, s.vercel().deploys.length], [0, 0]);
    assert.match(s.report(), /^# Greeter: Not working yet\n/);
    assert.match(s.report(), /There is nothing to open yet/);
    assert.match(s.report(), /What failed: Step 1, "Open the page", did not work\. Seen: A blank page # Greeter: Ready/);
    assert.doesNotMatch(s.report(), /npm run preview|^# Greeter: Ready/m);
  });

  test('a repair of a sensitive main job gets a security review of its own', async (t) => {
    const s = await setup(t, { proofs: ['fail'], sensitive: 'T1' });
    const run = await s.go();
    assert.equal(run.tickets.find((x) => x.repair).sensitive, true);
    assert.ok(s.calls().some((c) => c.role === 'security' && /^# B1:/m.test(c.prompt)));
  });

  test('later work that could not be judged is not called broken', async (t) => {
    const s = await setup(t, { proofs: ['pass'], proof: 'novisit' }, { host: 'local', preview: 'local' });
    const run = await s.go();
    assert.ok(run.works, 'the proved version is still what is handed over');
    assert.doesNotMatch(s.report(), /broke/);
    assert.match(s.report(), /later work could not be shown to work/);
  });

  test('publishing after more work says that the later work is not in it', async (t) => {
    const s = await setup(t, {}, { host: 'local' });
    await s.go();
    assert.equal(await hasLaterWork(s.dir), false);
    fs.writeFileSync(path.join(s.dir, 'src/app.js'), 'export const greet = () => "changed";\n');
    execFileSync('git', ['-c', 'user.name=me', '-c', 'user.email=me@me', 'commit', '-qam', 'mine'], { cwd: s.dir });
    assert.equal(await hasLaterWork(s.dir), true);
  });

  test('a main job fixed by the first repair is tested again by a new session and can be Ready', async (t) => {
    const s = await setup(t, { proofs: ['fail'] });
    const run = await s.go();
    assert.deepEqual(run.tickets.filter((x) => x.id.startsWith('B')).map((x) => x.status), ['done']);
    const roles = s.calls().map((c) => c.role);
    assert.ok(roles.indexOf('prover', roles.indexOf('debugger')) > 0);
    assert.equal(run.repairs, 0);
    assert.equal(run.verdict, 'Ready');
    assert.equal(s.github().releases.length, 1);
  });

  for (const unclear of ['novisit', 'missing', 'repeat', 'blank']) {
    test(`a prover whose answer is unclear (${unclear}) is asked once more, and then nothing is Ready or repaired`, async (t) => {
      const s = await setup(t, { proof: unclear }, { host: 'local', preview: 'local' });
      const run = await s.go();
      assert.equal(s.calls().filter((c) => c.role === 'prover').length, 2);
      assert.ok(!run.tickets.some((x) => x.id.startsWith('B')));
      assert.equal(run.proof, undefined);
      assert.equal(run.release, undefined);
      assert.match(s.report(), /^# Greeter: Not working yet\n/);
    });
  }

  test('nothing lands after the last proof', async (t) => {
    const s = await setup(t, {}, { host: 'local', preview: 'local' });
    const run = await s.go();
    const roles = s.calls().map((c) => c.role);
    assert.ok(roles.lastIndexOf('prover') > roles.indexOf('writer'), 'proved again after the docs');
    assert.equal(run.proof?.tree, execFileSync('git', ['rev-parse', 'main^{tree}'], { cwd: s.dir, encoding: 'utf8' }).trim());
  });

  test('a run saved at the ship stage without a proof is checked before it is reported', async (t) => {
    const s = await setup(t, {}, { host: 'local', preview: 'local' });
    const old = await s.go();
    delete old.proof;
    delete old.verdict;
    old.stage = 'ship';
    saveRun(old);
    const before = s.calls().length;
    const run = await s.go();
    assert.ok(s.calls().slice(before).some((c) => c.role === 'prover'));
    assert.equal(run.verdict, 'Ready');
  });

  test('publishing never deploys work that was not proved, only the proved version', async (t) => {
    const s = await setup(t);
    await s.go();
    fs.writeFileSync(path.join(s.dir, 'unproved.txt'), 'later');
    for (const args of [['add', 'unproved.txt'], ['-c', 'user.name=me', '-c', 'user.email=me@me', 'commit', '-qm', 'later']]) execFileSync('git', args, { cwd: s.dir });
    await publishRun(s.dir, { tools: s.tools });
    const last = s.vercel().deploys.at(-1);
    assert.equal(last.domain, true);
    assert.ok(last.files.includes('src') && !last.files.includes('unproved.txt'));
  });

  test('the main job is proved before any optional ticket starts, and if it cannot be, none is built', async (t) => {
    const s = await setup(t, {}, { host: 'local', preview: 'local' });
    await s.go();
    const calls = s.calls();
    const first = calls.findIndex((c) => c.role === 'prover');
    assert.ok(first >= 0 && first < calls.findIndex((c) => c.role === 'builder' && /# T[23]:/.test(c.prompt)));

    const broken = await setup(t, { proof: 'fail' }, { host: 'local', preview: 'local' });
    const run = await broken.go();
    assert.ok(!broken.calls().some((c) => /^# T[23]:/m.test(c.prompt)));
    assert.deepEqual([statuses(run).T2, statuses(run).T3], ['aside', 'aside']);
    assert.match(broken.report(), /The main job does not work yet, so nothing was built on top of it\./);
    assert.match(broken.report(), /Step 1, "Open the page", did not work/);
    assert.match(broken.report(), /The security review was not done/);
    assert.equal(fs.existsSync(path.join(broken.dir, '.ideamill/works')), false);
  });

  test('when later work breaks the main job for good, the last version that works is handed over, and retry carries on', async (t) => {
    const s = await setup(t, { proofs: ['pass'], proof: 'fail' });
    const run = await s.go();
    const works = path.join(s.dir, '.ideamill/works');
    assert.equal(run.verdict, 'Works, with parts missing');
    assert.ok(fs.existsSync(path.join(works, 'src/app.js')));
    assert.ok(!fs.existsSync(path.join(works, 'src/T2.js')) && !fs.existsSync(path.join(works, '.git')));
    assert.ok(fs.existsSync(path.join(s.dir, 'src/T2.js')), 'the trunk is not rewritten');
    const report = s.report();
    assert.match(report, /^# Greeter: Works, with parts missing\n/);
    assert.match(report, /## Removed from what you were given\n\n- Add T2\n- Add T3\n/);
    assert.match(report, /The later work broke the main job/);
    assert.doesNotMatch(report, /Removed: Make the main job work|- Make the main job work\n/, 'a failed repair is not something they had');
    assert.doesNotMatch(report.match(/## Built\n\n[^#]*/)[0], /Add T2/);
    assert.equal(s.github().releases.length, 0);

    // The stand-in lists the top of what it was given: the proved version has no T2 in src.
    assert.equal(s.vercel().deploys.at(-1).what, 'product');
    assert.deepEqual(s.vercel().deploys.at(-1).src.filter((f) => /^T[23]/.test(f)), []);
    await publishRun(s.dir, { tools: s.tools });
    assert.equal(s.vercel().deploys.at(-1).domain, true);
    assert.deepEqual(s.vercel().deploys.at(-1).src.filter((f) => /^T[23]/.test(f)), []);

    const before = s.calls().length;
    s.scene({});
    const again = await s.go({ options: { retry: true } });
    assert.equal(again.verdict, 'Ready');
    assert.ok(!s.calls().slice(before).some((c) => c.role === 'builder' && /^# T\d:/m.test(c.prompt)));
    assert.ok(fs.existsSync(path.join(s.dir, 'src/T3.js')));
    assert.equal(fs.existsSync(works), false);
  });

  test('the open command starts the copy, and handing over twice changes nothing', async (t) => {
    const s = await setup(t, { proofs: ['pass'], proof: 'fail' }, { host: 'local', preview: 'local' });
    await s.go();
    const works = path.join(s.dir, '.ideamill/works');
    assert.ok(s.report().includes(`cd "${works}" && npm install`));
    const first = fs.readdirSync(works, { recursive: true }).sort();
    const run = loadRun(s.dir);
    await handOver(run);
    await handOver(run);
    assert.deepEqual(fs.readdirSync(works, { recursive: true }).sort(), first);
  });

  test('when the final version is proved there is no copy, and it is not proved twice', async (t) => {
    const s = await setup(t, {}, { host: 'local', preview: 'local' });
    const run = await s.go();
    assert.equal(fs.existsSync(path.join(s.dir, '.ideamill/works')), false);
    assert.equal(run.works, undefined);
    assert.equal(execFileSync('git', ['branch', '--list', '*/works'], { cwd: s.dir, encoding: 'utf8' }), '');
    // Once before the optional tickets, once after them, once after the docs: never the same version again.
    assert.equal(s.calls().filter((c) => c.role === 'prover').length, 3);
  });

  test('when a run ends, nobody is left working', async (t) => {
    const s = await setup(t, { slowReview: 1200, reviewOutage: true }, { host: 'local', preview: 'local' });
    await assert.rejects(s.go(), /not available/);
    const calls = loadRun(s.dir).calls;
    assert.deepEqual(loadRun(s.dir).holds, {});
    await sleep(1500);
    assert.equal(loadRun(s.dir).calls, calls);
  });

  test('stopping while the product starts up is not reported as a bug', async (t) => {
    const s = await setup(t, { slowStart: true }, { host: 'local', preview: 'local' });
    const starting = path.join(path.dirname(s.dir), 'scene.json.starting');
    const stop = new AbortController();
    const say = (m) => {
      if (!m.includes('— check')) return;
      fs.rmSync(starting, { force: true }); // left by the first ticket's own check
      const timer = setInterval(() => fs.existsSync(starting) && (clearInterval(timer), stop.abort()), 20);
    };
    await assert.rejects(s.go({ signal: stop.signal, say }), /Stopped/);
    assert.deepEqual(loadRun(s.dir).check.open, []);
  });

  const clockAt = (start) => {
    const clock = { t: start, now: () => clock.t, sleep: async (ms) => { clock.t += ms; } };
    return clock;
  };

  test('an outage of several hours is ridden out and costs no ticket an attempt', async (t) => {
    const s = await setup(t, { outage: 14 }, { host: 'local', preview: 'local' });
    const run = await s.go({ tools: { ...s.tools, clock: clockAt(Date.UTC(2026, 11, 25)) } });
    assert.equal(run.stage, 'done');
    const ticket = run.tickets.find((x) => x.id === 'T2');
    assert.deepEqual([ticket.status, ticket.attempts], ['done', 0]);
    assert.ok(run.wait.used > 3 * 3_600_000);
    assert.ok(s.said.some((m) => /^Waiting for Claude: Overloaded/.test(m)));
  });

  test('a run that used up its wait pauses with a plain reason, and resuming carries on', async (t) => {
    const s = await setup(t, { limit: "You've hit your weekly limit" }, { host: 'local', preview: 'local' });
    const tools = { ...s.tools, clock: clockAt(Date.UTC(2026, 11, 25)) };
    await assert.rejects(s.go({ tools }), /24 hours/);
    assert.match(loadRun(s.dir).paused, /24 hours[^]*weekly limit/);
    assert.match(s.report(), /24 hours/);
    s.scene({});
    const run = await s.go({ tools });
    assert.equal(run.stage, 'done');
    assert.equal(run.wait.used, 0);
  });

  test('a writer that always fails leaves the page complete, with the verdict from the program', async (t) => {
    const s = await setup(t, { writerFails: true }, { host: 'local', preview: 'local' });
    const run = await s.go();
    assert.equal(run.tickets.find((x) => x.id === 'D1').status, 'aside');
    const report = s.report();
    assert.ok(report.startsWith(`# Greeter: ${run.verdict}\n`));
    for (const part of ['How to open it', 'What it does', 'What is missing or was not checked', 'What it cost', 'Next step']) assert.match(report, new RegExp(`\n## ${part}\n\n\\S`));
    assert.match(report, /- Not finished: Write the README\n/);
  });

  test('when the wait runs out after the main job was proved, it is handed over and previewed with no more agents', async (t) => {
    const s = await setup(t, { limit: "You've hit your weekly limit", limitFor: 'T2' });
    await assert.rejects(s.go({ tools: { ...s.tools, clock: clockAt(Date.UTC(2026, 11, 25)) } }), /24 hours/);
    const run = loadRun(s.dir);
    assert.equal(run.stage, 'build');
    assert.equal(run.verdict, 'Works, with parts missing');
    const report = s.report();
    assert.match(report, /^# Greeter: Works, with parts missing\n/);
    assert.match(report, /## How to open it\n\nPreview: http:\/\/localhost:\d+/);
    assert.ok(report.includes(`\`\`\`\nideamill resume "${s.dir}"\n\`\`\``));
    assert.match(report, /Time spent waiting for Claude: 24 hours\./);
    assert.ok(fs.existsSync(path.join(s.dir, '.ideamill/works/src/app.js')), 'T3 landed later, so there is a copy');
    assert.equal(s.vercel().deploys.at(-1).what, 'product');
    assert.ok(!s.calls().some((c) => ['tester', 'security', 'writer'].includes(c.role)));
  });

  test('other stops hand over the local copy and deploy nothing', async (t) => {
    const s = await setup(t, { slow: 400 });
    const stop = new AbortController();
    await assert.rejects(s.go({ signal: stop.signal, say: (m) => m.startsWith('T2 started') && setTimeout(() => stop.abort(), 100) }), /Stopped/);
    assert.equal(s.vercel().deploys.length, 0);
    assert.match(s.report(), /^# Greeter: Works, with parts missing\n[^]*npm run preview/);
  });

  test('a sign-in problem shows the fix and then the command to resume', async (t) => {
    const s = await setup(t, { signedOut: true }, { host: 'local', preview: 'local' });
    await assert.rejects(s.go());
    assert.ok(s.report().includes(`## Next step\n\nFirst, run \`claude\`, type \`/login\`. Then carry on:\n\n\`\`\`\nideamill resume "${s.dir}"\n\`\`\``));
    assert.match(s.report(), /There is nothing to open yet/);
  });

  test('GitHub not answering about its checks, or failing to release, still ends with a report', async (t) => {
    for (const [breaks, words, verdict] of [
      [['run', 'list'], /did not answer, so this was not checked/, 'Works, with parts missing'],
      [['release', 'create'], /release on GitHub could not be made/, 'Ready'],
    ]) {
      const s = await setup(t);
      const gh = path.join(path.dirname(s.dir), 'gh.sh');
      fs.writeFileSync(gh, `#!/bin/sh\nif [ "$1 $2" = "${breaks.join(' ')}" ]; then echo boom >&2; exit 1; fi\nexec "${fake('gh.js')}" "$@"\n`, { mode: 0o755 });
      const run = await s.go({ tools: { ...s.tools, gh } });
      assert.equal(run.stage, 'done');
      assert.equal(run.verdict, verdict);
      assert.equal(run.release, undefined);
      assert.match(s.report(), words);
    }
  });

  test('a run that is paused remembers why', async (t) => {
    const s = await setup(t, { reviewOutage: true, slowReview: 1 }, { host: 'local', preview: 'local' });
    await assert.rejects(s.go());
    assert.match(loadRun(s.dir).paused, /signed out/);
    s.scene({});
    assert.equal((await s.go()).paused, undefined);
  });
});
