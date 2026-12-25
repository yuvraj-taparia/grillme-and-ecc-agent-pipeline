const MAX_TICKETS = 15;

/** Everything wrong with a plan, in words the planner can act on. Empty means it can be built. */
export function checkPlan({ tickets }, { existing = false } = {}) {
  if (!tickets?.length) return ['The plan has no tickets.'];
  const problems = [];
  const ids = new Set();
  for (const t of tickets) {
    if (!/^T\d{1,3}$/.test(t.id)) problems.push(`${t.id} is not a valid id. Use T1, T2 and so on.`);
    if (ids.has(t.id)) problems.push(`${t.id} is used twice.`);
    ids.add(t.id);
    if (!t.criteria.length) problems.push(`${t.id} has no criteria to check it against.`);
  }
  if (tickets.length > MAX_TICKETS) problems.push(`${tickets.length} tickets is too many. Use ${MAX_TICKETS} at most.`);
  if (existing) {
    if (tickets.some((t) => t.kind === 'scaffold')) problems.push('The project already exists, so no ticket can be a scaffold.');
  } else {
    if (tickets[0].kind !== 'scaffold') problems.push('The first ticket has to be the scaffold.');
    if (tickets[0].blocked_by.length) problems.push('The first ticket cannot wait for anything.');
    if (tickets.slice(1).some((t) => t.kind === 'scaffold')) problems.push('Only the first ticket can be a scaffold.');
  }
  for (const t of tickets) {
    for (const b of t.blocked_by) if (!ids.has(b)) problems.push(`${t.id} waits for ${b}, which does not exist.`);
  }
  if (problems.length) return problems;

  const ready = new Set();
  for (let grew = true; grew; ) {
    grew = false;
    for (const t of tickets) {
      if (!ready.has(t.id) && t.blocked_by.every((b) => ready.has(b))) grew = Boolean(ready.add(t.id));
    }
  }
  const stuck = tickets.filter((t) => !ready.has(t.id)).map((t) => t.id);
  return stuck.length ? [`These tickets wait for each other: ${stuck.join(', ')}.`] : [];
}

const firstLine = (text) => (text ?? '').trim().split('\n')[0].trim().slice(0, 200).trim();

export const newTicket = (fields) => ({
  blockedBy: [], sensitive: false, status: 'todo', attempts: 0, collisions: 0, history: [], notes: [], ...fields,
  title: firstLine(fields.title) || firstLine(fields.what) || fields.id, // GitHub refuses empty and very long titles
});

export const toTickets = ({ tickets }, { existing = false } = {}) =>
  tickets.map((t, i) =>
    newTicket({
      id: t.id,
      title: t.title,
      kind: t.kind,
      what: t.what,
      testThrough: t.test_through,
      criteria: t.criteria,
      blockedBy: i && !existing && !t.blocked_by.length ? [tickets[0].id] : t.blocked_by,
      sensitive: t.sensitive,
    }),
  );

const statusOf = (tickets) => new Map(tickets.map((t) => [t.id, t.status]));

/** Tickets that can start now. */
export function frontier(tickets) {
  const status = statusOf(tickets);
  return tickets.filter((t) => t.status === 'todo' && t.blockedBy.every((b) => status.get(b) === 'done'));
}

/** Sets aside tickets that need something already set aside. Returns the ones it moved. */
export function parkDependents(tickets) {
  const moved = [];
  for (;;) {
    const status = statusOf(tickets);
    const next = tickets.find((t) => t.status === 'todo' && t.blockedBy.some((b) => status.get(b) === 'aside'));
    if (!next) return moved;
    next.status = 'aside';
    next.reason = `It needs ${next.blockedBy.filter((b) => status.get(b) === 'aside').join(' and ')}, which was set aside.`;
    moved.push(next);
  }
}
