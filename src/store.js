import fs from 'node:fs';
import path from 'node:path';
import { birthOf, isAlive } from './alive.js';

export const paths = (dir) => {
  const root = path.join(dir, '.ideamill');
  return {
    root,
    state: path.join(root, 'run.json'),
    lock: path.join(root, 'lock'),
    answers: path.join(root, 'answers.json'),
    report: path.join(root, 'report.md'),
    log: path.join(root, 'log'),
    output: path.join(root, 'output.txt'),
  };
};

const withDir = (run, dir) => Object.defineProperty(run, 'dir', { value: dir, enumerable: false });

/** `mode` is 'new' for a product started from nothing, or 'improve' for a project that already exists. */
export function createRun(dir, idea, options, mode = 'new') {
  dir = path.resolve(dir);
  if (mode === 'improve') putAwayFinishedRun(dir);
  if (fs.existsSync(paths(dir).state)) {
    throw new Error(`${dir} already has a run. Use "ideamill resume" to continue it.`);
  }
  fs.mkdirSync(paths(dir).log, { recursive: true });
  const stamp = Date.now().toString(36);
  const run = withDir(
    {
      version: 1,
      id: `${path.basename(dir)}-${stamp}`,
      mode,
      idea,
      options,
      branch: mode === 'improve' ? `ideamill-${stamp}/result` : 'main',
      stage: mode === 'improve' ? 'prepare' : 'grill',
      spend: { total: 0, unconfirmed: 0 },
      calls: 0,
      holds: {},
      tickets: [],
      decisions: [],
      notes: [],
      createdAt: new Date().toISOString(),
    },
    dir,
  );
  saveRun(run);
  return run;
}

/** Makes room for a new run if the last one is over, or never got as far as starting work. */
function putAwayFinishedRun(dir) {
  const { root, state } = paths(dir);
  if (!fs.existsSync(state)) return;
  const last = loadRun(dir);
  if (!['done', 'prepare'].includes(last.stage) || runningPid(dir)) return;
  const shelf = path.join(root, 'past', last.id);
  fs.mkdirSync(shelf, { recursive: true });
  for (const name of fs.readdirSync(root)) if (name !== 'past') fs.renameSync(path.join(root, name), path.join(shelf, name));
}

export function loadRun(dir) {
  dir = path.resolve(dir);
  const file = paths(dir).state;
  if (!fs.existsSync(file)) throw new Error(`No ideamill run in ${dir}.`);
  try {
    return withDir(JSON.parse(fs.readFileSync(file, 'utf8')), dir);
  } catch (e) {
    throw new Error(`The saved run in ${file} is damaged: ${e.message}`);
  }
}

/** Written to a temporary file first, so nobody ever reads half a file. */
function writeWhole(file, value) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { flush: true }); // on the disk before it takes the old one's place
  fs.renameSync(temp, file);
}

export const saveRun = (run) => writeWhole(paths(run.dir).state, run);
export const saveAnswers = (dir, answers) => writeWhole(paths(dir).answers, answers);

/** The process id of the conductor working on this folder, or null. */
export function runningPid(dir) {
  const { lock } = paths(dir);
  if (!fs.existsSync(lock)) return null;
  const [number, birth] = fs.readFileSync(lock, 'utf8').split('\n');
  const pid = Number(number);
  // Another program may have the number by now. It is not ours to wait for, and certainly not to stop.
  return pid && birth && isAlive(pid) && birthOf(pid) === birth ? pid : null;
}

export function lockRun(dir) {
  const { lock } = paths(dir);
  const pid = runningPid(dir);
  if (pid) throw new Error(`A run is already running in ${dir} (process ${pid}). If that is wrong, remove ${lock}.`);
  const unlock = () => fs.rmSync(lock, { force: true });
  unlock();
  fs.writeFileSync(lock, `${process.pid}\n${birthOf(process.pid)}`, { flag: 'wx' });
  return unlock;
}
