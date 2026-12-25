import fs from 'node:fs';
import path from 'node:path';
import { run as exec, safeEnv } from './proc.js';

// Agents write files in these repositories, so nothing in them may run by itself or change who commits.
// The owner's own settings must not change what the commands below do, either.
const SAFE = ['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'commit.gpgsign=false', 'tag.gpgsign=false', 'log.showSignature=false', 'merge.ff=true']
  .flatMap((setting) => ['-c', setting]);
// Shows every change, whatever a .gitattributes file or a custom diff tool would hide.
const PLAIN = ['--text', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames'];

/** `trunk` is the branch finished tickets land on. */
export function createGit(dir, { worktrees, signal, trunk = 'main', runId = 'run' } = {}) {
  let identity = null;
  // Named after the run, so it can never be a branch the owner made.
  const branchOf = (id) => `ideamill-${runId}/${id}`;

  async function raw(args, { cwd = dir, env, maxOutput } = {}) {
    if (!identity && args[0] !== 'init') await findIdentity();
    return exec('git', [...SAFE, ...(identity ?? []), ...args], { cwd, env, signal, maxOutput });
  }

  async function run(args, options) {
    const r = await raw(args, options);
    if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || r.stdout).trim().slice(-2000)}`);
    return r.stdout;
  }

  async function findIdentity() {
    const known = (await exec('git', ['config', 'user.email'], { cwd: dir, signal })).stdout.trim();
    identity = known ? [] : ['-c', 'user.name=ideamill', '-c', 'user.email=ideamill@localhost'];
  }

  const git = {
    dir,
    trunk,
    run,
    branchOf,

    /** The line that shows a ticket has landed. It names the run, because every run has a T1. */
    mark: (id) => `Ticket: ${id} (${runId})`,

    /** Whether the folder is the top of its repository, or null if it is not in one. */
    async isTop() {
      const top = await raw(['rev-parse', '--show-toplevel']);
      return top.code === 0 ? fs.realpathSync(top.stdout.trim()) === fs.realpathSync(dir) : null;
    },

    /** Starts the trunk from what the owner has committed by now. Returns the branch they are on. */
    async startTrunk() {
      if ((await raw(['rev-parse', '-q', '--verify', 'HEAD'])).code !== 0) return null;
      await run(['branch', '-f', trunk]);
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
      const merging = (await raw(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd })).code === 0;
      if (!merging && (await raw(['diff', '--cached', '--quiet'], { cwd })).code === 0) return false;
      await run(['commit', '-q', '-m', message], { cwd });
      return true;
    },

    treeOf: (id) => path.join(worktrees, id),

    /** Names the exact files on the trunk, however they got there. */
    trunkTree: async () => (await run(['rev-parse', '--verify', `${trunk}^{tree}`])).trim(),

    /** A fresh, separate copy of the trunk, or of `from`. Any earlier try at it is thrown away. */
    async addWorktree(id, from = trunk) {
      if (!identity) await findIdentity();
      const tree = git.treeOf(id);
      await git.removeWorktree(id);
      await run(['worktree', 'add', '-q', '-f', '-f', '-B', branchOf(id), tree, from]);
      return tree;
    },

    /** Every commit message up to `commit`. */
    messages: async (commit) => (await run(['log', commit, '-F', '--grep=Ticket: ', '--format=%B'])).split('\n').map((line) => line.trim()),

    /**
     * Moves a branch of ours to a commit, or removes it when there is no commit. `last` is where we left it: if it
     * is anywhere else, the owner has worked on it, and it stays as it is. Says whether it is where it was asked to be.
     */
    async point(branch, commit, last) {
      const now = (await raw(['rev-parse', '-q', '--verify', `refs/heads/${branch}`])).stdout.trim() || undefined;
      if (now === commit) return true;
      if (now && now !== last) return false;
      const { code } = await raw(commit ? ['branch', '-f', branch, commit] : ['branch', '-q', '-D', branch]);
      return code === 0; // git refuses while someone has the branch open
    },

    /** The files of a commit as a plain folder with no tie to git. `index` is a scratch file, so the owner's is not used. */
    async copy(commit, folder, index) {
      const env = { ...safeEnv(), GIT_INDEX_FILE: index };
      try {
        await run(['read-tree', commit], { env });
        await run(['checkout-index', '-a', '-f', `--prefix=${folder}/`], { env });
      } finally {
        fs.rmSync(index, { force: true });
      }
    },

    /** Picks a ticket up where it was left, minus anything half-written. */
    async resumeWorktree(id) {
      const tree = git.treeOf(id);
      if (!fs.existsSync(path.join(tree, '.git')) || (await raw(['rev-parse', 'HEAD'], { cwd: tree })).code !== 0) return null;
      fs.rmSync(path.join((await run(['rev-parse', '--absolute-git-dir'], { cwd: tree })).trim(), 'index.lock'), { force: true });
      await git.tidy(tree);
      return tree;
    },

    async removeWorktree(id) {
      const tree = git.treeOf(id);
      await raw(['worktree', 'remove', '--force', '--force', tree]);
      fs.rmSync(tree, { recursive: true, force: true });
    },

    /** Brings a ticket's folder up to date with the trunk. On a collision the markers are left in the files. */
    async updateFromTrunk(cwd) {
      if ((await raw(['merge-base', '--is-ancestor', trunk, 'HEAD'], { cwd })).code === 0) return { moved: false, conflicts: [] };
      const merge = await raw(['merge', '-q', '--no-ff', '--no-edit', trunk], { cwd });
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
      const messages = await run(['log', trunk, '-F', `--grep=${git.mark(id)}`, '--format=%B']); // not git trailers: GitHub may add lines after ours
      return messages.split('\n').some((line) => line.trim() === git.mark(id));
    },

    /** What a folder changed compared with where it left the trunk. */
    async changes(cwd) {
      const out = await run(['diff', '--name-status', ...PLAIN, '-z', `${trunk}...HEAD`], { cwd });
      const parts = out.split('\0').filter(Boolean);
      return Array.from({ length: parts.length / 2 }, (_, i) => ({ status: parts[i * 2], file: parts[i * 2 + 1] }));
    },

    async addedLines(cwd, files) {
      if (!files.length) return [];
      const out = await run(['diff', '-U0', ...PLAIN, `${trunk}...HEAD`, '--', ...files], { cwd, maxOutput: 256 * 1024 * 1024 }); // a secret can be anywhere in it
      return out.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++ ')).map((l) => l.slice(1));
    },

    /** A file as it was on the trunk when this folder left it, or '' if it was not there. */
    async before(cwd, file) {
      const base = (await run(['merge-base', trunk, 'HEAD'], { cwd })).trim();
      const r = await raw(['show', `${base}:${file}`], { cwd });
      return r.code === 0 ? r.stdout : '';
    },

    /** Throws away anything not committed, but keeps ignored files such as installed packages. */
    async tidy(cwd) {
      await run(['reset', '-q', '--hard', 'HEAD'], { cwd });
      await run(['clean', '-fdq'], { cwd });
    },

    /** Leaves only what is committed, as anyone else would get it. Returns the ignored files that went, apart from packages. */
    async bare(cwd) {
      const ignored = await run(['ls-files', '-o', '-i', '--exclude-standard', '--directory'], { cwd });
      await run(['clean', '-ffdxq'], { cwd });
      return ignored.split('\n').filter((f) => f && !f.startsWith('node_modules'));
    },
  };
  return git;
}
