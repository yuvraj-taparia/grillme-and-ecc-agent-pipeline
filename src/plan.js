const MAX_TICKETS = 15;
const MAX_STEPS = 7;

export const oneLine = (text) => text.replace(/[\s\p{Cc}]+/gu, ' ').trim();

/** What is wrong with the main job. Empty means a stranger could follow it. */
export function checkSteps(steps) {
  const problems = [];
  if (!steps?.length) problems.push('The plan has no main job. List 1 to 7 steps, each with what to do and what you then see.');
  else if (steps.length > MAX_STEPS) problems.push(`The main job has ${steps.length} steps. Use ${MAX_STEPS} at most.`);
  steps?.forEach((s, i) => {
    if (!oneLine(s.do ?? '') || !oneLine(s.see ?? '')) problems.push(`Step ${i + 1} of the main job is blank. Say both what to do and what you then see.`);
  });
  return problems;
}

/** What is wrong with the tickets said to deliver the main job. */
function checkMainTickets(tickets, { existing }) {
  const problems = [];
  if (!tickets.some((t) => t.main)) problems.push('No ticket is marked main. Mark the tickets that deliver the main job.');
  if (!existing && !tickets[0].main) problems.push('The first ticket has to be a main ticket.');
  const optional = new Set(tickets.filter((t) => !t.main).map((t) => t.id));
  const firstOptional = tickets.findIndex((t) => !t.main);
  tickets.forEach((t, i) => {
    if (!t.main) return;
    if (firstOptional >= 0 && i > firstOptional) problems.push(`${t.id} is a main ticket but is listed after an optional one. List every main ticket first.`);
    for (const b of t.blocked_by) if (optional.has(b)) problems.push(`${t.id} is a main ticket but waits for ${b}, which is optional.`);
  });
  return problems;
}

/** Everything wrong with a plan, in words the planner can act on. Empty means it can be built. */
export function checkPlan(made, { existing = false } = {}) {
  const { tickets } = made;
  if (!tickets?.length) return ['The plan has no tickets.'];
  const problems = checkMainTickets(tickets, { existing });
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
  blockedBy: [], sensitive: false, main: false, status: 'todo', attempts: 0, collisions: 0, history: [], notes: [], ...fields,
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
      main: Boolean(t.main),
      touches: [...new Set(t.touches ?? [])],
      parts: [...new Set(t.parts ?? [])],
    }),
  );

/** The steps of the main job, numbered by the program. One line each, so none can pose as a heading. */
export const numberSteps = (steps) => steps.map((s, i) => ({ id: `M${i + 1}`, do: oneLine(s.do), see: oneLine(s.see) }));

export const mainJobDoc = (steps) => ['## Main job', '', ...steps.map((s) => `- ${s.id}: ${s.do} (you see: ${s.see})`)].join('\n');

/** Runs saved before there was a main job: the first ticket stands for it, so no agent is needed. */
export function adoptMainJob(run) {
  const [first] = run.tickets;
  // Whatever the first ticket waits for has to count as main too, or nothing could ever start.
  const main = new Set([first.id]);
  for (const id of main) for (const b of run.tickets.find((t) => t.id === id)?.blockedBy ?? []) main.add(b);
  for (const t of run.tickets) t.main = main.has(t.id);
  run.mainJob = numberSteps(first.criteria.slice(0, MAX_STEPS).map((see) => ({ do: 'Open the product and try this', see })));
}

const statusOf = (tickets) => new Map(tickets.map((t) => [t.id, t.status]));

/** Tickets that can start now, in list order. Optional ones wait for the whole main job. */
export function frontier(tickets) {
  const status = statusOf(tickets);
  const mainOpen = tickets.some((t) => t.main && !['done', 'aside'].includes(t.status));
  return tickets.filter((t) => t.status === 'todo' && (t.main || !mainOpen) && t.blockedBy.every((b) => status.get(b) === 'done'));
}

/** List order, except that what a ticket needs is at least as valuable, so it comes first. Status does not change it. */
export function byValue(tickets) {
  const byId = new Map(tickets.map((t) => [t.id, t]));
  const order = new Set();
  const seen = new Set(); // a saved plan with a circle in it must not loop for ever
  const place = (t) => {
    if (seen.has(t.id)) return;
    seen.add(t.id);
    for (const b of t.blockedBy) if (byId.has(b)) place(byId.get(b));
    order.add(t);
  };
  tickets.forEach(place);
  return [...order];
}

/** Sets aside tickets that need something already set aside. Returns the ones it moved. */
export function parkDependents(tickets) {
  const moved = [];
  for (;;) {
    const status = statusOf(tickets);
    const next = tickets.find((t) => t.status === 'todo' && t.blockedBy.some((b) => status.get(b) === 'aside'));
    if (!next) return moved;
    const needs = next.blockedBy.filter((b) => status.get(b) === 'aside');
    next.status = 'aside';
    next.reason = `It needs ${needs.join(' and ')}, which was set aside.`;
    if (needs.every((b) => tickets.find((t) => t.id === b).dropped)) next.dropped = true; // money is the reason here too
    moved.push(next);
  }
}
