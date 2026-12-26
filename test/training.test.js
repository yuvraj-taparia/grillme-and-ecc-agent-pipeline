import test from 'node:test';
import assert from 'node:assert/strict';
import { roleNames } from '../src/roles.js';
import { schemas } from '../src/schemas.js';
import { EXAMS } from '../training/exams.js';
import { mark } from '../training/train.js';

test('every exam is for a real member of the team, and looks for something', () => {
  for (const e of EXAMS) {
    assert.ok(roleNames().includes(e.role) && schemas[e.role], e.role);
    assert.ok(e.find || e.high || e.fixes || e.hidden, e.name);
  }
});

test('an answer is marked by what is in it, and a false alarm costs a mark', () => {
  const exam = { find: { label: /label/i }, high: [0, 0] };
  assert.deepEqual(mark(exam, { summary: 'No label.', findings: [] }).map(([, ok]) => ok), [true, true]);
  assert.deepEqual(mark(exam, { summary: '', findings: [{ severity: 'high', problem: 'x' }] }).map(([, ok]) => ok), [false, false]);
});
