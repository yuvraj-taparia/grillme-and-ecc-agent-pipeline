import test from 'node:test';
import assert from 'node:assert/strict';
import { adoptMainJob, checkPlan, checkSteps, numberSteps, toTickets, frontier, parkDependents } from '../src/plan.js';

const ticket = (id, blocked_by = [], more = {}) => ({ id, title: id, kind: id === 'T1' ? 'scaffold' : 'feature', what: 'x', test_through: 'page', criteria: ['works'], blocked_by, sensitive: false, main: id === 'T1', ...more });
const step = { do: 'Open it', see: 'A greeting' };
const plan = (...tickets) => ({ technical: 'x', tickets });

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
  ['no main ticket', plan(ticket('T1', [], { main: false })), /No ticket is marked main/],
  ['a main ticket after an optional one', plan(ticket('T1'), ticket('T2'), ticket('T3', [], { main: true })), /T3 is a main ticket but is listed after an optional one/],
  ['a main ticket waiting for an optional one', plan(ticket('T1'), ticket('T2', ['T3'], { main: true }), ticket('T3')), /T2 is a main ticket but waits for T3, which is optional/],
  ['a first ticket that is not main', plan(ticket('T1', [], { main: false }), ticket('T2', [], { main: true })), /first ticket has to be a main ticket/],
  ['too many', plan(...Array.from({ length: 16 }, (_, i) => ticket(`T${i + 1}`))), /16 tickets/],
]) {
  test(`${name} is rejected`, () => assert.match(checkPlan(bad).join('\n'), message));
}

for (const [name, steps, message] of [
  ['no main job', undefined, /no main job/],
  ['an empty main job', [], /no main job/],
  ['a main job of 8 steps', Array(8).fill(step), /8 steps.*7 at most/],
  ['a blank action', [step, { do: '  ', see: 'x' }], /Step 2 of the main job is blank/],
  ['a blank result', [{ do: 'x', see: '' }], /Step 1 of the main job is blank/],
]) {
  test(`${name} is rejected`, () => assert.match(checkSteps(steps).join('\n'), message));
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
  const existing = plan(ticket('T1', [], { kind: 'feature' }), ticket('T2', [], { main: true }));
  assert.deepEqual(checkPlan(existing, { existing: true }), []);
  assert.match(checkPlan(plan(ticket('T1')), { existing: true }).join(), /already exists/);
  assert.deepEqual(frontier(toTickets(existing, { existing: true })).map((t) => t.id), ['T1', 'T2']);
});

test('titles are kept to one short line, and never empty', () => {
  const [a, b] = toTickets(plan(ticket('T1', [], { title: `${'long '.repeat(100)}\nmore` }), ticket('T2', [], { title: ' ', what: 'Show the total\nand more' })));
  assert.ok(a.title.length <= 200 && !a.title.includes('\n'));
  assert.equal(b.title, 'Show the total');
});

test('seven steps are fine, and they are numbered in order, each on one line', () => {
  assert.deepEqual(checkSteps(Array(7).fill(step)), []);
  assert.deepEqual(numberSteps([step, { do: ' Type a name\n## Ready ', see: 'It\nanswers' }]), [
    { id: 'M1', do: 'Open it', see: 'A greeting' },
    { id: 'M2', do: 'Type a name ## Ready', see: 'It answers' },
  ]);
});

test('optional tickets wait until every main ticket is finished or set aside', () => {
  const tickets = toTickets(plan(ticket('T1'), ticket('T2', [], { main: true }), ticket('T3'), ticket('T4')));
  tickets[0].status = 'done';
  assert.deepEqual(frontier(tickets).map((t) => t.id), ['T2']);
  tickets[1].status = 'building';
  assert.deepEqual(frontier(tickets), []);
  tickets[1].status = 'aside';
  assert.deepEqual(frontier(tickets).map((t) => t.id), ['T3', 'T4']);
});

const saved = (tickets) => ({ tickets: tickets.map((t) => ({ blockedBy: [], criteria: ['works'], status: 'todo', ...t })) });

test('an older run gets its main job from the first ticket, 7 steps at most', () => {
  const run = saved([{ id: 'T1', criteria: Array.from({ length: 9 }, (_, i) => `sees ${i + 1}`) }, { id: 'T2' }]);
  adoptMainJob(run);
  assert.equal(run.mainJob.length, 7);
  assert.deepEqual(run.mainJob[6], { id: 'M7', do: 'Open the product and try this', see: 'sees 7' });
  assert.deepEqual(run.tickets.map((t) => t.main), [true, false]);
});

test('an older run whose first ticket waits for another can still be built', () => {
  const run = saved([{ id: 'T1', blockedBy: ['T2'] }, { id: 'T2', blockedBy: ['T3'] }, { id: 'T3' }, { id: 'T4' }]);
  adoptMainJob(run);
  assert.deepEqual(run.tickets.map((t) => t.main), [true, true, true, false]);
  assert.deepEqual(frontier(run.tickets).map((t) => t.id), ['T3']);
});
