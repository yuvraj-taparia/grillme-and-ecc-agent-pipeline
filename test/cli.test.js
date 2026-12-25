import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { run as exec } from '../src/proc.js';
import { loadRun, paths, runningPid } from '../src/store.js';
import { slug } from '../src/cli.js';
import { fake, here, tmp, write } from './helpers.js';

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
  // Only these real programs can be found, so a test can never reach the real claude, gh or vercel.
  for (const name of ['node', 'npm', 'npx', 'git', 'sh', 'env']) fs.symlinkSync(execFileSync('which', [name], { encoding: 'utf8' }).trim(), path.join(bin, name));
  const env = {
    PATH: bin, HOME: home, XDG_CACHE_HOME: path.join(home, 'cache'), IDEAMILL_BROWSER: process.execPath,
    FAKE_CLAUDE: path.join(here, 'fakes/team.mjs'), FAKE_SCENE: path.join(home, 'scene.json'), FAKE_CALLS_FILE: path.join(home, 'calls.jsonl'), FAKE_GITHUB: home, FAKE_VERCEL: home,
  };
  const ideamill = (args, more = {}) => exec(process.execPath, [PROGRAM, ...args], { cwd: home, env: { ...env, ...more.env }, input: more.input, timeoutMs: 110_000 });
  return { home, ideamill };
}

describe('cli', { concurrency: 4 }, () => {
  test('folder names come from the idea and are always safe', () => {
    assert.equal(slug('An app that splits the bill between friends'), 'splits-bill-between-friends');
    assert.equal(slug('../../etc; rm -rf $(x)'), 'etc-rm-rf-x');
    assert.equal(slug('🎉🎉'), 'idea');
  });

  test('no command, or a wrong one, explains itself', async (t) => {
    const { ideamill } = setup(t);
    assert.match((await ideamill([])).stdout, /ideamill make "/);
    const wrong = await ideamill(['mkae', 'x']);
    assert.equal(wrong.code, 1);
    assert.match(wrong.stderr, /mkae/);
    assert.match((await ideamill(['make'])).stderr, /What is the idea/);
    assert.match((await ideamill(['make', 'x', '--budget', 'lots'])).stderr, /--budget has to be a number/);
    assert.match((await ideamill(['status', 'nowhere'])).stderr, /No ideamill run/);
  });

  test('doctor says what is missing and what that costs you', async (t) => {
    const good = await setup(t).ideamill(['doctor']);
    assert.equal(good.code, 0);
    assert.match(good.stdout, /GitHub/);
    const bad = await setup(t, { missing: ['claude', 'vercel'], signedIn: false }).ideamill(['doctor']);
    assert.equal(bad.code, 1);
    assert.match(bad.stdout, /✗ Claude Code/);
    assert.match(bad.stdout, /Vercel[^\n]*only.*this computer/i);
  });

  test('will not spend anything if something it needs is missing', async (t) => {
    const { home, ideamill } = setup(t, { missing: ['claude'] });
    const r = await ideamill(['make', 'greeting app']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /Claude Code/);
    assert.deepEqual(fs.readdirSync(home).filter((f) => f.startsWith('greeting')), []);
  });

  test('an idea full of shell tricks is just text', async (t) => {
    const { home, ideamill } = setup(t);
    const idea = `Greeting "app" $(touch pwned) \`touch pwned\`; touch pwned\nsecond line`;
    const r = await ideamill(['make', idea, '--alone', '--local', '--no-preview', '--dir', 'out']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(loadRun(path.join(home, 'out')).idea, idea);
    assert.equal(fs.existsSync(path.join(home, 'pwned')), false);
    assert.match(r.stdout, /: Ready/);
  });

  test('--detach comes straight back, waits for answers, takes them, and finishes alone', async (t) => {
    const { home, ideamill } = setup(t);
    write(home, { 'idea.txt': 'A greeting app' });
    const started = await ideamill(['make', '--idea-file', 'idea.txt', '--detach', '--local', '--no-preview', '--dir', 'out']);
    assert.equal(started.code, 0, started.stderr);
    const dir = path.join(home, 'out');
    let shown;
    for (let i = 0; i < 100 && !/Who is it for/.test(shown?.stdout); i += 1) (await sleep(100), (shown = await ideamill(['status', 'out'])));
    assert.match(shown.stdout, /Q1\. Who is it for\?/);
    assert.equal((await ideamill(['answer', 'out', 'Q7=x'])).code, 1);
    assert.equal((await ideamill(['answer', 'out', 'Q1=just my mum = really'])).code, 0);
    for (let i = 0; i < 400 && loadRun(dir).stage !== 'done'; i += 1) await sleep(200);
    assert.equal(loadRun(dir).decisions[0].answer, 'just my mum = really');
    while (runningPid(dir)) await sleep(50);
    assert.match((await ideamill(['status', 'out'])).stdout, /: Ready/);
    assert.match(fs.readFileSync(paths(dir).output, 'utf8'), /T1 done/);
  });

  test('a paused run explains how to carry on, and can carry on in the background', async (t) => {
    const { home, ideamill } = setup(t, { scene: { cost: 1 } });
    const r = await ideamill(['make', 'greeting app', '--alone', '--local', '--no-preview', '--budget', '3', '--dir', 'out']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /spending limit[\s\S]*ideamill resume/);
    assert.match((await ideamill(['status', 'out'])).stdout, /not running\. Not working yet\./);
    assert.equal((await ideamill(['resume', 'out', '--budget', '60', '--detach'])).code, 0);
    const dir = path.join(home, 'out');
    for (let i = 0; i < 400 && loadRun(dir).stage !== 'done'; i += 1) await sleep(200);
    assert.equal(loadRun(dir).options.budget, 60);
    assert.equal(loadRun(dir).stage, 'done');
    while (runningPid(dir)) await sleep(50);
  });

  test('publishing needs a person to type the name', async (t) => {
    const { home, ideamill } = setup(t);
    const deploys = () => JSON.parse(fs.readFileSync(path.join(home, 'vercel.json'), 'utf8')).deploys;
    assert.equal((await ideamill(['make', 'greeting app', '--alone', '--dir', 'out'])).code, 0);
    const before = deploys().length;
    assert.ok(before >= 2);
    const r = await ideamill(['publish', 'out'], { input: 'out\n' });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /in a terminal/);
    assert.equal(deploys().length, before);
  });

  test('an agent cannot start a run of its own', async (t) => {
    const { ideamill } = setup(t);
    for (const args of [['make', 'x'], ['resume', '.'], ['improve', 'x'], ['publish', '.']]) {
      const r = await ideamill(args, { env: { IDEAMILL_INSIDE: '1' } });
      assert.equal(r.code, 1);
      assert.match(r.stderr, /from inside a run/);
    }
  });
  test('--local means nothing leaves this computer', async (t) => {
    const { home, ideamill } = setup(t);
    const r = await ideamill(['make', 'greeting app', '--alone', '--local', '--dir', 'out']);
    assert.match(r.stdout, /Everything stays on this computer/);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'vercel.json'), 'utf8')).deploys, []);
    const open = await setup(t, { scene: { cost: 40 } }).ideamill(['make', 'greeting app', '--alone', '--dir', 'out']);
    assert.match(open.stdout, /private GitHub repository[^]*private preview on Vercel/);
  });

  test('resume takes the options it says it takes, and refuses the rest', async (t) => {
    const { home, ideamill } = setup(t, { scene: { cost: 1 } });
    await ideamill(['make', 'greeting app', '--alone', '--budget', '3', '--dir', 'out']);
    assert.match((await ideamill(['resume', 'out', '--name', 'x'])).stderr, /--name/);
    assert.equal((await ideamill(['resume', 'out', '--local', '--budget', '60'])).code, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'vercel.json'), 'utf8')).deploys, []);
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).log.filter((l) => l.startsWith('repo create')).length, 0);
  });

  test('during a wait, status says why and until when, and stop ends the run at once', async (t) => {
    const { home, ideamill } = setup(t, { scene: { limit: "You've hit your usage limit" } });
    await ideamill(['make', 'greeting app', '--detach', '--alone', '--local', '--dir', 'out']);
    const dir = path.join(home, 'out');
    for (let i = 0; i < 100 && !loadRun(dir).wait?.since; i += 1) await sleep(100);
    const shown = (await ideamill(['status', 'out'])).stdout;
    assert.match(shown, /Waiting for Claude: You've hit your usage limit\. Next try at \d\d:\d\d, in 1 minute\. Waited 0 minutes of 24 hours\./);
    assert.equal((await ideamill(['stop', 'out'])).code, 0);
    for (let i = 0; i < 50 && runningPid(dir); i += 1) await sleep(100);
    assert.equal(runningPid(dir), null);
    assert.doesNotMatch((await ideamill(['status', 'out'])).stdout, /Waiting for Claude/);
  });

  test('a run in the background can be stopped, and says why it is not running', async (t) => {
    const { home, ideamill } = setup(t);
    await ideamill(['make', 'greeting app', '--detach', '--local', '--dir', 'out']);
    const dir = path.join(home, 'out');
    for (let i = 0; i < 100 && !loadRun(dir).questions; i += 1) await sleep(100);
    assert.equal((await ideamill(['stop', 'out'])).code, 0);
    for (let i = 0; i < 100 && runningPid(dir); i += 1) await sleep(100);
    assert.match((await ideamill(['status', 'out'])).stdout, /not running[^]*Stopped/);
    assert.match((await ideamill(['stop', 'out'])).stderr, /not running/);
  });
});
