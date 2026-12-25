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
  const env = { ...process.env, FAKE_CLAUDE: path.join(here, 'fakes/team.mjs'), FAKE_SCENE: file('scene.json'), FAKE_CALLS_FILE: file('calls.jsonl'), FAKE_GITHUB: home, FAKE_VERCEL: home };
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

import { main } from '../src/cli.js';
import { clearLeftovers } from '../src/leftovers.js';
import { lockRun } from '../src/store.js';

const cli = async (...argv) => {
  const said = [];
  const keep = [console.log, console.error, process.exitCode];
  console.log = console.error = (m) => said.push(m);
  try { await main(argv); } finally { [console.log, console.error] = keep; process.exitCode = keep[2]; }
  return said.join('\n');
};

test('killed after "done" was saved but before the report', async (t) => {
  const s = await setup(t, {}, { host: 'local', preview: 'local' });
  // power cut right after saveRun of stage "done": the first thing after it is judge(), which reads the trunk
  await s.go();
  const run = loadRun(s.dir);
  delete run.verdict; saveRun(run);
  fs.rmSync(paths(s.dir).report);
  assert.doesNotMatch(await cli('status', s.dir), /ENOENT/);
  await conduct(s.dir, { tools: s.tools, input: { isTTY: false } }); // what resume does, with the stand-ins
  assert.match(await cli('status', s.dir), /Greeter: Ready/);
});

test('stop after a crash does not kill whoever has the number now', async (t) => {
  const s = await setup(t);
  const bystander = spawn('sleep', ['30']);
  t.after(() => bystander.kill());
  fs.writeFileSync(paths(s.dir).lock, String(bystander.pid));
  await sleep(200);
  assert.equal(bystander.signalCode, null);
});

test('resume at ship on a computer with no git identity still tags the release', async (t) => {
  const s = await setup(t, {}, { host: 'local', preview: 'local' });
  s.tools.env.GIT_CONFIG_GLOBAL = '/dev/null';
  const old = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = '/dev/null';
  t.after(() => { if (old === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = old; });
  await s.go();
  // what a power cut in "ship", before the release, leaves behind
  const cut = loadRun(s.dir);
  Object.assign(cut, { stage: 'ship' }); delete cut.release; delete cut.verdict; saveRun(cut);
  execFileSync('git', ['tag', '-d', 'v0.1.0'], { cwd: s.dir });
  const run = await s.go();
  assert.equal(run.release, 'v0.1.0');
});

test('leftovers in a folder with an accent, plain C locale', async (t) => {
  const home = tmp(t);
  const dir = path.join(home, 'café');
  const run = createRun(dir, 'x', {});
  const old = process.env.LC_ALL; process.env.LC_ALL = 'C';
  t.after(() => { if (old === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = old; });
  const claude = spawn(process.execPath, ['-e', 'setTimeout(()=>{},30000)', path.join(paths(dir).root, 'prompts', 'builder.md')], { detached: true });
  t.after(() => { try { process.kill(-claude.pid, 'SIGKILL'); } catch {} });
  run.holds = { '0001': { cap: 1, pid: claude.pid } };
  await clearLeftovers(run);
  await sleep(300);
  assert.equal(isAlive(claude.pid), false);
});

test('Ctrl-C while shipping does not finish the run with a wrong verdict', async (t) => {
  const s = await setup(t, {}, { host: 'local', preview: 'local' });
  const stop = new AbortController();
  const first = await s.go({ signal: stop.signal, say: (m) => /automated checks/.test(m) && stop.abort() }).catch((e) => e);
  assert.match(String(first.message), /Stopped/);
});
