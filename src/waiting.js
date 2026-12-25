// What to do when Claude does not answer: stop and say the fix, or wait and try again.
import { setTimeout as pause } from 'node:timers/promises';
import { RunStopped, WaitedTooLong } from './errors.js';

const MINUTE = 60_000;
export const ALLOWANCE = 24 * 60 * MINUTE; // clock time per run, however many agents are waiting
const GAPS = [1, 2, 4, 8, 16, 30];
const STEP = MINUTE / 2; // short sleeps, so a laptop that slept does not stretch the wait
const JUST_GONE = 60 * MINUTE;

export const realClock = { now: Date.now, sleep: (ms, { signal } = {}) => pause(ms, undefined, { signal }).catch(() => {}) };

const SIGN_IN = 'run `claude`, type `/login`';
const BILLING = 'check the billing and credit of your Claude account';
const ACCOUNT_LIMIT = 'raise the spending limit on your Claude account';
const SETUP = 'run `claude` once to see the whole message, and correct your setup';
export const INSTALL = 'install Claude Code so that the `claude` command works (check with `ideamill doctor`)';

const BY_STATUS = { 400: SETUP, 401: SIGN_IN, 402: BILLING, 403: SIGN_IN };
const LIMIT = /\b(usage|session|weekly|rate)[ -]limit\b|hit your .*limit|quota/i;
const TROUBLE = /overloaded|service unavailable|internal server error|connection error|network error|fetch failed|socket hang up|timed out|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN/i;

/**
 * `fatal` needs a person, `temporary` is worth waiting for, `unknown` is neither.
 * `quick` says whether another try after a few seconds could help.
 */
export function classify(status, text = '') {
  const fix = BY_STATUS[status]
    ?? (/spending limit|spend limit/i.test(text) ? ACCOUNT_LIMIT : /credit balance|billing/i.test(text) ? BILLING : null);
  if (fix) return { kind: 'fatal', fix };
  const limit = LIMIT.test(text);
  if (limit || status === 408 || status === 429 || status >= 500 || TROUBLE.test(text)) return { kind: 'temporary', quick: !limit };
  if (/not logged in|\/login|invalid api key|authentication_error/i.test(text)) return { kind: 'fatal', fix: SIGN_IN };
  return { kind: 'unknown', quick: !status };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const RESET = /\bresets?(?: at)? (?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* (\d{1,2})(?:,| at) )?(\d{1,2})(?::(\d\d))? ?(am|pm)?(?![\w:])(?: \(([\w+\-/]+)\))?/i;

/** The wall clock in a time zone, written as if it were UTC. Throws for a zone nobody knows. */
function wallTime(at, zone) {
  const format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
  const p = Object.fromEntries(format.formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
}

const fromWall = (wall, zone) => {
  const guess = wall - (wallTime(wall, zone) - wall);
  return wall - (wallTime(guess, zone) - guess);
};

/** When the message says the limit resets, or null unless that can be read with confidence. */
export function resetTime(message, now) {
  const stamp = message.match(/limit reached\|(\d{10})\b/i);
  if (stamp) return stamp[1] * 1000 > now ? stamp[1] * 1000 : null;
  const [, month, day, hour, minute = '0', half, zone] = message.match(RESET) ?? [];
  if (hour === undefined || (!half && minute === '0') || Number(minute) > 59) return null;
  if (half ? hour < 1 || hour > 12 : hour > 23) return null;
  const hours = half ? (hour % 12) + (half.toLowerCase() === 'pm' ? 12 : 0) : Number(hour);
  try {
    const where = zone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
    const today = new Date(wallTime(now, where));
    const at = (y, m, d) => fromWall(Date.UTC(y, m, d, hours, Number(minute)), where);
    if (month) {
      const m = MONTHS.indexOf(month.toLowerCase());
      const year = today.getUTCFullYear() + (today.getUTCMonth() === 11 && m === 0 ? 1 : 0);
      const time = at(year, m, Number(day));
      return time > now ? time : null;
    }
    const time = at(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    if (time > now) return time;
    // A time that has only just passed is stale, not a whole day away.
    return now - time < JUST_GONE ? null : at(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 1);
  } catch {
    return null;
  }
}

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
export const duration = (ms, round = Math.floor) => {
  const minutes = round(ms / MINUTE);
  const [h, m] = [Math.floor(minutes / 60), minutes % 60];
  return h ? [count(h, 'hour'), m && count(m, 'minute')].filter(Boolean).join(' ') : count(m, 'minute');
};
const timeOfDay = (at) => new Date(at).toTimeString().slice(0, 5);
const opening = (reason, next) => `Waiting for Claude: ${reason}. Next try at ${timeOfDay(next)}`;

/** Everything a run has waited, also before its allowance was last refilled. */
export const totalWaited = (wait) => (wait?.earlier ?? 0) + (wait?.used ?? 0);

/** The line `status` shows while a run is waiting. */
export const describeWait = ({ reason, next, since, used }, now) =>
  `${opening(reason, next)}, in ${duration(Math.max(0, next - now), Math.ceil)}. Waited ${duration(used + now - since)} of ${ALLOWANCE / 3_600_000} hours.`;

/**
 * One wait shared by every agent of a run, kept in `run.wait`. Call `join` before starting a
 * session and `after` when one failed for a temporary reason; both return once it is time to try.
 */
export function createWaiter({ run, save, clock = realClock, signal, say = () => {} }) {
  const stopped = new AbortController(); // a failure that needs a person ends everyone's wait
  let current = null;
  let round = 0;
  let step = 0;

  const saved = run.wait;
  if (saved?.spent) run.wait = { used: 0, earlier: totalWaited(saved), since: null }; // only a person resumes, so this is a fresh start
  else if (saved?.since) Object.assign(saved, { used: Math.min(ALLOWANCE, saved.used + Math.max(0, clock.now() - saved.since)), since: null });

  const giveUp = (reason, message) => {
    Object.assign(run.wait, { since: null, spent: true, reason }); // `used` stays what was really waited
    save();
    throw new WaitedTooLong(message, reason);
  };
  const tooLong = (reason) => `Claude stayed unavailable for the 24 hours this run may wait. The last reason: ${reason}`;

  /** Adds the time since the wait began, or since it was last added. */
  const tally = () => {
    const now = clock.now();
    run.wait.used = Math.min(ALLOWANCE, run.wait.used + Math.max(0, now - run.wait.since));
    run.wait.since = now;
  };

  async function sit(next) {
    const either = signal ? AbortSignal.any([signal, stopped.signal]) : stopped.signal;
    while (!either.aborted && clock.now() < next) await clock.sleep(Math.min(STEP, next - clock.now()), { signal: either });
    tally();
    run.wait.since = null; // time spent stopped is not waiting; only a crash leaves the start behind to count from
    save();
    if (signal?.aborted) throw new RunStopped();
    stopped.signal.throwIfAborted();
  }

  function start(reason) {
    run.wait ??= { used: 0, since: null };
    if (run.wait.spent) throw new WaitedTooLong(tooLong(run.wait.reason), run.wait.reason);
    const now = clock.now();
    const left = ALLOWANCE - run.wait.used;
    if (left <= 0) giveUp(reason, tooLong(reason));
    const reset = resetTime(reason, now);
    if (reset > now + left) giveUp(reason, `Claude will not be available again until after the 24 hours this run may wait are over. The reason: ${reason}`);
    const gap = reset ? reset + MINUTE - now : GAPS[Math.min(step++, GAPS.length - 1)] * MINUTE;
    const next = now + Math.min(gap, left);
    const shown = reason.replace(/[.\s]+$/, '');
    Object.assign(run.wait, { since: now, next, reason: shown });
    save();
    say(`${opening(shown, next)}.`);
    current = sit(next).finally(() => {
      current = null;
      round += 1;
    });
    return current;
  }

  return {
    get round() { return round; },
    get waiting() { return current !== null; },
    async join() {
      stopped.signal.throwIfAborted();
      if (run.wait?.spent) throw new WaitedTooLong(tooLong(run.wait.reason), run.wait.reason);
      await current;
    },
    /** `since` is the round the failed session started in. If a wait has ended since then, just try again. */
    async after(reason, since) {
      stopped.signal.throwIfAborted();
      if (!current && since < round && !run.wait?.spent) return;
      await (current ?? start(reason));
    },
    ok() {
      step = 0;
    },
    abandon(error) {
      stopped.abort(error);
    },
  };
}
