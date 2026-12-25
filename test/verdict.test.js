import test from 'node:test';
import assert from 'node:assert/strict';
import { verdict } from '../src/verdict.js';

const run = (more = {}) => ({
  mode: 'new', proof: { tree: 'abc' }, checks: 'passed',
  tickets: [{ id: 'T1', status: 'done' }, { id: 'D1', status: 'done' }],
  check: { looks: [0], open: [], passed: true }, ...more,
});

test('Ready needs the proved version, everything planned, a clean look and checks that did not fail', () => {
  assert.equal(verdict(run(), 'abc'), 'Ready');
  assert.equal(verdict(run({ checks: 'none' }), 'abc'), 'Ready');
  assert.equal(verdict(run({ mode: 'improve', checks: undefined }), 'abc'), 'Ready');
});

test('a proved product with anything short is Works, with parts missing', () => {
  for (const [name, more] of Object.entries({
    'a planned feature missing': { tickets: [{ id: 'T1', status: 'done' }, { id: 'T2', status: 'aside' }] },
    'a planned feature not built': { tickets: [{ id: 'T1', status: 'done' }, { id: 'T2', status: 'todo' }] },
    'no look at all': { check: undefined },
    'a look not done': { check: { looks: [1], open: [], passed: true, skipped: 'never opened' } },
    'something serious open': { check: { looks: [1], open: [], passed: false } },
    'checks failed': { checks: 'failed' },
    'checks never answered': { checks: undefined },
  })) assert.equal(verdict(run(more), 'abc'), 'Works, with parts missing', name);
});

test('a proof of an earlier version is something to hand over, never Ready; no proof is Not working yet', () => {
  assert.equal(verdict(run({ proof: undefined }), 'abc'), 'Not working yet');
  assert.equal(verdict(run(), 'def'), 'Works, with parts missing');
  assert.equal(verdict(run(), undefined), 'Works, with parts missing');
});
