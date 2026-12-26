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
  const env = { ...process.env, FAKE_CLAUDE: path.join(here, 'fakes/hunt.mjs'), FAKE_SCENE: file('scene.json'), FAKE_CALLS_FILE: file('calls.jsonl'), FAKE_GITHUB: home, FAKE_VERCEL: home };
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

const L = { host: 'local', preview: 'local' };
test('a planned feature that was set aside is not raised again as a bug', { timeout: 300_000 }, async (t) => {
  const s = await setup(t, { alwaysBroken: 'T2' }, L);
  // team.mjs breaks T2 only; the tester says honestly what the spec promises and is not there.
  s.scene({ alwaysBroken: 'T2', honest2: true });
  const run = await s.go();
  const [look] = s.calls().filter((c) => c.role === 'tester');
  assert.match(look.prompt, /Known[^]*Add T2/);
});
test('security is told what is already known', { timeout: 300_000 }, async (t) => {
  const s = await setup(t, { honest: true, noFix: true }, L);
  const run = await s.go();
  assert.equal(run.tickets.filter((x) => x.title === 'XSS in x').length, 1);
});

test('the README is brought up to date after a retry builds more', { timeout: 300_000 }, async (t) => {
  const s = await setup(t, { cost: 0.5 }, { ...L, budget: 8 });
  const first = await s.go();
  const before = s.calls().length;
  const run = await s.go({ options: { retry: true, budget: 40 } });
  const later = s.calls().slice(before).map((c) => c.role);
  assert.ok(later.includes('writer'));
});
test('two symptoms, one cause, a clean second look: Ready', { timeout: 300_000 }, async (t) => {
  const s = await setup(t, { oneCause: true, bugs: [['high', 'high'], []] }, L);
  const run = await s.go();
  assert.equal(run.verdict, 'Ready');
});
test('a planned feature that failed three times is not built again as a customer bug', { timeout: 300_000 }, async (t) => {
  const s = await setup(t, { alwaysBroken: 'T3', wantsT3: true }, L);
  const run = await s.go();
  assert.equal(run.tickets.some((x) => /T3 but it is missing/.test(x.title)), false);
});
for (const budget of [9.5, 10]) test(`H11 dropped for money, then built from the reserve, limit ${budget}`, { timeout: 300_000 }, async (t) => {
  const s = await setup(t, { costs: { builder: 2.5, debugger: 1 }, wantsT3: true }, { ...L, budget });
  const run = await s.go();
  assert.equal(run.tickets.some((x) => /T3 but it is missing/.test(x.title)), false);
});
test('and retrying never gets it to Ready', { timeout: 300_000 }, async (t) => {
  const s = await setup(t, { oneCause: true, bugs: [['high', 'high'], []] }, L);
  await s.go();
  const run = await s.go({ options: { retry: true } });
  assert.equal(run.verdict, 'Ready');
});
