import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildAll } from '../src/build.js';
import { createGit } from '../src/git.js';
import { createHost } from '../src/host.js';
import { newTicket } from '../src/plan.js';
import { createRun } from '../src/store.js';
import { AgentFailed, AgentUnavailable, BudgetExhausted, RunStopped } from '../src/errors.js';
import { PRODUCT, clean, crew, fake, tmp, write } from './helpers.js';

const ticket = (id, more = {}) => newTicket({ id, title: `Add ${id}`, kind: 'feature', what: `do ${id}`, testThrough: 'function', criteria: [`${id} works`], ...more });

/** A working change that belongs to one ticket and nobody else. */
const piece = (id, value = id) => ({
  [`src/${id}.js`]: `export const value = '${value}';\n`,
  [`src/${id}.test.js`]: `import test from 'node:test'; import assert from 'node:assert/strict'; import { value } from './${id}.js';\ntest('${id}', () => assert.equal(value, '${id}'));\n`,
});
const done = { summary: 'did it', concerns: [] };
const good = ({ cwd, label }) => (write(cwd, piece(label)), done);

async function setup(t, tickets, team, { host: kind = 'local', gh, keep = () => {} } = {}) {
  const home = tmp(t);
  const dir = path.join(home, 'app');
  const run = createRun(dir, 'idea', { hostName: 'app' });
  write(dir, PRODUCT);
  const git = createGit(dir, { worktrees: path.join(home, 'trees') });
  await git.init();
  await git.commitAll(dir, 'start');
  Object.assign(run, { spec: 'the spec', tickets });
  const agent = crew({ reviewer: clean, security: clean, builder: good, debugger: good, ...team });
  const said = [];
  const ctx = { run, agent, git, say: (m) => said.push(m), parallel: 3 };
  ctx.host = createHost(kind, { ...ctx, ...gh, retryMs: 1 });
  keep({ ctx, run });
  await ctx.host.prepare();
  const roles = (id) => agent.calls.filter((c) => c.label === id).map((c) => c.role).filter((r) => r !== 'reviewer');
  return { home, dir, run, git, agent, ctx, said, roles, build: () => buildAll(ctx), state: () => Object.fromEntries(run.tickets.map((x) => [x.id, x.status])) };
}

const F = (severity, problem) => ({ severity, where: 'src/T2.js:1', problem, fix: 'fix it' });
test('the reviewer hears why the builder disagreed', { timeout: 300_000 }, async (t) => {
  const s = await setup(t, [ticket('T2')], {
    // A reviewer who is wrong once, and accepts a good explanation if he gets one.
    reviewer: ({ task }) => (task.includes('**Spec**') && !task.includes('BECAUSE-THE-OWNER-SAID-SO') ? { summary: '', findings: [F('high', 'must be blue')] } : clean()),
    builder: (c) => (good(c), { summary: 'did it', concerns: c.task.includes('must be blue') ? ['It is red BECAUSE-THE-OWNER-SAID-SO'] : [] }),
  });
  await s.build();
  assert.deepEqual(s.state(), { T2: 'done' });
});
test('the debugger hears what the last theory was', { timeout: 300_000 }, async (t) => {
  const s = await setup(t, [ticket('T2')], {
    builder: (c) => (write(c.cwd, piece('T2', 'wrong')), done),
    debugger: (c) => (c.task.includes('Try 2') ? (good(c)) : write(c.cwd, piece('T2', 'wrong2')), { summary: 'changed it', root_cause: 'THE-MOON-IS-FULL', concerns: [] }),
  });
  await s.build();
  assert.match(s.agent.calls.filter((c) => c.role === 'debugger')[1].task, /THE-MOON-IS-FULL/);
});
const bug = (id) => ticket(id, { kind: 'bug', severity: 'high', title: `Symptom ${id}` });
const shared = (id) => ({ 'src/app.js': `export const greet = (name) => 'Hello ' + name.trim();\n`,
  [`src/${id}.test.js`]: `import test from 'node:test'; import assert from 'node:assert/strict'; import { greet } from './app.js';\ntest('${id}', () => assert.equal(greet(' Ann '), 'Hello Ann'));\n` });
test('docs that are already right are not a failure', { timeout: 300_000 }, async (t) => {
  const s = await setup(t, [ticket('D1', { kind: 'docs', title: 'Update the docs' })], { writer: () => ({ summary: 'The README already covers it.', concerns: [] }) });
  write(s.dir, { 'README.md': '# Product\n' }); await s.git.commitAll(s.dir, 'readme');
  await s.build();
  assert.deepEqual(s.state(), { D1: 'done' });
});

test('a blank answer from the decider falls back to the recommendation', async () => {
  const { settle } = await import('../src/grill.js');
  const q = { id: 'Q1', question: 'Who is it for?', options: ['Me', 'All'], recommended: 'Me', why: 'x' };
  const [d] = await settle(crew({ decider: () => ({ answers: [{ id: 'Q1', answer: ' ', why: '' }], further: [] }) }), { about: '', questions: [q], answers: {} });
  assert.equal(d.answer, 'Me');
});
