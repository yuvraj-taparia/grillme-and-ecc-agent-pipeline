import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgent } from './agent.js';
import { findBrowser } from './browser.js';
import { Budget } from './budget.js';
import { buildAll } from './build.js';
import { buildMain, checkProduct } from './check.js';
import { createGit } from './git.js';
import { askQuestions, settle, waitForAnswers } from './grill.js';
import { createHost } from './host.js';
import { checkPlan, newTicket, toTickets } from './plan.js';
import { deployPreview } from './preview.js';
import { decisionsDoc, isReady, releaseNotes, researchDoc, writeReport } from './report.js';
import { loadRun, lockRun, paths, saveRun } from './store.js';
import { agentEnv, ownerEnv } from './proc.js';
import { data, listDecisions } from './words.js';

const templates = path.join(path.dirname(fileURLToPath(import.meta.url)), '../templates');
const VERSION = 'v0.1.0';

const stages = { grill, research, plan, build, check: checkProduct, ship };
const order = Object.keys(stages);

/** Takes a run from wherever it was left to the end, saving after every step. */
export async function conduct(dir, { say = () => {}, signal, input, output, options = {}, tools = {} } = {}) {
  const unlock = lockRun(dir);
  try {
    const run = loadRun(dir);
    const { retry, ...changes } = options;
    Object.assign(run.options, changes);
    if (retry) tryAgain(run);
    const env = tools.env ?? process.env;
    const budget = new Budget({ limit: run.options.budget, spent: run.spend.total });
    const git = createGit(run.dir, { signal, worktrees: tools.worktrees ?? path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'), 'ideamill', run.id) });
    const agent = createAgent({ run, budget, signal, bin: tools.claude, model: run.options.model, env: agentEnv(env), browser: findBrowser(), retryDelays: tools.retryDelays });
    const ctx = { run, git, agent, say, signal, input, output, parallel: run.options.parallel, env: ownerEnv(env), tools };
    ctx.host = createHost(run.options.host, { run, git, signal, ghBin: tools.gh, env: ctx.env, retryMs: tools.retryMs });
    ctx.fixtures = (cwd) => writeCi(run, cwd);

    try {
      while (run.stage !== 'done') {
        say(`— ${run.stage} —`);
        await stages[run.stage](ctx);
        run.stage = order[order.indexOf(run.stage) + 1] ?? 'done';
        saveRun(run);
      }
    } catch (e) {
      saveRun(run);
      writeReport(run, { paused: e.message });
      throw e;
    }
    writeReport(run);
    return run;
  } finally {
    unlock();
  }
}

/** Gives everything that was set aside a fresh set of tries. */
function tryAgain(run) {
  for (const t of run.tickets) {
    if (t.status === 'aside') Object.assign(t, { status: 'todo', attempts: 0, collisions: 0, reason: undefined });
  }
  if (order.indexOf(run.stage) > order.indexOf('build') || run.stage === 'done') run.stage = 'build';
  delete run.check;
}

async function grill({ run, agent, say, signal, input, output }) {
  if (!run.questions) {
    run.questions = await askQuestions(agent, run);
    run.askUntil = Date.now() + run.options.waitMinutes * 60_000;
    saveRun(run);
  }
  say(`${run.questions.length} questions are ready.`);
  run.answers ??= await waitForAnswers({ file: paths(run.dir).answers, questions: run.questions, until: run.askUntil, input, output, signal });
  saveRun(run);
  run.decisions = await settle(agent, { idea: run.idea, questions: run.questions, answers: run.answers });
  say(`${run.decisions.filter((d) => d.by === 'you').length} decisions are yours, ${run.decisions.filter((d) => d.by === 'machine').length} are mine.`);
}

async function research({ run, agent, say }) {
  run.research = await agent.insist('scout', `${data('idea', run.idea)}\n\n${data('decisions', listDecisions(run.decisions))}`);
  say(`Looked at ${run.research.competitors.length} competitors and picked ${run.research.now.length} features.`);
}

async function plan({ run, agent, git, host, say }) {
  if (!run.spec) {
    const job = [data('idea', run.idea), data('decisions', listDecisions(run.decisions)), data('research', researchDoc(run))].join('\n\n');
    let made = await agent.insist('planner', job);
    let problems = checkPlan(made);
    if (problems.length) {
      made = await agent.insist('planner', `${job}\n\nYour last plan could not be used:\n${problems.map((p) => `- ${p}`).join('\n')}\n\n${data('last plan', JSON.stringify(made))}`);
      problems = checkPlan(made);
    }
    if (problems.length) throw new Error(`The planner could not make a usable plan: ${problems.join(' ')}`);
    Object.assign(run, { name: made.name, pitch: made.pitch, needsHuman: made.needs_a_human, tickets: toTickets(made), spec: made.spec });
    saveRun(run);
  }
  say(`${run.name}: ${run.tickets.length} tickets.`);

  const docs = { 'spec.md': run.spec, 'research.md': researchDoc(run), 'decisions.md': decisionsDoc(run) };
  fs.mkdirSync(path.join(run.dir, 'docs'), { recursive: true });
  for (const [name, text] of Object.entries(docs)) fs.writeFileSync(path.join(run.dir, 'docs', name), `${text.trim()}\n`);
  fs.copyFileSync(path.join(templates, 'gitignore'), path.join(run.dir, '.gitignore'));
  await git.init();
  await git.commitAll(run.dir, 'docs: spec, research and decisions');
  await host.prepare();
  if (run.repo) say(`Private repository: ${run.repo.url}`);
  await host.openIssues(run.tickets);
}

async function build(ctx) {
  await buildAll(ctx);
  const first = ctx.run.tickets[0];
  if (first.status !== 'done') {
    throw new Error(`The first version of the product could not be built, so there is nothing to ship. Use "ideamill resume --retry" to try again.\n\n${first.reason}`);
  }
}

async function ship(ctx) {
  const { run, git, host, say } = ctx;
  if (!run.tickets.some((t) => t.id === 'D1')) {
    run.tickets.push(newTicket({ id: 'D1', title: 'Write the README', kind: 'docs', what: 'Write the README for the finished product.', testThrough: 'reading it', criteria: ['Every command in it works'] }));
    await host.openIssues(run.tickets);
  }
  await buildAll(ctx);

  say('Waiting for the automated checks.');
  run.checks = await host.checks();
  if (isReady(run) && !run.release) {
    run.release = (await host.release(VERSION, releaseNotes(run))) ?? VERSION;
    say(`Released ${VERSION}.`);
  }
  saveRun(run);

  run.preview = { kind: 'local' };
  if (run.options.preview !== 'vercel') return;
  try {
    const cwd = await buildMain(ctx, 'preview');
    const { url, access } = await deployPreview({ run, cwd, bin: ctx.tools.vercel, env: ctx.env, signal: ctx.signal });
    say(`Preview: ${url} (${access})`);
  } catch (e) {
    if (e.halt) throw e;
    run.preview = { kind: 'local', problem: e.message }; // a missing link should not hide a finished product
    say(`No preview link: ${e.message.split('\n')[0]}`);
  } finally {
    await git.removeWorktree('preview');
  }
}

/** The automated checks belong to the program. They are put back before every commit, whatever an agent did to them. */
function writeCi(run, cwd) {
  if (run.options.host !== 'github' || run.options.ci === false) return;
  const folder = path.join(cwd, '.github', 'workflows');
  fs.mkdirSync(folder, { recursive: true });
  fs.copyFileSync(path.join(templates, 'ci.yml'), path.join(folder, 'ci.yml'));
}
