import fs from 'node:fs';
import { oneLine } from './plan.js';
import { paths } from './store.js';
import { NOT_WORKING, READY } from './verdict.js';
import { money } from './words.js';

const section = (title, lines) => (lines.length ? `## ${title}\n\n${lines.join('\n')}` : null);
const removed = (run) => run.tickets.filter((t) => run.works?.removed?.includes(t.id));
const built = (run) => run.tickets.filter((t) => t.status === 'done' && t.kind !== 'docs' && !removed(run).includes(t));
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

const problems = (run) => [
  ...(run.unproved ? [`- ${run.works ? 'The latest work broke the main job' : 'The main job was not proved'}: ${run.unproved}`] : []),
  ...(run.check?.skipped ? [`- The wider look by a customer was not done. ${oneLine(run.check.skipped).slice(0, 200)}`] : []),
  ...missing(run).map((t) => `- Not finished: ${t.title}`),
  ...(run.check?.open ?? []).map((b) => `- (${b.severity}) ${b.title}`),
  ...run.notes.map((n) => `- ${n}`),
];

/** Runs the version in `folder` on this computer. */
function openHere(run, folder) {
  const build = run.mode !== 'improve' || run.locked.build ? 'npm run build && ' : '';
  return `Open it on this computer: \`cd "${folder}" && npm install && ${build}PORT=4173 npm run preview\`, then http://localhost:4173`;
}

const noCopy = (run) => `The copy of the last version that works could not be made: ${oneLine(run.works.problem).slice(0, 200)}`;

function whereToOpen(run) {
  const p = run.preview;
  if (p?.kind !== 'vercel') {
    // Never the project folder when it holds later work that does not work.
    const here = run.works && !run.works.dir ? noCopy(run) : openHere(run, run.works?.dir ?? run.dir);
    return [here, ...(p?.problem ? ['', `There is no preview link: ${p.problem}`] : [])];
  }
  const access = {
    private: 'Only you can open it: a stranger is asked to sign in.',
    'anyone with the link': '**Anyone with this link can open it.** To lock it, turn on Deployment Protection in the project settings on Vercel.',
    unknown: 'I could not tell whether strangers can open it. Try it in a private window.',
  }[p.access];
  return [`Preview: ${p.url}`, access, '', `To make it public, run \`ideamill publish "${run.dir}"\`.`];
}

function howToTake(run, works) {
  // The proved version, when the later work on the result branch does not work.
  const take = run.works ? run.works.branch ?? run.works.commit : run.branch;
  return [
    run.works
      ? `The last version that works is at \`${take}\`. The later work, which does not work, is on \`${run.branch}\`. Your own branch has not changed.`
      : `The work is on the branch \`${run.branch}\`. Your own branch has not changed.`,
    '',
    `- Look at it: \`git diff ${run.from}...${take}\``,
    ...(works ? [`- Take it: \`git merge ${take}\``] : []),
    `- Throw it away: \`git branch -D ${run.works?.branch ? `${run.works.branch} ` : ''}${run.branch}\``,
    ...(run.works?.dir && run.hasPage ? ['', openHere(run, run.works.dir)] : []),
    ...(run.works?.problem ? ['', noCopy(run)] : []),
  ];
}

function shortfall(run, state) {
  if (state === READY) return [];
  if (state === NOT_WORKING) return ['The main job has not been shown to work.'];
  if (run.works) return ['The later work broke the main job, so you are being given the last version that works.'];
  if (run.checks === 'failed') return ['The automated checks on GitHub fail on the finished product.'];
  if (run.check && !run.check.passed && !run.check.skipped) return ['There are still serious problems, listed below.'];
  return ['The main job works, but not everything planned could be finished and checked.'];
}

function howChecked(run) {
  const { proof, check } = run;
  return [
    ...(proof ? [`- The main job was performed and all ${proof.steps.length} steps passed. ${proof.visits === null ? 'There is no page, so visits could not be counted.' : `Visits counted: ${proof.visits}.`}`] : []),
    ...(check?.scores
      ? [
          `- Used like a customer ${check.looks.length} time(s). Problems found each time: ${check.looks.join(', ')}.`,
          `- Scores out of 10: works ${check.scores.works}, design ${check.scores.design}, polish ${check.scores.polish}.`,
        ]
      : []),
    ...(run.checks ? [`- Automated checks on GitHub: ${run.checks}.`] : []),
  ];
}

export function writeReport(run, { paused } = {}) {
  const state = run.verdict ?? NOT_WORKING;
  const works = state !== NOT_WORKING;
  const why = paused ? [`It stopped early: ${paused}`, '', `Carry on with \`ideamill resume "${run.dir}"\`.`] : shortfall(run, state);
  const open = () => {
    if (run.mode === 'improve') return section('Take it', howToTake(run, works));
    return section('Open it', works ? whereToOpen(run) : ['There is nothing to open yet.', ...(run.unproved ? ['', run.unproved] : [])]);
  };
  const spent = `${money(run.spend.total)} of ${money(run.options.budget)}`;
  const text = [
    `# ${oneLine(run.name ?? 'Your idea')}: ${state}`,
    run.pitch,
    why.join('\n'),
    paused ? null : open(),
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
      `${spent}, over ${run.calls} agent sessions. This is Claude's own estimate; on a subscription it counts toward your usage instead.`,
      ...(run.spend.unconfirmed ? [`Up to ${money(run.spend.unconfirmed)} of that is a worst-case guess for sessions that were cut off.`] : []),
    ]),
  ].filter(Boolean).join('\n\n');
  fs.writeFileSync(paths(run.dir).report, `${text}\n`);
  return text;
}
