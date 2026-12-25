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

function github(t) {
  const home = tmp(t);
  const file = path.join(home, 'state.json');
  return {
    gh: { ghBin: fake('gh.js'), env: { ...process.env, FAKE_GITHUB: home } },
    state: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    set: (more) => fs.writeFileSync(file, JSON.stringify({ log: [], issues: [], prs: [], releases: [], labels: [], ...(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}), ...more })),
  };
}

import { execFileSync, spawn } from 'node:child_process';
const gitIn = (dir, ...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();

test('a failed label step is made up for on resume', async (t) => {
  const hub = github(t);
  const s = await setup(t, [ticket('T2')], {}, { host: 'github', gh: hub.gh });
  // what a kill (or a failed gh call) between saveRun(run.repo) and "label create" leaves
  hub.set({ labels: [] });
  await s.ctx.host.prepare(); // resume
  assert.ok(hub.state().labels.includes('needs-human'));
});

test('without the label every resume fails (gh made strict)', async (t) => {
  const hub = github(t);
  const strict = path.join(tmp(t), 'gh');
  const giveUp = () => { throw new AgentFailed('gave up'); };
  fs.writeFileSync(strict, `#!/bin/bash
if [ "$1 $2" = "label create" ] && [ ! -e "$0.once" ]; then touch "$0.once"; echo 'HTTP 502' >&2; exit 1; fi
if [ "$1 $2" = "issue edit" ] && ! grep -q '"labels":\\["needs-human"' "$FAKE_GITHUB/state.json"; then echo "failed to update: 'needs-human' not found" >&2; exit 1; fi
exec ${process.execPath} ${fake('gh.js')} "$@"\n`, { mode: 0o755 });
  let kept;
  await assert.rejects(setup(t, [ticket('T2')], { builder: giveUp, debugger: giveUp }, { host: 'github', gh: { ...hub.gh, ghBin: strict }, keep: (k) => (kept = k) }), /502/);
  const { ctx, run } = kept;
  const outcomes = [];
  for (let i = 0; i < 3; i += 1) {
    try { await ctx.host.prepare(); await ctx.host.openIssues(run.tickets); await buildAll(ctx); outcomes.push('ok'); } catch (e) { outcomes.push(e.message); }
  }
  assert.equal(outcomes.at(-1), 'ok');
});

test('owner on own branch, GitHub: it stays put and work lands once', async (t) => {
  const hub = github(t);
  const s = await setup(t, [ticket('T2')], {}, { host: 'github', gh: hub.gh });
  gitIn(s.dir, 'switch', '-q', '-c', 'mine');
  const mine = gitIn(s.dir, 'rev-parse', 'mine');
  const out = [];
  for (let i = 0; i < 2; i += 1) await s.build().then(() => out.push('ok'), (e) => out.push(e.message));
  assert.equal(gitIn(s.dir, 'rev-parse', 'mine'), mine);
  assert.deepEqual(out, ['ok', 'ok']);
  assert.equal(hub.state().prs.length, 1);
});

test('owner commits on main between stop and resume, GitHub', async (t) => {
  const hub = github(t);
  const s = await setup(t, [ticket('T2'), ticket('T3')], {}, { host: 'github', gh: hub.gh });
  write(s.dir, { 'NOTES.md': 'my note\n' });
  gitIn(s.dir, 'add', 'NOTES.md'); gitIn(s.dir, '-c', 'user.name=me', '-c', 'user.email=me@me', 'commit', '-qm', 'my note');
  const out = [];
  for (let i = 0; i < 3; i += 1) await s.build().then(() => out.push('ok'), (e) => out.push(e.message));
  assert.equal(out.at(-1), 'ok');
});

test('resume in the middle of a collision on a computer with no git identity', async (t) => {
  const old = { ...process.env };
  t.after(() => { for (const k of ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM']) if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; });
  process.env.GIT_CONFIG_GLOBAL = '/dev/null'; process.env.GIT_CONFIG_SYSTEM = '/dev/null';
  const words = (list) => `export const words = ${JSON.stringify(list)};\n`;
  const test1 = (w) => ({ [`src/${w}.test.js`]: `import test from 'node:test'; import assert from 'node:assert/strict'; import { words } from './words.js';\ntest('${w}', () => assert.ok(words.includes('${w}')));\n` });
  let stopped = false;
  const s = await setup(t, [ticket('T2'), ticket('T3')], {
    builder: ({ cwd, label }) => (write(cwd, { 'src/words.js': words([label]), ...test1(label) }), done),
    debugger: ({ cwd }) => { if (!stopped) { stopped = true; throw new RunStopped(); } write(cwd, { 'src/words.js': words(['T2', 'T3']) }); return done; },
  });
  await assert.rejects(s.build(), /Stopped/);
  const out = [];
  for (let i = 0; i < 2; i += 1) { // each resume is a new process, so a new createGit
    s.ctx.git = createGit(s.dir, { worktrees: path.join(s.home, 'trees') });
    s.ctx.turns = undefined;
    s.ctx.host = createHost('local', s.ctx);
    await s.build().then(() => out.push('ok'), (e) => out.push(e.message));
  }
  assert.equal(out[0], 'ok');
});

/** Runs git the way ideamill does and pulls the plug while it is checking files out. */
async function unplug(dir, args) {
  const child = spawn('git', ['-c', 'filter.slow.smudge=sleep 20', ...args], { cwd: dir, detached: true, stdio: 'ignore' });
  await new Promise((ok) => setTimeout(ok, 1500));
  process.kill(-child.pid, 'SIGKILL');
  await new Promise((ok) => child.on('close', ok));
}

test('power cut during "git worktree add"', async (t) => {
  const s = await setup(t, [], {});
  write(s.dir, { '.git/info/attributes': 'src/app.js filter=slow\n' });
  await unplug(s.dir, ['worktree', 'add', '-q', '-f', '-B', s.git.branchOf('prove'), s.git.treeOf('prove'), 'main']);
  await s.git.addWorktree('prove').catch(() => {});
  await s.git.addWorktree('prove');
});

test('power cut while git holds the index of a ticket folder', async (t) => {
  const s = await setup(t, [ticket('T2')], {});
  const tree = await s.git.addWorktree('T2');
  write(tree, { 'src/app.js': '//half\n' });
  write(s.dir, { '.git/info/attributes': 'src/app.js filter=slow\n' });
  await unplug(tree, ['reset', '-q', '--hard', 'HEAD']);
  const out = [];
  for (let i = 0; i < 2; i += 1) await s.build().then(() => out.push('ok'), (e) => out.push(e.message));
  assert.equal(out.at(-1), 'ok');
});

