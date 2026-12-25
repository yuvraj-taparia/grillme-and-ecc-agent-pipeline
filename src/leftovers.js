import path from 'node:path';
import { isAlive } from './alive.js';
import { run as exec } from './proc.js';
import { paths, saveRun } from './store.js';

/**
 * After a crash, agent sessions may still be running and spending. Stops them, and counts
 * the most they could have cost. Only touches processes that name this run's own files.
 */
export async function clearLeftovers(run) {
  run.holds ??= {};
  const ours = path.join(paths(run.dir).root, 'prompts');
  for (const { cap, pid } of Object.values(run.holds)) {
    const command = isAlive(pid) ? (await exec('ps', ['-ww', '-o', 'command=', '-p', String(pid)])).stdout : '';
    if (command.includes(ours)) {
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
