import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { RunStopped } from './errors.js';

const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|CREDENTIAL|_PAT$|AUTH/i;
const LOGIN_IN_URL = /:\/\/[^/\s:@]*:[^/\s@]+@/;
const REDIRECTS = /^(GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|COMMON_DIR)|NODE_TEST_CONTEXT)$/; // would point git or the tests somewhere else
const MAX_OUTPUT = 8 * 1024 * 1024;

const pick = (env, keep) => Object.fromEntries(Object.entries(env).filter(([k, v]) => keep(k, v)));

const isSafe = (name, value) =>
  !SECRET_NAME.test(name) &&
  !REDIRECTS.test(name) &&
  !name.startsWith('CLAUDE') &&
  (/_PROXY$/i.test(name) || !LOGIN_IN_URL.test(value ?? ''));

// Where gh and vercel would find a saved sign-in; pointed at nothing. The flag stops ideamill from starting itself.
const NOWHERE = path.join(os.tmpdir(), 'ideamill-no-sign-ins');
const FENCE = { IDEAMILL_INSIDE: '1', GH_CONFIG_DIR: NOWHERE, XDG_DATA_HOME: NOWHERE };

/** Environment for code the agents wrote: no secrets of any kind. */
export const safeEnv = (env = process.env) => ({ ...pick(env, isSafe), ...FENCE });

/** Environment for an agent: its own Claude sign-in, but nothing that can publish. */
export function agentEnv(env = process.env) {
  const cloud =
    (env.CLAUDE_CODE_USE_BEDROCK && /^AWS_/) || (env.CLAUDE_CODE_USE_VERTEX && /^(GOOGLE_|GCLOUD_|CLOUD_ML_)/) || null;
  const kept = pick(env, (k, v) => {
    if (k === 'CLAUDECODE') return false; // set inside Claude Code; would make a nested call refuse to start
    return /^(ANTHROPIC|CLAUDE)_/.test(k) || cloud?.test(k) || isSafe(k, v);
  });
  return { ...kept, ...FENCE };
}

/** Environment for commands that act as the owner, such as pushing to GitHub. Never used for agents or their code. */
export const ownerEnv = (env = process.env) => pick(env, (k) => !REDIRECTS.test(k));

/** Runs a command without a shell. Resolves with its result whatever the exit code. */
export function run(cmd, args = [], { cwd, env = safeEnv(), input, timeoutMs = 10 * 60_000, signal, maxOutput = MAX_OUTPUT, onStart = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new RunStopped());
    const child = spawn(cmd, args, { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    if (child.pid) onStart(child.pid);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let done = false;
    let grace;

    const killAll = (sig) => {
      try {
        process.kill(-child.pid, sig);
      } catch {
        /* already gone */
      }
    };
    const stop = () => {
      killAll('SIGTERM');
      setTimeout(() => killAll('SIGKILL'), 2000).unref();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    const onAbort = () => stop();
    signal?.addEventListener('abort', onAbort, { once: true });

    const finish = (settle) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(grace);
      signal?.removeEventListener('abort', onAbort);
      killAll('SIGKILL'); // anything it left running, such as a dev server
      child.stdout.destroy();
      child.stderr.destroy();
      settle();
    };
    const succeed = (code) =>
      finish(() => (signal?.aborted ? reject(new RunStopped()) : resolve({ code: code ?? 1, stdout, stderr, timedOut })));

    child.stdout.setEncoding('utf8').on('data', (d) => (stdout = (stdout + d).slice(-maxOutput)));
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr = (stderr + d).slice(-MAX_OUTPUT)));
    child.on('error', (e) =>
      finish(() => {
        const missing = e.code === 'ENOENT' && (!cwd || e.path === cmd);
        reject(missing ? Object.assign(new Error(`${cmd} is not installed, or ${cwd ?? 'the folder'} is missing.`), { code: 'ENOENT' }) : e);
      }),
    );
    child.on('close', succeed);
    // A leftover background process can hold the pipes open, so do not wait on "close" for ever.
    child.on('exit', (code) => (grace = setTimeout(() => succeed(code), 1000)));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}
