import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPlan, toTickets, frontier, parkDependents } from '../src/plan.js';

const ticket = (id, blocked_by = [], more = {}) => ({ id, title: id, kind: id === 'T1' ? 'scaffold' : 'feature', what: 'x', test_through: 'page', criteria: ['works'], blocked_by, sensitive: false, ...more });
const plan = (...tickets) => ({ spec: 'spec', tickets });

test('a sound plan has no problems', () => {
  assert.deepEqual(checkPlan(plan(ticket('T1'), ticket('T2', ['T1']), ticket('T3', ['T1', 'T2']))), []);
});

for (const [name, bad, message] of [
  ['no tickets', plan(), /no tickets/],
  ['repeated ids', plan(ticket('T1'), ticket('T2'), ticket('T2')), /T2 is used twice/],
  ['ids that are not plain', plan(ticket('T1'), ticket('../x')), /\.\.\/x is not a valid id/],
  ['unknown blockers', plan(ticket('T1'), ticket('T2', ['T9'])), /T2 waits for T9, which does not exist/],
  ['tickets waiting for each other', plan(ticket('T1'), ticket('T2', ['T3']), ticket('T3', ['T2'])), /wait for each other: T2, T3/],
  ['no scaffold', plan(ticket('T1', [], { kind: 'feature' })), /first ticket has to be the scaffold/],
  ['two scaffolds', plan(ticket('T1'), ticket('T2', [], { kind: 'scaffold' })), /Only the first/],
  ['nothing to check against', plan(ticket('T1', [], { criteria: [] })), /T1 has no criteria/],
  ['too many', plan(...Array.from({ length: 16 }, (_, i) => ticket(`T${i + 1}`))), /16 tickets/],
]) {
  test(`${name} is rejected`, () => assert.match(checkPlan(bad).join('\n'), message));
}

test('everything waits for the scaffold, then whatever is free can start', () => {
  const tickets = toTickets(plan(ticket('T1'), ticket('T2'), ticket('T3', ['T2'])));
  assert.deepEqual(frontier(tickets).map((t) => t.id), ['T1']);
  tickets[0].status = 'done';
  assert.deepEqual(frontier(tickets).map((t) => t.id), ['T2']);
});

test('setting one aside sets aside everything that needs it, and nothing else', () => {
  const tickets = toTickets(plan(ticket('T1'), ticket('T2'), ticket('T3', ['T2']), ticket('T4', ['T3']), ticket('T5')));
  tickets[0].status = 'done';
  tickets[1].status = 'aside';
  assert.deepEqual(parkDependents(tickets).map((t) => t.id), ['T3', 'T4']);
  assert.match(tickets[2].reason, /T2/);
  assert.deepEqual(frontier(tickets).map((t) => t.id), ['T5']);
});

test('an existing project needs no scaffold, and nothing has to wait for the first ticket', () => {
  const existing = plan(ticket('T1', [], { kind: 'feature' }), ticket('T2'));
  assert.deepEqual(checkPlan(existing, { existing: true }), []);
  assert.match(checkPlan(plan(ticket('T1')), { existing: true }).join(), /already exists/);
  assert.deepEqual(frontier(toTickets(existing, { existing: true })).map((t) => t.id), ['T1', 'T2']);
});

test('titles are kept to one short line, and never empty', () => {
  const [a, b] = toTickets(plan(ticket('T1', [], { title: `${'long '.repeat(100)}\nmore` }), ticket('T2', [], { title: ' ', what: 'Show the total\nand more' })));
  assert.ok(a.title.length <= 200 && !a.title.includes('\n'));
  assert.equal(b.title, 'Show the total');
});
