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
  const env = { ...process.env, FAKE_CLAUDE: path.join(here, 'fakes/ignored-team.mjs'), FAKE_SCENE: file('scene.json'), FAKE_CALLS_FILE: file('calls.jsonl'), FAKE_GITHUB: home, FAKE_VERCEL: home };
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
test('a file .gitignore hides does not sink the run', async (t) => {
  const s = await setup(t, {}, { host: 'local', preview: 'local' });
  const run = await s.go();
  assert.equal(run.verdict, 'Ready');
  assert.equal(run.tickets[0].attempts, 1, 'caught before it lands, and told what is wrong');
  assert.ok(!run.tickets.some((x) => x.repair));
});
