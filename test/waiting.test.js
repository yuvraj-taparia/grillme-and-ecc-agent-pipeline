// Waiting for Claude, seen through the agent module's call function.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAgent } from '../src/agent.js';
import { Budget } from '../src/budget.js';
import { AgentUnavailable, RunStopped, WaitedTooLong } from '../src/errors.js';
import { createRun, loadRun } from '../src/store.js';
import { createWaiter, totalWaited } from '../src/waiting.js';
import { tmp, write, fake } from './helpers.js';

const ROLE = { name: 'builder', model: 'sonnet', tools: ['Read'], allow: [], deny: [], mcp: null, capUsd: 2, system: 'You build.', schema: { type: 'object' } };
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOON = Date.UTC(2026, 11, 25, 12, 0);

/** A clock that only moves when somebody sleeps on it. */
function fakeClock() {
  const clock = { t: NOON, now: () => clock.t, sleep: async (ms) => { clock.t += ms; await new Promise(setImmediate); } };
  return clock;
}

const raw = (o) => `return { exit: 1, raw: ${JSON.stringify(JSON.stringify({ type: 'result', total_cost_usd: 0, is_error: true, ...o }))} };`;
/** Fails with `failure` for the first `times` calls, then answers. */
const flaky = (times, failure) =>
  `const f = new URL('./n', import.meta.url); const n = fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0; fs.writeFileSync(f, String(n + 1)); if (n < ${times}) ${raw(failure)} return { ok: true };`;
const overloaded = { terminal_reason: 'api_error', api_error_status: 529, result: 'Overloaded' };
const limited = (result = "You've hit your usage limit") => ({ result });

function setup(t, body, { clock = fakeClock(), signal, saved, bin = fake('claude.js') } = {}) {
  const home = tmp(t);
  write(home, { 'behave.mjs': `import fs from 'node:fs';\nexport default async (call) => { ${body} };` });
  const calls = path.join(home, 'calls.jsonl');
  const run = createRun(path.join(home, 'app'), 'idea', {});
  if (saved) run.wait = saved;
  const budget = new Budget({ limit: 10 });
  const agent = createAgent({
    run, budget, bin, clock, signal, retryDelays: [1, 1], loadRole: () => ROLE,
    env: { PATH: process.env.PATH, FAKE_CLAUDE: path.join(home, 'behave.mjs'), FAKE_CALLS_FILE: calls },
  });
  const seen = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').length : 0);
  return { run, budget, agent, seen, clock, home };
}

test('an outage of hours is ridden out', async (t) => {
  const { agent, clock, run } = setup(t, flaky(12, overloaded));
  assert.deepEqual(await agent.call('builder', 'x'), { ok: true });
  assert.ok(clock.t - NOON > 2 * HOUR);
  assert.ok(run.wait.used > 2 * HOUR);
});

test('with no readable reset time the gaps are 1, 2, 4, 8, 16 and then 30 minutes', async (t) => {
  const { agent, clock, run } = setup(t, flaky(8, limited()));
  const gaps = [];
  const sleep = clock.sleep;
  let last;
  clock.sleep = async (ms) => {
    const { since, next } = loadRun(run.dir).wait;
    if (since !== last) gaps.push((next - since) / MINUTE);
    last = since;
    await sleep(ms);
  };
  await agent.call('builder', 'x');
  assert.deepEqual(gaps, [1, 2, 4, 8, 16, 30, 30, 30]);
});

for (const [message, until] of [
  ["You've hit your session limit · resets 3pm (UTC)", Date.UTC(2026, 11, 25, 15, 1)],
  ["You've hit your session limit · resets 2:30pm (Europe/Paris)", Date.UTC(2026, 11, 25, 13, 31)],
  ["You've hit your weekly limit · resets Dec 26, 9am (UTC)", Date.UTC(2026, 11, 26, 9, 1)],
  [`Claude AI usage limit reached|${Date.UTC(2026, 11, 25, 14, 0) / 1000}`, Date.UTC(2026, 11, 25, 14, 1)],
  ["You've hit your session limit · resets 11:30am (UTC)", NOON + MINUTE], // just gone by
  ["You've hit your weekly limit · resets Monday", NOON + MINUTE],
  ["You've hit your session limit · resets 3pm (Mars/Olympus)", NOON + MINUTE],
]) {
  test(`waits as long as this asks: ${message}`, async (t) => {
    const { agent, clock } = setup(t, flaky(1, limited(message)));
    await agent.call('builder', 'x');
    assert.equal(clock.t, until);
  });
}

test('after 24 hours of waiting it gives up with a plain reason', async (t) => {
  const { agent, clock, run } = setup(t, raw(overloaded));
  await assert.rejects(agent.call('builder', 'x'), (e) => e instanceof WaitedTooLong && e.halt && /24 hours/.test(e.message) && /Overloaded/.test(e.reason));
  assert.ok(clock.t - NOON >= 24 * HOUR && clock.t - NOON < 24 * HOUR + MINUTE);
  assert.deepEqual([run.wait.used, loadRun(run.dir).wait.spent], [24 * HOUR, true]);
});

test('a reset after the allowance ends is not waited for', async (t) => {
  const { agent, clock, run } = setup(t, raw(limited("You've hit your weekly limit · resets Dec 29, 9am (UTC)")));
  await assert.rejects(agent.call('builder', 'x'), WaitedTooLong);
  assert.deepEqual([clock.t, run.wait.used], [NOON, 0], 'the report must not claim a wait that never happened');
});

test('a computer that slept does not stretch the wait', async (t) => {
  const clock = fakeClock();
  clock.sleep = async () => { clock.t += 5 * HOUR; };
  const { agent } = setup(t, flaky(1, limited('usage limit · resets 3pm (UTC)')), { clock });
  await agent.call('builder', 'x');
  assert.equal(clock.t, NOON + 5 * HOUR);
});

test('several agents share one wait, and calls about to start join it', async (t) => {
  const clock = fakeClock();
  let wake;
  const woken = new Promise((ok) => (wake = ok));
  clock.sleep = async (ms) => { await woken; clock.t += ms; };
  const { agent, seen, run, home } = setup(t, `if (!fs.existsSync(new URL('./up', import.meta.url))) ${raw(limited())} return { ok: true };`, { clock });
  const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const three = [1, 2, 3].map(() => agent.call('builder', 'x'));
  while (seen() < 3) await pause(20);
  await pause(1500);
  const late = agent.call('builder', 'x');
  await pause(300);
  assert.equal(seen(), 3, 'nothing new starts during a wait');
  assert.deepEqual(run.holds, {}, 'no money is held while waiting');
  write(home, { up: '' });
  wake();
  assert.equal((await Promise.all([...three, late])).length, 4);
  assert.equal(run.wait.used, MINUTE);
});

test('the time waited survives a restart, which tries at once', async (t) => {
  const { agent, seen, run, clock } = setup(t, 'return { ok: true };', { saved: { used: 2 * HOUR, since: NOON - HOUR, next: NOON + HOUR, reason: 'busy' } });
  await agent.call('builder', 'x');
  assert.deepEqual([seen(), clock.t], [1, NOON]);
  assert.deepEqual([run.wait.used, run.wait.since], [3 * HOUR, null]);
});

test('resuming a run that used up its wait gives a fresh allowance', async (t) => {
  const { agent, run } = setup(t, flaky(1, limited()), { saved: { used: 24 * HOUR, spent: true, since: null } });
  await agent.call('builder', 'x');
  assert.equal(run.wait.used, MINUTE);
  assert.equal(totalWaited(run.wait), 24 * HOUR + MINUTE, 'what was waited before still counts for the report');
});

test('time spent stopped by the person is not time spent waiting', async (t) => {
  const stop = new AbortController();
  const clock = fakeClock();
  clock.sleep = async (ms) => { clock.t += ms; stop.abort(); };
  const { agent, run } = setup(t, raw(limited()), { clock, signal: stop.signal });
  await assert.rejects(agent.call('builder', 'x'), RunStopped);
  const { used } = run.wait;
  clock.t += 30 * HOUR;
  createWaiter({ run, save: () => {}, clock });
  assert.deepEqual([run.wait.used, run.wait.spent], [used, undefined]);
});

test('stopping ends a wait at once and keeps what was waited', async (t) => {
  const stop = new AbortController();
  const clock = fakeClock();
  clock.sleep = async (ms) => { clock.t += ms; stop.abort(); };
  const { agent, run, seen } = setup(t, raw(limited()), { clock, signal: stop.signal });
  await assert.rejects(agent.call('builder', 'x'), RunStopped);
  assert.equal(seen(), 1);
  assert.ok(loadRun(run.dir).wait.used > 0);
});

for (const [name, failure, fix] of [
  ['not signed in', { result: 'Not logged in · Please run /login' }, /\/login[^]*ideamill resume/],
  ['a refused key', { terminal_reason: 'api_error', api_error_status: 401, result: 'invalid x-api-key' }, /\/login/],
  ['no credit', { result: 'Credit balance is too low' }, /billing[^]*ideamill resume/],
  ['a spending limit on the account', { terminal_reason: 'api_error', api_error_status: 429, result: 'You have reached your spending limit' }, /spending limit[^]*ideamill resume/],
]) {
  test(`${name} stops at once and names the fix`, async (t) => {
    const { agent, seen, clock } = setup(t, raw(failure));
    await assert.rejects(agent.call('builder', 'x'), (e) => e instanceof AgentUnavailable && fix.test(e.message));
    assert.deepEqual([seen(), clock.t], [1, NOON]);
  });
}

test('a missing claude command stops at once and names the fix', async (t) => {
  const { agent } = setup(t, '', { bin: '/nowhere/claude' });
  await assert.rejects(agent.call('builder', 'x'), (e) => e instanceof AgentUnavailable && /install Claude Code[^]*ideamill resume/i.test(e.message));
});

test('a failure nobody recognises stops after the quick retries', async (t) => {
  const { agent, seen, run } = setup(t, "return { exit: 1, raw: 'segmentation fault' };");
  await assert.rejects(agent.call('builder', 'x'), AgentUnavailable);
  assert.deepEqual([seen(), run.wait], [3, undefined]);
});
