import fs from 'node:fs';
import path from 'node:path';
import { isAlive } from './alive.js';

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

export function createRun(dir, idea, options) {
  dir = path.resolve(dir);
  if (fs.existsSync(paths(dir).state)) {
    throw new Error(`${dir} already has a run. Use "ideamill resume" to continue it.`);
  }
  fs.mkdirSync(paths(dir).log, { recursive: true });
  const run = withDir(
    {
      version: 1,
      id: `${path.basename(dir)}-${Date.now().toString(36)}`,
      idea,
      options,
      stage: 'grill',
      spend: { total: 0, unconfirmed: 0 },
      calls: 0,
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

/** Written to a temporary file first, so a crash never leaves half a state file. */
export function saveRun(run) {
  const file = paths(run.dir).state;
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(run, null, 2));
  fs.renameSync(temp, file);
}

/** The process id of the conductor working on this folder, or null. */
export function runningPid(dir) {
  const { lock } = paths(dir);
  const pid = fs.existsSync(lock) ? Number(fs.readFileSync(lock, 'utf8')) : 0;
  return pid && isAlive(pid) ? pid : null;
}

export function lockRun(dir) {
  const { lock } = paths(dir);
  const pid = runningPid(dir);
  if (pid) throw new Error(`A run is already running in ${dir} (process ${pid}). If that is wrong, remove ${lock}.`);
  const unlock = () => fs.rmSync(lock, { force: true });
  unlock();
  fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
  return unlock;
}
