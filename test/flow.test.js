// The order of the plans, and the loop between designing and developing.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildAll } from '../src/build.js';
import { conduct } from '../src/conductor.js';
import { createGit } from '../src/git.js';
import { createHost } from '../src/host.js';
import { newTicket } from '../src/plan.js';
import { createRun, loadRun, saveRun } from '../src/store.js';
import { AgentFailed, RunStopped } from '../src/errors.js';
import { PRODUCT, clean, crew, fake, here, tmp, write } from './helpers.js';

function whole(t, scene = {}, { budget = 50 } = {}) {
  const home = tmp(t);
  const file = (name) => path.join(home, name);
  fs.writeFileSync(file('scene.json'), JSON.stringify(scene));
  const env = { ...process.env, FAKE_CLAUDE: path.join(here, 'fakes/team.mjs'), FAKE_SCENE: file('scene.json'), FAKE_CALLS_FILE: file('calls.jsonl') };
  delete env.NODE_TEST_CONTEXT;
  const dir = file('app');
  createRun(dir, 'A greeting app', { hostName: 'app', budget, host: 'local', preview: 'local', waitMinutes: 0, parallel: 3 });
  const tools = { claude: fake('claude.js'), env, worktrees: file('trees'), retryMs: 1, retryDelays: [1, 1] };
  const said = [];
  return {
    dir, said,
    go: (more = {}) => conduct(dir, { say: (m) => said.push(m), tools, input: { isTTY: false }, ...more }),
    calls: () => fs.readFileSync(file('calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)),
    report: () => fs.readFileSync(path.join(dir, '.ideamill/report.md'), 'utf8'),
  };
}

const ticket = (id, more = {}) => newTicket({ id, title: `Add ${id}`, kind: 'feature', what: `do ${id}`, testThrough: 'function', criteria: [`${id} works`], ...more });
const piece = (id, value = id) => ({
  [`src/${id}.js`]: `export const value = '${value}';\n`,
  [`src/${id}.test.js`]: `import test from 'node:test'; import assert from 'node:assert/strict'; import { value } from './${id}.js';\ntest('${id}', () => assert.equal(value, '${id}'));\n`,
});
const done = { summary: 'did it', concerns: [] };
const good = ({ cwd, label }) => (write(cwd, piece(label)), done);

/** Only the box: designing and developing tickets. The designer numbers its designs. */
async function box(t, tickets, team) {
  const home = tmp(t);
  const dir = path.join(home, 'app');
  const run = createRun(dir, 'idea', { hostName: 'app' });
  write(dir, PRODUCT);
  const git = createGit(dir, { worktrees: path.join(home, 'trees') });
  await git.init();
  await git.commitAll(dir, 'start');
  Object.assign(run, { spec: 'the spec', tickets });
  let n = 0;
  const agent = crew({ reviewer: clean, security: clean, builder: good, debugger: good, 'backend-designer': () => ({ design: `DESIGN-${++n}`, why: `reason ${n}` }), ...team });
  const ctx = { run, agent, git, say: () => {}, parallel: 3 };
  ctx.host = createHost('local', ctx);
  const makers = () => agent.calls.filter((c) => ['backend-designer', 'builder', 'debugger', 'writer'].includes(c.role));
  return { run, build: () => buildAll(ctx), makers, order: () => makers().map((c) => c.role) };
}

describe('the plans', { concurrency: 3 }, () => {
  test('business, then architecture, then the technical plan, then design before every build', async (t) => {
    const s = whole(t);
    const run = await s.go();
    assert.equal(run.verdict, 'Ready');
    const roles = s.calls().map((c) => c.role);
    const firsts = ['interviewer', 'decider', 'scout', 'strategist', 'architect', 'data-architect', 'ui-designer', 'tech-lead', 'planner', 'product-critic', 'backend-designer', 'builder', 'reviewer', 'prover', 'writer', 'docs-reviewer'].map((r) => roles.indexOf(r));
    assert.deepEqual(firsts, [...firsts].sort((a, b) => a - b));
    assert.ok(!firsts.includes(-1));
    const prompt = (role) => s.calls().find((c) => c.role === role).prompt;
    assert.match(prompt('architect'), /People want a greeting[^]*It greets[^]*M1: Open the page/);
    assert.match(prompt('planner'), /People want a greeting[^]*One page\.[^]*Warm yellow/);
    assert.match(prompt('builder'), /It greets[^]*Warm yellow[^]*Plain modules[^]*Design 1 for T1/);
    for (const [name, words] of [['business-plan', /People want/], ['design', /Type, then read[^]*Warm yellow/], ['spec', /It greets[^]*## Main job/], ['architecture', /One page[^]*One name/], ['technical-plan', /Plain modules[^]*T1: Add T1 \(main job\)/]]) {
      assert.match(fs.readFileSync(path.join(s.dir, `docs/${name}.md`), 'utf8'), words);
    }
  });

  test('a main job nobody could follow goes back to the strategist, before anything is planned on it', async (t) => {
    const s = whole(t, { badSteps: 1 });
    await s.go();
    const roles = s.calls().map((c) => c.role);
    assert.equal(roles.filter((r) => r === 'strategist').length, 2);
    assert.ok(roles.lastIndexOf('strategist') < roles.indexOf('architect'));
    assert.match(s.calls().filter((c) => c.role === 'strategist')[1].prompt, /no main job/);
  });

  test('a run saved just before the old planning step gets the new plans', async (t) => {
    const s = whole(t);
    const stop = new AbortController();
    await assert.rejects(s.go({ signal: stop.signal, say: (m) => /— business/.test(m) && stop.abort() }), /Stopped/);
    const old = loadRun(s.dir);
    old.stage = 'plan';
    saveRun(old);
    assert.equal((await s.go()).verdict, 'Ready');
  });

  test('with every new agent paid for, following the advice about money once is still enough', async (t) => {
    const s = whole(t, { cost: 0.5, fullPrice: true }, { budget: 16 });
    assert.equal((await s.go()).verdict, 'Works, with parts missing');
    const [, limit] = s.report().match(/^ideamill resume ".*" --retry --budget (\d+)$/m);
    assert.equal((await s.go({ options: { retry: true, budget: Number(limit) } })).verdict, 'Ready');
  });
});

describe('design and develop', { concurrency: 3 }, () => {
  test('a failed check throws the design away: design again, then develop', async (t) => {
    const s = await box(t, [ticket('T2')], { builder: ({ cwd, label }) => (write(cwd, piece(label, 'wrong')), done) });
    await s.build();
    assert.deepEqual(s.order(), ['backend-designer', 'builder', 'backend-designer', 'debugger']);
    const [, first, again, second] = s.makers().map((c) => c.task);
    assert.match(first, /DESIGN-1/);
    assert.match(again, /now thrown away:\n# Back end\n\nDESIGN-1/);
    assert.match(again, /npm run test/);
    assert.match(second, /DESIGN-2/);
    assert.doesNotMatch(second, /DESIGN-1/, 'whoever develops only sees the design to follow');
    assert.equal(s.run.tickets[0].status, 'done');
  });

  test('a serious review finding does too', async (t) => {
    let n = 0;
    const s = await box(t, [ticket('T2')], { reviewer: () => (n++ ? clean() : { summary: '', findings: [{ severity: 'high', where: 'x', problem: 'must be blue', fix: 'y' }] }) });
    await s.build();
    assert.deepEqual(s.order(), ['backend-designer', 'builder', 'backend-designer', 'builder']);
    assert.match(s.makers()[2].task, /must be blue/);
  });

  test('the loop ends: three designs, then the ticket is set aside', async (t) => {
    const bad = ({ cwd, label }) => (write(cwd, piece(label, `wrong${Math.random()}`)), done);
    const s = await box(t, [ticket('T2')], { builder: bad, debugger: bad });
    await s.build();
    assert.deepEqual(s.order(), ['backend-designer', 'builder', 'backend-designer', 'debugger', 'backend-designer', 'debugger']);
    assert.equal(s.run.tickets[0].status, 'aside');
  });

  test('two good pieces of work that collide are joined, not designed again', async (t) => {
    const s = await box(t, [ticket('T2', { kind: 'chore' }), ticket('T3', { kind: 'chore' })], {
      builder: ({ cwd, label }) => (write(cwd, { 'NOTES.md': `${label}\n` }), done),
      debugger: ({ cwd }) => (write(cwd, { 'NOTES.md': 'T2 T3\n' }), done),
    });
    await s.build();
    assert.equal(s.order().filter((r) => r === 'backend-designer').length, 2);
    assert.ok(s.run.tickets.every((x) => x.status === 'done'));
  });

  test('a stop after designing does not pay for the design again', async (t) => {
    let stopped = false;
    const s = await box(t, [ticket('T2')], { builder: (c) => { if (!stopped) { stopped = true; throw new RunStopped(); } return good(c); } });
    await assert.rejects(s.build(), RunStopped);
    await s.build();
    assert.deepEqual(s.order(), ['backend-designer', 'builder', 'builder']);
  });

  test('without a usable design it is still built, and documents need none', async (t) => {
    const s = await box(t, [ticket('T2'), ticket('D1', { kind: 'docs' })], {
      'backend-designer': () => { throw new AgentFailed('no answer'); },
      writer: ({ cwd }) => (write(cwd, { 'README.md': '# Hi\n' }), done),
    });
    await s.build();
    assert.ok(s.run.tickets.every((x) => x.status === 'done'));
    assert.equal(s.order().filter((r) => r === 'backend-designer').length, 1);
  });
});
