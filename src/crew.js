// Who works on a ticket. A slice that needs both sides gets both, one after the other in the same folder.

const both = (parts) => ['backend', 'frontend'].filter((p) => parts.includes(p)); // the screen builds on what is behind it

/** Those who design a ticket, in order. Work with no sides, such as tooling, gets the one who thinks in rules. */
export function designersOf(ticket) {
  if (ticket.kind === 'docs') return [];
  const parts = both(ticket.parts ?? []);
  return (parts.length ? parts : ['backend']).map((p) => `${p}-designer`);
}

/** Those who build it, in order. Whoever fixes something has to see both sides of it. */
export function makersOf(ticket, last) {
  if (ticket.kind === 'docs') return ['writer'];
  if (last) return [last.kind === 'review' ? 'builder' : 'debugger'];
  if (['bug', 'fix'].includes(ticket.kind)) return ['debugger'];
  const parts = both(ticket.parts ?? []);
  return ticket.kind === 'scaffold' || !parts.length ? ['builder'] : parts.map((p) => `${p}-developer`);
}

/** Those who read the finished work without having made it. */
export function reviewersOf(ticket) {
  if (ticket.kind === 'docs') return ['docs-reviewer'];
  return [
    'reviewer', 'reviewer',
    ...(['scaffold', 'feature', 'bug'].includes(ticket.kind) ? ['test-engineer'] : []),
    ...(ticket.touches ?? []).map((what) => `${what}-reviewer`),
    ...(ticket.sensitive ? ['security'] : []),
  ];
}
