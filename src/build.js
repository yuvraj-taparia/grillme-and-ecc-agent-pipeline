import { AgentFailed } from './errors.js';
import { readScripts, runGates, touchedChecks } from './gates.js';
import { frontier, parkDependents } from './plan.js';
import { saveRun } from './store.js';
import { together } from './together.js';
import { data, listDecisions } from './words.js';

const MAX_ATTEMPTS = 3;
const MAX_COLLISIONS = 3;
const PREFIX = { scaffold: 'feat', feature: 'feat', bug: 'fix', fix: 'fix', chore: 'chore', docs: 'docs' };

/** Builds every ticket that can be built, several at a time. Returns when nothing more can start. */
export async function buildAll(ctx) {
  const { run, git, host, say, parallel = 3 } = ctx;
  await host.sync();
  for (const t of run.tickets) if (t.status === 'building') t.status = 'todo';

  const active = new Map();
  let halted = null;
  for (;;) {
    for (const t of parkDependents(run.tickets)) {
      await setAside(ctx, t, t.reason).catch((e) => (halted ??= e)); // others may still be working, so do not leave yet
    }
    if (!halted) {
      for (const t of frontier(run.tickets).slice(0, parallel - active.size)) {
        t.status = 'building';
        say(`${t.id} started: ${t.title}`);
        const work = buildTicket(ctx, t)
          .catch((e) => {
            t.status = 'todo';
            halted ??= e;
          })
          .finally(() => active.delete(t.id));
        active.set(t.id, work);
      }
      saveRun(run);
    }
    if (!active.size) break;
    await Promise.race(active.values());
  }
  saveRun(run);
  if (halted) throw halted;
  for (const t of run.tickets) if (t.status === 'done') await git.forget(t.id);
}

async function setAside({ run, host, say }, ticket, reason) {
  ticket.status = 'aside';
  ticket.reason = reason;
  saveRun(run);
  say(`${ticket.id} set aside: ${reason.split('\n')[0]}`);
  await host.setAside(ticket);
}

async function buildTicket(ctx, ticket) {
  const { run, agent, git, say } = ctx;
  if (await git.hasLanded(ticket.id)) return finish(ctx, ticket);

  let leave = null; // set while it is this ticket's turn to land
  let cwd = await git.resumeWorktree(ticket.id);
  if (!cwd) {
    cwd = await git.addWorktree(ticket.id);
    Object.assign(ticket, { attempts: 0, collisions: 0, history: [] });
  }

  try {
    if (ticket.history.at(-1)?.kind === 'collision') {
      leave = await takeTurn(ctx, 'landing');
      await git.updateFromTrunk(cwd); // tidying up after the stop took the markers away, so bring them back
    }
    while (ticket.attempts < MAX_ATTEMPTS && ticket.collisions < MAX_COLLISIONS) {
      const problem = await tryOnce();
      if (!problem) return finish(ctx, ticket);
      ticket.history.push(problem);
      ticket[problem.kind === 'collision' ? 'collisions' : 'attempts'] += 1;
      saveRun(run);
      say(`${ticket.id} sent back (${problem.kind}): ${problem.detail.split('\n')[0].slice(0, 160)}`);
    }
  } finally {
    leave?.();
  }
  await setAside(ctx, ticket, `It failed ${ticket.history.length} times. The last problem:\n\n${ticket.history.at(-1).detail}`);

  /** One go at the ticket. Returns what went wrong, or null once it has landed. */
  async function tryOnce() {
    const last = ticket.history.at(-1);
    let report;
    try {
      report = await agent.call(whoFor(ticket, last), brief(run, ticket), { cwd, label: ticket.id });
    } catch (e) {
      if (!(e instanceof AgentFailed)) throw e;
      ctx.fixtures?.(cwd);
      await git.commitAll(cwd, `${ticket.id}: unfinished`); // keep what there is for the next try
      return { kind: 'gave up', detail: e.message };
    }
    ctx.fixtures?.(cwd);
    await git.commitAll(cwd, `${ticket.id}: ${report.summary.split('\n')[0].slice(0, 100)}`);
    if (!(await git.changes(cwd)).length) return { kind: 'checks', detail: 'Nothing was changed.' };

    const checked = await check();
    if (checked) return checked;
    const reviewed = ticket.kind === 'docs' ? null : await review();
    if (reviewed) return reviewed;

    leave ??= await takeTurn(ctx, 'landing');
    const collided = await land(report);
    // After a collision it keeps its turn, or others could land first every time and it would never get in.
    if (collided?.kind !== 'collision') leave = leave();
    return collided;
  }

  async function check() {
    // One ticket at a time: checks competing for the computer run into time limits, and good work fails.
    const next = await takeTurn(ctx, 'checking');
    const { ok, failures } = await runGates({ git, cwd, ticket, locked: run.locked, signal: ctx.signal }).finally(next);
    return ok ? null : { kind: 'checks', detail: failures.map((f) => `### ${f.gate}\n${f.detail}`).join('\n\n') };
  }

  async function review() {
    const touched = await touchedChecks(git, cwd);
    const warning = touched.length
      ? `\n\nThis changed old tests or check settings. Read each of these changes. If one was weakened to let the work through, that is \`high\`: ${touched.join(', ')}`
      : '';
    const job = (instruction) => `${instruction}\n\nThe change is \`git diff ${run.branch}...HEAD\` in this folder.${warning}\n\n${ticketText(ticket)}\n\n${data('spec', run.spec)}`;
    const jobs = [
      ['reviewer', job('Your axis is **Spec**.')],
      ['reviewer', job('Your axis is **Standards**.')],
      ...(ticket.sensitive ? [['security', job('Review this one change.')]] : []),
    ];
    let reports;
    try {
      reports = await together(jobs.map(([role, task]) => agent.insist(role, task, { cwd, label: ticket.id })));
    } catch (e) {
      if (!(e instanceof AgentFailed)) throw e;
      return { kind: 'review', detail: `The review could not be completed, so this cannot go in: ${e.message} Make the change smaller if you can.` };
    }
    const found = reports.flatMap((r) => r.findings);
    const line = (f) => `[${f.severity}] ${f.where}: ${f.problem} Fix: ${f.fix}`;
    ticket.notes = found.filter((f) => f.severity !== 'high').map(line);
    const serious = found.filter((f) => f.severity === 'high').map(line);
    return serious.length ? { kind: 'review', detail: serious.join('\n') } : null;
  }

  /** Only one ticket lands at a time, and it is checked again if anything else landed since. */
  async function land(report) {
    const { moved, conflicts } = await git.updateFromTrunk(cwd);
    if (conflicts.length) {
      return { kind: 'collision', detail: `Someone else changed the same lines. Sort out the markers in: ${conflicts.join(', ')}` };
    }
    if (moved) {
      const broken = await check();
      if (broken) return { ...broken, detail: `This worked alone, but not together with what landed since.\n\n${broken.detail}` };
    }
    const title = `${PREFIX[ticket.kind]}: ${ticket.title.split('\n')[0]}`;
    const notes = ticket.notes.length ? `\n\nLeft for later:\n${ticket.notes.map((n) => `- ${n}`).join('\n')}` : '';
    const cause = report.root_cause ? `\n\nCause: ${report.root_cause}` : '';
    // "Ticket: …" on a line of its own is how landed work is recognised, so no agent may write one.
    await ctx.host.land(ticket, title, `${report.summary}${cause}${notes}`.replace(/^\s*Ticket:/gm, 'Ticket'));
    return null;
  }
}

function finish({ run, say }, ticket) {
  if (ticket.kind === 'scaffold') run.locked = readScripts(run.dir);
  ticket.status = 'done';
  saveRun(run);
  say(`${ticket.id} done: ${ticket.title}`);
}

/** Waits for this ticket's turn at something only one may do. Returns what to call to let the next one go. */
async function takeTurn(ctx, what) {
  ctx.turns ??= {};
  let leave;
  const before = ctx.turns[what];
  ctx.turns[what] = new Promise((ok) => (leave = ok));
  await before;
  return leave;
}

function whoFor(ticket, last) {
  if (ticket.kind === 'docs') return 'writer';
  if (last) return last.kind === 'review' ? 'builder' : 'debugger';
  return ['bug', 'fix'].includes(ticket.kind) ? 'debugger' : 'builder';
}

const ticketText = (t) =>
  [`# ${t.id}: ${t.title}`, t.what, `Test through: ${t.testThrough}`, `Criteria:\n${t.criteria.map((c) => `- ${c}`).join('\n')}`].join('\n\n');

function brief(run, ticket) {
  const built = run.tickets.filter((t) => t.status === 'done').map((t) => `- ${t.title}`);
  const parts = [
    data('spec', run.spec),
    data('decisions', listDecisions(run.decisions)),
    run.mode === 'improve'
      ? `This project already exists. Read it first and keep to its own ways. Its checks, which are locked: ${['typecheck', 'lint', 'test', 'build'].filter((s) => run.locked[s]).map((s) => `npm run ${s}`).join(', ')}.\n\nFinished so far this time:\n${built.join('\n') || 'Nothing yet.'}`
      : `Already built:\n${built.join('\n') || 'Nothing yet. You are starting from an empty folder.'}`,
    `Your job:\n\n${ticketText(ticket)}`,
  ];
  if (ticket.history.length) {
    const tries = ticket.history.map((h, i) => `## Try ${i + 1}: ${h.kind}\n\n${h.detail}`);
    parts.push(`This was tried before. The work so far is in this folder. What went wrong, latest last:\n\n${data('earlier tries', tries.join('\n\n'))}`);
  }
  return parts.join('\n\n');
}
