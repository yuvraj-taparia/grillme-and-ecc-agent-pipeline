import fs from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { run as exec, safeEnv } from './proc.js';
import { serve } from './serve.js';

const CHECKS = ['typecheck', 'lint', 'test'];
const SCRIPTS = [...CHECKS, 'build', 'preview'];

const IS_TEST = /\.(test|spec)\.[cm]?[jt]sx?$/;
const IS_TEST_HELP = /(^|\/)(tests?|__tests__|e2e|__snapshots__|__mocks__)\//;
const IS_CONFIG = /(^|\/)(package(-lock)?\.json|tsconfig[^/]*\.json|[^/]*\.config\.[cm]?[jt]s|\.[^/]+)$/;
const IS_ENV_FILE = /(^|\/)\.env(\.(?!example$|sample$|template$)[^/]*)?$/;
const SECRET =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{36}|\bgithub_pat_\w{40}|\bsk-ant-[\w-]{20}|\bsk_live_\w{20}|\bxox[abprs]-[\w-]{20}/;
const SKIPS = /\b(it|test|describe|suite)(\.\w+)*\.(skip|only|todo|fixme|skipIf|fails)\b|\bx(it|test|describe)\s*\(/;
const FAKE_SCRIPT = /^\s*(true|:|exit 0|echo\b[^&|;]*)\s*$|\|\|\s*(true|:|exit 0|echo)\b|;\s*(true|exit 0)\s*$|pass-?with-?no-?tests|allow-?no-?tests/i;

const readPackage = (dir) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
};

/** The five scripts the product is judged by. Kept after the first ticket so later ones cannot change them. */
export const readScripts = (dir) => {
  const scripts = readPackage(dir)?.scripts ?? {};
  return Object.fromEntries(SCRIPTS.map((name) => [name, scripts[name]]));
};

const tail = (r) => stripVTControlCharacters(`${r.stdout}\n${r.stderr}`).trim().slice(-6000) + (r.timedOut ? '\n(stopped: it ran for too long)' : '');

/** Decides, without asking any agent, whether a ticket's work may go in. */
export async function runGates({ git, cwd, ticket, locked, signal, timeoutMs = 10 * 60_000 }) {
  const failures = [];
  const fail = (gate, detail) => failures.push({ gate, detail });
  const npm = (...args) => exec('npm', args, { cwd, signal, timeoutMs, env: { ...safeEnv(), CI: '1', FORCE_COLOR: '0' } });

  const changes = await git.changes(cwd);
  const kept = changes.filter((c) => c.status !== 'D').map((c) => c.file);
  const gone = changes.filter((c) => c.status === 'D').map((c) => c.file);

  // 1. What changed.
  if (kept.some((f) => /(^|\/)node_modules\//.test(f))) {
    fail('no installed packages', 'node_modules was added to the repository. Ignore it instead.');
    return { ok: false, failures };
  }
  const envFiles = kept.filter((f) => IS_ENV_FILE.test(f));
  if (envFiles.length) fail('no secrets', `These files must not be committed: ${envFiles.join(', ')}`);
  const automation = changes.map((c) => c.file).filter((f) => f.startsWith('.github/') && f !== '.github/workflows/ci.yml');
  if (automation.length) fail('no other automation', `Only the program sets up GitHub automation. Remove: ${automation.join(', ')}`);
  const added = await git.addedLines(cwd, kept);
  if (added.some((l) => SECRET.test(l))) fail('no secrets', 'A private key or access token was added. Remove it.');
  if (added.some((l) => /^(<{7}|>{7}) /.test(l))) fail('no collision markers', 'Files still contain <<<<<<< or >>>>>>> markers.');
  const skipped = (await git.addedLines(cwd, kept.filter((f) => IS_TEST.test(f)))).filter((l) => SKIPS.test(l));
  if (skipped.length) fail('no skipped tests', `Every test has to run:\n${skipped.join('\n')}`);
  const moved = new Set(changes.filter((c) => c.status === 'A').map((c) => path.basename(c.file)));
  const lost = gone.filter((f) => IS_TEST.test(f) && !moved.has(path.basename(f)));
  if (lost.length) fail('no deleted tests', `These tests were deleted: ${lost.join(', ')}`);
  const needsTests = ['scaffold', 'feature', 'bug'].includes(ticket.kind);
  const hasTests = kept.some((f) => IS_TEST.test(f));
  if (needsTests && !hasTests) fail('has tests', 'Nothing here tests the change. Add a test named *.test.* or *.spec.*.');

  // 2. The scripts it is judged by.
  const scripts = readScripts(cwd);
  const missing = SCRIPTS.filter((name) => !scripts[name]);
  if (missing.length) {
    fail('has every script', `package.json is missing these scripts: ${missing.join(', ')}`);
    return { ok: false, failures };
  }
  const fakes = SCRIPTS.filter((name) => FAKE_SCRIPT.test(scripts[name]));
  if (fakes.length) fail('scripts are real', `These scripts pass whatever happens: ${fakes.map((n) => `${n}: ${scripts[n]}`).join('; ')}`);
  const changed = locked ? SCRIPTS.filter((name) => scripts[name] !== locked[name]) : [];
  if (changed.length) fail('scripts are locked', `Put these back: ${changed.map((n) => `"${n}": "${locked[n]}"`).join(', ')}`);

  // 3. Install and run them.
  const install = await npm('ci', '--no-audit', '--no-fund');
  if (install.code !== 0) {
    fail('packages install', `"npm ci" failed:\n${tail(install)}`);
    await git.tidy(cwd);
    return { ok: false, failures };
  }
  const results = await Promise.all(CHECKS.map(async (name) => [name, await npm('run', name)]));
  results.push(['build', await npm('run', 'build')]);
  for (const [name, r] of results) if (r.code !== 0) fail(name, `"npm run ${name}" failed:\n${tail(r)}`);

  // 4. The first ticket has to give us an app that opens.
  if (ticket.kind === 'scaffold' && !failures.length) {
    await serve({ cwd, signal }).then((s) => s.stop(), (e) => fail('the app opens', e.message));
  }
  await git.tidy(cwd);

  // 5. Take the change away and keep its tests. If they still pass, they prove nothing.
  if (['feature', 'bug'].includes(ticket.kind) && !failures.length) {
    const product = changes.filter((c) => !IS_TEST.test(c.file) && !IS_TEST_HELP.test(c.file) && !IS_CONFIG.test(c.file));
    const base = (await git.run(['merge-base', 'main', 'HEAD'], { cwd })).trim();
    for (const { status, file } of product) {
      if (status === 'A') fs.rmSync(path.join(cwd, file), { force: true });
      else await git.run(['checkout', '-q', base, '--', file], { cwd });
    }
    const without = await npm('run', 'test');
    await git.tidy(cwd);
    if (without.code === 0) {
      fail('tests prove the change', 'The tests still pass with your change taken out, so they do not test it. Write one that fails without it.');
    }
  }
  return { ok: failures.length === 0, failures };
}
