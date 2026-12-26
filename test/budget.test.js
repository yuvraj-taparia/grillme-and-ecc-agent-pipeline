import test from 'node:test';
import assert from 'node:assert/strict';
import { Budget, expectedCost, limitToFit, RESERVE_SHARE } from '../src/budget.js';
import { BudgetExhausted } from '../src/errors.js';

test('parallel calls can never add up to more than the limit', async () => {
  const b = new Budget({ limit: 10 });
  let held = 0, peak = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    const r = await b.reserve(4);
    held += r.cap; peak = Math.max(peak, held + b.spent);
    await new Promise((ok) => setTimeout(ok, 5));
    held -= r.cap; r.settle(0.5);
  }));
  assert.ok(peak <= 10, `peak ${peak}`);
  assert.equal(b.spent, 3);
});

test('when little is left it hands out what remains, then stops', async () => {
  const b = new Budget({ limit: 5, spent: 3 });
  const r = await b.reserve(4);
  assert.equal(r.cap, 2);
  r.settle(1.9);
  await assert.rejects(b.reserve(4), BudgetExhausted);
});

test('building, finishing and proof each have their own ceiling', async () => {
  assert.equal(RESERVE_SHARE, 0.25);
  const b = new Budget({ limit: 20, spent: 14 });
  assert.deepEqual(['building', 'finishing', 'proof'].map((c) => b.ceiling(c)), [15, 19, 20]);
  const building = await b.reserve(3, 'building');
  assert.equal(building.cap, 1);
  building.settle(1);
  await assert.rejects(b.reserve(3, 'building'), BudgetExhausted);
  const finishing = await b.reserve(10, 'finishing');
  assert.equal(finishing.cap, 4);
  finishing.settle(4);
  await assert.rejects(b.reserve(1, 'finishing'), BudgetExhausted);
  assert.equal((await b.reserve(1, 'proof')).cap, 1);
});

test('what fits counts money already expected to be used', () => {
  const b = new Budget({ limit: 8, spent: 4 });
  assert.equal(b.fits(2, 'building'), true);
  assert.equal(b.fits(1.5, 'building', 1), false);
  assert.equal(b.fits(3, 'finishing'), true);
});

test('a ticket is expected to cost what landed ones did, or else one try at the caps', () => {
  const todo = { id: 'T3', status: 'todo' };
  assert.equal(expectedCost([todo], todo), 5.25);
  assert.equal(expectedCost([todo], { ...todo, sensitive: true }), 6.25);
  assert.equal(expectedCost([{ status: 'done', cost: 1 }, { status: 'done', cost: 2 }, { status: 'aside', cost: 9 }, todo], todo), 1.5);
});

test('a cheap README does not make features look cheaper than they are, nor the other way round', () => {
  const feature = { id: 'T3', kind: 'feature', status: 'todo' };
  const docs = { id: 'D1', kind: 'docs', status: 'todo' };
  assert.equal(expectedCost([{ kind: 'scaffold', status: 'done', cost: 2.5 }, { kind: 'docs', status: 'done', cost: 0.1 }, feature], feature), 2.5);
  assert.equal(expectedCost([{ kind: 'scaffold', status: 'done', cost: 2.5 }, docs], docs), 1.75);
});

test('the new limit is whole, above the old one, and leaves room under the building ceiling', () => {
  assert.equal(limitToFit({ spent: 6, need: 3, limit: 8 }), 12);
  assert.equal(limitToFit({ spent: 1, need: 1, limit: 8.5 }), 9);
  assert.equal(limitToFit({ spent: 1, need: 1, limit: 8 }), 9);
});

test('settling twice only counts once', async () => {
  const b = new Budget({ limit: 5 });
  const r = await b.reserve(1);
  r.settle(0.4); r.settle(0.4);
  assert.equal(b.spent, 0.4);
});
