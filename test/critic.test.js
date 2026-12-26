// Someone who did not write the plans reads them before anything is built, and specialists read what they know about.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { conduct } from '../src/conductor.js';
import { expectedCost } from '../src/budget.js';
import { createRun, loadRun } from '../src/store.js';
import { fake, here, tmp } from './helpers.js';

function whole(t, scene = {}) {
  const home = tmp(t);
  const file = (name) => path.join(home, name);
  fs.writeFileSync(file('scene.json'), JSON.stringify(scene));
  const env = { ...process.env, FAKE_CLAUDE: path.join(here, 'fakes/team.mjs'), FAKE_SCENE: file('scene.json'), FAKE_CALLS_FILE: file('calls.jsonl') };
  delete env.NODE_TEST_CONTEXT;
  const dir = file('app');
  createRun(dir, 'A greeting app', { hostName: 'app', budget: 50, host: 'local', preview: 'local', waitMinutes: 0, parallel: 3 });
  const tools = { claude: fake('claude.js'), env, worktrees: file('trees'), retryMs: 1, retryDelays: [1, 1] };
  const calls = () => fs.readFileSync(file('calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { dir, calls, go: (more = {}) => conduct(dir, { tools, input: { isTTY: false }, ...more }), planning: () => calls().map((c) => c.role).filter((r) => ['strategist', 'architect', 'data-architect', 'ux-designer', 'ui-designer', 'tech-lead', 'planner', 'product-critic', 'technical-critic'].includes(r)) };
}
const problem = (plan, severity) => ({ plan, severity, problem: `The ${plan} plan forgets names.`, fix: 'Say names.' });

describe('the critic', { concurrency: 3 }, () => {
  test('good plans are built as they are, and risks reach the builders', async (t) => {
    const s = whole(t, { critic: [problem('architecture', 'medium'), problem('technical', 'low')] });
    assert.equal((await s.go()).verdict, 'Ready');
    assert.deepEqual(s.planning().sort(), ['architect', 'data-architect', 'planner', 'product-critic', 'strategist', 'tech-lead', 'technical-critic', 'ui-designer', 'ux-designer']);
    const critic = s.calls().find((c) => c.role === 'technical-critic').prompt;
    assert.match(critic, /People want a greeting[^]*It greets[^]*Warm yellow[^]*Plain modules[^]*T2: Add T2[^]*T2 works/);
    const builder = s.calls().find((c) => c.role === 'builder').prompt;
    assert.match(builder, /# Risks to watch\n\n- The architecture plan forgets names\. Say names\./);
    assert.doesNotMatch(builder, /technical plan forgets/);
  });

  test('a serious mistake goes back to its author, with every plan that rests on it, once', async (t) => {
    const s = whole(t, { critic: [problem('data', 'high'), problem('technical', 'medium')] });
    const run = await s.go();
    assert.equal(run.verdict, 'Ready');
    assert.deepEqual(s.planning().slice(9), ['data-architect', 'tech-lead', 'planner'], 'not the look, which does not rest on the data');
    const [, again] = s.calls().filter((c) => c.role === 'data-architect');
    assert.match(again.prompt, /The data plan forgets names\. Fix: Say names\.[^]*your last plan[^]*One name/);
    assert.match(s.calls().filter((c) => c.role === 'tech-lead')[1].prompt, /technical plan forgets names/);
    assert.match(s.calls().filter((c) => c.role === 'planner')[1].prompt, /rests on have changed since/);
    assert.doesNotMatch(s.calls().find((c) => c.role === 'builder').prompt, /Risks to watch/, 'it was already told to the author');
    assert.equal(run.tickets.filter((x) => x.kind !== 'docs').length, 3, 'the tickets are replaced, not added to');
  });

  test('an author with mistakes of their own is also told that the plans theirs rests on have changed', async (t) => {
    const s = whole(t, { critic: [problem('business', 'high'), problem('tickets', 'medium')] });
    await s.go();
    const again = s.calls().filter((c) => c.role === 'planner')[1].prompt;
    assert.match(again, /The tickets plan forgets names\. Fix: Say names\./);
    assert.match(again, /rests on have changed since[^\n]*business[^\n]*Bring yours up to date with everything they now say/);
    const alone = whole(t, { critic: [problem('tickets', 'medium')] });
    await alone.go();
    assert.doesNotMatch(alone.calls().filter((c) => c.role === 'planner')[1].prompt, /rests on ha/, 'nothing else changed');
  });

  test('a mistake in the tickets goes back to the planner alone, since no builder can change a ticket', async (t) => {
    const s = whole(t, { critic: [problem('tickets', 'medium')] });
    await s.go();
    assert.deepEqual(s.planning().slice(9), ['planner']);
  });

  test('stopped while plans are written again, it carries on with only what is left', async (t) => {
    const s = whole(t, { critic: [problem('business', 'high')] });
    const stop = new AbortController();
    let plans = 0;
    await assert.rejects(s.go({ signal: stop.signal, say: (m) => m.startsWith('Architecture: decided') && ++plans === 2 && stop.abort() }), /Stopped/);
    assert.ok(loadRun(s.dir).critique.redo.length);
    assert.equal((await s.go()).verdict, 'Ready');
    assert.equal(s.planning().filter((r) => r === 'product-critic').length, 1);
    assert.equal(s.planning().filter((r) => r === 'strategist').length, 2);
  });

  test('without a usable answer from the critic it is built anyway', async (t) => {
    assert.equal((await whole(t, { noCritic: true }).go()).verdict, 'Ready');
  });

  test('specialists read only the tickets that touch what they know about', async (t) => {
    const s = whole(t, { touches: { T2: ['interface', 'data'] } });
    await s.go();
    const read = (role) => s.calls().filter((c) => c.role === role).map((c) => c.prompt.match(/^# (\w+):/m)[1]);
    assert.deepEqual([read('interface-reviewer'), read('data-reviewer')], [['T2'], ['T2']]);
  });

  test('a slice with a screen and rules behind it gets both designers and both developers, in that order', async (t) => {
    const s = whole(t, { parts: { T2: ['frontend', 'backend'], T3: ['frontend'] } });
    assert.equal((await s.go()).verdict, 'Ready');
    const on = (id) => s.calls().filter((c) => /designer$|developer$|^builder$/.test(c.role) && c.prompt.includes(`# ${id}: Add`) && new RegExp(`^# ${id}:`, 'm').test(c.prompt.split('Your job:')[1] ?? ''));
    assert.deepEqual(on('T2').map((c) => c.role), ['backend-designer', 'frontend-designer', 'backend-developer', 'frontend-developer']);
    assert.deepEqual(on('T3').map((c) => c.role), ['frontend-designer', 'frontend-developer']);
    const [, screen, , last] = on('T2').map((c) => c.prompt);
    assert.match(screen, /The back-end design for this ticket, to build on/);
    assert.match(last, /The back-end developer went first[^]*Built T2/);
  });

  test('what a specialist costs is thought of before a ticket starts', () => {
    const t = { id: 'T1', kind: 'feature', status: 'todo' };
    assert.equal(expectedCost([], { ...t, touches: ['interface', 'data'] }) - expectedCost([], t), 1.5);
  });
});

test('a finished product can be changed later by asking, in the same folder', async (t) => {
  const s = whole(t);
  assert.equal((await s.go()).verdict, 'Ready');
  const env = JSON.parse(JSON.stringify(process.env));
  delete env.NODE_TEST_CONTEXT;
  const home = path.dirname(s.dir);
  fs.writeFileSync(path.join(home, 'scene.json'), JSON.stringify({ improve: true, second: true }));
  Object.assign(env, { FAKE_CLAUDE: path.join(here, 'fakes/team.mjs'), FAKE_SCENE: path.join(home, 'scene.json'), FAKE_CALLS_FILE: path.join(home, 'calls.jsonl') });
  createRun(s.dir, 'Greet in two languages', { hostName: 'app', budget: 50, host: 'local', preview: 'local', waitMinutes: 0, parallel: 3 }, 'improve');
  const run = await conduct(s.dir, { tools: { claude: fake('claude.js'), env, worktrees: path.join(home, 'trees2'), retryDelays: [1, 1] }, input: { isTTY: false } });
  assert.deepEqual([run.mode, run.verdict], ['improve', 'Ready']);
});
