import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildAll } from '../src/build.js';
import { createAgent } from '../src/agent.js';
import { Budget } from '../src/budget.js';
import { createGit } from '../src/git.js';
import { createHost } from '../src/host.js';
import { newTicket } from '../src/plan.js';
import { createRun } from '../src/store.js';
import { RunStopped } from '../src/errors.js';
import { PRODUCT, clean, crew, fake, here, tmp, write } from './helpers.js';

async function setup(t, tickets) {
  const home = tmp(t), dir = path.join(home, 'app');
  const run = createRun(dir, 'idea', { hostName: 'app', budget: 10 });
  write(dir, PRODUCT);
  const git = createGit(dir, { worktrees: path.join(home, 'trees') });
  await git.init(); await git.commitAll(dir, 'start');
  Object.assign(run, { spec: 'the spec', tickets });
  return { home, dir, run, git };
}
const T = (id, more) => newTicket({ id, title: `Add ${id}`, kind: 'feature', what: 'x', testThrough: 'f', criteria: ['works'], ...more });

test('money: a repair that could be paid for still runs', async (t) => {
  // finishing ceiling = 10 - 1 = 9, so 1.70 is left. Designer 0.40, debugger 0.30, reviewers 0.10 each: 0.90 in all
  for (const [free, designer] of [[1.7, 0.5], [1.0, 0.4]]) {
    const { home, run, git } = await setup(t, [T('T1', { status: 'done', main: true, cost: 1 }), T('B1', { kind: 'bug', main: true, repair: true, severity: 'high' })]);
    run.spend.total = 9 - free;
    const f = (n) => path.join(home, n);
    fs.writeFileSync(f('scene.json'), JSON.stringify({ fullPrice: true, costs: { 'backend-designer': designer, debugger: 0.3, reviewer: 0.1 } }));
    const env = { ...process.env, FAKE_CLAUDE: path.join(here, 'fakes/team.mjs'), FAKE_SCENE: f('scene.json'), FAKE_CALLS_FILE: f('calls') };
    delete env.NODE_TEST_CONTEXT;
    const budget = new Budget({ limit: 10, spent: run.spend.total });
    const agent = createAgent({ run, budget, bin: fake('claude.js'), env, retryDelays: [1, 1], say() {} });
    const ctx = { run, git, agent, budget, say() {}, parallel: 3 };
    ctx.host = createHost('local', ctx);
    await buildAll(ctx);
    const roles = fs.existsSync(f('calls')) ? fs.readFileSync(f('calls'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).role) : [];
    if (free === 1.0) assert.equal(run.tickets[1].status, 'done');
  }
});

test('lost folder: a redesign about the lost work is not given to a builder starting afresh', async (t) => {
  const { home, run, git } = await setup(t, [T('T2')]);
  let n = 0, tries = 0;
  const maker = ({ cwd, label }) => {
    if (++tries === 2) throw new RunStopped();
    write(cwd, { 'src/T2.js': `export const value = '${tries === 1 ? 'wrong' : 'T2'}';\n`, 'src/T2.test.js': `import test from 'node:test'; import assert from 'node:assert/strict'; import { value } from './T2.js';\ntest('x', () => assert.equal(value, 'T2'));\n` });
    return { summary: 'did it', concerns: [] };
  };
  const agent = crew({ reviewer: clean, builder: maker, debugger: maker, 'backend-designer': () => ({ design: `DESIGN-${++n}`, why: 'y' }) });
  const ctx = { run, git, agent, say() {}, parallel: 1 };
  ctx.host = createHost('local', ctx);
  await assert.rejects(buildAll(ctx), RunStopped);
  fs.rmSync(path.join(home, 'trees'), { recursive: true });
  await buildAll(ctx);
  const makers = agent.calls.filter((c) => /backend-designer|builder|debugger/.test(c.role));
  assert.doesNotMatch(makers.at(-1).task, /DESIGN-2/);
});

test('a bug that is already fixed is not designed and developed three times', async (t) => {
  const { run, git } = await setup(t, [T('B1', { kind: 'bug', severity: 'high' })]);
  const agent = crew({ 'backend-designer': () => ({ design: 'x', why: 'y' }), debugger: () => ({ summary: 'nothing to fix', root_cause: 'none', concerns: [] }) });
  const ctx = { run, git, agent, say() {}, parallel: 1 };
  ctx.host = createHost('local', ctx);
  await buildAll(ctx);
  assert.deepEqual(agent.calls.map((c) => c.role), ['backend-designer', 'debugger']);
  assert.equal(run.tickets[0].history.at(-1).needless, true);
});

test('everyone on a ticket hears what the other tickets will do', async (t) => {
  const { run, git } = await setup(t, [T('T2'), T('T3')]);
  const good = ({ cwd, label }) => (write(cwd, { [`src/${label}.js`]: `export const v = '${label}';\n`, [`src/${label}.test.js`]: `import test from 'node:test'; import assert from 'node:assert/strict'; import { v } from './${label}.js';\ntest('x', () => assert.equal(v, '${label}'));\n` }), { summary: 'did it', concerns: [] });
  const agent = crew({ reviewer: clean, builder: good, 'backend-designer': () => ({ design: 'x', why: 'y' }) });
  const ctx = { run, git, agent, say() {}, parallel: 1 };
  ctx.host = createHost('local', ctx);
  await buildAll(ctx);
  const task = (role) => agent.calls.find((c) => c.role === role && c.label === 'T2').task;
  for (const role of ['backend-designer', 'builder']) assert.match(task(role), /leave them out:\n- T3: Add T3/);
  assert.match(task('reviewer'), /other tickets do the rest/);
});
