import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createGit } from '../src/git.js';
import { tmp, write } from './helpers.js';

async function repo(t) {
  const home = tmp(t);
  const dir = path.join(home, 'app');
  write(dir, { 'a.txt': 'one\n' });
  const git = createGit(dir, { worktrees: path.join(home, 'trees') });
  await git.init();
  await git.commitAll(dir, 'start');
  return { dir, git };
}

test('a ticket lands on main as one commit carrying its id', async (t) => {
  const { dir, git } = await repo(t);
  const tree = await git.addWorktree('T1');
  write(tree, { 'b.txt': 'two\n' });
  assert.equal(await git.commitAll(tree, 'wip 1'), true);
  write(tree, { 'b.txt': 'three\n' });
  await git.commitAll(tree, 'wip 2');
  assert.equal(await git.hasLanded('T1'), false);
  await git.land('T1', 'Add b');
  assert.equal(await git.hasLanded('T1'), true);
  assert.equal(await git.hasLanded('T'), false);
  assert.equal(fs.readFileSync(path.join(dir, 'b.txt'), 'utf8'), 'three\n');
  assert.equal((await git.run(['rev-list', '--count', 'main'])).trim(), '2');
});

test('nothing to commit is reported, not an error', async (t) => {
  const { git } = await repo(t);
  assert.equal(await git.commitAll(await git.addWorktree('T1'), 'x'), false);
});

test('starting a ticket again begins from a clean copy of main', async (t) => {
  const { git } = await repo(t);
  const first = await git.addWorktree('T1');
  write(first, { 'junk.txt': 'x' });
  await git.commitAll(first, 'junk');
  const again = await git.addWorktree('T1');
  assert.equal(again, first);
  assert.equal(fs.existsSync(path.join(again, 'junk.txt')), false);
});

test('collisions are reported with the files left for someone to fix', async (t) => {
  const { git } = await repo(t);
  const [one, two] = [await git.addWorktree('T1'), await git.addWorktree('T2')];
  write(one, { 'a.txt': 'left\n' });
  write(two, { 'a.txt': 'right\n' });
  await git.commitAll(one, 'left');
  await git.commitAll(two, 'right');
  await git.land('T1', 'left');
  assert.deepEqual(await git.updateFromTrunk(two), { moved: true, conflicts: ['a.txt'] });
  assert.match(fs.readFileSync(path.join(two, 'a.txt'), 'utf8'), /<<<<<<<.*left/s);
  write(two, { 'a.txt': 'left right\n' });
  await git.commitAll(two, 'both');
  assert.deepEqual(await git.updateFromTrunk(two), { moved: false, conflicts: [] });
  await git.land('T2', 'right');
  assert.equal(await git.hasLanded('T2'), true);
});

test('hooks written by an agent never run', async (t) => {
  const { dir, git } = await repo(t);
  write(dir, { 'hooks/pre-commit': '#!/bin/sh\ntouch HOOKED\n', 'c.txt': 'c' });
  fs.chmodSync(path.join(dir, 'hooks/pre-commit'), 0o755);
  await git.run(['config', 'core.hooksPath', 'hooks']);
  await git.commitAll(dir, 'c');
  assert.equal(fs.existsSync(path.join(dir, 'HOOKED')), false);
});
