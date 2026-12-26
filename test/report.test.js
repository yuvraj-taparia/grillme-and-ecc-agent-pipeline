import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { writeReport } from '../src/report.js';
import { tmp } from './helpers.js';

const PARTS = ['How to open it', 'What it does', 'What is missing or was not checked', 'What it cost', 'Next step'];

function make(t, changes = {}, folder = 'app') {
  const dir = path.join(tmp(t), folder);
  fs.mkdirSync(path.join(dir, '.ideamill'), { recursive: true });
  const run = {
    mode: 'new', name: 'Greeter', pitch: 'Says hello.', branch: 'main', verdict: 'Ready', hasPage: true,
    options: { budget: 30 }, spend: { total: 4, unconfirmed: 0 }, calls: 9, locked: {}, decisions: [], notes: [], needsHuman: [],
    tickets: [{ id: 'T1', title: 'The page', status: 'done', notes: [] }],
    mainJob: [{ id: 'M1', do: 'Open the page', see: 'A greeting' }],
    proof: { commit: 'abc', visits: 2, steps: [{ id: 'M1', passed: true, saw: 'Hello' }] },
    check: { passed: true, looks: [0], open: [], scores: { works: 8, design: 7, polish: 7 } },
    preview: { kind: 'local' },
    ...changes,
  };
  Object.defineProperty(run, 'dir', { value: dir });
  return run;
}
const page = (text) => text.split('\n# Details\n')[0];
const part = (text, name) => page(text).split(`## ${name}\n`)[1].split('\n## ')[0].replace(/\n---\s*$/, '');
const commands = (text) => [...text.matchAll(/```\n([^]*?)\n```/g)].map((m) => m[1]);
/** The folder the program would be handed if the command were pasted into a shell. */
const pasted = (command) => execFileSync('sh', ['-c', `ideamill() { printf %s "$2"; }\n${command}`], { encoding: 'utf8' });

test('every report has the six parts in order, then the details', (t) => {
  for (const [changes, how] of [[{}, {}], [{ verdict: 'Not working yet', proof: undefined, tickets: [] }, { paused: 'Stopped.' }], [{ verdict: 'Works, with parts missing' }, {}]]) {
    const text = writeReport(make(t, changes), how);
    assert.match(text, /^# Greeter: (Ready|Works, with parts missing|Not working yet)\n\n\S/);
    assert.deepEqual([...page(text).matchAll(/^## (.*)$/gm)].map((m) => m[1]), PARTS);
    assert.match(text, /\n---\n\n# Details\n/);
    assert.equal(commands(part(text, 'Next step')).length, 1);
    assert.doesNotMatch(page(text).replace(/```[^]*?```/g, ''), /\b(commit|branch|ticket)/i);
  }
});

test('the next step works when pasted, also with spaces and quotes in the folder name', (t) => {
  for (const folder of ['my app', `Bill's "big" $HOME \`x\` app`]) {
    const run = make(t, { verdict: 'Works, with parts missing' }, folder);
    const [next] = commands(part(writeReport(run), 'Next step'));
    assert.match(next, /^ideamill resume .* --retry$/);
    assert.equal(pasted(next), run.dir);
  }
});

test('the next step when Ready is publishing with a preview, and opening it without one', (t) => {
  const shared = writeReport(make(t, { preview: { kind: 'vercel', url: 'https://x.example', access: 'private' } }));
  assert.match(part(shared, 'How to open it'), /https:\/\/x\.example[^]*Only you can open it/);
  assert.match(commands(part(shared, 'Next step'))[0], /^ideamill publish /);
  const local = writeReport(make(t));
  assert.match(commands(part(local, 'Next step'))[0], /npm run preview$/);
  assert.match(part(local, 'What is missing or was not checked'), /Nothing that I know of\./);
  assert.match(part(local, 'What it does'), /Says hello\.[^]*Open the page: A greeting/);
  assert.match(local.split('# Details')[1], /Visits counted: 2[^]*Open the page[^\n]*Hello/);
});

test('with no proof there is nothing to open, what failed is said, and no link or open command shows', (t) => {
  const run = make(t, { verdict: 'Not working yet', proof: undefined, unproved: 'M1 failed. Seen: a blank page', preview: { kind: 'vercel', url: 'https://x.example' } });
  const text = writeReport(run);
  assert.match(part(text, 'How to open it'), /There is nothing to open yet\.[^]*M1 failed\. Seen: a blank page/);
  assert.doesNotMatch(text, /https?:\/\/|npm run preview/);
  assert.match(commands(part(text, 'Next step'))[0], / --retry$/);
});

test('small known problems are owned up to on the first page', (t) => {
  const missing = (notes) => part(writeReport(make(t, { notes })), 'What is missing or was not checked');
  assert.match(missing([]), /Nothing that I know of\./);
  assert.match(missing(['(low) A label is highlighted']), /Nothing serious\. 1 smaller problem is listed under Details\./);
  assert.match(missing(['(low) a', '(medium) b']), /2 smaller problems are listed under Details\./);
});

test('steps written as sentences do not get their punctuation doubled', (t) => {
  const text = writeReport(make(t, { mainJob: [{ id: 'M1', do: 'Open the page.', see: 'A greeting.' }] }));
  assert.match(text, /- Open the page: A greeting\.\n/);
  assert.match(text, /M1 Open the page\. Seen: Hello\n/);
});

test('missing things are listed by title, and unanswered checks and a skipped look are said', (t) => {
  const run = make(t, {
    verdict: 'Works, with parts missing', checks: 'unanswered', releaseProblem: 'gh exploded\nlong log', waited: 0,
    wait: { used: 2 * 3_600_000 },
    tickets: [{ id: 'T2', title: 'Dark mode', status: 'aside', reason: 'a long\nlog', notes: [] }],
    check: { passed: false, looks: [], open: [{ severity: 'high', title: 'Crashes on save' }], skipped: 'never opened' },
  });
  const text = writeReport(run);
  const missing = part(text, 'What is missing or was not checked');
  for (const words of [/Dark mode/, /Crashes on save/, /automated checks on GitHub did not answer/, /wider look/, /release on GitHub could not be made/]) assert.match(missing, words);
  assert.doesNotMatch(missing, /log|exploded/);
  assert.match(part(text, 'What it cost'), /\$4\.00 of \$30\.00[^]*2 hours/);
});

test('a look that was done but not repeated after the fixes is not called missing, and what it noted may be gone', (t) => {
  const check = { passed: true, looks: [2], open: [], skipped: 'There was not enough money left for it.', missed: ['customer', 'security'], stale: true };
  const text = writeReport(make(t, { verdict: 'Works, with parts missing', check, notes: ['(medium) No icon'] }));
  assert.match(part(text, 'What is missing or was not checked'), /After the last fixes, the look by a customer was not repeated\.[^]*After the last fixes, the security review was not repeated\./);
  assert.doesNotMatch(text, /was not done/);
  assert.match(text, /- \(medium\) No icon \(seen before the last fixes, so it may be gone\)/);
  assert.doesNotMatch(writeReport(make(t, { notes: ['(low) No icon'] })), /may be gone/);
});

test('a stop for money asks for a higher limit, and a stop with a fix says the fix first', (t) => {
  const money = writeReport(make(t, { outOfMoney: true }), { paused: 'The spending limit has been reached.' });
  const [, limit] = commands(part(money, 'Next step'))[0].match(/--budget (\d+)$/);
  assert.ok(Number(limit) > 30);
  const signIn = writeReport(make(t), { paused: 'Claude is not available: signed out\nTo fix it: x', fix: 'run `claude`, type `/login`' });
  assert.match(part(signIn, 'Next step'), /run `claude`, type `\/login`[^]*```\nideamill resume "[^"]*"\n```/);
  assert.match(signIn, /It stopped early: Claude is not available: signed out\n/);
});

test('a branch name full of shell tricks is one harmless word in every command', (t) => {
  const text = writeReport(make(t, { mode: 'improve', from: 'x$(touch${IFS}owned);y', branch: 'ideamill-1/result' }));
  const [diff] = commands(part(text, 'How to open it'));
  assert.ok(diff.endsWith("git diff 'x$(touch${IFS}owned);y...ideamill-1/result'"), diff);
  assert.doesNotMatch(text, /diff x\$/);
  const plain = writeReport(make(t, { mode: 'improve', from: 'feature/login', branch: 'ideamill-1/result' }));
  assert.match(plain, /git diff feature\/login\.\.\.ideamill-1\/result/);
});

test('if the proved version could not be handed over, no command has a hole in it', (t) => {
  const text = writeReport(make(t, { mode: 'improve', from: 'main', branch: 'ideamill-1/result', verdict: 'Works, with parts missing', works: { problem: 'disk full' } }));
  assert.doesNotMatch(text, /undefined/);
  assert.match(text, /git merge abc/);
});

test('long, multi-line and fake-heading names and titles stay on one line and cannot change the verdict', (t) => {
  const bad = `# Fake: Ready\n\n# Other: Ready\u202e ${'x'.repeat(500)}`;
  const run = make(t, {
    name: bad, pitch: bad, verdict: 'Not working yet', proof: undefined, unproved: bad,
    tickets: [{ id: 'T1', title: bad, status: 'aside', reason: 'r', notes: [] }],
  });
  const first = page(writeReport(run, { paused: bad }));
  assert.deepEqual([...first.matchAll(/^# .*$/gm)].length, 1);
  assert.match(first.split('\n')[0], /: Not working yet$/);
  assert.doesNotMatch(first, /\u202e|^\s*(- )?#+ (Fake|Other)/m);
  assert.ok(first.split('\n').every((line) => line.length < 300));
});

test('if the page cannot be put together, the verdict and the reason are still written', (t) => {
  const run = make(t, { tickets: null });
  const text = writeReport(run, { paused: 'Stopped.' });
  assert.match(text, /^# Greeter: Ready\n[^]*Stopped\./);
  assert.equal(fs.readFileSync(path.join(run.dir, '.ideamill/report.md'), 'utf8'), `${text}\n`);
});
