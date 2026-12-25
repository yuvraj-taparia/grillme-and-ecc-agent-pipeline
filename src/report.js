import fs from 'node:fs';
import { paths } from './store.js';
import { money } from './words.js';

const section = (title, lines) => (lines.length ? `## ${title}\n\n${lines.join('\n')}` : null);
const built = (run) => run.tickets.filter((t) => t.status === 'done' && t.kind !== 'docs');
const missing = (run) => run.tickets.filter((t) => t.status === 'aside');
const firstLine = (text) => text.split('\n').filter(Boolean).slice(0, 3).join(' ');

/** Nothing serious is wrong with what was built. */
const isSound = (run) => Boolean(run.check?.passed) && run.checks !== 'failed';
/** Everything that was planned is there. */
const isWhole = (run) => !run.tickets.some((t) => t.status === 'aside' && t.id.startsWith('T'));
export const isReady = (run) => isSound(run) && isWhole(run);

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
  ...missing(run).map((t) => `- Not finished: ${t.title}`),
  ...(run.check?.open ?? []).map((b) => `- (${b.severity}) ${b.title}`),
  ...run.notes.map((n) => `- ${n}`),
];

function whereToOpen(run) {
  const p = run.preview;
  if (p?.kind !== 'vercel') {
    return [`Open it on this computer: \`cd "${run.dir}" && npm install && npm run build && PORT=4173 npm run preview\`, then http://localhost:4173`, ...(p?.problem ? ['', `There is no preview link: ${p.problem}`] : [])];
  }
  const access = {
    private: 'Only you can open it: a stranger is asked to sign in.',
    'anyone with the link': '**Anyone with this link can open it.** To lock it, turn on Deployment Protection in the project settings on Vercel.',
    unknown: 'I could not tell whether strangers can open it. Try it in a private window.',
  }[p.access];
  return [`Preview: ${p.url}`, access, '', `To make it public, run \`ideamill publish "${run.dir}"\`.`];
}

const howToTake = (run) => [
  `The work is on the branch \`${run.branch}\`. Your own branch has not changed.`,
  '',
  `- Look at it: \`git diff ${run.from}...${run.branch}\``,
  `- Take it: \`git merge ${run.branch}\``,
  `- Throw it away: \`git branch -D ${run.branch}\``,
];

export function writeReport(run, { paused } = {}) {
  const state = paused ? 'paused' : isReady(run) ? 'ready' : isSound(run) ? 'incomplete' : 'not ready yet';
  const why = paused
    ? [paused, '', `Carry on with \`ideamill resume "${run.dir}"\`.`]
    : isReady(run)
      ? []
      : [isSound(run) ? 'What is there works, but part of the plan could not be finished.' : run.checks === 'failed' ? 'The automated checks on GitHub fail on the finished product.' : 'There are still serious problems, listed below.'];
  const spent = `${money(run.spend.total)} of ${money(run.options.budget)}`;
  const text = [
    `# ${run.name ?? 'Your idea'}: ${state}`,
    run.pitch,
    why.join('\n'),
    paused ? null : run.mode === 'improve' ? section('Take it', howToTake(run)) : section('Open it', whereToOpen(run)),
    run.repo ? `Code: ${run.repo.url}${run.release ? `\nRelease: ${run.release}` : ''}` : `Code: ${run.dir}`,
    section('Built', built(run).map((t) => `- ${t.title}${t.pr ? ` (#${t.pr})` : ''}`)),
    section('Not finished', missing(run).map((t) => `- **${t.title}**: ${firstLine(t.reason)}`)),
    section('Known problems', problems(run).filter((p) => !p.startsWith('- Not finished'))),
    section('Reviewers would also change', built(run).flatMap((t) => t.notes.filter((n) => n.startsWith('[medium]')).map((n) => `- ${t.title}: ${n.slice(9)}`))),
    section('Things only you can do', (run.needsHuman ?? []).map((n) => `- ${n}`)),
    section('What was decided', run.decisions.map((d) => `- **${d.question}** ${d.answer}${d.by === 'you' ? ' (you)' : `\n  - My call: ${d.why}`}`)),
    run.check?.scores
      ? section('How it was checked', [
          `- Used like a customer ${run.check.looks.length} time(s). Problems found each time: ${run.check.looks.join(', ')}.`,
          `- Scores out of 10: works ${run.check.scores.works}, design ${run.check.scores.design}, polish ${run.check.scores.polish}.`,
          ...(run.checks ? [`- Automated checks on GitHub: ${run.checks}.`] : []),
        ])
      : null,
    section('Cost', [
      `${spent}, over ${run.calls} agent sessions. This is Claude's own estimate; on a subscription it counts toward your usage instead.`,
      ...(run.spend.unconfirmed ? [`Up to ${money(run.spend.unconfirmed)} of that is a worst-case guess for sessions that were cut off.`] : []),
    ]),
  ].filter(Boolean).join('\n\n');
  fs.writeFileSync(paths(run.dir).report, `${text}\n`);
  return text;
}
