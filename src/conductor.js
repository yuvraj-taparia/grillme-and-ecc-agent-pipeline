import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgent } from './agent.js';
import { findBrowser } from './browser.js';
import { Budget } from './budget.js';
import { buildAll, setAside } from './build.js';
import { buildMain, checkProduct } from './check.js';
import { handOver } from './handover.js';
import { proveMain } from './prove.js';
import { createGit } from './git.js';
import { askQuestions, settle, waitForAnswers } from './grill.js';
import { createHost } from './host.js';
import { adoptMainJob, checkPlan, checkSteps, mainJobDoc, numberSteps, toTickets } from './plan.js';
import { deployPreview, publish } from './preview.js';
import { readScripts, runChecks } from './gates.js';
import { decisionsDoc, releaseNotes, researchDoc, writeReport } from './report.js';
import { NOT_WORKING, READY, verdict } from './verdict.js';
import { AgentFailed, BudgetExhausted, RunStopped, WaitedTooLong } from './errors.js';
import { clearLeftovers } from './leftovers.js';
import { serve } from './serve.js';
import { together } from './together.js';
import { loadRun, lockRun, paths, saveRun } from './store.js';
import { agentEnv, ownerEnv } from './proc.js';
import { data, listDecisions } from './words.js';

const templates = path.join(path.dirname(fileURLToPath(import.meta.url)), '../templates');
const VERSION = 'v0.1.0';

const stages = { prepare, grill, research, business, architecture, plan, critique, build, check: checkProduct, ship };
const order = Object.keys(stages);
const READING = 'reading'; // a clean copy of an existing project, for the ones who only need to look

/** Takes a run from wherever it was left to the end, saving after every step. */
export async function conduct(dir, { say = () => {}, notify = () => {}, signal, input, output, options = {}, tools = {} } = {}) {
  const unlock = lockRun(dir);
  try {
    const run = loadRun(dir);
    // Never awaited, so a slow notification holds nothing up.
    const tell = (text) => void notify(run.name ?? path.basename(run.dir), text);
    await clearLeftovers(run);
    const { retry, ...changes } = options;
    delete run.paused;
    delete run.outOfMoney;
    delete run.verdict;
    if (run.stage !== 'done') {
      // All are about an earlier version of the work, and are made again at the end.
      delete run.preview;
      delete run.works;
      delete run.releaseProblem;
    }
    if (!run.mainJob && run.tickets.length) adoptMainJob(run);
    Object.assign(run.options, changes);
    if (retry) tryAgain(run);
    const env = tools.env ?? process.env;
    const budget = new Budget({ limit: run.options.budget, spent: run.spend.total });
    const git = gitFor(run, { signal, worktrees: tools.worktrees });
    const agent = createAgent({ run, budget, signal, bin: tools.claude, model: run.options.model, env: agentEnv(env), browser: findBrowser(), retryDelays: tools.retryDelays, clock: tools.clock, say });
    const ctx = { run, git, agent, budget, say, tell, signal, input, output, parallel: run.options.parallel, env: ownerEnv(env), tools };
    ctx.host = createHost(run.options.host, { run, git, signal, ghBin: tools.gh, env: ctx.env, retryMs: tools.retryMs });
    ctx.fixtures = (cwd) => writeCi(run, cwd);

    try {
      if (run.stage === 'plan' && !run.spec && !run.functional) run.stage = 'business'; // saved before there were separate plans
      // Nothing is reported as shipped on a version nobody proved.
      if (run.stage === 'ship' && (!run.proof || run.proof.tree !== (await git.trunkTree()))) {
        run.stage = 'check';
        delete run.check?.finished;
      }
      while (run.stage !== 'done') {
        say(`— ${run.stage} —`);
        await stages[run.stage](ctx);
        const next = order[order.indexOf(run.stage) + 1] ?? 'done';
        if (next === 'done') {
          // Before it counts as done, or a crash here would leave a finished run with no report.
          await judge(run, git);
          writeReport(run);
        }
        run.stage = next;
        saveRun(run);
      }
    } catch (e) {
      run.paused = e.message;
      run.outOfMoney = e instanceof BudgetExhausted;
      await finishStopped(ctx, e);
      writeReport(run, { paused: e.message, fix: e.fix });
      if (!signal?.aborted) tell(`Stopped: ${e.message.split('\n')[0]}`); // whoever pressed stop already knows
      throw e;
    }
    await judge(run, git);
    saveRun(run);
    writeReport(run);
    tell(run.verdict);
    return run;
  } finally {
    unlock();
  }
}

/**
 * What can still be done for someone once a run has stopped, none of it needing an agent: the last
 * version that works, and a preview of it if the run only stopped because it had waited long enough.
 * The stage is kept, so resume carries on. A failure here must not hide why the run stopped.
 */
async function finishStopped(ctx, error) {
  const { run, say } = ctx;
  const git = gitFor(run); // without the signal: after a stop it would refuse to run
  try {
    await judge(run, git);
    saveRun(run);
    await handOver(run);
    if (error instanceof WaitedTooLong && run.mode !== 'improve' && run.verdict !== NOT_WORKING) await preview({ ...ctx, git, signal: undefined });
    saveRun(run);
  } catch (e) {
    say(`Could not finish off: ${e.message.split('\n')[0]}`);
  }
}

/** A trunk that cannot be read has nothing proved on it. */
async function judge(run, git) {
  run.verdict = verdict(run, await git.trunkTree().catch((e) => { if (e.halt) throw e; }));
}

/**
 * Where the agents work. Not under a folder that starts with a dot: Express 5, for one, answers 404 for every
 * file it sends from there, and a product that works would look broken.
 */
export function workFolder(run) {
  const before = path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'), 'ideamill', run.id);
  return process.env.XDG_CACHE_HOME || fs.existsSync(before) ? before : path.join(os.homedir(), 'ideamill-work', run.id);
}

const gitFor = (run, { signal, worktrees } = {}) =>
  createGit(run.dir, {
    signal,
    trunk: run.branch,
    runId: run.id.split('-').at(-1),
    worktrees: worktrees ?? workFolder(run),
  });

/** Whether the project holds work that publishing would leave out, because it came after the proved version. */
export async function hasLaterWork(dir) {
  const run = loadRun(dir);
  return Boolean(run.proof) && run.proof.tree !== (await gitFor(run).trunkTree());
}

/** Makes a finished product public. The command line asks the owner first. */
export async function publishRun(dir, { tools = {} } = {}) {
  const unlock = lockRun(dir);
  const run = loadRun(dir);
  const git = gitFor(run, { worktrees: tools.worktrees });
  try {
    const cwd = await buildMain({ run, git }, 'publish', run.proof?.commit);
    return await publish({ run, cwd, bin: tools.vercel, env: ownerEnv(tools.env ?? process.env) });
  } finally {
    await git.forget('publish');
    unlock();
  }
}

/** What the team is working on, for the ones who have not seen the plan. */
function about(run) {
  if (run.mode !== 'improve') return `Here is the idea:\n\n${data('idea', run.idea)}`;
  return [
    `This project already exists. The goal is to improve it:\n\n${data('goal', run.idea)}`,
    data('its README', run.readme || 'It has none.'),
    'If you can read files, the project is in the folder you are in. Read it before you answer.',
  ].join('\n\n');
}

/** Where to read from. Never the owner's own folder when the project is theirs. */
async function readingRoom(ctx) {
  return (ctx.room ??= openReadingRoom(ctx)); // opened once, as several may ask for it at the same moment
}

async function openReadingRoom({ run, git }) {
  return run.mode === 'improve' ? ((await git.resumeWorktree(READING)) ?? git.addWorktree(READING)) : run.dir;
}

/** Makes sure an existing project can be judged, and starts a branch for the work. */
async function prepare({ run, git, say, signal }) {
  const top = await git.isTop();
  if (top === false) throw new Error(`${run.dir} is inside a bigger repository. Run this from its top folder.`);
  run.from = top && (await git.startTrunk());
  if (!run.from) throw new Error(`${run.dir} has no git commit yet. Make one first, so there is something to go back to.`);
  await git.hide('.ideamill/');
  const cwd = await git.addWorktree(READING);
  run.locked = readScripts(cwd);
  if (!run.locked.test) throw new Error('This project has no "test" script in its package.json, so nothing could be checked. Add one first.');
  say('Checking that everything passes before changing anything.');
  const broken = await runChecks(cwd, run.locked, { signal });
  if (broken.length) throw new Error(`Some checks already fail, so new work could not be judged by them. Fix these first:\n\n${broken.map((b) => b.detail).join('\n\n')}`);
  // With a page someone tries it in a browser. If that cannot be started here, they use it at the command line.
  run.hasPage = Boolean(run.locked.preview) && (await serve({ cwd, signal }).then((s) => s.stop().then(() => true), (e) => {
    if (e.halt) throw e;
    return false;
  }));
  const readme = fs.readdirSync(cwd).find((f) => /^readme(\.\w+)?$/i.test(f));
  run.readme = readme ? fs.readFileSync(path.join(cwd, readme), 'utf8').slice(0, 20_000) : '';
}

/** Gives everything that was set aside a fresh set of tries. */
function tryAgain(run) {
  for (const t of run.tickets) {
    if (t.status === 'aside') Object.assign(t, { status: 'todo', attempts: 0, collisions: 0, reason: undefined, dropped: undefined });
  }
  if (order.indexOf(run.stage) > order.indexOf('build') || run.stage === 'done') run.stage = 'build';
  delete run.check;
  delete run.checks;
  delete run.unproved;
  delete run.broken;
  delete run.gaveUpOn;
  delete run.mainProved; // the later work is proved again before anything more is built on it
  delete run.works;
  run.repairs = 0;
}

async function grill(ctx) {
  const { run, agent, say, tell, signal, input, output } = ctx;
  const cwd = await readingRoom(ctx);
  if (!run.questions) {
    run.questions = await askQuestions(agent, about(run), cwd);
  }
  if (!run.answers) run.askUntil = Date.now() + run.options.waitMinutes * 60_000; // starts again after a stop
  saveRun(run);
  say(`${run.questions.length} questions are ready.`);
  const asked = run.questions.length;
  if (asked && !run.answers && run.options.waitMinutes > 0 && !fs.existsSync(paths(run.dir).answers)) {
    tell(`${asked} ${asked === 1 ? 'question is' : 'questions are'} waiting for your answer.`);
  }
  run.answers ??= await waitForAnswers({ file: paths(run.dir).answers, questions: run.questions, until: run.askUntil, input, output, signal });
  saveRun(run);
  run.decisions = await settle(agent, { about: about(run), questions: run.questions, answers: run.answers, cwd });
  say(`${run.decisions.filter((d) => d.by === 'you').length} decisions are yours, ${run.decisions.filter((d) => d.by === 'machine').length} are mine.`);
}

async function research(ctx) {
  const { run, agent, say } = ctx;
  run.research = await agent.insist('scout', `${about(run)}\n\n${data('decisions', listDecisions(run.decisions))}`, { cwd: await readingRoom(ctx) });
  say(`Looked at ${run.research.competitors.length} competitors and picked ${run.research.now.length} features.`);
}

/** Asks for something the program can check, and once more with what was wrong. */
async function askChecked(ctx, role, job, check, what) {
  const cwd = await readingRoom(ctx);
  let made = await ctx.agent.insist(role, job, { cwd });
  let problems = check(made);
  if (problems.length) {
    made = await ctx.agent.insist(role, `${job}\n\nYour last plan could not be used:\n${problems.map((p) => `- ${p}`).join('\n')}\n\n${data('last plan', JSON.stringify(made))}`, { cwd });
    problems = check(made);
  }
  if (problems.length) throw new Error(`The ${role} could not make a usable ${what}: ${problems.join(' ')}`);
  return made;
}

const blank = (made, ...names) => names.filter((n) => !made[n].trim()).map((n) => `\`${n}\` is blank.`);
const section = (title, text) => (text ? `# ${title}\n\n${text.trim()}` : '');
const functionalDoc = (run) => (run.functional ? `# Functional plan\n\n${run.functional.trim()}\n\n${mainJobDoc(run.mainJob)}` : '');
const ticketsDoc = (tickets, full) =>
  ['# Tickets', '', ...tickets.map((t) => `- ${t.id}: ${t.title}${t.main ? ' (main job)' : ''}${full ? `\n  ${t.what}\n  Waits for: ${t.blockedBy.join(', ') || 'nothing'}\n${t.criteria.map((c) => `  - ${c}`).join('\n')}` : ''}`)].join('\n');

/** Every plan: who writes it, which plans it rests on, and where the answer is kept. */
const PLANS = {
  business: {
    role: 'strategist', on: [],
    check: (m) => [...blank(m, 'name', 'business', 'functional'), ...checkSteps(m.main_job)],
    keep: (m) => ({ name: m.name, pitch: m.pitch, business: m.business, functional: m.functional, mainJob: numberSteps(m.main_job) }),
    has: (run) => run.functional,
    doc: (run) => [section('Business plan', run.business), functionalDoc(run)].filter(Boolean).join('\n\n'),
    said: (run) => `${run.name}: ${run.pitch.split('\n')[0]}`,
  },
  architecture: simple('architect', 'architecture', 'architecture', 'Architecture', ['business']),
  data: simple('data-architect', 'data', 'dataPlan', 'Data', ['business', 'architecture']),
  experience: simple('ux-designer', 'experience', 'experience', 'Experience', ['business']),
  look: simple('ui-designer', 'look', 'look', 'Look', ['business', 'experience']),
  technical: simple('tech-lead', 'technical', 'technical', 'Technical plan', ['business', 'architecture', 'data', 'experience']),
  tickets: {
    role: 'planner', on: ['business', 'architecture', 'data', 'experience', 'look', 'technical'],
    check: (m, run) => checkPlan(m, { existing: run.mode === 'improve' }),
    keep: (m, run) => ({ needsHuman: m.needs_a_human, tickets: toTickets(m, { existing: run.mode === 'improve' }) }),
    has: (run) => run.tickets.length,
    doc: (run) => ticketsDoc(run.tickets, true),
    said: (run) => `${run.name}: ${run.tickets.length} tickets.`,
  },
};

function simple(role, field, kept, title, on) {
  return {
    role, on,
    check: (m) => blank(m, field),
    keep: (m) => ({ [kept]: m[field] }),
    has: (run) => run[kept],
    doc: (run) => section(title, run[kept]),
    said: () => `${title}: decided by the ${role}.`,
  };
}

const docsOf = (run, names) => names.map((name) => PLANS[name].doc(run)).filter(Boolean).join('\n\n');
const everyPlan = Object.keys(PLANS);

/** Everything that rests on a plan, directly or not, in the order it has to be written. */
function restsOn(names) {
  const touched = new Set(names);
  for (const name of everyPlan) if (PLANS[name].on.some((n) => touched.has(n))) touched.add(name);
  return everyPlan.filter((name) => touched.has(name));
}

/** Has one plan written, or written `again` with what was wrong with it. One that is there already is left alone. */
async function write(ctx, name, again) {
  const { run, say } = ctx;
  const { role, on, check, keep, has, said } = PLANS[name];
  if (has(run) && !again) return;
  const plans = docsOf(run, on);
  const job = [about(run), data('decisions', listDecisions(run.decisions)), data('research', researchDoc(run)), ...(plans ? [data('plans', plans)] : []), ...(again ? [again] : [])].join('\n\n');
  const made = await askChecked(ctx, role, job, (m) => check(m, run), `${name} plan`);
  Object.assign(run, keep(made, run));
  saveRun(run);
  say(said(run));
}

/** What it is for and what it does, before anyone thinks about how to build it. */
async function business(ctx) {
  await write(ctx, 'business');
}

/** The overall shape, then what is kept and how it is used side by side, then how it looks. */
async function architecture(ctx) {
  await write(ctx, 'architecture');
  await together([write(ctx, 'data'), write(ctx, 'experience')]);
  await write(ctx, 'look');
}

/** How it is built, and the tickets it is built in. */
async function plan(ctx) {
  if (ctx.run.spec) return; // planned before there were separate plans
  await write(ctx, 'technical');
  await write(ctx, 'tickets');
}

const RISKS = '# Risks to watch';
const FIXED_NOW = ['technical', 'tickets']; // builders can keep a risk in mind, but they cannot change a ticket

/**
 * Two people who wrote none of it read all the plans before any money goes into building: one asks whether it is
 * worth building, the other whether it will work. What would sink the product, or any real mistake in how the work
 * is split, goes back to its author, with every plan that rests on it. Once only: then it is built.
 */
async function critique(ctx) {
  const { run, agent, say } = ctx;
  if (!run.critique && run.functional) {
    const job = [about(run), data('decisions', listDecisions(run.decisions)), data('plans', docsOf(run, everyPlan))].join('\n\n');
    const cwd = await readingRoom(ctx);
    const ask = (role) =>
      agent.insist(role, job, { cwd }).then((r) => r.problems.filter((p) => p.problem.trim()), (e) => {
        if (!(e instanceof AgentFailed)) throw e;
        say(`The ${role} gave no answer, so the plans go on without it: ${e.message.split('\n')[0]}`);
        return [];
      });
    const problems = (await together([ask('product-critic'), ask('technical-critic')])).flat();
    const wrong = problems.filter((p) => p.severity === 'high' || (p.severity === 'medium' && FIXED_NOW.includes(p.plan))).map((p) => p.plan);
    const redo = restsOn(wrong);
    // What an author is told to fix is not passed on as a risk as well.
    run.critique = { problems, redo, changed: [...redo], watch: problems.filter((p) => p.severity === 'medium' && !redo.includes(p.plan)) };
    saveRun(run);
    say(redo.length ? `The critics sent back: ${redo.join(', ')}` : `The plans hold up. ${problems.length} thing(s) to watch.`);
  }
  while (run.critique?.redo.length) {
    const [name] = run.critique.redo;
    const mine = run.critique.problems.filter((p) => p.plan === name);
    const changed = PLANS[name].on.filter((n) => run.critique.changed?.includes(n));
    await write(ctx, name, [
      `You wrote this plan before.${mine.length
        ? ` Before anything was built, people who did not write it found these problems. Fix each one that is right, and keep the rest of the plan as it was:\n\n${data('problems', mine.map((p) => `- [${p.severity}] ${p.problem} Fix: ${p.fix}`).join('\n'))}` : ''}`,
      // Both can be true. An author told only of their own mistakes leaves out what the other plans now promise.
      ...(changed.length || !mine.length ? [`Plans yours rests on have changed since${changed.length ? `: ${changed.join(', ')}` : ''}. Bring yours up to date with everything they now say, and change no more than that needs.`] : []),
      data('your last plan', PLANS[name].doc(run)),
    ].join('\n\n'));
    run.critique.redo.shift();
    saveRun(run);
  }
  if (run.functional) {
    const watch = run.critique?.watch ?? [];
    const risks = watch.length ? `\n\n${RISKS}\n\n${watch.map((p) => `- ${p.problem} ${p.fix}`).join('\n')}` : '';
    run.spec = `${docsOf(run, everyPlan.filter((name) => name !== 'tickets'))}${risks}`;
  }
  saveRun(run);
  await recordPlans(ctx);
}

/** Writes the plans down where the owner can read them, and opens an issue for every ticket. */
async function recordPlans(ctx) {
  const { run, git, host, say } = ctx;
  const existing = run.mode === 'improve';
  const cwd = await readingRoom(ctx);

  const docs = {
    ...(run.functional
      ? {
          'business-plan.md': section('Business plan', run.business),
          'spec.md': functionalDoc(run),
          'architecture.md': docsOf(run, ['architecture', 'data']),
          'design.md': docsOf(run, ['experience', 'look']),
          'technical-plan.md': `${docsOf(run, ['technical'])}\n\n${ticketsDoc(run.tickets)}`,
        }
      : { 'spec.md': `${run.spec.trim()}\n\n${mainJobDoc(run.mainJob)}` }), // planned before there were separate plans
    'research.md': researchDoc(run), 'decisions.md': decisionsDoc(run),
  };
  const folder = existing ? path.join(cwd, 'docs', 'ideamill') : path.join(run.dir, 'docs'); // never over the owner's own docs
  fs.mkdirSync(folder, { recursive: true });
  for (const [name, text] of Object.entries(docs)) fs.writeFileSync(path.join(folder, name), `${text.trim()}\n`);
  if (existing) {
    if (!(await git.hasLanded(READING)) && ((await git.commitAll(cwd, 'docs')) || (await git.changes(cwd)).length)) await git.land(READING, 'docs: what is about to be improved, and why');
    return git.forget(READING);
  }
  fs.copyFileSync(path.join(templates, 'gitignore'), path.join(run.dir, '.gitignore'));
  await git.init();
  await git.commitAll(run.dir, 'docs: the plans, research and decisions');
  await host.prepare();
  if (run.repo) say(`Private repository: ${run.repo.url}`);
  await host.openIssues(run.tickets);
}

/** The main job first, proved, and only then anything optional on top of it. */
async function build(ctx) {
  const { run } = ctx;
  if (!run.mainProved) {
    run.mainProved = await proveMain(ctx, { mainOnly: true });
    saveRun(run);
  }
  const [first] = run.tickets;
  if (run.mode !== 'improve' && first.status !== 'done') {
    throw new Error(`The first version of the product could not be built, so there is nothing to ship. Use "ideamill resume --retry" to try again.\n\n${first.reason}`);
  }
  if (!run.mainProved) {
    for (const t of run.tickets.filter((t) => !t.main && t.status === 'todo')) {
      await setAside(ctx, t, 'The main job does not work yet, so nothing was built on top of it.');
    }
  }
  await buildAll(ctx);
}

async function ship(ctx) {
  const { run, git, host, say } = ctx;
  await handOver(run);
  if (run.mode === 'improve') return;

  say('Waiting for the automated checks.');
  run.checks = await asked(ctx, () => host.checks(), () => 'unanswered');
  await judge(run, git);
  delete run.releaseProblem;
  if (run.verdict === READY && !run.release) {
    run.release = await asked(ctx, async () => (await host.release(VERSION, releaseNotes(run))) ?? VERSION, (e) => {
      run.releaseProblem = e.message;
    });
    if (run.release) say(`Released ${VERSION}.`);
  }
  saveRun(run);

  run.preview = { kind: 'local' };
  if (run.verdict === NOT_WORKING) return; // no link to something that was never seen to work
  await preview(ctx);
}

/** Asks GitHub for something the report can do without. Being stopped still stops. */
async function asked({ signal, say }, ask, otherwise) {
  try {
    return await ask();
  } catch (e) {
    if (e.halt) throw e;
    if (signal?.aborted) throw new RunStopped();
    say(`GitHub did not do it: ${e.message.split('\n')[0]}`);
    return otherwise(e);
  }
}

/** A private link to the proved version, if one was chosen. */
async function preview(ctx) {
  const { run, git, say } = ctx;
  run.preview = { kind: 'local' };
  if (run.options.preview !== 'vercel') return;
  try {
    const cwd = await buildMain(ctx, 'preview', run.proof?.commit); // never anything that was not proved
    const { url, access } = await deployPreview({ run, cwd, bin: ctx.tools.vercel, env: ctx.env, signal: ctx.signal });
    say(`Preview: ${url} (${access})`);
  } catch (e) {
    if (e.halt) throw e;
    run.preview = { kind: 'local', problem: e.message }; // a missing link should not hide a finished product
    say(`No preview link: ${e.message.split('\n')[0]}`);
  } finally {
    await git.forget('preview');
  }
}

/** The automated checks belong to the program. They are put back before every commit, whatever an agent did to them. */
function writeCi(run, cwd) {
  if (run.options.host !== 'github' || run.options.ci === false) return;
  const folder = path.join(cwd, '.github', 'workflows');
  fs.mkdirSync(folder, { recursive: true });
  fs.copyFileSync(path.join(templates, 'ci.yml'), path.join(folder, 'ci.yml'));
}
