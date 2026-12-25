import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { conduct, hasLaterWork, publishRun } from './conductor.js';
import { examine } from './doctor.js';
import { showQuestion } from './grill.js';
import { createNotifier } from './notify.js';
import { resumeCommand } from './report.js';
import { READY } from './verdict.js';
import { createRun, loadRun, paths, runningPid, saveAnswers } from './store.js';
import { describeWait } from './waiting.js';
import { money, quote } from './words.js';

const PROGRAM = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/ideamill.js');

const HELP = `ideamill: one idea in, a finished web app out.

  ideamill make "your idea"        Build a new product
  ideamill improve "your goal"     Improve the npm project in this folder, on a new branch
  ideamill status [folder]         See how it is going, and any questions for you
  ideamill answer [folder] Q1="…"  Answer its questions while it runs on its own
  ideamill stop [folder]           Stop a run in the background. Nothing is lost
  ideamill resume [folder]         Carry on after a stop
  ideamill publish [folder]        Make the product public (only ever done by you)
  ideamill doctor                  Check what is installed

Options for make, improve and resume
  --budget 30       Stop at this many dollars
  --alone           Ask nothing and decide everything
  --wait 10         Minutes to wait for answers before deciding alone
  --detach          Run in the background
  --parallel 3      How many builders at once
  --model opus      Use one model for the whole team
  --local           Keep everything on this computer: no GitHub, no preview link
  --no-preview      Do not put up a preview link

Only for make and improve
  --dir folder      Where it goes, or which project to improve
  --name name       A name for the folder and the repository
  --idea-file file  Read the idea or goal from a file

Only for resume
  --retry           Try again what was set aside
`;

const FLAGS = {
  budget: { type: 'string' }, wait: { type: 'string' }, parallel: { type: 'string' }, model: { type: 'string' },
  dir: { type: 'string' }, name: { type: 'string' }, 'idea-file': { type: 'string' },
  alone: { type: 'boolean' }, detach: { type: 'boolean' }, local: { type: 'boolean' }, retry: { type: 'boolean' },
  'no-preview': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
};

const SMALL_WORDS = new Set('a an and app application for from i in it make me my of on or site so some that the to tool want web website which with your'.split(' '));

/** A short, safe folder and repository name from the idea. */
export function slug(idea) {
  const words = idea.normalize('NFKD').toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const telling = words.filter((w) => !SMALL_WORDS.has(w));
  return (telling.length ? telling : words).slice(0, 4).join('-').slice(0, 50) || 'idea';
}

/** A folder's own name, made safe for GitHub and Vercel. Not shortened: the owner chose it. */
export const repoName = (name) => name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50).replace(/-$/, '') || 'idea';

const numberFlag = (flags, name, fallback) => {
  if (flags[name] === undefined) return fallback;
  const n = Number(flags[name]);
  if (!Number.isFinite(n) || n < 0 || flags[name].trim() === '') throw new Error(`--${name} has to be a number.`);
  return n;
};

function freeFolder(name) {
  for (let n = 1; ; n += 1) {
    const dir = path.resolve(n === 1 ? name : `${name}-${n}`);
    if (!fs.existsSync(dir)) return dir;
  }
}

/** Says what is needed and missing, before anything is created or spent. */
async function preflight({ web }) {
  const found = await examine();
  const missing = found.filter((f) => f.needed && !f.ok && (web || f.id !== 'browser'));
  if (missing.length) throw new Error(`Not ready yet:\n${missing.map((m) => `  ✗ ${m.name}: ${m.fix}`).join('\n')}`);
  return Object.fromEntries(found.map((f) => [f.id, f]));
}

async function start(mode, words, flags) {
  const idea = (flags['idea-file'] ? fs.readFileSync(flags['idea-file'], 'utf8') : words.join(' ')).trim();
  if (!idea && mode === 'new') throw new Error('What is the idea? Try: ideamill make "a page that splits a bill between friends"');
  const settings = {
    budget: numberFlag(flags, 'budget', 30),
    waitMinutes: flags.alone ? 0 : numberFlag(flags, 'wait', 10),
    parallel: Math.max(1, Math.floor(numberFlag(flags, 'parallel', 3))),
    model: flags.model,
  };
  const dir = mode === 'improve' ? path.resolve(flags.dir ?? '.') : flags.dir ? path.resolve(flags.dir) : freeFolder(flags.name ?? slug(idea));
  if (mode === 'new' && fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`${dir} is not empty. Pick another folder with --dir.`);
  const has = await preflight({ web: mode === 'new' });
  const github = mode === 'new' && !flags.local && has.github.ok;
  Object.assign(settings, {
    hostName: repoName(path.basename(dir)),
    host: github ? 'github' : 'local',
    ci: has.github.workflows,
    preview: mode === 'new' && !flags.local && !flags['no-preview'] && has.vercel.ok ? 'vercel' : 'local',
  });
  createRun(dir, idea || 'Find what would most improve this project for the people who use it, and do it.', settings, mode);
  console.log(`Working in ${dir}`);
  const leaves = [github && 'a private GitHub repository', settings.preview === 'vercel' && 'a private preview on Vercel'].filter(Boolean);
  console.log(`Limit: about ${money(settings.budget)}. ${leaves.length ? `It will make ${leaves.join(' and ')}.` : 'Everything stays on this computer.'}`);
  return flags.detach ? detach(dir) : work(dir);
}

function detach(dir, flags = {}) {
  const extra = Object.entries(flags).filter(([name]) => name !== 'detach').flatMap(([k, v]) => (v === true ? [`--${k}`] : [`--${k}`, String(v)]));
  const log = fs.openSync(paths(dir).output, 'a');
  spawn(process.execPath, [PROGRAM, 'resume', dir, ...extra], { detached: true, stdio: ['ignore', log, log] }).unref();
  console.log(`Running in the background.\n  ideamill status ${quote(dir)}`);
}

async function work(dir, options = {}) {
  const stop = new AbortController();
  process.on('SIGINT', () => {
    if (stop.signal.aborted) process.exit(130);
    console.log('\nStopping. Everything so far is saved. Press Ctrl-C again to quit at once.');
    stop.abort();
  });
  for (const goodbye of ['SIGTERM', 'SIGHUP']) process.on(goodbye, () => stop.abort()); // SIGHUP: the terminal was closed
  const say = (text) => console.log(`${new Date().toTimeString().slice(0, 5)}  ${text}`);
  try {
    await conduct(dir, { say, notify: createNotifier(), signal: stop.signal, options });
    console.log(`\n${fs.readFileSync(paths(dir).report, 'utf8')}`);
  } catch (e) {
    throw new Error(`${e.message}\n\nEverything so far is saved. Carry on with:\n  ${resumeCommand(loadRun(dir))}`);
  }
}

function resume([dir = '.'], flags) {
  const run = loadRun(dir);
  if (run.stage === 'done' && !flags.retry && fs.existsSync(paths(run.dir).report)) throw new Error('That run is finished. Use --retry to try again what was set aside.');
  for (const name of ['dir', 'name', 'idea-file']) if (flags[name]) throw new Error(`--${name} cannot be changed once a run has started.`);
  if (flags.local && run.repo) throw new Error(`This run already uses ${run.repo.url}, so --local cannot apply.`);
  const options = { retry: flags.retry || undefined };
  if (flags.local) options.host = 'local';
  if (flags.local || flags['no-preview']) options.preview = 'local';
  if (flags.alone || flags.wait !== undefined) options.waitMinutes = flags.alone ? 0 : numberFlag(flags, 'wait');
  if (flags.budget !== undefined) options.budget = numberFlag(flags, 'budget');
  if (flags.parallel !== undefined) options.parallel = Math.max(1, Math.floor(numberFlag(flags, 'parallel')));
  if (flags.model) options.model = flags.model;
  if (runningPid(run.dir)) throw new Error('That run is already going. See it with "ideamill status".');
  return flags.detach ? detach(run.dir, flags) : work(run.dir, options);
}

function status([dir = '.']) {
  const run = loadRun(dir);
  if (run.stage === 'done' && fs.existsSync(paths(run.dir).report)) return console.log(fs.readFileSync(paths(run.dir).report, 'utf8'));
  const pid = runningPid(run.dir);
  const lines = [`${run.name ?? 'Your idea'}: ${run.stage}, ${pid ? 'running' : 'not running'}.${!pid && run.verdict ? ` ${run.verdict}.` : ''} Spent ${money(run.spend.total)} of ${money(run.options.budget)}.`];
  if (run.questions && !run.answers && !fs.existsSync(paths(run.dir).answers)) {
    const minutes = Math.max(0, Math.ceil((run.askUntil - Date.now()) / 60_000));
    lines.push('', `Questions for you. In ${minutes} minute(s) I decide what you have not answered.`, '', run.questions.map(showQuestion).join('\n\n'), '', `Answer with: ideamill answer ${quote(run.dir)} Q1="yes" Q2="…"`);
  }
  if (pid && run.wait?.since) lines.push('', describeWait(run.wait, Date.now()));
  const mark = { done: '✓', building: '…', aside: '✗', todo: ' ' };
  if (run.tickets.length) lines.push('', ...run.tickets.map((t) => ` ${mark[t.status]} ${t.id} ${t.title}`));
  if (!pid && run.paused) lines.push('', `It stopped because: ${run.paused}`);
  if (!pid) lines.push('', `Carry on with: ${resumeCommand(run)}`);
  console.log(lines.join('\n'));
}

function stop([dir = '.']) {
  const run = loadRun(dir);
  const pid = runningPid(run.dir);
  if (!pid) throw new Error('That run is not running.');
  process.kill(pid, 'SIGTERM');
  console.log(`Stopping. Carry on later with: ${resumeCommand(run)}`);
}

function answer(words) {
  const [dir, given] = /^Q\d+=/i.test(words[0] ?? '') ? ['.', words] : [words[0] ?? '.', words.slice(1)];
  const run = loadRun(dir);
  if (!run.questions) throw new Error('It has not asked anything yet.');
  if (run.answers) throw new Error('It has already moved on from the questions.');
  if (!given.length) throw new Error('What is the answer? Use the form Q1="your answer". It decides whatever you leave out.');
  const known = new Set(run.questions.map((q) => q.id));
  const answers = Object.fromEntries(
    given.map((g) => {
      const [, id, text] = g.match(/^(Q\d+)=(.*)$/is) ?? [];
      if (!known.has(id?.toUpperCase())) throw new Error(`"${g}" does not answer one of its questions. Use the form Q1="your answer".`);
      return [id.toUpperCase(), text];
    }),
  );
  saveAnswers(run.dir, answers);
  console.log('Thanks. I decide the rest.');
}

async function publish([dir = '.']) {
  const run = loadRun(dir);
  if (!run.vercel?.holding) throw new Error('There is no preview to publish. Set up Vercel with "vercel login", then make the product again or deploy it yourself.');
  if (!process.stdin.isTTY) throw new Error('Publishing makes this public, so it has to be run by a person in a terminal.');
  const name = path.basename(run.dir);
  if (run.verdict !== READY) console.log('Careful: this product is not Ready. See the report.');
  if (await hasLaterWork(run.dir)) console.log('Careful: the project has changed since it was last shown to work. Those later changes will not be published.');
  const ask = readline.createInterface({ input: process.stdin, output: process.stdout });
  const typed = await ask.question(`This puts "${run.name}" on the public internet for everyone.\nType ${name} to go ahead: `);
  ask.close();
  if (typed.trim() !== name) return console.log('Nothing was published.');
  const { url, access } = await publishRun(run.dir);
  console.log(access === 'private' ? `It is up at ${url}, but visitors are asked to sign in. Turn off Deployment Protection for production in the project settings on Vercel.` : `Public now: ${url}`);
}

async function doctor() {
  const found = await examine();
  for (const f of found) console.log(`${f.ok ? '✓' : f.needed ? '✗' : '–'} ${f.name}: ${f.ok ? f.good : f.fix}`);
  if (found.some((f) => f.needed && !f.ok)) process.exitCode = 1;
}

const commands = {
  make: (words, flags) => start('new', words, flags),
  improve: (words, flags) => start('improve', words, flags),
  resume, stop, status, answer, publish, doctor,
};

export async function main(argv) {
  try {
    const { values: flags, positionals: [command, ...words] } = parseArgs({ args: argv, options: FLAGS, allowPositionals: true });
    if (!command || flags.help) return console.log(HELP);
    if (!Object.hasOwn(commands, command)) throw new Error(`There is no "${command}" command. Run "ideamill" to see them all.`);
    if (process.env.IDEAMILL_INSIDE && ['make', 'improve', 'resume', 'publish'].includes(command)) {
      throw new Error('This cannot be started from inside a run, because it would spend money nobody agreed to.');
    }
    await commands[command](words, flags);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
