import { BudgetExhausted } from './errors.js';
import { designersOf, makersOf, reviewersOf } from './crew.js';
import { loadRole } from './roles.js';

/** The part of the limit that ordinary features never touch, so there is something left to finish with. */
export const RESERVE_SHARE = 0.25;

const TOO_LITTLE = 0.25; // starting a call with under a quarter of what it needs just wastes money
const cap = (role) => loadRole(role).capUsd;
const cents = (usd) => Math.floor(usd * 100 + 1e-6) / 100;

const built = (tickets) => tickets.filter((t) => t.status === 'done' && t.kind !== 'docs' && t.cost > 0);

/** What one ticket is likely to cost: the average of those that landed, or else one try at the caps. */
export function expectedCost(tickets, ticket) {
  if (ticket.kind === 'docs') return cap('writer') + cap('docs-reviewer');
  const landed = built(tickets); // without the docs, which cost far less and would make everything look cheap
  if (landed.length) return landed.reduce((sum, t) => sum + t.cost, 0) / landed.length;
  return [...designersOf(ticket), ...makersOf(ticket), ...reviewersOf(ticket)].reduce((sum, role) => sum + cap(role), 0);
}

/** What has to be free for a design to leave enough for `maker` to start. */
export const designAndStart = (designers, maker) => designers.reduce((sum, d) => sum + cap(d), 0) + cap(maker) * TOO_LITTLE;

/** A wider look is only started if both of its agents can have their full allowance. */
export const lookCost = (run) => cap(run.mode !== 'improve' || run.hasPage ? 'tester' : 'user') + cap('security');

/** A whole limit above the present one under which a look, after `need` more is spent, fits the finishing ceiling. */
const limitToLook = (run, need) =>
  Math.max(Math.floor(run.options.budget) + 1, Math.ceil(run.spend.total + need + lookCost(run) + cap('prover') - 1e-6));

/**
 * A limit that is enough to finish what was dropped, because someone will pay for it on our word. So each
 * ticket counts as the dearest one so far, or as what it has already used up without getting finished.
 * New work always means proving the main job, bringing the README up to date and taking the wider look again.
 */
export function limitToFinish(run, dropped) {
  const dearest = Math.max(0, ...built(run.tickets).map((t) => t.cost));
  const costOf = (t) => (t.kind === 'docs' ? expectedCost([], t) : Math.max(dearest || expectedCost(run.tickets, t), t.cost ?? 0));
  const need = dropped.reduce((sum, t) => sum + costOf(t), 0) + (dropped.length ? cap('prover') + cap('writer') + cap('docs-reviewer') : 0);
  return Math.max(limitToFit({ spent: run.spend.total, need, limit: run.options.budget }), limitToLook(run, need));
}

/** A whole limit above the present one that leaves `need` free for building. */
export const limitToFit = ({ spent, need, limit }) =>
  Math.max(Math.floor(limit) + 1, Math.ceil((spent + need) / (1 - RESERVE_SHARE) - 1e-6));

/** Money is set aside before a call starts, so parallel calls cannot overshoot together. */
export class Budget {
  #held = 0;
  #open = 0;
  #waiting = [];

  constructor({ limit, spent = 0, onChange = () => {} }) {
    this.limit = limit;
    this.spent = spent;
    this.onChange = onChange;
  }

  /** How far into the limit this kind of work may go: 'building', 'finishing' or 'proof'. */
  ceiling(name) {
    if (name === 'building') return cents(this.limit * (1 - RESERVE_SHARE));
    if (name === 'finishing') return cents(this.limit - cap('prover'));
    return this.limit;
  }

  /** Whether `cost` fits under a ceiling on top of what is `committed` to other work. */
  fits(cost, ceiling, committed = 0) {
    return this.spent + committed + cost <= this.ceiling(ceiling) + 1e-6;
  }

  async reserve(want, ceiling = 'proof') {
    for (;;) {
      const free = this.ceiling(ceiling) - this.spent - this.#held;
      if (free >= want || (this.#open === 0 && free >= want * TOO_LITTLE)) return this.#hold(Math.min(want, cents(free)));
      if (this.#open === 0) throw new BudgetExhausted();
      await new Promise((ok) => this.#waiting.push(ok));
    }
  }

  #hold(cap) {
    this.#held += cap;
    this.#open += 1;
    let settled = false;
    return {
      cap,
      settle: (actual) => {
        if (settled) return;
        settled = true;
        this.#held -= cap;
        this.#open -= 1;
        this.spent = Math.round((this.spent + actual) * 1e6) / 1e6;
        this.onChange(this.spent);
        for (const wake of this.#waiting.splice(0)) wake();
      },
    };
  }
}
