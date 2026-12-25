import path from 'node:path';
import { isAlive, PS } from './alive.js';
import { run as exec } from './proc.js';
import { paths, saveRun } from './store.js';

/**
 * After a crash, agent sessions may still be running and spending. Stops them, and counts
 * the most they could have cost. Only touches processes that name this run's own files.
 */
export async function clearLeftovers(run) {
  run.holds ??= {};
  // Without a UTF-8 locale, ps does not print accents as they are.
  const ours = new RegExp(path.join(paths(run.dir).root, 'prompts').replace(/[\\^$.*+?()[\]{}|]/g, '\\$&').replace(/[^\x20-\x7e]+/g, '.+'));
  for (const { cap, pid } of Object.values(run.holds)) {
    const command = isAlive(pid) ? (await exec(PS, ['-ww', '-o', 'command=', '-p', String(pid)]).catch(() => null))?.stdout ?? '' : '';
    if (ours.test(command)) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        /* it ended by itself */
      }
    }
    run.spend.total += cap;
    run.spend.unconfirmed += cap;
  }
  run.holds = {};
  saveRun(run);
}
