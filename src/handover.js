// Gives the person the last version that works when the work after it does not.
import fs from 'node:fs';
import path from 'node:path';
import { createGit } from './git.js';
import { paths, saveRun } from './store.js';

/**
 * Sets `run.works` when the trunk is no longer the proved version: a plain copy in `.ideamill/works/` and,
 * for an existing project, a branch. Needs no agent and no signal, so it also works after a stop, and it
 * can be run again. The trunk is never touched.
 */
export async function handOver(run) {
  if (!run.proof) return;
  const git = createGit(run.dir, { trunk: run.branch, runId: run.id.split('-').at(-1) });
  const { root } = paths(run.dir);
  const copy = path.join(root, 'works');
  const branch = git.branchOf('works');
  fs.rmSync(copy, { recursive: true, force: true });
  delete run.works;

  const { commit } = run.proof;
  try {
    if (run.proof.tree === (await git.trunkTree())) {
      if (await git.point(branch, undefined, run.placed)) delete run.placed;
    } else {
      run.works = { commit };
      const landed = await git.messages(commit);
      run.works.removed = run.tickets.filter((t) => t.status === 'done' && !t.settled && !landed.includes(git.mark(t.id))).map((t) => t.id);
      if (run.mode === 'improve') {
        if (await git.point(branch, commit, run.placed)) {
          run.works.branch = branch;
          run.placed = commit;
        }
      }
      await git.copy(commit, copy, path.join(root, 'works.index'));
      run.works.dir = copy;
    }
  } catch (e) {
    fs.rmSync(copy, { recursive: true, force: true }); // half a copy is worse than none
    run.works = { commit, ...run.works, problem: e.message };
  }
  saveRun(run);
}
