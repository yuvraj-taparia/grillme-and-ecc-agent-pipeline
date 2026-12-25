import test from 'node:test';
import assert from 'node:assert/strict';
import { Budget } from '../src/budget.js';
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

test('settling twice only counts once', async () => {
  const b = new Budget({ limit: 5 });
  const r = await b.reserve(1);
  r.settle(0.4); r.settle(0.4);
  assert.equal(b.spent, 0.4);
});
