import { AgentUnavailable } from './errors.js';
import { buildAll } from './build.js';
import { install, runChecks } from './gates.js';
import { newTicket } from './plan.js';
import { serve } from './serve.js';
import { saveRun } from './store.js';
import { together } from './together.js';
import { data } from './words.js';

const MAX_LOOKS = 4;
const MAX_WITHOUT_PROGRESS = 2;
const TREE = 'check';

/** Uses the finished product, turns what is wrong into tickets, has them fixed, and looks again. */
export async function checkProduct(ctx) {
  const { run, host, say } = ctx;
  run.check ??= { looks: [], open: [], passed: false };
  for (let stuck = 0; ; ) {
    await buildAll(ctx); // also finishes fixes that were under way when a run was stopped
    const bugs = await look(ctx);
    const before = run.check.looks.at(-1);
    run.check.looks.push(bugs.length);
    run.check.open = bugs;
    stuck = before !== undefined && bugs.length >= before ? stuck + 1 : 0;
    const setAside = run.tickets.filter((t) => t.status === 'aside' && t.severity === 'high');
    run.check.passed = !setAside.length && !bugs.some((b) => b.severity === 'high');
    saveRun(run);
    say(bugs.length ? `Look ${run.check.looks.length}: ${bugs.length} thing(s) to fix` : `Look ${run.check.looks.length}: nothing to fix`);
    if (!bugs.length || stuck >= MAX_WITHOUT_PROGRESS || run.check.looks.length >= MAX_LOOKS) break;

    const count = run.tickets.filter((t) => t.id.startsWith('B')).length;
    const tickets = bugs.map((bug, i) => newTicket({ ...bug, id: `B${count + i + 1}` }));
    run.tickets.push(...tickets);
    saveRun(run);
    await host.openIssues(tickets);
  }
}

/** The finished work, installed and built, in a folder of its own. */
export async function buildMain({ run, git, signal }, name = TREE) {
  const cwd = await git.addWorktree(name);
  const { build } = run.locked;
  const problem = build ? (await runChecks(cwd, { build }, { signal }))[0] : await install(cwd, { signal });
  if (problem) throw new Error(`The finished product does not build. ${problem.detail}`);
  return cwd;
}

async function look(ctx) {
  const { run, agent, git, signal } = ctx;
  const cwd = await buildMain(ctx);
  const known = run.tickets.filter((t) => t.severity && t.status === 'aside').map((t) => `- ${t.title}`);
  const spec = data('spec', run.spec);
  const knownText = known.length ? `Known, so do not report these again:\n${known.join('\n')}` : '';
  const hasPage = run.mode === 'improve' ? run.hasPage : true;
  let site;
  if (hasPage) try {
    site = await serve({ cwd, signal });
  } catch (e) {
    if (e.halt) throw e; // being stopped is not a bug in the product
    return [{ title: 'The product does not start', kind: 'fix', severity: 'high', what: e.message, testThrough: '`npm run preview`', criteria: ['It opens with `npm run preview`'] }];
  }
  try {
    const where = hasPage ? `The product is running at ${site.url}` : 'The project is in this folder, installed and built.';
    const [customer, security] = await together([
      agent.insist(hasPage ? 'tester' : 'user', [where, spec, knownText].join('\n\n'), { cwd, label: 'check' }),
      agent.insist('security', `Review the whole product in this folder, not one change.\n\n${spec}`, { cwd, label: 'check' }),
    ]);
    if (hasPage ? !site.visits() : customer.opened && customer.tried.length < 3) throw new AgentUnavailable(`The tester never opened the product or barely tried it, so nothing was checked. It said: ${customer.verdict}`);
    if (!customer.opened) customer.bugs.push({ title: 'The product does not open', severity: 'high', shows_in_a_test: false, steps: ['Open it'], expected: 'It opens', actual: customer.verdict });
    run.check.scores = customer.scores;
    run.check.tried = customer.tried;
    const bugs = [...customer.bugs.map(fromCustomer), ...security.findings.map(fromSecurity)];
    const worthFixing = (b) => b.severity === 'high' || (b.severity === 'medium' && !b.sensitive);
    run.notes = bugs.filter((b) => !worthFixing(b)).map((b) => `(${b.severity}) ${b.title}`); // reported, never dropped
    return bugs.filter(worthFixing);
  } finally {
    await site?.stop();
    await git.forget(TREE);
  }
}

const fromCustomer = (b) => ({
  title: b.title,
  // Something only an eye can see cannot be held to "has a test that fails without the fix".
  kind: b.shows_in_a_test ? 'bug' : 'fix',
  severity: b.severity,
  what: `A customer found this.\n\nSteps:\n${b.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n\nWhat happened: ${b.actual}`,
  testThrough: 'the highest place that shows the problem',
  criteria: [b.expected],
});

const fromSecurity = (f) => ({
  title: f.problem.split('\n')[0].slice(0, 120),
  kind: 'fix',
  severity: f.severity,
  sensitive: true,
  what: `The security review found this at ${f.where}:\n\n${f.problem}\n\nSuggested fix: ${f.fix}`,
  testThrough: 'the highest place that shows the problem',
  criteria: ['This can no longer be exploited'],
});
