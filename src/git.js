import fs from 'node:fs';
import path from 'node:path';
import { run as exec } from './proc.js';

// Agents write files in these repositories, so nothing in them may run by itself or change who commits.
const SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'core.fsmonitor=false'];

export const branchOf = (id) => `ticket/${id}`;

/** `trunk` is the branch finished tickets land on. */
export function createGit(dir, { worktrees, signal, trunk = 'main', runId = 'run' } = {}) {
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
    trunk,
    run,

    /** The line that shows a ticket has landed. It names the run, because every run has a T1. */
    mark: (id) => `Ticket: ${id} (${runId})`,

    /** Starts the trunk from what the owner has committed. Returns the branch they are on. */
    async startTrunk() {
      if ((await raw(['rev-parse', '-q', '--verify', 'HEAD'])).code !== 0) return null;
      if ((await raw(['rev-parse', '-q', '--verify', `refs/heads/${trunk}`])).code !== 0) await run(['branch', trunk]);
      return (await run(['branch', '--show-current'])).trim() || (await run(['rev-parse', '--short', 'HEAD'])).trim();
    },

    /** Hides a folder from git here only, without changing the project's own .gitignore. */
    async hide(folder) {
      const file = path.resolve(dir, (await run(['rev-parse', '--git-common-dir'])).trim(), 'info', 'exclude');
      const now = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      if (now.split('\n').includes(folder)) return;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${now}${now && !now.endsWith('\n') ? '\n' : ''}${folder}\n`);
    },

    /** Removes a ticket's folder and branch once nothing needs them. */
    async forget(id) {
      await git.removeWorktree(id);
      await raw(['branch', '-q', '-D', branchOf(id)]);
    },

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

    /** A fresh, separate copy of the trunk for one ticket. Any earlier try at it is thrown away. */
    async addWorktree(id) {
      if (!identity) await findIdentity();
      const tree = git.treeOf(id);
      await git.removeWorktree(id);
      await run(['worktree', 'add', '-q', '-B', branchOf(id), tree, trunk]);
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

    /** Brings a ticket's folder up to date with the trunk. On a collision the markers are left in the files. */
    async updateFromTrunk(cwd) {
      if ((await raw(['merge-base', '--is-ancestor', trunk, 'HEAD'], { cwd })).code === 0) return { moved: false, conflicts: [] };
      const merge = await raw(['merge', '-q', '--no-edit', trunk], { cwd });
      if (merge.code === 0) return { moved: true, conflicts: [] };
      const conflicts = (await run(['diff', '--name-only', '--diff-filter=U'], { cwd })).trim().split('\n').filter(Boolean);
      if (!conflicts.length) throw new Error(`git merge failed: ${(merge.stderr || merge.stdout).trim()}`);
      return { moved: true, conflicts };
    },

    /** One tidy commit holding a ticket's whole result. The branch must already contain the trunk. */
    async squash(id, title, body = '') {
      const branch = branchOf(id);
      await run(['merge-base', '--is-ancestor', trunk, branch]);
      const message = `${title}\n\n${body ? `${body}\n\n` : ''}${git.mark(id)}`;
      const commit = await run(['commit-tree', `${branch}^{tree}`, '-p', trunk, '-m', message]);
      return commit.trim();
    },

    async land(id, title, body) {
      const commit = await git.squash(id, title, body);
      const here = (await raw(['branch', '--show-current'])).stdout.trim();
      if (here === trunk) await run(['merge', '-q', '--ff-only', commit]);
      else await run(['update-ref', `refs/heads/${trunk}`, commit]); // the owner is on another branch; leave their files alone
    },

    async hasLanded(id) {
      const messages = await run(['log', trunk, '--format=%B']); // not git trailers: GitHub may add lines after ours
      return messages.split('\n').some((line) => line.trim() === git.mark(id));
    },

    /** What a folder changed compared with where it left the trunk. */
    async changes(cwd) {
      const out = await run(['diff', '--name-status', '--no-renames', '-z', `${trunk}...HEAD`], { cwd });
      const parts = out.split('\0').filter(Boolean);
      return Array.from({ length: parts.length / 2 }, (_, i) => ({ status: parts[i * 2], file: parts[i * 2 + 1] }));
    },

    async addedLines(cwd, files) {
      if (!files.length) return [];
      const out = await run(['diff', '-U0', '--no-renames', '--no-color', `${trunk}...HEAD`, '--', ...files], { cwd });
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
