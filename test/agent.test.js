import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAgent } from '../src/agent.js';
import { Budget } from '../src/budget.js';
import { createRun, paths } from '../src/store.js';
import { AgentFailed, AgentUnavailable, BudgetExhausted, WaitedTooLong } from '../src/errors.js';
import { tmp, write, fake } from './helpers.js';

const ROLE = {
  name: 'builder', model: 'sonnet', tools: ['Read', 'Edit', 'Bash'], allow: ['Bash(npm *)'], deny: ['Bash(gh *)'], mcp: null, capUsd: 2,
  system: 'You build.', schema: { type: 'object' },
};

/** Every sleep lasts `ms`, however short it was asked to be. */
function jumping(ms) {
  let time = Date.UTC(2026, 11, 25);
  return { now: () => time, sleep: async (asked) => { time += asked >= 1000 ? ms : asked; } };
}

function setup(t, body, { limit = 10, spent = 0, timeoutMs, stopped, clock } = {}) {
  const home = tmp(t);
  write(home, { 'behave.mjs': `import fs from 'node:fs';\nexport default async (call) => { ${body} };` });
  const calls = path.join(home, 'calls.jsonl');
  const run = createRun(path.join(home, 'app'), 'idea', {});
  const budget = new Budget({ limit, spent });
  const agent = createAgent({
    run, budget, clock, bin: fake('claude.js'), retryDelays: [1, 1],timeoutMs, loadRole: () => ROLE, signal: stopped ? AbortSignal.abort() : undefined,
    env: { PATH: process.env.PATH, FAKE_CLAUDE: path.join(home, 'behave.mjs'), FAKE_CALLS_FILE: calls },
  });
  const seen = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { run, budget, agent, seen };
}
const raw = (o, exit = 1) => `return { exit: ${exit}, raw: ${JSON.stringify(JSON.stringify({ type: 'result', total_cost_usd: 0.1, ...o }))} };`;

test('returns the answer, records the cost and keeps a log', async (t) => {
  const { run, budget, agent, seen } = setup(t, 'return { said: call.prompt };');
  const task = `"quotes" $(touch pwned) \`x\`\nnew line`;
  assert.deepEqual(await agent.call('builder', task, { label: 'T1' }), { said: task });
  assert.equal(budget.spent, 0.01);
  assert.equal(run.calls, 1);
  assert.equal(fs.readdirSync(paths(run.dir).log).filter((f) => f.endsWith('builder-T1.json')).length, 1);
  const { args } = seen()[0];
  for (const flag of ['--restricted', '--strict-mcp-config', '--permission-prompts', '--max-budget-usd']) assert.ok(args.includes(flag), flag);
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Edit,Bash');
});

// Changed by the spec: after the quick retries an outage is waited out instead of pausing the run.
test('an outage is retried twice, then waited out, for 24 hours at most', async (t) => {
  const { agent, seen } = setup(t, raw({ subtype: 'success', is_error: true, terminal_reason: 'api_error', api_error_status: 529, result: 'Overloaded' }), { clock: jumping(25 * 3_600_000) });
  await assert.rejects(agent.call('builder', 'x'), (e) => e instanceof WaitedTooLong && /Overloaded/.test(e.message));
  assert.equal(seen().length, 4); // the call, two quick retries, and one more after the wait
});

test('a problem that retrying cannot fix pauses straight away', async (t) => {
  const { agent, seen } = setup(t, raw({ subtype: 'success', is_error: true, terminal_reason: 'api_error', api_error_status: 401, result: 'Please run /login' }));
  await assert.rejects(agent.call('builder', 'x'), AgentUnavailable);
  assert.equal(seen().length, 1);
});

test('a short outage is ridden out', async (t) => {
  const { agent } = setup(t, `const f = new URL('./n', import.meta.url); const n = fs.existsSync(f) ? 1 : 0; fs.writeFileSync(f, '1'); if (!n) ${raw({ is_error: true, terminal_reason: 'api_error', api_error_status: 529, result: 'busy' })} return { ok: true };`);
  assert.deepEqual(await agent.call('builder', 'x'), { ok: true });
});

test('hitting its own cap fails the call; hitting the overall limit stops the run', async (t) => {
  const capped = raw({ subtype: 'error_max_budget_usd', is_error: true });
  await assert.rejects(setup(t, capped).agent.call('builder', 'x'), AgentFailed);
  await assert.rejects(setup(t, capped, { limit: 1 }).agent.call('builder', 'x'), BudgetExhausted);
});

test('no answer in the agreed shape is a failed call', async (t) => {
  await assert.rejects(setup(t, raw({ subtype: 'success', is_error: false, result: 'done!' }, 0)).agent.call('builder', 'x'), AgentFailed);
});

test('a call cut off for taking too long is charged in full, since its cost is unknown', async (t) => {
  const { run, budget, agent } = setup(t, 'await new Promise((ok) => setTimeout(ok, 60000));', { timeoutMs: 600 });
  await assert.rejects(agent.call('builder', 'x'), (e) => e instanceof AgentFailed && /too long/.test(e.message));
  assert.equal(budget.spent, 2);
  assert.equal(run.spend.unconfirmed, 2);
});

test('a stopped run starts nothing and charges nothing', async (t) => {
  const { run, budget, agent, seen } = setup(t, 'return {};', { stopped: true });
  await assert.rejects(agent.call('builder', 'x'), /Stopped/);
  assert.deepEqual([budget.spent, run.calls, seen().length], [0, 0, 0]);
});

// Changed by the spec: usage limits wait.
test('hitting a usage limit waits, however it is reported', async (t) => {
  const { agent, seen } = setup(t, raw({ subtype: 'success', is_error: true, result: "You've hit your session limit · resets 3pm" }), { clock: jumping(25 * 3_600_000) });
  await assert.rejects(agent.call('builder', 'x'), (e) => e instanceof WaitedTooLong && /session limit/.test(e.message));
  assert.ok(seen().length <= 2);
});
