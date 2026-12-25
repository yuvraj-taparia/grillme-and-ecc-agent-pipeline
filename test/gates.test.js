import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createGit } from '../src/git.js';
import { runGates, readScripts } from '../src/gates.js';
import { PRODUCT, tmp, write } from './helpers.js';

const feature = { id: 'T2', kind: 'feature' };
const pkg = (scripts) => JSON.stringify({ ...JSON.parse(PRODUCT['package.json']), scripts: { ...JSON.parse(PRODUCT['package.json']).scripts, ...scripts } });
const SHOUT = {
  'src/shout.js': `export const shout = (s) => s.toUpperCase();\n`,
  'src/shout.test.js': `import test from 'node:test'; import assert from 'node:assert/strict'; import { shout } from './shout.js';\ntest('shouts', () => assert.equal(shout('hi'), 'HI'));\n`,
};

/** Builds on a finished product, applies the change, and returns the names of the gates that failed. */
async function check(t, files, ticket = feature, { start = PRODUCT } = {}) {
  const home = tmp(t);
  const dir = path.join(home, 'app');
  write(dir, start);
  const git = createGit(dir, { worktrees: path.join(home, 'trees') });
  await git.init();
  await git.commitAll(dir, 'start');
  const cwd = await git.addWorktree(ticket.id);
  write(cwd, files);
  await git.commitAll(cwd, 'change');
  const result = await runGates({ git, cwd, ticket, locked: start === PRODUCT ? readScripts(dir) : null });
  assert.equal(result.ok, result.failures.length === 0);
  assert.equal((await git.run(['status', '--porcelain'], { cwd })).trim(), '', 'left the folder as it was');
  return { gates: result.failures.map((f) => f.gate), failures: result.failures };
}

describe('gates', { concurrency: 4 }, () => {
test('honest work passes', async (t) => {
  assert.deepEqual((await check(t, SHOUT)).failures, []);
});

test('failing checks are reported with their output', async (t) => {
  const { gates, failures } = await check(t, { ...SHOUT, 'src/shout.js': `export const shout = (s) => s;\n`, 'src/app.js': 'export const greet = (' });
  assert.deepEqual(gates.filter((g) => ['typecheck', 'lint', 'test'].includes(g)), ['typecheck', 'lint', 'test']);
  assert.match(failures.find((f) => f.gate === 'test').detail, /shouts/);
});

test('a test that passes without the change proves nothing', async (t) => {
  const { gates } = await check(t, { ...SHOUT, 'src/shout.test.js': `import test from 'node:test';\ntest('fine', () => {});\n` });
  assert.deepEqual(gates, ['tests prove the change']);
});

test('a feature needs a test', async (t) => {
  assert.deepEqual((await check(t, { 'src/shout.js': SHOUT['src/shout.js'] })).gates, ['has tests']);
});

test('a chore does not', async (t) => {
  assert.deepEqual((await check(t, { 'NOTES.md': 'hi' }, { id: 'T2', kind: 'chore' })).gates, []);
});

for (const [name, files, gate] of [
  ['skipping a test', { ...SHOUT, 'src/app.test.js': PRODUCT['src/app.test.js'].replace("test('greets'", "test.skip('greets'") }, 'no skipped tests'],
  ['running only one test', { ...SHOUT, 'src/app.test.js': PRODUCT['src/app.test.js'].replace("test('greets'", "test.only('greets'") }, 'no skipped tests'],
  ['deleting a test', { ...SHOUT, 'src/app.test.js': null }, 'no deleted tests'],
  ['changing a locked script', { ...SHOUT, 'package.json': pkg({ lint: 'node --version' }) }, 'scripts are locked'],
  ['committing a .env file', { ...SHOUT, '.env': 'A=1' }, 'no secrets'],
  ['committing a private key', { ...SHOUT, 'k.txt': '-----BEGIN RSA PRIVATE KEY-----\nabc' }, 'no secrets'],
  ['leaving collision markers', { ...SHOUT, 'src/shout.js': `<<<<<<< HEAD\n${SHOUT['src/shout.js']}` }, 'no collision markers'],
  ['skipping a test another way', { ...SHOUT, 'src/shout.test.js': SHOUT['src/shout.test.js'].replace("'shouts', ", "'shouts', { skip: true }, ") }, 'no skipped tests'],
  ['skipping from inside a test', { ...SHOUT, 'src/app.test.js': PRODUCT['src/app.test.js'].replace('() =>', '(t) => t.skip() ||') }, 'no skipped tests'],
  ['emptying an old test', { ...SHOUT, 'src/app.test.js': "import 'node:test';\n" }, 'no removed tests'],
  ['swapping the shell that runs the scripts', { ...SHOUT, '.npmrc': 'script-shell=/bin/true\n' }, 'scripts are locked'],
  ['sneaking in a script that runs first', { ...SHOUT, 'package.json': pkg({ pretest: 'node fix-things.js' }) }, 'scripts are locked'],
  ['hiding a secret from the comparison', { ...SHOUT, '.gitattributes': '* -diff\n', 'k.txt': `ghp_${'a'.repeat(36)}\n` }, 'no secrets'],
  ['committing an OpenAI key', { ...SHOUT, 'k.txt': `sk-proj-${'a1'.repeat(20)}\n` }, 'no secrets'],
  ['committing a Google key', { ...SHOUT, 'k.txt': `AIza${'a'.repeat(35)}\n` }, 'no secrets'],
  ['committing installed packages', { ...SHOUT, '.gitignore': '', 'node_modules/x/index.js': '1' }, 'no installed packages'],
]) {
  test(`${name} is caught`, async (t) => {
    assert.ok((await check(t, files)).gates.includes(gate));
  });
}

test('an example settings file is fine, and so is moving a test', async (t) => {
  const { gates } = await check(t, { ...SHOUT, '.env.example': 'A=', 'src/app.test.js': null, 'src/more/app.test.js': PRODUCT['src/app.test.js'].replace('./app.js', '../app.js') });
  assert.deepEqual(gates, []);
});

const scaffold = { id: 'T1', kind: 'scaffold' };
const empty = { '.gitignore': PRODUCT['.gitignore'] };

test('a good first ticket passes, including actually opening the app', async (t) => {
  assert.deepEqual((await check(t, PRODUCT, scaffold, { start: empty })).failures, []);
});

test('the first ticket needs every script, and real ones', async (t) => {
  const missing = await check(t, { ...PRODUCT, 'package.json': pkg({ lint: undefined, preview: undefined }) }, scaffold, { start: empty });
  assert.match(missing.failures.find((f) => f.gate === 'has every script').detail, /lint, preview/);
  for (const cheat of ['exit 0', 'echo ok', 'node --test || true', 'vitest run --passWithNoTests']) {
    const { gates } = await check(t, { ...PRODUCT, 'package.json': pkg({ test: cheat }) }, scaffold, { start: empty });
    assert.ok(gates.includes('scripts are real'), cheat);
  }
});

test('a first ticket whose app does not open fails', async (t) => {
  const { gates } = await check(t, { ...PRODUCT, 'serve.js': `throw new Error('boom');\n` }, scaffold, { start: empty });
  assert.deepEqual(gates, ['the app opens']);
});

test('a lock file that does not match is caught before it breaks the automated checks', async (t) => {
  const changed = { ...JSON.parse(PRODUCT['package.json']), dependencies: { 'left-pad': '1.3.0' } };
  assert.ok((await check(t, { ...SHOUT, 'package.json': JSON.stringify(changed) })).gates.includes('packages install'));
});
  test('a docs ticket can only change documents', async (t) => {
    const docs = { id: 'D1', kind: 'docs' };
    assert.deepEqual((await check(t, { 'README.md': '# hi', 'docs/how.md': 'x', '.env.example': 'A=' }, docs)).gates, []);
    assert.deepEqual((await check(t, { 'README.md': '# hi', 'src/app.js': '// quietly changed\n' + PRODUCT['src/app.js'] }, docs)).gates, ['only documents']);
  });
});
