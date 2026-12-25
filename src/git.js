import fs from 'node:fs';
import path from 'node:path';
import { run as exec } from './proc.js';

// Agents write files in these repositories, so nothing in them may run by itself or change who commits.
const SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'core.fsmonitor=false'];

export const branchOf = (id) => `ticket/${id}`;

export function createGit(dir, { worktrees, signal } = {}) {
  let identity = null;

  async function raw(args, { cwd = dir, env } = {}) {
    return exec('git', [...SAFE, ...(identity ?? []), ...args], { cwd, env, signal });
  }

  async function run(args, options) {
    const r = await raw(args, options);
    if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || r.stdout).trim().slice(-2000)}`);
    return r.stdout;
  }

  async function findIdentity() {
    const known = (await raw(['config', 'user.email'])).stdout.trim();
    identity = known ? [] : ['-c', 'user.name=ideamill', '-c', 'user.email=ideamill@localhost'];
  }

  const git = {
    dir,
    run,

    async init() {
      if (!fs.existsSync(path.join(dir, '.git'))) await run(['init', '-q', '-b', 'main']);
      await findIdentity();
    },

    /** Commits everything in a folder. Returns false if there was nothing to commit. */
    async commitAll(cwd, message) {
      if (!identity) await findIdentity();
      await run(['add', '-A'], { cwd });
      if ((await raw(['diff', '--cached', '--quiet'], { cwd })).code === 0) return false;
      await run(['commit', '-q', '-m', message], { cwd });
      return true;
    },

    treeOf: (id) => path.join(worktrees, id),

    /** A fresh, separate copy of main for one ticket. Any earlier try at it is thrown away. */
    async addWorktree(id) {
      if (!identity) await findIdentity();
      const tree = git.treeOf(id);
      await git.removeWorktree(id);
      await run(['worktree', 'add', '-q', '-B', branchOf(id), tree, 'main']);
      return tree;
    },

    /** Picks a ticket up where it was left, minus anything half-written. */
    async resumeWorktree(id) {
      const tree = git.treeOf(id);
      if (!fs.existsSync(path.join(tree, '.git')) || (await raw(['rev-parse', 'HEAD'], { cwd: tree })).code !== 0) return null;
      await git.tidy(tree);
      return tree;
    },

    async removeWorktree(id) {
      const tree = git.treeOf(id);
      await raw(['worktree', 'remove', '--force', tree]);
      fs.rmSync(tree, { recursive: true, force: true });
      await raw(['worktree', 'prune']);
    },

    /** Brings a ticket's folder up to date with main. On a collision the markers are left in the files. */
    async updateFromMain(cwd) {
      if ((await raw(['merge-base', '--is-ancestor', 'main', 'HEAD'], { cwd })).code === 0) return { moved: false, conflicts: [] };
      const merge = await raw(['merge', '-q', '--no-edit', 'main'], { cwd });
      if (merge.code === 0) return { moved: true, conflicts: [] };
      const conflicts = (await run(['diff', '--name-only', '--diff-filter=U'], { cwd })).trim().split('\n').filter(Boolean);
      if (!conflicts.length) throw new Error(`git merge failed: ${(merge.stderr || merge.stdout).trim()}`);
      return { moved: true, conflicts };
    },

    /** One tidy commit holding a ticket's whole result. The branch must already contain main. */
    async squash(id, title, body = '') {
      const branch = branchOf(id);
      await run(['merge-base', '--is-ancestor', 'main', branch]);
      const message = `${title}\n\n${body ? `${body}\n\n` : ''}Ticket: ${id}`;
      const commit = await run(['commit-tree', `${branch}^{tree}`, '-p', 'main', '-m', message]);
      return commit.trim();
    },

    async land(id, title, body) {
      await run(['merge', '-q', '--ff-only', await git.squash(id, title, body)]);
    },

    async hasLanded(id) {
      const messages = await run(['log', 'main', '--format=%B']); // not git trailers: GitHub may add lines after ours
      return messages.split('\n').some((line) => line.trim() === `Ticket: ${id}`);
    },

    /** What a folder changed compared with where it left main. */
    async changes(cwd) {
      const out = await run(['diff', '--name-status', '--no-renames', '-z', 'main...HEAD'], { cwd });
      const parts = out.split('\0').filter(Boolean);
      return Array.from({ length: parts.length / 2 }, (_, i) => ({ status: parts[i * 2], file: parts[i * 2 + 1] }));
    },

    async addedLines(cwd, files) {
      if (!files.length) return [];
      const out = await run(['diff', '-U0', '--no-renames', '--no-color', 'main...HEAD', '--', ...files], { cwd });
      return out.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++ ')).map((l) => l.slice(1));
    },

    /** Throws away anything not committed, but keeps ignored files such as installed packages. */
    async tidy(cwd) {
      await run(['reset', '-q', '--hard', 'HEAD'], { cwd });
      await run(['clean', '-fdq'], { cwd });
    },
  };
  return git;
}
