import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { run as exec } from '../src/proc.js';
import { loadRun, paths, runningPid } from '../src/store.js';
import { slug } from '../src/cli.js';
import { fake, here, standInNotifier, tmp, write } from './helpers.js';

const PROGRAM = path.join(here, '../bin/ideamill.js');

function setup(t, { signedIn = true, missing = [], scene = {} } = {}) {
  const home = tmp(t);
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  for (const name of ['claude', 'gh', 'vercel']) if (!missing.includes(name)) fs.symlinkSync(fake(`${name}.js`), path.join(bin, name));
  write(home, {
    'vercel.json': JSON.stringify({ signedIn, deploys: [], url: 'http://localhost:1' }),
    'state.json': JSON.stringify({ signedIn, log: [], issues: [], prs: [], releases: [], labels: [], runs: [{ status: 'completed', conclusion: 'success' }] }),
    'scene.json': JSON.stringify(scene),
  });
  if (!missing.includes('notifier')) standInNotifier(bin);
  // Only these real programs can be found, so a test can never reach the real claude, gh or vercel.
  for (const name of ['node', 'npm', 'npx', 'git', 'sh', 'env']) fs.symlinkSync(execFileSync('which', [name], { encoding: 'utf8' }).trim(), path.join(bin, name));
  const env = {
    PATH: bin, HOME: home, XDG_CACHE_HOME: path.join(home, 'cache'), IDEAMILL_BROWSER: process.execPath,
    FAKE_CLAUDE: path.join(here, 'fakes/team.mjs'), FAKE_SCENE: path.join(home, 'scene.json'), FAKE_CALLS_FILE: path.join(home, 'calls.jsonl'), FAKE_GITHUB: home, FAKE_VERCEL: home, FAKE_NOTES: path.join(home, 'notes.jsonl'),
  };
  const ideamill = (args, more = {}) => exec(process.execPath, [PROGRAM, ...args], { cwd: home, env: { ...env, ...more.env }, input: more.input, timeoutMs: 110_000 });
  // Each notification shown, as [title, text].
  const notes = () => {
    if (!fs.existsSync(env.FAKE_NOTES)) return [];
    const sent = fs.readFileSync(env.FAKE_NOTES, 'utf8').trim().split('\n').map(JSON.parse);
    return sent.map((args) => (process.platform === 'darwin' ? [args.at(-1), args.at(-2)] : args.slice(-2)));
  };
  return { home, ideamill, notes };
}
test('--name names the repository', async (t) => {
  const { home, ideamill } = setup(t);
  const r = await ideamill(['make', 'greeting app', '--alone', '--no-preview', '--name', 'my-todo-app']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).log.find((l) => l.startsWith('repo create')), /repo create my-todo-app\b/);
});
test('an answer with nothing in it is not an answer', async (t) => {
  const { home, ideamill } = setup(t);
  await ideamill(['make', 'greeting app', '--detach', '--local', '--no-preview', '--dir', 'out']);
  const dir = path.join(home, 'out');
  for (let i = 0; i < 100 && !loadRun(dir).questions; i += 1) await sleep(100);
  const r = await ideamill(['answer', 'out']);
  await ideamill(['stop', 'out']);
  for (let i = 0; i < 100 && runningPid(dir); i += 1) await sleep(100);
  assert.equal(r.code, 1, r.stdout);
});
