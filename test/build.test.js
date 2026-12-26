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

describe('build', { concurrency: 4 }, () => {
test('independent tickets are built at the same time and all land', async (t) => {
  let now = 0, most = 0;
  const s = await setup(t, [ticket('T2'), ticket('T3'), ticket('T4', { blockedBy: ['T2'] })], {
    builder: async (c) => { most = Math.max(most, ++now); for (let i = 0; i < 200 && most < 2; i += 1) await new Promise((ok) => setTimeout(ok, 50)); now -= 1; return good(c); },
  });
  await s.build();
  assert.deepEqual(s.state(), { T2: 'done', T3: 'done', T4: 'done' });
  assert.equal(most, 2);
  for (const id of ['T2', 'T3', 'T4']) assert.ok(fs.existsSync(path.join(s.dir, `src/${id}.js`)));
});

test('no optional ticket starts while a main one is unfinished, and then they start in list order', async (t) => {
  const unfinished = {};
  let s;
  s = await setup(t, [ticket('T2', { main: true }), ticket('T3', { main: true }), ticket('T4'), ticket('T5'), ticket('T6')], {
    builder: async (c) => {
      unfinished[c.label] = s.run.tickets.filter((x) => x.main && x.status !== 'done').length;
      await new Promise((ok) => setTimeout(ok, c.label === 'T3' ? 400 : 20));
      return good(c);
    },
  });
  await s.build();
  assert.deepEqual(s.said.filter((m) => / started:/.test(m)).map((m) => m.split(' ')[0]), ['T2', 'T3', 'T4', 'T5', 'T6']);
  assert.deepEqual([unfinished.T4, unfinished.T5, unfinished.T6], [0, 0, 0]);
});

/** A builder that runs out of money on one ticket, a little after the others have had time to finish. */
const runsOutOn = (id) => async (c) => {
  if (c.label !== id) return good(c);
  await new Promise((ok) => setTimeout(ok, 300));
  throw new BudgetExhausted();
};

test('a feature is not built past a more valuable one that is still waiting and then runs out of money', async (t) => {
  const s = await setup(t, [ticket('T2'), ticket('T3', { blockedBy: ['T2'] }), ticket('T4')], { builder: runsOutOn('T3') });
  await s.build();
  assert.deepEqual(s.state(), { T2: 'done', T3: 'aside', T4: 'aside' });
  assert.equal(s.run.tickets[2].dropped, true);
});

test('a feature that waits for one listed after it keeps its place in the order of value', async (t) => {
  const s = await setup(t, [ticket('T2', { blockedBy: ['T3'] }), ticket('T3'), ticket('T4')], { builder: runsOutOn('T2') });
  await s.build();
  assert.deepEqual(s.state(), { T2: 'aside', T3: 'done', T4: 'aside' });
});

test('features that each wait for one listed later are all built', async (t) => {
  const s = await setup(t, [ticket('T2', { blockedBy: ['T4'] }), ticket('T3', { blockedBy: ['T5'] }), ticket('T4'), ticket('T5')], {});
  await s.build();
  assert.deepEqual(s.state(), { T2: 'done', T3: 'done', T4: 'done', T5: 'done' });
});

test('failed checks go to the debugger with the evidence', async (t) => {
  const s = await setup(t, [ticket('T2')], { builder: ({ cwd }) => (write(cwd, piece('T2', 'wrong')), done) });
  await s.build();
  assert.deepEqual(s.roles('T2'), ['builder', 'debugger']);
  assert.match(s.agent.calls.find((c) => c.role === 'debugger').task, /'wrong'|wrong/);
  assert.equal(s.run.tickets[0].status, 'done');
});

test('serious review findings go back to the builder; small ones are kept as notes', async (t) => {
  let first = true;
  const finding = (severity, problem) => ({ severity, where: 'src/T2.js:1', problem, fix: 'fix it' });
  const s = await setup(t, [ticket('T2')], {
    reviewer: ({ task }) => {
      if (!task.includes('**Spec**')) return { summary: '', findings: [finding('low', 'naming')] };
      if (!first) return clean();
      first = false;
      return { summary: '', findings: [finding('high', 'does not do the thing')] };
    },
    builder: ({ cwd, task }) => (write(cwd, { ...piece('T2'), 'src/extra.js': task.includes('does not do the thing') ? '// 2\n' : '// 1\n' }), done),
  });
  await s.build();
  assert.deepEqual(s.roles('T2'), ['builder', 'builder']);
  assert.equal(s.run.tickets[0].status, 'done');
  assert.match(s.run.tickets[0].notes.join(), /naming/);
});

  test('reviewers are told which old tests and check settings were touched', async (t) => {
    const s = await setup(t, [ticket('T2'), ticket('T3')], {
      builder: (c) => { if (c.label === 'T2') write(c.cwd, { 'src/app.test.js': `${PRODUCT['src/app.test.js']}// more\n`, 'eslint.config.js': 'export default [];\n' }); return good(c); },
    });
    await s.build();
    const jobs = (id) => s.agent.calls.filter((c) => c.role === 'reviewer' && c.label === id).map((c) => c.task).join();
    assert.match(jobs('T2'), /changed[^]*src\/app\.test\.js[^]*eslint\.config\.js|changed[^]*eslint\.config\.js[^]*src\/app\.test\.js/);
    assert.doesNotMatch(jobs('T3'), /app\.test\.js/);
  });

  test('only one ticket is checked at a time, so a busy computer cannot fail good work', async (t) => {
    const log = path.join(tmp(t), 'log');
    const slowBuild = `import fs from 'node:fs'; fs.appendFileSync(${JSON.stringify(log)}, 'start '); await new Promise((ok) => setTimeout(ok, 700)); fs.appendFileSync(${JSON.stringify(log)}, 'end ');\n`;
    const s = await setup(t, [ticket('T2'), ticket('T3'), ticket('T4')], { builder: (c) => (write(c.cwd, { 'build.js': slowBuild }), good(c)) });
    await s.build();
    assert.deepEqual(Object.values(s.state()), ['done', 'done', 'done']);
    assert.match(fs.readFileSync(log, 'utf8'), /^(start end )+$/);
  });

  test('nobody keeps losing the race: five tickets editing the same line all get in', async (t) => {
    const ids = ['T2', 'T3', 'T4', 'T5', 'T6'];
    let ready = 0;
    let go;
    const everyone = new Promise((ok) => (go = ok));
    const s = await setup(t, ids.map((id) => ticket(id, { kind: 'chore' })), {
      builder: async ({ cwd, label }) => {
        write(cwd, { 'NOTES.md': `${label}\n` });
        if (++ready === ids.length) go();
        await everyone;
        return done;
      },
      debugger: ({ cwd }) => {
        const file = path.join(cwd, 'NOTES.md');
        fs.writeFileSync(file, `${[...new Set(fs.readFileSync(file, 'utf8').match(/T\d/g))].sort().join(' ')}\n`);
        return done;
      },
    });
    s.ctx.parallel = ids.length;
    await s.build();
    assert.deepEqual(Object.values(s.state()), ids.map(() => 'done'));
    assert.equal(fs.readFileSync(path.join(s.dir, 'NOTES.md'), 'utf8'), 'T2 T3 T4 T5 T6\n');
    assert.ok(s.run.tickets.every((x) => x.collisions <= 1));
  });

  test('stopped in the middle of a collision, it still has the collision to sort out afterwards', async (t) => {
    let stopped = false;
    const seen = [];
    const s = await setup(t, [ticket('T2', { kind: 'chore' }), ticket('T3', { kind: 'chore' })], {
      builder: ({ cwd, label }) => (write(cwd, { 'NOTES.md': `${label}\n` }), done),
      debugger: ({ cwd }) => {
        seen.push(fs.readFileSync(path.join(cwd, 'NOTES.md'), 'utf8').includes('<<<<<<<'));
        if (!stopped) { stopped = true; throw new RunStopped(); }
        write(cwd, { 'NOTES.md': 'T2 T3\n' });
        return done;
      },
    });
    await assert.rejects(s.build(), RunStopped);
    await s.build();
    assert.deepEqual(seen, [true, true]);
    assert.deepEqual(s.state(), { T2: 'done', T3: 'done' });
  });

  test('a feature with a collision to sort out does not hold up the more valuable one it waits for', { timeout: 300_000 }, async (t) => {
    let stopped = false;
    const s = await setup(t, [ticket('T2', { kind: 'chore' }), ticket('T3', { kind: 'chore' })], {
      builder: (c) => (c.label === 'T1' ? good(c) : (write(c.cwd, { 'NOTES.md': `${c.label}\n` }), done)),
      debugger: ({ cwd }) => {
        if (!stopped) { stopped = true; throw new RunStopped(); }
        write(cwd, { 'NOTES.md': 'T2 T3\n' });
        return done;
      },
    });
    await assert.rejects(s.build(), RunStopped);
    s.run.tickets.unshift(ticket('T1')); // as when one that was set aside is tried again
    await s.build();
    assert.deepEqual(s.state(), { T1: 'done', T2: 'done', T3: 'done' });
  });

  test('a collision settled by keeping what was already there is settled', async (t) => {
    const note = ({ cwd, label }) => (write(cwd, { 'NOTES.md': `${label}\n` }), done);
    const s = await setup(t, [ticket('T2', { kind: 'chore' }), ticket('T3', { kind: 'chore' })], { builder: note, debugger: note });
    await s.build();
    assert.deepEqual(s.state(), { T2: 'done', T3: 'done' });
    assert.deepEqual(s.run.tickets.map((x) => x.collisions).sort(), [0, 1]);
  });

  test('sensitive tickets also get a security review', async (t) => {
  const s = await setup(t, [ticket('T2', { sensitive: true }), ticket('T3')]);
  await s.build();
  assert.deepEqual(s.agent.calls.filter((c) => c.role === 'security').map((c) => c.label), ['T2']);
});

test('three failures set a ticket aside with what needs it, and the rest carries on', async (t) => {
  const bad = ({ cwd, label }) => (write(cwd, piece(label, `wrong${Math.random()}`)), done);
  const s = await setup(t, [ticket('T2'), ticket('T3', { blockedBy: ['T2'] }), ticket('T4')], {
    builder: (c) => (c.label === 'T2' ? bad(c) : good(c)),
    debugger: bad,
  });
  await s.build();
  assert.deepEqual(s.state(), { T2: 'aside', T3: 'aside', T4: 'done' });
  assert.deepEqual(s.roles('T2'), ['builder', 'debugger', 'debugger']);
  assert.match(s.run.tickets[0].reason, /test/);
  assert.equal(fs.existsSync(path.join(s.dir, 'src/T2.js')), false);
});

test('an agent that gives up or changes nothing uses up an attempt, not the run', async (t) => {
  let n = 0;
  const s = await setup(t, [ticket('T2')], {
    builder: () => { n += 1; throw new AgentFailed('gave up'); },
    debugger: (c) => (++n === 2 ? done : good(c)),
  });
  await s.build();
  assert.equal(n, 3);
  assert.equal(s.run.tickets[0].status, 'done');
});

test('an outage pauses the run without blaming the ticket, and it can carry on later', async (t) => {
  let down = true;
  const s = await setup(t, [ticket('T2'), ticket('T3')], {
    builder: (c) => { if (down && c.label === 'T3') throw new AgentUnavailable('Claude is not available'); return good(c); },
  });
  await assert.rejects(s.build(), AgentUnavailable);
  assert.deepEqual(s.state(), { T2: 'done', T3: 'todo' });
  assert.equal(s.run.tickets[1].attempts, 0);
  down = false;
  await s.build();
  assert.deepEqual(s.state(), { T2: 'done', T3: 'done' });
  assert.deepEqual(s.roles('T2'), ['builder']);
});

test('a ticket that landed just before a crash is not built twice', async (t) => {
  const s = await setup(t, [ticket('T2')]);
  await s.build();
  s.run.tickets[0].status = 'building';
  await s.build();
  assert.deepEqual(s.state(), { T2: 'done' });
  assert.deepEqual(s.roles('T2'), ['builder']);
});

test('two tickets that edit the same lines: the collision is sorted out and checked again', async (t) => {
  const words = (list) => `export const words = ${JSON.stringify(list)};\n`;
  const test1 = (w) => ({ [`src/${w}.test.js`]: `import test from 'node:test'; import assert from 'node:assert/strict'; import { words } from './words.js';\ntest('${w}', () => assert.ok(words.includes('${w}')));\n` });
  const s = await setup(t, [ticket('T2'), ticket('T3')], {
    builder: ({ cwd, label }) => (write(cwd, { 'src/words.js': words([label]), ...test1(label) }), done),
    debugger: ({ cwd, task }) => {
      assert.match(task, /src\/words\.js/);
      assert.match(fs.readFileSync(path.join(cwd, 'src/words.js'), 'utf8'), /<<<<<<</);
      write(cwd, { 'src/words.js': words(['T2', 'T3']) });
      return done;
    },
  });
  await s.build();
  assert.deepEqual(s.state(), { T2: 'done', T3: 'done' });
  assert.equal(fs.readFileSync(path.join(s.dir, 'src/words.js'), 'utf8'), words(['T2', 'T3']));
  assert.deepEqual(s.run.tickets.map((x) => x.attempts), [0, 0]);
});

test('work that only breaks once combined with other work is caught before it lands', async (t) => {
  let release;
  const other = new Promise((ok) => (release = ok));
  const s = await setup(t, [ticket('T2'), ticket('T3')], {
    builder: async (c) => {
      if (c.label === 'T2') return write(c.cwd, { ...piece('T2'), 'src/app.js': `export const greet = (name) => 'Hello, ' + name;\n`, 'src/app.test.js': PRODUCT['src/app.test.js'].replace('Hello Ann', 'Hello, Ann') }), done;
      write(c.cwd, { ...piece('T3'), 'src/both.test.js': `import test from 'node:test'; import assert from 'node:assert/strict'; import { greet } from './app.js'; import { value } from './T3.js';\ntest('both', () => assert.equal(greet(value), 'Hello T3'));\n` });
      return done;
    },
    reviewer: async (c) => { if (c.label === 'T3') await other; return clean(); },
    debugger: ({ cwd, task }) => {
      assert.match(task, /Hello, T3|Hello T3/);
      const f = path.join(cwd, 'src/both.test.js');
      fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('Hello T3', 'Hello, T3'));
      return done;
    },
  });
  const save = s.ctx.host.land;
  s.ctx.host.land = async (...a) => { await save(...a); if (a[0].id === 'T2') release(); };
  await s.build();
  assert.deepEqual(s.state(), { T2: 'done', T3: 'done' });
  assert.deepEqual(s.roles('T3'), ['builder', 'debugger']);
});

function github(t) {
  const home = tmp(t);
  const file = path.join(home, 'state.json');
  return {
    gh: { ghBin: fake('gh.js'), env: { ...process.env, FAKE_GITHUB: home } },
    state: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    set: (more) => fs.writeFileSync(file, JSON.stringify({ log: [], issues: [], prs: [], releases: [], labels: [], ...(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}), ...more })),
  };
}

test('on GitHub: private repository, an issue, a pull request that closes it, then a merge', async (t) => {
  const hub = github(t);
  hub.set({ taken: ['app'], flaky: 2 });
  const s = await setup(t, [ticket('T2'), ticket('T3', { blockedBy: ['T2'] })], {}, { host: 'github', gh: hub.gh });
  await s.ctx.host.openIssues(s.run.tickets);
  await s.build();
  const g = hub.state();
  assert.equal(g.name, 'app-2');
  assert.deepEqual(s.run.repo, { name: 'me/app-2', url: 'https://github.com/me/app-2' });
  assert.deepEqual(g.issues.map((i) => i.title), ['Add T2', 'Add T3']);
  assert.match(g.issues[1].body, /Blocked by[\s\S]*#1/);
  assert.deepEqual(g.prs.map((p) => p.state), ['merged', 'merged']);
  assert.match(g.prs[0].body, /Closes #1/);
  assert.equal(await s.git.hasLanded('T3'), true);
  assert.ok(fs.existsSync(path.join(s.dir, 'src/T3.js')));
});

test('on GitHub: a crash right after merging does not merge twice', async (t) => {
  const hub = github(t);
  const s = await setup(t, [ticket('T2')], {}, { host: 'github', gh: hub.gh });
  hub.set({ crashAfterMerge: true });
  await s.build();
  assert.deepEqual(s.state(), { T2: 'done' });
  assert.equal(hub.state().prs.length, 1);
  assert.equal(hub.state().log.filter((l) => l.startsWith('pr merge')).length, 1);
});

test('on GitHub: a ticket that was set aside says why on its issue', async (t) => {
  const hub = github(t);
  const s = await setup(t, [ticket('T2')], { builder: () => { throw new AgentFailed('gave up'); }, debugger: () => { throw new AgentFailed('gave up'); } }, { host: 'github', gh: hub.gh });
  await s.ctx.host.openIssues(s.run.tickets);
  await s.build();
  assert.deepEqual(hub.state().issues[0].labels, ['needs-human']);
  assert.match(hub.state().issues[0].comments[0], /gave up/);
});

test('on GitHub: the automated checks are waited for', async (t) => {
  const hub = github(t);
  const s = await setup(t, [], {}, { host: 'github', gh: hub.gh });
  hub.set({ runs: [{ status: 'completed', conclusion: 'success' }] });
  assert.equal(await s.ctx.host.checks(), 'passed');
  hub.set({ runs: [{ status: 'completed', conclusion: 'success' }, { status: 'completed', conclusion: 'failure' }] });
  assert.equal(await s.ctx.host.checks(), 'failed');
  hub.set({ runs: [] });
  assert.equal(await s.ctx.host.checks(), 'none');
});
  test('on GitHub: a first push that was refused is tried again', async (t) => {
    const hub = github(t);
    hub.set({ refusePush: true });
    await assert.rejects(setup(t, [], {}, { host: 'github', gh: hub.gh, keep: (s) => (hub.kept = s) }), /push/i);
    await hub.kept.ctx.host.prepare();
    await hub.kept.ctx.host.sync();
    assert.equal(hub.kept.run.repo.name, 'me/app');
  });

  test('on GitHub: a release that already exists is not made twice', async (t) => {
    const hub = github(t);
    const s = await setup(t, [], {}, { host: 'github', gh: hub.gh });
    const url = await s.ctx.host.release('v0.1.0', 'notes');
    assert.equal(await s.ctx.host.release('v0.1.0', 'notes'), url);
    assert.equal(hub.state().releases.length, 1);
  });
});
