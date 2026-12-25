import { BudgetExhausted } from './errors.js';

const TOO_LITTLE = 0.25; // starting a call with under a quarter of what it needs just wastes money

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

  async reserve(want) {
    for (;;) {
      const free = this.limit - this.spent - this.#held;
      if (free >= want || (this.#open === 0 && free >= want * TOO_LITTLE)) return this.#hold(Math.min(want, free));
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
