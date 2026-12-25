import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { agentEnv, run as exec } from './proc.js';
import { AgentFailed, AgentUnavailable, BudgetExhausted, RunStopped } from './errors.js';
import { loadRole as readRole } from './roles.js';
import { paths, saveRun } from './store.js';

const worthRetrying = (status) => !status || status === 408 || status === 429 || status >= 500;

// Not every outage comes with an error code.
const SOUNDS_LIKE_OUTAGE = /\b(usage|session|weekly|rate|spending) limit\b|hit your .*limit|credit balance|quota|overloaded|\/login|not logged in/i;

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/**
 * Each call is one locked-down Claude session. It can only use the tools its role
 * lists, cannot touch files outside `cwd`, and has to answer in the role's shape.
 */
export function createAgent({
  run,
  budget,
  bin = 'claude',
  model,
  signal,
  env = agentEnv(),
  loadRole = readRole,
  browser,
  retryDelays = [5_000, 45_000],
  timeoutMs = 45 * 60_000,
  onCall = () => {},
}) {
  const once = async (role, task, cwd, label) => {
    if (signal?.aborted) throw new RunStopped();
    const hold = await budget.reserve(role.capUsd);
    if (signal?.aborted) {
      hold.settle(0);
      throw new RunStopped();
    }
    const started = Date.now();
    const number = String((run.calls += 1)).padStart(4, '0');
    let pid = null;
    const systemFile = path.join(paths(run.dir).root, 'prompts', `${role.name}.md`);
    fs.mkdirSync(path.dirname(systemFile), { recursive: true });
    fs.writeFileSync(systemFile, role.system);

    const args = [
      '-p', '--output-format', 'json',
      '--restricted', '--strict-mcp-config', '--no-session-persistence',
      '--permission-mode', 'acceptEdits', '--permission-prompts', 'none',
      '--model', model ?? role.model,
      '--max-budget-usd', hold.cap.toFixed(2),
      '--append-system-prompt-file', systemFile,
      '--json-schema', JSON.stringify(role.schema),
      '--tools', role.tools.join(','),
    ];
    if (role.allow.length) args.push('--allowedTools', ...role.allow);
    if (role.deny.length) args.push('--disallowedTools', ...role.deny);
    if (role.mcp) args.push('--mcp-config', JSON.stringify(role.mcp));

    let out;
    let result = null;
    try {
      out = await exec(bin, args, { cwd, env, input: task, timeoutMs, signal, onStart: (id) => {
        pid = id;
        run.holds[number] = { cap: hold.cap, pid };
        saveRun(run); // if we crash now, the next start stops this session and counts what it may have cost
      } });
      result = parse(out.stdout);
    } catch (e) {
      if (e.code === 'ENOENT') throw new AgentUnavailable(e.message);
      throw e;
    } finally {
      const known = result?.total_cost_usd;
      // A call that was cut off never says what it cost, so assume the most it could have.
      const neverStarted = !pid || (known === undefined && !out?.timedOut && !signal?.aborted && Date.now() - started < 10_000);
      const cost = known ?? (neverStarted ? 0 : hold.cap);
      if (known === undefined) run.spend.unconfirmed += cost;
      hold.settle(cost);
      delete run.holds[number];
      run.spend.total = budget.spent;
      saveRun(run);
      const record = {
        role: role.name, label, cwd, cost, seconds: Math.round((Date.now() - started) / 1000),
        task, result, stderr: out?.stderr.slice(-4000),
      };
      const name = [number, role.name, label].filter(Boolean).join('-');
      fs.writeFileSync(path.join(paths(run.dir).log, `${name}.json`), JSON.stringify(record, null, 2));
      onCall(record);
    }

    if (out.timedOut) throw new AgentFailed(`The ${role.name} took too long and was stopped.`);
    if (result?.subtype === 'error_max_budget_usd') {
      if (hold.cap < role.capUsd) throw new BudgetExhausted();
      throw new AgentFailed(`The ${role.name} used up its allowance of $${role.capUsd} without finishing.`);
    }
    const outage = result?.terminal_reason === 'api_error' || result?.api_error_status || (result?.is_error && SOUNDS_LIKE_OUTAGE.test(result.result ?? ''));
    if (!result || outage) {
      const why = result?.result || out.stderr.trim().split('\n').at(-1) || `exit code ${out.code}`;
      const error = new AgentUnavailable(`Claude is not available: ${why}`);
      error.retry = worthRetrying(result?.api_error_status) && !/limit|login|logged in|credit/i.test(why);
      throw error;
    }
    if (result.is_error || !result.structured_output) {
      throw new AgentFailed(`The ${role.name} did not give a usable answer (${result.subtype}).`);
    }
    return result.structured_output;
  };

  const agent = {
    async call(roleName, task, { cwd = run.dir, label = '' } = {}) {
      const role = loadRole(roleName, { browser });
      for (let tries = 0; ; tries += 1) {
        try {
          return await once(role, task, cwd, label);
        } catch (e) {
          if (!e.retry || tries >= retryDelays.length) throw e;
          await sleep(retryDelays[tries], undefined, { signal }).catch(() => {});
        }
      }
    },

    /** For steps the run cannot go on without: one more try before giving up. */
    async insist(...job) {
      try {
        return await agent.call(...job);
      } catch (e) {
        if (!(e instanceof AgentFailed)) throw e;
        return agent.call(...job);
      }
    },
  };
  return agent;
}
