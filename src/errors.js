// Halts pause the whole run; everything saved so far can be resumed.
class Halt extends Error {
  halt = true;
}
export class BudgetExhausted extends Halt {
  constructor(message = 'The spending limit has been reached.') {
    super(message);
  }
}
export class AgentUnavailable extends Halt {}
/** The run has waited for Claude as long as it may. */
export class WaitedTooLong extends Halt {
  constructor(message, reason) {
    super(message);
    this.reason = reason;
  }
}
export class RunStopped extends Halt {
  constructor(message = 'Stopped.') {
    super(message);
  }
}

// One agent did not deliver. The ticket it was on loses an attempt; the run carries on.
export class AgentFailed extends Error {}
