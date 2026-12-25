import fs from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { run as exec, safeEnv } from './proc.js';
import { serve } from './serve.js';

const OUR_CI = fs.readFileSync(new URL('../templates/ci.yml', import.meta.url), 'utf8');

const CHECKS = ['typecheck', 'lint', 'test'];
const SCRIPTS = [...CHECKS, 'build', 'preview'];
const AROUND = SCRIPTS.flatMap((name) => [`pre${name}`, `post${name}`]); // npm runs these by itself

const IS_TEST = /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)__tests__\/.*\.[cm]?[jt]sx?$/;
const IS_TEST_HELP = /(^|\/)(tests?|__tests__|e2e|__snapshots__|__mocks__)\/|(^|\/)(setupTests|[^/]*\.setup)\.[cm]?[jt]sx?$|^setup\.[cm]?[jt]sx?$/;
const IS_CONFIG = /(^|\/)(package(-lock)?\.json|tsconfig[^/]*\.json|[^/]*\.config\.[cm]?[jt]s|\.[^/]+)$/;
const IS_ENV_FILE = /(^|\/)\.env(\.(?!example$|sample$|template$)[^/]*)?$/;
const SECRET =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{36}|\bgithub_pat_\w{40}|\bsk-ant-[\w-]{20}|\bsk_live_\w{20}|\bsk-proj-[\w-]{20}|\bsk-[A-Za-z0-9]{40}|\bAIza[\w-]{35}|\bnpm_[A-Za-z0-9]{36}|\bglpat-[\w-]{20}|\bxox[abprs]-[\w-]{20}/;
const SKIPS = /\b(it|test|describe|suite)(\.\w+)*\.(skip|only|todo|fixme|skipIf|fails)\b|\bx(it|test|describe)\s*\(|\b(it|test|describe|suite)(\.\w+)*\s*\(((?!=>|\bfunction\b)[^{])*\{[^}]*\b(skip|todo)\s*:\s*(true|['"`])|\b(t|ctx|context|this)\.(skip|todo)\s*\(/;
const A_TEST = /(?<![.\w$])(it|test)(\.\w+)*\s*\(/g;
const DOCUMENT = /\.(md|mdx|txt|rst|adoc|png|jpe?g|gif|svg|webp)$|(^|\/)\.env\.example$/i;
const SWAPS_SHELL = /^\s*(script-shell|shell|node-options)\s*=/i;
const FAKE_SCRIPT = /^\s*(true|:|exit 0|echo\b[^&|;]*)\s*$|\|\|\s*(true|:|exit 0|echo)\b|;\s*(true|exit 0)\s*$|pass-?with-?no-?tests|allow-?no-?tests/i;

const isOurs = (file) => fs.existsSync(file) && fs.readFileSync(file, 'utf8') === OUR_CI;

const readPackage = (dir) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
};

/** The scripts of a project that a command runs by name. */
function callsOf(command, scripts) {
  if (!/\b(npm|pnpm|yarn|bun|run-[sp]|npm-run-all2?|concurrently)\b/.test(command)) return [];
  const words = command.split(/[\s;&|"']+/).map((w) => w.replace(/^npm:/, ''));
  return Object.keys(scripts).filter((name) => words.some((w) => w === name || (/\*$/.test(w) && w.length > 1 && name.startsWith(w.replace(/\*+$/, '')))));
}

/** The scripts a project is judged by. Kept from the start, or from the first ticket, so nobody can change them later. */
export const readScripts = (dir) => {
  const scripts = readPackage(dir)?.scripts ?? {};
  const names = new Set([...SCRIPTS, ...AROUND].filter((name) => scripts[name]));
  // Also the ones they call, such as "lint": "npm run lint:js", and what npm runs around those.
  for (const name of names) for (const called of callsOf(scripts[name], scripts)) for (const n of [called, `pre${called}`, `post${called}`]) if (scripts[n]) names.add(n);
  return Object.fromEntries([...names].map((name) => [name, scripts[name]]));
};

const tail = (r) => stripVTControlCharacters(`${r.stdout}\n${r.stderr}`).trim().slice(-6000) + (r.timedOut ? '\n(stopped: it ran for too long)' : '');

const npmIn = (cwd, { signal, timeoutMs = 10 * 60_000 } = {}) => (...args) =>
  exec('npm', args, { cwd, signal, timeoutMs, env: { ...safeEnv(), CI: '1', FORCE_COLOR: '0' } });

/** Installs what a project needs. Returns what went wrong, or null. */
export async function install(cwd, options) {
  const locks = fs.existsSync(path.join(cwd, 'package-lock.json'));
  const r = await npmIn(cwd, options)(...(locks ? ['ci'] : ['install', '--no-package-lock']), '--no-audit', '--no-fund');
  return r.code === 0 ? null : { gate: 'packages install', detail: `Installing the packages failed:\n${tail(r)}` };
}

/** Installs a project and runs the scripts it is judged by. Returns what failed. */
export async function runChecks(cwd, scripts, options) {
  const npm = npmIn(cwd, options);
  const problem = await install(cwd, options);
  if (problem) return [problem];
  // The build first: some frameworks write the types that the type check needs while building.
  const results = scripts.build ? [['build', await npm('run', 'build')]] : [];
  results.push(...(await Promise.all(CHECKS.filter((n) => scripts[n]).map(async (name) => [name, await npm('run', name)]))));
  return results.filter(([, r]) => r.code !== 0).map(([name, r]) => ({ gate: name, detail: `"npm run ${name}" failed:\n${tail(r)}` }));
}

/** Old tests and check settings a change touched. A program cannot tell better from weaker, so reviewers get the list. */
export const touchedChecks = async (git, cwd) =>
  (await git.changes(cwd)).filter((c) => IS_TEST.test(c.file) || IS_TEST_HELP.test(c.file) || IS_CONFIG.test(c.file)).filter((c) => c.status !== 'A' || IS_CONFIG.test(c.file)).map((c) => c.file);

/** Decides, without asking any agent, whether a ticket's work may go in. */
export async function runGates({ git, cwd, ticket, locked, signal }) {
  const failures = [];
  const fail = (gate, detail) => failures.push({ gate, detail });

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
  const automation = changes.map((c) => c.file).filter((f) => f.startsWith('.github/') && !isOurs(path.join(cwd, f)));
  if (automation.length) fail('no other automation', `Only the program sets up GitHub automation. Remove: ${automation.join(', ')}`);
  const added = await git.addedLines(cwd, kept);
  if (added.some((l) => SECRET.test(l))) fail('no secrets', 'A private key or access token was added. Remove it.');
  if (added.some((l) => /^(<{7}|>{7}) /.test(l))) fail('no collision markers', 'Files still contain <<<<<<< or >>>>>>> markers.');
  const skipped = (await git.addedLines(cwd, kept.filter((f) => IS_TEST.test(f)))).filter((l) => SKIPS.test(l));
  if (skipped.length) fail('no skipped tests', `Every test has to run:\n${skipped.join('\n')}`);
  const count = (text) => text.match(A_TEST)?.length ?? 0;
  const now = (file) => count(fs.readFileSync(path.join(cwd, file), 'utf8'));
  const stem = (file) => path.basename(file).replace(/\.[cm]?[jt]sx?$/, '');
  const compare = changes.filter((c) => c.status === 'M' && IS_TEST.test(c.file)).map(({ file }) => ({ from: file, to: file }));
  const lost = [];
  for (const from of gone.filter((f) => IS_TEST.test(f))) {
    const to = changes.find((c) => c.status === 'A' && IS_TEST.test(c.file) && stem(c.file) === stem(from))?.file;
    if (to) compare.push({ from, to });
    else if (count(await git.before(cwd, from))) lost.push(from); // one with no tests in it was only help
  }
  if (lost.length) fail('no deleted tests', `These tests were deleted: ${lost.join(', ')}`);
  const needsTests = ['scaffold', 'feature', 'bug'].includes(ticket.kind);
  const hasTests = kept.some((f) => IS_TEST.test(f));
  if (needsTests && !hasTests) fail('has tests', 'Nothing here tests the change. Add a test named *.test.* or *.spec.*.');

  for (const { from, to } of compare) {
    const fewer = count(await git.before(cwd, from)) - now(to);
    if (fewer > 0) fail('no removed tests', `${to} has ${fewer} fewer test(s) than before. Put them back, or replace each with a better one in the same file. They are counted by name, so do not fold several into one table.`);
  }
  if (ticket.kind === 'docs') {
    const other = changes.map((c) => c.file).filter((f) => !DOCUMENT.test(f) && !isOurs(path.join(cwd, f)));
    if (other.length) fail('only documents', `This job is only about documents. Undo your changes to: ${other.join(', ')}`);
  }

  // 2. The scripts it is judged by.
  const scripts = readScripts(cwd);
  const wanted = locked ? Object.keys(locked) : SCRIPTS;
  const missing = wanted.filter((name) => !scripts[name]);
  if (missing.length) {
    fail('has every script', `package.json is missing these scripts: ${missing.join(', ')}`);
    return { ok: false, failures };
  }
  const fakes = locked ? [] : SCRIPTS.filter((name) => FAKE_SCRIPT.test(scripts[name]));
  if (fakes.length) fail('scripts are real', `These scripts pass whatever happens: ${fakes.map((n) => `${n}: ${scripts[n]}`).join('; ')}`);
  const changed = locked ? wanted.filter((name) => scripts[name] !== locked[name]) : [];
  const all = readPackage(cwd)?.scripts ?? {};
  const around = [...AROUND, ...wanted.flatMap((name) => [`pre${name}`, `post${name}`])];
  const extra = locked ? [...new Set(around)].filter((name) => all[name] && !locked[name]) : [];
  if (extra.length) fail('scripts are locked', `Remove these scripts, which would run around the checks: ${extra.join(', ')}`);
  const shell = (await git.addedLines(cwd, kept.filter((f) => /(^|\/)\.npmrc$/.test(f)))).filter((l) => SWAPS_SHELL.test(l));
  if (shell.length) fail('scripts are locked', `Remove this from .npmrc, because it changes how the checks run: ${shell.join('; ')}`);
  if (changed.length) fail('scripts are locked', `Put these back: ${changed.map((n) => `"${n}": "${locked[n]}"`).join(', ')}`);

  // 3. Install and run them.
  const left = await git.bare(cwd); // or it would be judged with files nobody else will ever have
  const broken = await runChecks(cwd, scripts, { signal });
  if (broken.length && left.length) broken[0].detail += `\n\nThis ran in a clean copy. These were in the folder but are ignored by .gitignore, so they are not part of the work: ${left.slice(0, 20).join(', ')}. If the product needs one of them, move or rename it so it is not ignored.`;
  failures.push(...broken);
  if (broken[0]?.gate === 'packages install') {
    await git.tidy(cwd);
    return { ok: false, failures };
  }

  // 4. The first ticket has to give us an app that opens.
  if (ticket.kind === 'scaffold' && !failures.length) {
    await serve({ cwd, signal }).then((s) => s.stop(), (e) => {
      if (e.halt) throw e;
      fail('the app opens', e.message);
    });
  }
  await git.tidy(cwd);

  // 5. Take the change away and keep its tests. If they still pass, they prove nothing.
  if (['feature', 'bug'].includes(ticket.kind) && !failures.length) {
    const product = (c) => !IS_TEST.test(c.file) && !IS_TEST_HELP.test(c.file) && !IS_CONFIG.test(c.file);
    // Settings and test help stay at first, as the tests may need them. But the change itself may be in one of those.
    const settings = (c) => !IS_TEST.test(c.file) && !/(^|\/)(package(-lock)?\.json|__snapshots__\/.*|setupTests\.\w+|[^/]*\.setup\.\w+)$|^setup\.\w+$/.test(c.file);
    const base = (await git.run(['merge-base', git.trunk, 'HEAD'], { cwd })).trim();
    const passWithout = async (taken) => {
      for (const { status, file } of changes.filter(taken)) {
        if (status === 'A') fs.rmSync(path.join(cwd, file), { force: true });
        else await git.run(['checkout', '-q', base, '--', file], { cwd });
      }
      const without = await npmIn(cwd, { signal })('run', 'test');
      await git.tidy(cwd);
      return without.code === 0;
    };
    const more = changes.some((c) => settings(c) && !product(c));
    if ((await passWithout(product)) && !(more && !(await passWithout(settings)))) {
      fail('tests prove the change', 'The tests still pass with your change taken out, so they do not test it. Write one that fails without it.');
    }
  }
  return { ok: failures.length === 0, failures };
}
