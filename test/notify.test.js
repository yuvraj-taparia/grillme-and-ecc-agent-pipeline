import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createNotifier } from '../src/notify.js';
import { standInNotifier, tmp } from './helpers.js';

function setup(t, platform, { install = true, mode, timeoutMs } = {}) {
  const home = tmp(t);
  const file = path.join(home, 'notes.jsonl');
  if (install) standInNotifier(home);
  const env = { PATH: home, FAKE_NOTES: file, FAKE_NOTIFY: mode };
  const notes = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse) : []);
  return { home, notes, notify: createNotifier({ platform, env, timeoutMs }) };
}

const NASTY = '-rf "a" \'b\' $(touch pwned) `touch pwned`; $HOME';

test('on Linux the words follow "--", so none can be an option or a command', async (t) => {
  const { home, notes, notify } = setup(t, 'linux');
  await notify(NASTY, 'Ready');
  assert.deepEqual(notes(), [['--', NASTY, 'Ready']]);
  assert.equal(fs.existsSync(path.join(home, 'pwned')), false);
});

test('on Linux the message is not read as markup or escapes', async (t) => {
  const { notes, notify } = setup(t, 'linux');
  await notify('name', 'a <b>bold</b> & C:\\new');
  assert.equal(notes()[0][2], 'a &lt;b&gt;bold&lt;/b&gt; &amp; C:\\\\new');
});

test('on macOS the words are arguments, never part of the script', async (t) => {
  const { notes, notify } = setup(t, 'darwin');
  await notify(NASTY, 'say "hi" \\ <now>');
  const [args] = notes();
  assert.deepEqual(args, ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title (item 2 of argv)', '-e', 'end run', '--', 'say "hi" \\ <now>', NASTY]);
});

test('long or many-lined text is cut to one line of at most 200 characters', async (t) => {
  const { notes, notify } = setup(t, 'linux');
  await notify(`two\nlines\0${'x'.repeat(500)}`, '🎉'.repeat(500));
  const [, title, text] = notes()[0];
  assert.match(title, /^two lines x+…$/);
  assert.equal([...title].length, 200);
  assert.equal(text, `${'🎉'.repeat(199)}…`);
});

test('a command that is missing, fails or hangs is ignored', async (t) => {
  await setup(t, 'linux', { install: false }).notify('a', 'b');
  const failing = setup(t, 'linux', { mode: 'fail' });
  await failing.notify('a', 'b');
  assert.equal(failing.notes().length, 1);
  const hanging = setup(t, 'linux', { mode: 'hang', timeoutMs: 1500 });
  const began = Date.now();
  await hanging.notify('a', 'b');
  assert.ok(Date.now() - began < 5000);
});

test('other systems are left alone', async (t) => {
  const { notes, notify } = setup(t, 'win32');
  await notify('a', 'b');
  assert.deepEqual(notes(), []);
});
