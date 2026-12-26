import fs from 'node:fs';
import { limitToFinish } from './budget.js';
import { oneLine } from './plan.js';
import { paths } from './store.js';
import { NOT_WORKING, READY } from './verdict.js';
import { duration, totalWaited } from './waiting.js';
import { money, quote, word } from './words.js';

const section = (title, lines) => (lines.length ? `## ${title}\n\n${lines.join('\n')}` : null);
/** Work that landed after the version handed over. A repair that did not help is not something they had. */
const removed = (run) => run.tickets.filter((t) => run.works?.removed?.includes(t.id) && !t.repair);
const built = (run) => run.tickets.filter((t) => t.status === 'done' && t.kind !== 'docs' && !t.settled && !run.works?.removed?.includes(t.id));
const missing = (run) => run.tickets.filter((t) => t.status === 'aside');
const firstLine = (text) => text.split('\n').filter(Boolean).slice(0, 3).join(' ');

export const decisionsDoc = (run) =>
  ['# Decisions', ...['you', 'machine'].map((by) => {
    const made = run.decisions.filter((d) => d.by === by);
    return section(by === 'you' ? 'Decided by the owner' : 'Decided by ideamill', made.map((d) => `- **${d.question}** ${d.answer}${d.why ? `\n  - Why: ${d.why}` : ''}`));
  })].filter(Boolean).join('\n\n') + '\n';

export const researchDoc = ({ research: r }) =>
  [
    '# Research',
    r.summary,
    section('What is out there', r.competitors.map((c) => `- [${c.name}](${c.url})\n  - Does well: ${c.does_well}\n  - Weak spot: ${c.weak_spot}`)),
    section('In version one', r.now.map((f) => `- **${f.feature}**: ${f.why}`)),
    section('Saved for later', r.later.map((f) => `- **${f.feature}**: ${f.why}`)),
    section('Could not be confirmed', r.could_not_confirm.map((c) => `- ${c}`)),
  ].filter(Boolean).join('\n\n') + '\n';

export const releaseNotes = (run) =>
  [section('What it does', built(run).filter((t) => !t.severity).map((t) => `- ${t.title}`)), section('Known problems', problems(run))].filter(Boolean).join('\n\n');

/** Why the latest version is not known to work. Only called broken if somebody saw it fail. */
const notProved = (run) => {
  if (!run.works) return 'The main job was not proved';
  return run.broken ? 'The later work broke the main job' : 'The later work could not be shown to work';
};

/** What the last look did not get to, as sentences. */
function notLookedAt({ check }) {
  if (check?.looks?.length && !check.skipped) return [];
  const missed = check?.missed ?? ['customer', 'security']; // never started: the main job did not work
  const not = (what) => (check?.looks?.length ? `After the last fixes, the ${what} was not repeated.` : `The ${what} was not done.`);
  return [
    ...(missed.includes('customer') ? [not(check?.looks?.length ? 'look by a customer' : 'wider look by a customer')] : []),
    ...(missed.includes('security') ? [not('security review')] : []),
  ];
}

const problems = (run) => [
  ...(run.unproved ? [`- ${notProved(run)}: ${run.unproved}`] : []),
  ...(run.check?.skipped ? [`- ${notLookedAt(run).join(' ')} ${oneLine(run.check.skipped).slice(0, 200)}`] : []),
  ...missing(run).map((t) => `- Not finished: ${t.title}`),
  ...(run.check?.open ?? []).map((b) => `- (${b.severity}) ${b.title}`),
  ...run.notes.map((n) => `- ${n}${run.check?.stale ? ' (seen before the last fixes, so it may be gone)' : ''}`),
];

const noStop = (text) => text.replace(/[.\s]+$/, '');

/** Text from agents and errors: one short line that cannot pass for a heading of the report. */
function plain(text) {
  const line = oneLine(String(text ?? '').replace(/\p{Cf}/gu, ''));
  const cut = line.length > 200 ? `${line.slice(0, 199)}…` : line;
  return cut.replace(/^(?=[#>=+*`~|<-])/, '\\').replaceAll('<', '‹');
}

const command = (text) => ['```', text, '```'];
const ideamill = (run, name, more = '') => command(`ideamill ${name} ${quote(run.dir)}${more}`);

/** Runs the version in `folder` on this computer. */
function openHere(run, folder) {
  const build = run.mode !== 'improve' || run.locked.build ? 'npm run build && ' : '';
  return `cd ${quote(folder)} && npm install && ${build}PORT=4173 npm run preview`;
}
const openSteps = (run, folder) => ['Open it on this computer:', '', ...command(openHere(run, folder)), '', 'Then go to http://localhost:4173'];

const noCopy = (run) => `The copy of the last version that works could not be made: ${plain(run.works.problem)}`;

/** For an existing project: the version to take. The proved one, when the later work is not it. */
const toTake = (run) => (run.works ? run.works.branch ?? run.works.commit ?? run.proof.commit : run.branch);
const range = (run) => word(`${run.from}...${toTake(run)}`);
const inProject = (run, git) => `cd ${quote(run.dir)} && git ${git}`;

function howToOpen(run, state) {
  if (state === NOT_WORKING) return ['There is nothing to open yet.', ...(run.unproved ? ['', `What failed: ${plain(run.unproved)}`] : [])];
  // Never the project folder when it holds later work that does not work.
  if (run.works && !run.works.dir) return [noCopy(run)];
  if (run.mode === 'improve') {
    if (run.works?.dir && run.hasPage) return openSteps(run, run.works.dir);
    return ['See what changed. Your own files stay as they are.', '', ...command(inProject(run, `diff ${range(run)}`))];
  }
  const p = run.preview;
  if (p?.kind !== 'vercel') {
    return [...openSteps(run, run.works?.dir ?? run.dir), ...(p?.problem ? ['', `There is no preview link: ${plain(p.problem)}`] : [])];
  }
  const access = {
    private: 'Only you can open it: a stranger is asked to sign in.',
    'anyone with the link': '**Anyone with this link can open it.** To lock it, turn on Deployment Protection in the project settings on Vercel.',
    unknown: 'I could not tell whether strangers can open it. Try it in a private window.',
  }[p.access];
  return [`Preview: ${p.url}`, access];
}

function whatItDoes(run, state) {
  const passed = state === NOT_WORKING ? [] : (run.mainJob ?? []).filter((m) => run.proof.steps.some((s) => s.id === m.id && s.passed));
  return [
    ...(run.pitch ? [plain(run.pitch), ''] : []),
    ...(passed.length ? ['Tried and working:', '', ...passed.map((m) => `- ${plain(`${noStop(m.do)}: ${m.see}`)}`)] : ['Nothing has been shown to work yet.']),
  ];
}

/** Titles only: the logs are in the details. */
function notThere(run, state, paused) {
  const unfinished = run.tickets.filter((t) => t.status === 'aside' || (paused && t.status !== 'done'));
  const lines = [
    ...(state === NOT_WORKING ? ['The main job has not been shown to work.'] : []),
    ...(run.unproved && state !== NOT_WORKING ? [`${notProved(run)}.`] : []),
    ...unfinished.map((t) => `Not finished${t.dropped ? ', not enough money' : ''}: ${plain(t.title)}`),
    ...removed(run).map((t) => `Removed: ${plain(t.title)}`),
    ...(run.check?.open ?? []).filter((b) => b.severity === 'high').map((b) => `Serious problem: ${plain(b.title)}`),
    ...(run.checks === 'failed' ? ['The automated checks on GitHub failed.'] : []),
    ...(run.checks === 'unanswered' ? ['The automated checks on GitHub did not answer, so this was not checked.'] : []),
    ...(run.releaseProblem ? ['The release on GitHub could not be made.'] : []),
    ...(state === READY ? [] : notLookedAt(run)),
    ...(run.works?.problem ? [noCopy(run)] : []),
  ];
  if (lines.length) return lines.map((l) => `- ${l}`);
  const small = run.notes.length;
  return [small ? `Nothing serious. ${small} smaller problem${small === 1 ? ' is' : 's are'} listed under Details.` : 'Nothing that I know of.'];
}

function cost(run) {
  const waited = totalWaited(run.wait);
  return [
    `${money(run.spend.total)} of ${money(run.options.budget)}.`,
    ...(waited >= 60_000 ? [`Time spent waiting for Claude: ${duration(waited)}.`] : []),
  ];
}

/** The command that carries on a run that stopped early. The same one wherever it is shown. */
export function resumeCommand(run) {
  // Without a first version, carrying on only works if it is tried again.
  const retry = run.mode !== 'improve' && run.tickets[0]?.status === 'aside' ? ' --retry' : '';
  const limit = Math.ceil(run.options.budget) + Math.max(10, Math.ceil(run.options.budget));
  return `ideamill resume ${quote(run.dir)}${retry}${run.outOfMoney ? ` --budget ${limit}` : ''}`;
}

/** Exactly one thing to do next, with its command. */
function nextStep(run, state, { paused, fix }) {
  if (paused) {
    const first = run.outOfMoney ? 'Give it a higher limit and carry on:' : fix ? `First, ${fix}. Then carry on:` : 'Carry on:';
    return [first, '', ...command(resumeCommand(run))];
  }
  const dropped = run.tickets.filter((t) => t.dropped);
  if (state !== READY && (dropped.length || run.check?.short)) {
    return ['Give it a higher limit to finish what was left out:', '', ...ideamill(run, 'resume', ` --retry --budget ${limitToFinish(run, dropped)}`)];
  }
  if (state !== READY) return ['Have it try again what is missing:', '', ...ideamill(run, 'resume', ' --retry')];
  if (run.mode === 'improve') return ['Take the work into your project:', '', ...command(inProject(run, `merge ${toTake(run)}`))];
  if (run.preview?.kind === 'vercel') return ['Try it. When you want everyone to have it, make it public:', '', ...ideamill(run, 'publish')];
  return ['Open it and try it:', '', ...command(openHere(run, run.dir))];
}

function verdictSentence(run, state, paused) {
  if (paused) {
    // The fix and any command belong to the next step, and long output to the details.
    const why = paused.replace(/\nTo fix it:[^]*/, '').split('\n\n')[0].replace(/\s*Use "ideamill[^"]*" to try again\./, '');
    return `It stopped early: ${plain(why)}`;
  }
  if (state === READY) return 'The main job was tried and works, and everything planned is finished and checked.';
  if (state === NOT_WORKING) return 'The main job has not been shown to work.';
  if (run.works) {
    return `${run.unproved ? notProved(run) : 'The later work was not checked'}, so you are being given the last version that works.`;
  }
  if (run.checks === 'failed') return 'The automated checks on GitHub fail on the finished product.';
  if (run.check && !run.check.passed && !run.check.skipped) return 'There are still serious problems, listed below.';
  return 'The main job works, but not everything planned could be finished and checked.';
}

/** For an existing project: how to look at the work, take it or drop it. */
function takeIt(run, state) {
  const take = toTake(run);
  return [
    run.works
      ? `The last version that works is at \`${take}\`. The later work is on \`${run.branch}\`. Your own branch has not changed.`
      : `The work is on the branch \`${run.branch}\`. Your own branch has not changed.`,
    '',
    `- Look at it: \`git diff ${range(run)}\``,
    ...(state === NOT_WORKING ? [] : [`- Take it: \`git merge ${take}\``]),
    `- Throw it away: \`git branch -D ${run.works?.branch ? `${run.works.branch} ` : ''}${run.branch}\``,
  ];
}

function howChecked(run) {
  const { proof, check } = run;
  return [
    ...(proof ? [`- The main job was performed and all ${proof.steps.length} steps passed. ${proof.visits === null ? 'There is no page, so visits could not be counted.' : `Visits counted: ${proof.visits}.`}`] : []),
    ...(proof?.steps.map((s) => `  - ${plain(noStop(`${s.id} ${run.mainJob?.find((m) => m.id === s.id)?.do ?? ''}`))}. Seen: ${plain(s.saw)}`) ?? []),
    ...(check?.scores
      ? [
          `- Used like a customer ${check.looks.length} time(s). Problems found each time: ${check.looks.join(', ')}.`,
          `- Scores out of 10: works ${check.scores.works}, design ${check.scores.design}, polish ${check.scores.polish}.`,
        ]
      : []),
    ...(run.checks ? [`- Automated checks on GitHub: ${run.checks}.`] : []),
    ...(run.releaseProblem ? [`- The release could not be made: ${plain(run.releaseProblem)}`] : []),
  ];
}

const details = (run, state, paused) => [
  '---',
  '# Details',
  paused ? `## Why it stopped\n\n${paused}` : null,
  run.mode === 'improve' && run.from ? section('Take it', takeIt(run, state)) : null,
  run.repo ? `Code: ${run.repo.url}${run.release ? `\nRelease: ${run.release}` : ''}` : `Code: ${run.dir}`,
  section('Built', built(run).map((t) => `- ${t.title}${t.pr ? ` (#${t.pr})` : ''}`)),
  section('Removed from what you were given', removed(run).map((t) => `- ${oneLine(t.title)}`)),
  section('Not finished', missing(run).map((t) => `- **${t.title}**: ${firstLine(t.reason)}`)),
  section('Known problems', problems(run).filter((p) => !p.startsWith('- Not finished'))),
  section('Reviewers would also change', built(run).flatMap((t) => t.notes.filter((n) => n.startsWith('[medium]')).map((n) => `- ${t.title}: ${n.slice(9)}`))),
  section('Things only you can do', (run.needsHuman ?? []).map((n) => `- ${n}`)),
  section('What was decided', run.decisions.map((d) => `- **${d.question}** ${d.answer}${d.by === 'you' ? ' (you)' : `\n  - My call: ${d.why}`}`)),
  section('How it was checked', howChecked(run)),
  section('Cost', [
    `${money(run.spend.total)} of ${money(run.options.budget)}, over ${run.calls} agent sessions. This is Claude's own estimate; on a subscription it counts toward your usage instead.`,
    ...(run.spend.unconfirmed ? [`Up to ${money(run.spend.unconfirmed)} of that is a worst-case guess for sessions that were cut off.`] : []),
  ]),
];

/**
 * The whole report, from the program's own records: a plain page first, the details below.
 * `paused` is why it stopped early, `fix` what the person has to do first.
 */
export function writeReport(run, { paused, fix } = {}) {
  const state = run.verdict ?? NOT_WORKING;
  let title = 'Your idea';
  let text;
  try {
    title = plain(run.name ?? title);
    text = [
      `# ${title}: ${state}`,
      verdictSentence(run, state, paused),
      section('How to open it', howToOpen(run, state)),
      section('What it does', whatItDoes(run, state)),
      section('What is missing or was not checked', notThere(run, state, paused)),
      section('What it cost', cost(run)),
      section('Next step', nextStep(run, state, { paused, fix })),
      ...details(run, state, paused),
    ].filter(Boolean).join('\n\n');
  } catch (e) {
    text = [`# ${title}: ${state}`, paused ? `It stopped early: ${plain(paused)}` : null, `The rest of this report could not be written: ${plain(e.message)}`].filter(Boolean).join('\n\n');
  }
  fs.writeFileSync(paths(run.dir).report, `${text}\n`);
  return text;
}
