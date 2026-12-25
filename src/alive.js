import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

/** Whether a process is really running. A finished process nobody has collected yet does not count. */
export function isAlive(pid) {
  try {
    process.kill(pid, 0);
  } catch (e) {
    return e.code === 'EPERM';
  }
  try {
    return !/^\d+ \(.*\) Z/s.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return true; // no /proc on macOS
  }
}

export const PS = '/bin/ps';
const UNKNOWN = 'unknown'; // nothing here can tell, so the number alone has to do

/**
 * Something that tells this process from a later one given the same number, or null if there is no such process.
 * Numbers are used again after a restart, and in a container almost at once.
 */
export function birthOf(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    return `${boot} ${stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]}`;
  } catch {
    // No /proc on macOS. By its full path, as PATH may be short, and in one language and time zone, so it always reads the same.
    const { stdout, error } = spawnSync(PS, ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC' } });
    return error ? UNKNOWN : stdout.trim() || null;
  }
}
