import { setTimeout as sleep } from 'node:timers/promises';
import { ownerEnv, run as exec } from './proc.js';
import { saveRun } from './store.js';

export const NEEDS_HUMAN = 'needs-human';

/** Everything on this computer: tickets stay in the saved run, and work lands straight on main. */
function localHost({ git }) {
  return {
    kind: 'local',
    async prepare() {},
    async sync() {},
    async openIssues() {},
    land: (ticket, title, body) => git.land(ticket.id, title, body),
    async setAside() {},
    checks: async () => 'none',
    async release(tag) {
      if (!(await git.run(['tag', '--list', tag])).trim()) await git.run(['tag', '-a', tag, '-m', tag, 'main']);
      return null;
    },
  };
}

/** A private repository, an issue per ticket, a pull request per issue. Uses the owner's own `gh` sign-in. */
function githubHost({ run, git, signal, ghBin = 'gh', env = ownerEnv(), retryMs = 5000 }) {
  const attempt = (args, input) => exec(ghBin, args, { cwd: run.dir, env, input, signal });
  async function gh(args, input) {
    const r = await attempt(args, input);
    if (r.code !== 0) throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${(r.stderr || r.stdout).trim()}`);
    return r.stdout.trim();
  }
  const signedIn = ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential'];
  const remote = (args) => git.run([...signedIn, ...args], { env });
  const makeLabel = () => gh(['label', 'create', NEEDS_HUMAN, '--force', '--color', 'D93F0B', '--description', 'ideamill could not finish this']);
  const numberIn = (url) => Number(url.match(/\/(\d+)\s*$/)[1]);

  const host = {
    kind: 'github',

    async prepare() {
      if (run.repo) {
        await makeLabel(); // a stop may have come before it was made, and nothing can be set aside without it
        return host.sync();
      }
      if (!(await git.run(['remote'])).split('\n').includes('origin')) await create();
      if (!(await remote(['ls-remote', '--heads', 'origin', 'main'])).trim()) await remote(['push', '-q', '-u', 'origin', 'main']);
      const { nameWithOwner, url } = JSON.parse(await gh(['repo', 'view', '--json', 'nameWithOwner,url']));
      run.repo = { name: nameWithOwner, url };
      saveRun(run);
      await makeLabel();
    },

    /** Brings main here up to date with main on GitHub. */
    async sync() {
      // The owner is on another branch: move main alone, and leave theirs and their files as they are.
      if ((await git.run(['branch', '--show-current'])).trim() !== 'main') return void (await remote(['fetch', '-q', 'origin', 'main:main']));
      await remote(['fetch', '-q', 'origin', 'main']);
      try {
        await git.run(['merge', '-q', '--no-edit', 'origin/main']); // the owner may have commits of their own on main
      } catch (e) {
        await git.run(['merge', '--abort']).catch(() => {}); // never leave them in the middle of a merge
        throw e;
      }
    },

    async openIssues(tickets) {
      const numbers = () => new Map(tickets.map((t) => [t.id, t.issue]));
      for (const t of tickets) {
        if (t.issue) continue;
        const blockers = t.blockedBy.map((b) => numbers().get(b)).filter(Boolean);
        const body = [
          `## What to build\n\n${t.what}`,
          `## Acceptance criteria\n\n${t.criteria.map((c) => `- [ ] ${c}`).join('\n')}`,
          ...(blockers.length ? [`## Blocked by\n\n${blockers.map((n) => `- #${n}`).join('\n')}`] : []),
        ].join('\n\n');
        t.issue = numberIn(await gh(['issue', 'create', '--title', t.title, '--body-file', '-'], body));
        saveRun(run);
      }
    },

    async land(ticket, title, body) {
      const branch = git.branchOf(ticket.id);
      // Only the finished result is pushed, so nothing from a failed attempt ever leaves this computer.
      const commit = await git.squash(ticket.id, title, body);
      await remote(['push', '-q', '--force', 'origin', `${commit}:refs/heads/${branch}`]);

      const open = JSON.parse(await gh(['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number']));
      const text = ticket.issue ? `Closes #${ticket.issue}\n\n${body}` : body;
      ticket.pr = open[0]?.number ?? numberIn(await gh(['pr', 'create', '--base', 'main', '--head', branch, '--title', title, '--body-file', '-'], text));
      saveRun(run);

      let last;
      for (let tries = 0; tries < 6; tries += 1) {
        last = await attempt(['pr', 'merge', String(ticket.pr), '--squash', '--subject', title, '--body', `${body}\n\n${git.mark(ticket.id)}`]);
        await host.sync();
        if (await git.hasLanded(ticket.id)) return; // trust what is on main, not what the command said
        await sleep(retryMs);
      }
      throw new Error(`Pull request #${ticket.pr} would not merge: ${last.stderr.trim()}`);
    },

    async setAside(ticket) {
      if (!ticket.issue) return;
      await gh(['issue', 'comment', String(ticket.issue), '--body-file', '-'], `ideamill set this aside.\n\n${ticket.reason}`);
      await gh(['issue', 'edit', String(ticket.issue), '--add-label', NEEDS_HUMAN]);
    },

    /** Waits for the automated checks on main: 'passed', 'failed' or 'none'. */
    async checks() {
      const commit = (await git.run(['rev-parse', 'main'])).trim();
      for (let polls = 0; polls < 240; polls += 1) {
        const runs = JSON.parse(await gh(['run', 'list', '--commit', commit, '--json', 'status,conclusion']));
        if (!runs.length && polls >= 12) return 'none';
        if (runs.length && runs.every((r) => r.status === 'completed')) {
          return runs.every((r) => ['success', 'skipped', 'neutral'].includes(r.conclusion)) ? 'passed' : 'failed';
        }
        await sleep(retryMs);
      }
      return 'failed';
    },

    async release(tag, notes) {
      const made = await attempt(['release', 'view', tag, '--json', 'url']);
      if (made.code === 0) return JSON.parse(made.stdout).url;
      return gh(['release', 'create', tag, '--target', 'main', '--title', tag, '--notes-file', '-'], notes);
    },
  };

  async function create() {
    const wanted = run.options.hostName;
    for (let n = 1; n <= 9; n += 1) {
      const name = n === 1 ? wanted : `${wanted}-${n}`;
      const r = await attempt(['repo', 'create', name, '--private', '--source', run.dir, '--remote', 'origin', '--push']);
      if (r.code === 0) return;
      if (!/already exists/i.test(r.stderr)) throw new Error(`Could not create the GitHub repository: ${r.stderr.trim()}`);
    }
    throw new Error(`You already have repositories called ${wanted} to ${wanted}-9. Start again with --name.`);
  }

  return host;
}

export const createHost = (kind, ctx) => (kind === 'github' ? githubHost(ctx) : localHost(ctx));
