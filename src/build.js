import fs from 'node:fs';
import { designAndStart, expectedCost } from './budget.js';
import { designersOf, makersOf, reviewersOf } from './crew.js';
import { AgentFailed, BudgetExhausted } from './errors.js';
import { readScripts, runGates, touchedChecks } from './gates.js';
import { byValue, frontier, parkDependents } from './plan.js';
import { saveRun } from './store.js';
import { together } from './together.js';
import { data, listDecisions } from './words.js';

const MAX_ATTEMPTS = 3;
const MAX_COLLISIONS = 3;
const PREFIX = { scaffold: 'feat', feature: 'feat', bug: 'fix', fix: 'fix', chore: 'chore', docs: 'docs' };

const PUZZLES = ['packages install', 'typecheck', 'lint', 'test', 'build', 'the app opens'];
const UNCHANGED = 'Nothing was changed.';
const NO_MONEY = 'There was not enough money left for it.';
/** A planned feature the main job does not need. These are what gets left out when money runs short. */
const optional = (t) => !t.main && t.id.startsWith('T');
/** The docs and the essential fixes may use part of the money kept back. Features may not. */
const ceilingFor = (t) => (t.kind === 'docs' || t.repair || (t.id.startsWith('B') && t.severity === 'high') ? 'finishing' : 'building');

/** Builds every ticket that can be built, several at a time. Returns when nothing more can start. */
export async function buildAll(ctx, { mainOnly = false } = {}) {
  const { run, git, host, say, parallel = 3 } = ctx;
  await host.sync();
  await host.openIssues(run.tickets.filter((t) => ['todo', 'building'].includes(t.status))); // any that a stop left without one
  for (const t of run.tickets) if (t.status === 'building') t.status = 'todo';

  const active = new Map();
  let halted = null;
  for (;;) {
    for (const t of parkDependents(run.tickets)) {
      await setAside(ctx, t, t.reason).catch((e) => (halted ??= e)); // others may still be working, so do not leave yet
    }
    if (!halted) {
      let droppedSome = false;
      const order = byValue(run.tickets);
      const ready = frontier(run.tickets).filter((t) => t.main || !mainOnly);
      for (const t of ready.sort((a, b) => order.indexOf(a) - order.indexOf(b))) {
        if (active.size >= parallel) break;
        // A feature does not start past a more valuable one that is still waiting: money might not reach that one.
        if (optional(t) && order.slice(0, order.indexOf(t)).some((x) => optional(x) && x.status === 'todo')) continue;
        if (optional(t) && !affords(ctx, t, active)) {
          // What is running may turn out cheaper than expected, so look again once it has finished.
          if (!active.size) {
            await dropForMoney(ctx, t).catch((e) => (halted ??= e));
            droppedSome = true;
          }
          break;
        }
        t.status = 'building';
        say(`${t.id} started: ${t.title}`);
        const ahead = () => [...active.values()].filter((a) => order.indexOf(a.ticket) < order.indexOf(t)).map((a) => a.work);
        const entry = { ticket: t, from: t.cost ?? 0, expected: expectedCost(run.tickets, t) };
        entry.work = buildTicket(ctx, t, ahead)
          .catch(async (e) => {
            // Once something has landed, running out costs this ticket and not the run.
            if (e instanceof BudgetExhausted && run.tickets.some((x) => x.status === 'done')) return dropForMoney(ctx, t);
            t.status = 'todo';
            throw e;
          })
          .catch((e) => {
            halted ??= e;
          })
          .finally(() => active.delete(t.id));
        active.set(t.id, entry);
      }
      saveRun(run);
      if (droppedSome) continue;
    }
    if (!active.size) break;
    await Promise.race([...active.values()].map((a) => a.work));
  }
  saveRun(run);
  if (halted) throw halted;
  for (const t of run.tickets) if (t.status === 'done') await git.forget(t.id);
}

export async function setAside({ run, host, say }, ticket, reason) {
  ticket.status = 'aside';
  ticket.reason = reason;
  saveRun(run);
  say(`${ticket.id} set aside: ${reason.split('\n')[0]}`);
  await host.setAside(ticket);
}

/** Whether there is building money for this after what running tickets are still expected to use. */
function affords({ run, budget }, ticket, active) {
  if (!budget) return true; // no purse, nothing to run short of
  const running = [...active.values()].map((a) => Math.max(0, a.expected - ((a.ticket.cost ?? 0) - a.from)));
  const committed = running.reduce((sum, cost) => sum + cost, 0);
  return budget.fits(expectedCost(run.tickets, ticket), 'building', committed);
}

/** Drops this ticket, and with it every less valuable feature, so none is built in place of a better one. */
async function dropForMoney(ctx, ticket) {
  const order = byValue(ctx.run.tickets);
  const later = order.slice(order.indexOf(ticket) + 1).filter((t) => optional(t) && t.status === 'todo');
  const dropped = [ticket, ...later];
  for (const t of dropped) Object.assign(t, { status: 'aside', dropped: true }); // all at once, before anything can start
  for (const t of dropped) await setAside(ctx, t, NO_MONEY);
}

async function buildTicket(ctx, ticket, ahead) {
  const { run, agent, git, say } = ctx;
  if (await git.hasLanded(ticket.id)) return finish(ctx, ticket);

  let leave = null; // set while it is this ticket's turn to land
  let cwd = await git.resumeWorktree(ticket.id);
  if (!cwd) {
    cwd = await git.addWorktree(ticket.id);
    Object.assign(ticket, { attempts: 0, collisions: 0, history: [] });
    delete ticket.design; // it may describe work that went with the folder
    delete ticket.made;
  }

  try {
    if (ticket.history.at(-1)?.kind === 'collision') {
      await claimLanding();
      await git.updateFromTrunk(cwd); // tidying up after the stop took the markers away, so bring them back
    }
    while (ticket.attempts < MAX_ATTEMPTS && ticket.collisions < MAX_COLLISIONS) {
      const problem = await tryOnce();
      if (!problem) return finish(ctx, ticket);
      ticket.history.push({ ...problem, design: ticket.design });
      // Whatever went wrong, the next try starts from a new design. A collision is only two good pieces of work to join.
      if (problem.kind !== 'collision') delete ticket.design;
      delete ticket.made;
      ticket[problem.kind === 'collision' ? 'collisions' : 'attempts'] += 1;
      saveRun(run);
      say(`${ticket.id} sent back (${problem.kind}): ${problem.detail.split('\n')[0].slice(0, 160)}`);
      if (problem.detail === UNCHANGED && ticket.severity && !ticket.repair) break; // nothing left to fix, so the next look decides
    }
  } finally {
    leave?.();
  }
  await setAside(ctx, ticket, `It failed ${ticket.history.length} times. The last problem:\n\n${ticket.history.at(-1).detail}`);

  /** Takes this ticket's turn to land. All waiting for others comes first: whoever has the turn waits for nobody. */
  async function claimLanding() {
    if (leave) return;
    if (optional(ticket)) {
      // A feature lands only once the more valuable ones beside it are through, and not if money stopped one.
      await Promise.all(ahead());
      const order = byValue(run.tickets);
      if (order.slice(0, order.indexOf(ticket)).some((t) => t.dropped)) throw new BudgetExhausted();
    }
    leave = await takeTurn(ctx, 'landing');
  }

  /** How an agent is called for this ticket: what it may spend, and where the cost is noted. */
  function forTicket() {
    return { cwd, label: ticket.id, ceiling: ceilingFor(ticket), onCost: (usd) => (ticket.cost = Math.round(((ticket.cost ?? 0) + usd) * 1e6) / 1e6) };
  }

  /** Works out how, before anyone builds. Saved, so a stop does not pay for it twice. */
  async function design() {
    if (ctx.budget && !ctx.budget.fits(designAndStart(designersOf(ticket), makersOf(ticket, ticket.history.at(-1))[0]), ceilingFor(ticket))) return; // the last money goes to the work itself
    try {
      let designs = '';
      for (const role of designersOf(ticket)) {
        const before = designs ? `\n\nThe back-end design for this ticket, to build on:\n\n${data('back-end design', designs)}` : '';
        const made = await agent.insist(role, `${brief(run, ticket, { designing: true })}${before}`, forTicket());
        if (!made.design.trim()) continue;
        designs += `${designs ? '\n\n' : ''}# ${role === 'backend-designer' ? 'Back end' : 'Front end'}\n\n${made.design.trim()}\n\nWhy: ${made.why.trim()}`;
        say(`${ticket.id} ${ticket.history.length ? 'designed again' : 'designed'} (${role}): ${made.why.trim().split('\n')[0].slice(0, 160)}`);
      }
      if (designs) ticket.design = designs;
      saveRun(run);
    } catch (e) {
      if (!(e instanceof AgentFailed)) throw e;
      say(`${ticket.id} goes ahead without a design: ${e.message.split('\n')[0]}`); // the plans and the ticket still say what to build
    }
  }

  /** Has the work done by whoever this ticket needs, one after the other. Saved in between, so a stop repeats nobody. */
  async function make(last) {
    const reports = (ticket.made ??= []);
    for (const role of makersOf(ticket, last).slice(reports.length)) {
      const before = reports.length ? `\n\nThe back-end developer went first. Their work is in this folder:\n\n${data('back-end work', [reports[0].summary, ...reports[0].concerns].join('\n'))}` : '';
      const report = await agent.call(role, `${brief(run, ticket)}${before}`, forTicket());
      ctx.fixtures?.(cwd);
      await git.commitAll(cwd, `${ticket.id}: ${report.summary.split('\n')[0].slice(0, 100)}`);
      reports.push(report);
      saveRun(run);
    }
    return { ...reports.at(-1), summary: reports.map((r) => r.summary).join('\n\n'), concerns: reports.flatMap((r) => r.concerns) };
  }

  /** One go at the ticket. Returns what went wrong, or null once it has landed. */
  async function tryOnce() {
    const last = ticket.history.at(-1);
    let report;
    const failed = (problem) => problem && { ...problem, said: [report.summary, report.root_cause && `Cause: ${report.root_cause}`, ...report.concerns.map((c) => `Concern: ${c}`)].filter(Boolean).join('\n').slice(0, 3000) };
    try {
      if (!ticket.design && ticket.kind !== 'docs' && last?.kind !== 'collision') await design();
      report = await make(last);
    } catch (e) {
      if (!(e instanceof AgentFailed || e instanceof BudgetExhausted)) throw e;
      ctx.fixtures?.(cwd);
      await git.commitAll(cwd, `${ticket.id}: unfinished`); // keep what there is for the next try
      if (e instanceof BudgetExhausted) throw e;
      return { kind: 'gave up', detail: e.message };
    }
    ctx.fixtures?.(cwd);
    await git.commitAll(cwd, `${ticket.id}: ${report.summary.split('\n')[0].slice(0, 100)}`);
    if (!(await git.changes(cwd)).length) {
      if (ticket.kind === 'docs' && fs.readdirSync(cwd).some((f) => /^readme(\.\w+)?$/i.test(f))) {
        ticket.settled = true; // already right
        return null;
      }
      return failed({ kind: 'checks', detail: UNCHANGED, needless: true });
    }

    const checked = await check();
    if (checked) return failed(checked);
    const reviewed = await review(report);
    if (reviewed) return failed(reviewed);

    await claimLanding();
    const collided = await land(report);
    // After a collision it keeps its turn, or others could land first every time and it would never get in.
    if (collided?.kind !== 'collision') leave = leave();
    return failed(collided);
  }

  async function check() {
    // One ticket at a time: checks competing for the computer run into time limits, and good work fails.
    const next = await takeTurn(ctx, 'checking');
    const { ok, failures } = await runGates({ git, cwd, ticket, locked: run.locked, signal: ctx.signal }).finally(next);
    if (ok) return null;
    const needless = failures.every((f) => f.gate === 'tests prove the change');
    const detail = failures.map((f) => `### ${f.gate}\n${f.detail}`).join('\n\n');
    const found = failures.some((f) => PUZZLES.includes(f.gate)) && ticket.attempts + 1 < MAX_ATTEMPTS ? await analyse(detail) : '';
    return { kind: 'checks', detail: `${detail}${found}`, needless };
  }

  /** Someone who did not make it says why the checks fail, so the next design starts from the cause. A help, never a must. */
  async function analyse(detail) {
    try {
      const a = await agent.call('failure-analyst', `These checks failed on the work in this folder. The change is \`git diff ${run.branch}...HEAD\`.\n\n${ticketText(ticket)}\n\n${data('failed checks', detail)}`, forTicket());
      return `\n\n### What the failure analyst found\nCause: ${a.cause}\nWhere: ${a.where.join(', ')}\nWrong: ${a.wrong}\nNext: ${a.next}`;
    } catch (e) {
      if (e instanceof AgentFailed || e instanceof BudgetExhausted) return '';
      throw e;
    }
  }

  async function review(report) {
    const claims = report.concerns.length || ticket.history.length ? `\n\nEarlier findings, and what whoever did the work says. These are claims: judge them against the code and the spec.\n\n${data('claims', [...ticket.history.filter((h) => h.kind === 'review').map((h) => `Found earlier: ${h.detail}`), ...report.concerns].join('\n'))}` : '';
    const touched = await touchedChecks(git, cwd);
    const warning = touched.length
      ? `\n\nThis changed old tests or check settings. Read each of these changes. If one was weakened to let the work through, that is \`high\`: ${touched.join(', ')}`
      : '';
    const job = (instruction) => `${instruction}\n\nThe change is \`git diff ${run.branch}...HEAD\` in this folder.${warning}\n\n${ticketText(ticket)}\n\n${data('spec', run.spec)}\n\nThe spec describes the whole product. This ticket is one part of it, and other tickets do the rest. Something the spec asks for but this ticket does not is not a finding, unless this change breaks it.${ticket.design ? `\n\nThe design it was built from, for information. The ticket and the spec decide, not this:\n\n${data('design', ticket.design)}` : ''}${claims}`;
    const leftOut = run.tickets.filter((t) => t.status === 'aside').map((t) => `- ${t.title}`);
    const axes = ['Your axis is **Spec**.', 'Your axis is **Standards**.'];
    const jobs = reviewersOf(ticket).map((role) => [
      role,
      job(role === 'reviewer' ? axes.shift() : role === 'docs-reviewer' ? `Try out the README in this folder.\n\nLeft out of the product:\n${leftOut.join('\n') || 'Nothing.'}` : 'Review this one change.'),
    ]);
    let reports;
    try {
      reports = await together(jobs.map(([role, task]) => agent.insist(role, task, forTicket())));
    } catch (e) {
      if (!(e instanceof AgentFailed)) throw e;
      return { kind: 'review', detail: `The review could not be completed, so this cannot go in: ${e.message} Make the change smaller if you can.` };
    }
    if (ticket.kind === 'docs') await git.tidy(cwd); // it ran things here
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

const ticketText = (t) =>
  [`# ${t.id}: ${t.title}`, t.what, `Test through: ${t.testThrough}`, `Criteria:\n${t.criteria.map((c) => `- ${c}`).join('\n')}`].join('\n\n');

function brief(run, ticket, { designing = false } = {}) {
  const leftOut = run.tickets.filter((t) => t.status === 'aside').map((t) => `- ${t.title}`);
  const built = run.tickets.filter((t) => t.status === 'done').map((t) => `- ${t.title}`);
  const others = run.tickets
    .filter((t) => t !== ticket && t.kind !== 'docs' && ['todo', 'building'].includes(t.status))
    .map((t) => `- ${t.id}: ${t.title}${t.status === 'building' ? ' (being built right now by someone else)' : ''}`);
  const later = built.length ? '\n\nIf one of these is not in your folder, it landed after you started and will be merged in later. Do not build it again.' : '';
  const parts = [
    data('spec', run.spec),
    data('decisions', listDecisions(run.decisions)),
    ...(ticket.kind === 'docs' && leftOut.length ? [`Planned but left out, so do not describe these as working:\n${leftOut.join('\n')}`] : []),
    run.mode === 'improve'
      ? `This project already exists. Read it first and keep to its own ways. Its checks, which are locked: ${['typecheck', 'lint', 'test', 'build'].filter((s) => run.locked[s]).map((s) => `npm run ${s}`).join(', ')}.\n\nFinished so far this time:\n${built.join('\n') || 'Nothing yet.'}${later}`
      : `Already built:\n${built.join('\n') || 'Nothing yet. You are starting from an empty folder.'}${later}`,
    ...(others.length ? [`Other tickets will do these, so leave them out:\n${others.join('\n')}`] : []),
    `Your job:\n\n${ticketText(ticket)}`,
  ];
  if (ticket.design) parts.push(`The design to follow:\n\n${data('design', ticket.design)}`);
  if (ticket.history.length) {
    const tries = ticket.history.map((h, i) => `## Try ${i + 1}: ${h.kind}\n\n${h.detail}${h.said ? `\n\nWhat that try said:\n${h.said}` : ''}${designing && h.design ? `\n\nThe design it followed, now thrown away:\n${h.design}` : ''}`);
    parts.push(`This was tried before. The work so far is in this folder. What went wrong, latest last:\n\n${data('earlier tries', tries.join('\n\n'))}`);
  }
  return parts.join('\n\n');
}
