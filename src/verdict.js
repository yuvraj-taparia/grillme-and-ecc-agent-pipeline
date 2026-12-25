// What a run may claim. Decided here from the program's own records, never by an agent.
export const READY = 'Ready';
export const PARTS_MISSING = 'Works, with parts missing';
export const NOT_WORKING = 'Not working yet';

/** `tree` is the trunk's tree now: a proof of any other version proves nothing about it. */
export function verdict(run, tree) {
  if (!run.proof) return NOT_WORKING;
  // With later work on the trunk, the proved version is what gets handed over.
  const whole = run.proof.tree === tree && run.tickets.every((t) => !t.id.startsWith('T') || t.status === 'done');
  const looked = Boolean(run.check?.passed && run.check.looks.length && !run.check.skipped);
  // A project being improved has its own automation, which is never asked.
  const checked = ['passed', 'none'].includes(run.checks) || (run.mode === 'improve' && !run.checks);
  return whole && looked && checked ? READY : PARTS_MISSING;
}
