import { buildAll } from './build.js';
import { lookCost } from './budget.js';
import { AgentFailed, BudgetExhausted } from './errors.js';
import { install, runChecks } from './gates.js';
import { mainJobDoc, newTicket } from './plan.js';
import { proveMain } from './prove.js';
import { serve } from './serve.js';
import { saveRun } from './store.js';
import { together } from './together.js';
import { data } from './words.js';

const MAX_LOOKS = 4;
const MAX_WITHOUT_PROGRESS = 2;
const TREE = 'check';
const NO_MONEY = 'There was not enough money left for it.';

/** Proves the main job, takes a wider look, writes the docs, and proves it again. Nothing lands after that. */
export async function checkProduct(ctx) {
  const { run } = ctx;
  run.check ??= { looks: [], open: [], passed: false };
  delete run.checks; // whatever GitHub said was about an earlier version
  if (!(await proveMain(ctx))) return; // no wider look or docs for something that does not work
  if (!run.check.finished) await lookAndFix(ctx);
  await writeDocs(ctx);
  await proveMain(ctx);
}

/** Uses the finished product, turns what is wrong into tickets, has them fixed, and looks again. */
async function lookAndFix(ctx) {
  const { run, say } = ctx;
  const serious = (bugs) => bugs.some((b) => b.severity === 'high') || run.tickets.some((t) => t.status === 'aside' && t.severity === 'high');
  delete run.check.skipped;
  delete run.check.short;
  delete run.check.missed;
  delete run.check.stale;
  let raised;
  let seen;
  for (let stuck = 0; ; ) {
    await buildAll(ctx); // also finishes fixes that were under way when a run was stopped
    // No fix got in, so a look would only find the same. Unless there was nothing to fix: then someone has to look afresh.
    if (raised && !raised.some(needless) && (await ctx.git.trunkTree()) === seen) return finished(run);
    seen = await ctx.git.trunkTree();
    const looked = canLook(ctx) ? await look(ctx) : null;
    if (!looked) {
      run.check.skipped = NO_MONEY;
      run.check.short = true;
      run.check.missed = ['customer', 'security'];
      if (raised) run.check.stale = true; // what the last look noted was seen before these fixes
      run.check.open = run.check.open.filter((_, i) => raised?.[i].status !== 'done');
      run.check.passed = !serious(run.check.open);
      saveRun(run);
      say(raised ? 'There was no money to look again after the fixes.' : 'The wider look was not done.');
      return;
    }
    const { bugs, skipped, short, missed } = looked;
    if (skipped) {
      // Whatever was found before the look fell short is still fixed.
      run.check.skipped = skipped;
      run.check.missed = missed;
      if (short) run.check.short = true;
      const tickets = await raise(ctx, bugs);
      await buildAll(ctx);
      run.check.open = bugs.filter((_, i) => tickets[i].status !== 'done');
      run.check.passed = !serious(run.check.open);
      saveRun(run);
      say('The wider look was not done.');
      return;
    }
    const before = run.check.looks.at(-1);
    // A look that was not told about these did not miss them: whatever is still wrong is in `bugs`.
    for (const t of run.tickets) if (needless(t)) Object.assign(t, { status: 'done', settled: true });
    run.check.looks.push(bugs.length);
    run.check.open = bugs;
    stuck = before !== undefined && bugs.length >= before ? stuck + 1 : 0;
    run.check.passed = !serious(bugs);
    saveRun(run);
    say(bugs.length ? `Look ${run.check.looks.length}: ${bugs.length} thing(s) to fix` : `Look ${run.check.looks.length}: nothing to fix`);
    if (!bugs.length || stuck >= MAX_WITHOUT_PROGRESS || run.check.looks.length >= MAX_LOOKS) return finished(run);
    raised = await raise(ctx, bugs);
  }
}

/** Set aside only because there was nothing left to fix. */
const needless = (t) => t.status === 'aside' && t.severity && !t.repair && t.history.at(-1)?.needless;

const canLook = ({ run, budget }) => budget.fits(lookCost(run), 'finishing');

/** Kept, so that carrying on after a stop does not pay for the look again. */
function finished(run) {
  run.check.finished = true;
  saveRun(run);
}

async function raise({ run, host }, bugs) {
  const count = run.tickets.filter((t) => t.id.startsWith('B')).length;
  const tickets = bugs.map((bug, i) => newTicket({ ...bug, id: `B${count + i + 1}` }));
  run.tickets.push(...tickets);
  saveRun(run);
  await host.openIssues(tickets);
  return tickets;
}

async function writeDocs(ctx) {
  const { run, host } = ctx;
  const docs = run.tickets.filter((t) => t.kind === 'docs');
  const covers = run.tickets.filter((t) => t.kind !== 'docs' && t.status === 'done').map((t) => t.id);
  if (!docs.length || (docs.at(-1).status === 'done' && docs.at(-1).covers && covers.some((id) => !docs.at(-1).covers.includes(id)))) {
    const existing = run.mode === 'improve' || docs.length > 0;
    const what = existing ? 'Bring the README and other docs up to date with what changed. Keep their style and leave the rest alone.' : 'Write the README for the finished product.';
    run.tickets.push(newTicket({ id: `D${docs.length + 1}`, covers, title: existing ? 'Update the docs' : 'Write the README', kind: 'docs', what, testThrough: 'reading it', criteria: ['Every command in it works'] }));
    saveRun(run);
    await host.openIssues(run.tickets);
  }
  await buildAll(ctx);
}

/** The finished work, installed and built, in a folder of its own. */
export async function buildMain({ run, git, signal }, name = TREE, from) {
  const cwd = await git.addWorktree(name, from);
  const { build } = run.locked;
  const problem = build ? (await runChecks(cwd, { build }, { signal }))[0] : await install(cwd, { signal });
  if (problem) throw new Error(`The finished product does not build. ${problem.detail}`);
  return cwd;
}

async function look(ctx) {
  const { run, agent, git, signal } = ctx;
  const cwd = await buildMain(ctx);
  const known = run.tickets.filter((t) => t.status === 'aside' && !needless(t)).map((t) => `- ${t.title}`);
  const spec = data('spec', run.spec);
  // The customer hears what it does and how it looks, not how it was to be built or what it might earn.
  const promised = run.functional ? data('spec', `${run.functional.trim()}\n\n${mainJobDoc(run.mainJob)}${run.experience ? `\n\n# Experience\n\n${run.experience.trim()}` : ''}\n\n# Look\n\n${run.look.trim()}`) : spec;
  const knownText = known.length ? `Known to be missing or broken, so do not report these again:\n${known.join('\n')}` : '';
  const hasPage = run.mode === 'improve' ? run.hasPage : true;
  let site;
  if (hasPage) try {
    site = await serve({ cwd, signal });
  } catch (e) {
    if (e.halt) throw e; // being stopped is not a bug in the product
    return { bugs: [{ title: 'The product does not start', kind: 'fix', severity: 'high', what: e.message, testThrough: '`npm run preview`', criteria: ['It opens with `npm run preview`'] }] };
  }
  try {
    const where = hasPage ? `The product is running at ${site.url}` : 'The project is in this folder, installed and built.';
    const call = { cwd, label: 'check', ceiling: 'finishing' };
    const ask = () => agent.insist(hasPage ? 'tester' : 'user', [where, promised, knownText].join('\n\n'), call);
    let failed;
    let short = false;
    const noAnswer = (e) => {
      if (e instanceof AgentFailed) failed = e.message;
      else if (e instanceof BudgetExhausted) short = true;
      else throw e;
      return null;
    };
    // Each gives up alone when money runs out, so what the other one found is not thrown away.
    let [customer, security] = await together([
      ask().catch(noAnswer),
      agent.insist('security', `Review the whole product in this folder, not one change.

${spec}

${knownText}`, call).catch(noAnswer),
    ]);
    const barelyTried = () => (hasPage ? !site.visits() : customer.opened && customer.tried.length < 3);
    if (customer && barelyTried()) {
      const again = await ask().catch(noAnswer);
      if (again) customer = again;
    }
    const tried = Boolean(customer) && !barelyTried();
    const skipped = short ? NO_MONEY : failed ? failed : tried ? undefined : `The customer never opened the product or barely tried it. It said: ${customer.verdict}`;
    if (tried) {
      if (!customer.opened) customer.bugs.push({ title: 'The product does not open', severity: 'high', shows_in_a_test: false, steps: ['Open it'], expected: 'It opens', actual: customer.verdict });
      run.check.scores = customer.scores;
      run.check.tried = customer.tried;
    }
    const bugs = [...(tried ? customer.bugs.map(fromCustomer) : []), ...(security?.findings ?? []).map(fromSecurity)];
    const worthFixing = (b) => b.severity === 'high' || (b.severity === 'medium' && !b.sensitive);
    run.notes = bugs.filter((b) => !worthFixing(b)).map((b) => `(${b.severity}) ${b.title}`); // reported, never dropped
    return { bugs: bugs.filter(worthFixing), skipped, short, missed: [...(tried ? [] : ['customer']), ...(security ? [] : ['security'])] };
  } finally {
    await site?.stop();
    await git.forget(TREE);
  }
}

const fromCustomer = (b) => ({
  title: b.title,
  parts: ['frontend'],
  // Something only an eye can see cannot be held to "has a test that fails without the fix".
  kind: b.shows_in_a_test ? 'bug' : 'fix',
  severity: b.severity,
  what: `A customer found this.\n\nSteps:\n${b.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n\nWhat happened: ${b.actual}`,
  testThrough: 'the highest place that shows the problem',
  criteria: [b.expected],
});

const fromSecurity = (f) => ({
  parts: ['backend'],
  title: f.problem.split('\n')[0].slice(0, 120),
  kind: 'fix',
  severity: f.severity,
  sensitive: true,
  what: `The security review found this at ${f.where}:\n\n${f.problem}\n\nSuggested fix: ${f.fix}`,
  testThrough: 'the highest place that shows the problem',
  criteria: ['This can no longer be exploited'],
});
