import { buildAll } from './build.js';
import { AgentFailed, BudgetExhausted, RunStopped } from './errors.js';
import { runChecks } from './gates.js';
import { mainJobDoc, newTicket, oneLine } from './plan.js';
import { serve } from './serve.js';
import { saveRun } from './store.js';
import { data } from './words.js';

const MAX_REPAIRS = 2; // rounds in a row without a pass
const MAX_SESSIONS = 2; // an unclear answer is asked for once more
const TREE = 'prove';

/**
 * Has the main job performed on the trunk, and repaired while it is broken.
 * True once `run.proof` is for exactly the trunk's tree.
 */
export async function proveMain(ctx, options) {
  const { run, git, host, say } = ctx;
  for (;;) {
    await buildAll(ctx, options); // also finishes a repair that was under way when a run was stopped
    if (!run.tickets.some((t) => t.main && t.status === 'done')) {
      run.unproved = 'No part of the main job could be built.';
      return false;
    }
    const tree = await git.trunkTree();
    if (run.proof?.tree === tree) return passed(run);
    if (run.gaveUpOn === tree) return false; // this very version was already given up on

    const result = await perform(ctx);
    if (result.proof) {
      run.proof = result.proof;
      say('The main job works.');
      return passed(run);
    }
    run.unproved = oneLine(result.why).slice(0, 500);
    run.broken = result.broken;
    saveRun(run);
    say(`The main job was not proved: ${run.unproved.slice(0, 160)}`);
    const gaveUp = run.tickets.some((t) => t.repair && t.status === 'aside');
    // Unclear means there is nothing known to repair.
    if (!result.broken || gaveUp || (run.repairs ?? 0) >= MAX_REPAIRS) return giveUp(ctx);

    run.repairs = (run.repairs ?? 0) + 1;
    const ticket = newTicket({
      id: `B${run.tickets.filter((t) => t.id.startsWith('B')).length + 1}`,
      title: 'Make the main job work',
      kind: result.showsInATest ? 'bug' : 'fix',
      main: true,
      repair: true,
      parts: ['frontend'],
      sensitive: run.tickets.some((t) => t.main && t.sensitive), // it may land after the wider look, so nobody else would check
      severity: 'high',
      what: `The main job does not work.\n\n${result.why}\n\n${mainJobDoc(run.mainJob)}`,
      testThrough: 'the highest place that shows the problem',
      criteria: run.mainJob.map((s) => `${s.do}: you see ${s.see}`),
    });
    run.tickets.push(ticket);
    saveRun(run);
    await host.openIssues([ticket]);
    await buildAll(ctx, options);
    if (ticket.status === 'aside') return giveUp(ctx);
  }
}

async function giveUp({ run, git }) {
  run.gaveUpOn = await git.trunkTree();
  saveRun(run);
  return false;
}

function passed(run) {
  run.repairs = 0;
  delete run.unproved;
  delete run.broken;
  delete run.gaveUpOn;
  saveRun(run);
  return true;
}

/** One proof of the trunk: `{ proof }`, or why not and whether something is known to be broken. */
async function perform({ run, git, agent, signal }) {
  const cwd = await git.addWorktree(TREE);
  let site;
  try {
    let failures = await runChecks(cwd, run.locked, { signal });
    if (failures.length && !signal?.aborted) failures = await runChecks(cwd, run.locked, { signal }); // a check that failed by chance is not a broken product
    if (signal?.aborted) throw new RunStopped();
    if (failures.length) return { broken: true, why: `The product does not pass its own checks.\n\n${failures.map((f) => f.detail).join('\n\n')}` };
    if (run.mode === 'improve' ? run.hasPage : true) {
      try {
        site = await serve({ cwd, signal });
      } catch (e) {
        if (e.halt) throw e;
        return { broken: true, why: `The product does not start. ${e.message}` };
      }
    }
    const job = [
      site ? `The product is running at ${site.url}` : 'The project is in this folder, installed and built.',
      `Perform these steps, in this order:\n\n${data('main job', mainJobDoc(run.mainJob))}`,
    ].join('\n\n');
    const commit = (await git.run(['rev-parse', git.trunk])).trim();
    const tree = await git.trunkTree();

    let why;
    for (let session = 0; session < MAX_SESSIONS; session += 1) {
      const before = site?.visits();
      let answer;
      try {
        answer = await agent.call(site ? 'prover' : 'prover-cli', job, { cwd, label: 'prove', ceiling: 'proof' });
      } catch (e) {
        if (e instanceof BudgetExhausted && session) break; // the first answer was unclear, and stays so
        if (!(e instanceof AgentFailed)) throw e;
        why = e.message;
        continue;
      }
      const visits = site ? site.visits() - before : null;
      const { outcome, reason } = judge(answer, run.mainJob, visits);
      if (outcome === 'passed') return { proof: { commit, tree, visits, steps: answer.steps, at: new Date().toISOString() } };
      if (outcome === 'failed') return { broken: true, why: reason, showsInATest: answer.shows_in_a_test };
      why = reason;
    }
    return { broken: false, why };
  } finally {
    await site?.stop();
    await git.forget(TREE);
  }
}

/** `visits` is what the program counted, or null where there is no page to count them on. */
function judge({ opened, steps, verdict }, mainJob, visits) {
  const unclear = (reason) => ({ outcome: 'unclear', reason });
  if (visits === 0) return unclear('The product was never visited, so nothing was proved.');
  if (!opened) return { outcome: 'failed', reason: `The product did not open. ${verdict}` };
  if (steps.length !== mainJob.length || !mainJob.every((m) => steps.some((s) => s.id === m.id))) return unclear('The answer left out or repeated a step.');
  if (steps.some((s) => !s.saw.trim())) return unclear('The answer did not say what was seen at every step.');
  const failed = steps.filter((s) => !s.passed);
  const nameOf = (id) => {
    const at = mainJob.findIndex((m) => m.id === id);
    return `Step ${at + 1}, "${mainJob[at].do}",`; // the ids mean nothing to whoever reads the report
  };
  if (failed.length) return { outcome: 'failed', reason: failed.map((s) => `${nameOf(s.id)} did not work. Seen: ${s.saw}`).join('\n') };
  return { outcome: 'passed' };
}
