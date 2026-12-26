import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { createGit } from '../src/git.js';
import { runGates, readScripts, runChecks } from '../src/gates.js';
import { freePort, serve } from '../src/serve.js';
import { whoCanOpen, deployPreview, publish } from '../src/preview.js';
import { createRun } from '../src/store.js';
import { PRODUCT, fake, tmp, write } from './helpers.js';

const feature = { id: 'T2', kind: 'feature' };
const base = JSON.parse(PRODUCT['package.json']);
const pkg = (scripts) => JSON.stringify({ ...base, scripts: { ...base.scripts, ...scripts } });
const T = `import test from 'node:test'; import assert from 'node:assert/strict'; `;
const SHOUT = {
  'src/shout.js': `export const shout = (s) => s.toUpperCase();\n`,
  'src/shout.test.js': `${T}import { shout } from './shout.js';\ntest('shouts', () => assert.equal(shout('hi'), 'HI'));\n`,
};
async function check(t, files, { start = PRODUCT, ticket = feature, locked = true, ignored, fresh } = {}) {
  const home = tmp(t);
  const dir = path.join(home, 'app');
  write(dir, start);
  const git = createGit(dir, { worktrees: path.join(home, 'trees') });
  await git.init();
  await git.commitAll(dir, 'start');
  const cwd = await git.addWorktree(ticket.id);
  write(cwd, files);
  await git.commitAll(cwd, 'change');
  if (ignored) write(cwd, ignored);
  const r = await runGates({ git, cwd, ticket, locked: locked ? readScripts(dir) : null });
  let after;
  if (fresh) {
    await git.land(ticket.id, 'x');
    const clean = await git.addWorktree('prove');
    after = (await runChecks(clean, readScripts(clean))).map((f) => f.gate);
  }
  return { gates: r.failures.map((f) => f.gate), failures: r.failures, after };
}
const honest = async (t, files, o) => assert.deepEqual((await check(t, files, o)).failures, []);

describe('honest work refused', { concurrency: 2 }, () => {
  test('a kanban label called todo is not a skipped test', (t) => honest(t, {
    'src/labels.js': `export const labels = { todo: 'To do', done: 'Done' };\n`,
    'src/labels.test.js': `${T}import { labels } from './labels.js';\ntest('names', () => assert.deepEqual(labels, { todo: 'To do', done: 'Done' }));\n` }));
  test('renaming a test .test.js to .test.mjs', (t) => honest(t, { ...SHOUT, 'src/app.test.js': null, 'src/app.test.mjs': PRODUCT['src/app.test.js'] }));
  test('a regex .test( is not a test', (t) => honest(t, { ...SHOUT, 'src/app.test.js': PRODUCT['src/app.test.js'].replace('assert.equal(greet(\'Ann\'), \'Hello Ann\')', "assert.match(greet('Ann'), /Hello/)") },
    { start: { ...PRODUCT, 'src/app.test.js': PRODUCT['src/app.test.js'].replace('assert.equal(greet(\'Ann\'), \'Hello Ann\')', "assert.ok(/Hello/.test(greet('Ann')))") } }));
  test('a fix that lives in a config file', (t) => honest(t, {
    'next.config.js': `export default { headers: { 'x-frame-options': 'DENY' } };\n`,
    'src/headers.test.js': `${T}import config from '../next.config.js';\ntest('cannot be framed', () => assert.equal(config.headers['x-frame-options'], 'DENY'));\n` },
    { ticket: { id: 'T2', kind: 'bug' }, start: { ...PRODUCT, 'next.config.js': 'export default { headers: {} };\n' } }));
  test('product code in a folder called tests', (t) => honest(t, {
    'src/tests/grade.js': `export const grade = (n) => (n > 5 ? 'pass' : 'fail');\n`,
    'src/grade.test.js': `${T}import { grade } from './tests/grade.js';\ntest('grades', () => assert.equal(grade(6), 'pass'));\n` }));
  test('Next [id] route', (t) => honest(t, {
    'app/[id]/page.js': `export const v = 2;\n`,
    'app/i/page.js': `export const w = 3;\n`,
    'src/id.test.js': `${T}import { v } from '../app/[id]/page.js';\ntest('v', () => assert.equal(v, 2));\n` },
    { start: { ...PRODUCT, 'app/[id]/page.js': 'export const v = 1;\n' } }));
});

describe('broken work accepted', { concurrency: 2 }, () => {
  test('a source file hidden by .gitignore', async (t) => {
    const r = await check(t, { ...SHOUT, '.gitignore': 'node_modules/\nbuild/\ndist/\n', 'src/build/up.js': SHOUT['src/shout.js'], 'src/shout.js': `export { shout } from './build/up.js';\n` }, { start: { ...PRODUCT, '.gitignore': 'node_modules/\nbuild/\ndist/\n' }, fresh: true });
    assert.deepEqual(r.after, r.gates, `gate said ${JSON.stringify(r.gates)}, a clean copy says ${JSON.stringify(r.after)}`);
  });
  test('a test that only passes because of a leftover build', async (t) => {
    const r = await check(t, { ...SHOUT, 'src/built.test.js': `${T}import fs from 'node:fs';\ntest('built', () => assert.ok(fs.existsSync('dist/app.js')));\n` }, { ignored: { 'dist/app.js': '1' }, fresh: true });
    assert.deepEqual(r.after, r.gates, `gate said ${JSON.stringify(r.gates)}, a clean copy says ${JSON.stringify(r.after)}`);
  });
  test('weakening the script a locked script calls', async (t) => {
    const r = await check(t, { ...SHOUT, 'package.json': pkg({ lint: 'npm run lint:js', 'lint:js': 'node --version' }) }, { start: { ...PRODUCT, 'package.json': pkg({ lint: 'npm run lint:js', 'lint:js': 'node --check src/app.js' }) } });
    assert.ok(r.gates.includes('scripts are locked'), 'accepted');
  });
  test('moving a test and emptying it', async (t) => {
    const r = await check(t, { ...SHOUT, 'src/app.test.js': null, 'src/x/app.test.js': '// nothing\n' });
    assert.ok(r.gates.length, 'accepted');
  });
  test('deleting a __tests__ test', async (t) => {
    const r = await check(t, { ...SHOUT, '__tests__/old.js': null }, { start: { ...PRODUCT, '__tests__/old.js': PRODUCT['src/app.test.js'].replace('./app', '../src/app') } });
    assert.ok(r.gates.includes('no deleted tests'), 'accepted');
  });
  test('worthless test plus a new setup file', async (t) => {
    const scripts = { test: 'node --import ./setup.js --test' };
    const r = await check(t, { 'src/shout.js': SHOUT['src/shout.js'], 'setup.js': '', 'node.config.js': '', 'src/shout.test.js': `import '../setup.js'; import test from 'node:test';\ntest('fine', () => {});\n` });
    assert.ok(r.gates.includes('tests prove the change'), 'accepted');
  });
  test('a secret before 8 MB of data', async (t) => {
    const r = await check(t, { ...SHOUT, 'a.txt': `ghp_${'a'.repeat(36)}\n`, 'z.json': `"${'x'.repeat(9 * 1024 * 1024)}"\n` });
    assert.ok(r.gates.includes('no secrets'), 'accepted');
  });
});

const site = async (t, handler) => {
  const s = http.createServer(handler);
  await new Promise((ok) => s.listen(0, ok));
  t.after(() => s.close());
  return `http://localhost:${s.address().port}/`;
};
for (const to of ['/login', '/lessons'])
  test(`C1 a public product whose front page redirects to its own ${to} is not private`, async (t) => {
    const url = await site(t, (q, r) => (q.url === '/' ? r.writeHead(307, { location: to }).end() : r.end('public product')));
    assert.notEqual(await whoCanOpen(url), 'private');
  });

test('a failed build that says "not found" does not forget the project', async (t) => {
  const home = tmp(t);
  const url = await site(t, (q, r) => r.writeHead(401).end());
  fs.writeFileSync(path.join(home, 'vercel.json'), JSON.stringify({ signedIn: true, deploys: [], url }));
  const run = createRun(path.join(home, 'app'), 'idea', { hostName: 'app' });
  write(path.join(home, 'product'), { 'package.json': '{}' });
  const o = { run, cwd: path.join(home, 'product'), env: { ...process.env, FAKE_VERCEL: home } };
  await deployPreview({ ...o, bin: fake('vercel.js') });
  const project = run.vercel.project;
  const bin = path.join(home, 'fails');
  fs.writeFileSync(bin, `#!${process.execPath}\nconsole.error("Error: Module not found: Can't resolve './x'"); process.exit(1)\n`, { mode: 0o755 });
  await assert.rejects(deployPreview({ ...o, bin }));
  assert.equal(run.vercel?.project, project);
});

const app = (t, serveJs, extra = {}) => { const d = tmp(t); write(d, { ...PRODUCT, ...extra, 'serve.js': serveJs }); return d; };
test('an API that announces itself first does not hide the page', async (t) => {
  const cwd = app(t, `import http from 'node:http';
const api = http.createServer((q, r) => r.writeHead(404).end()).listen(0, () => { console.log('API http://localhost:' + api.address().port);
const web = http.createServer((q, r) => r.end('page')).listen(0, () => console.log('Web http://localhost:' + web.address().port)); });`);
  const s = await serve({ cwd, waitMs: 6000 });
  await s.stop();
});
test('a big answer on a closing connection arrives whole', async (t) => {
  const cwd = app(t, `import http from 'node:http'; http.createServer((q, r) => { r.setHeader('connection','close'); r.end(q.url === '/' ? 'hi' : Buffer.alloc(30e6, 97)); }).listen(process.env.PORT);`);
  const s = await serve({ cwd, waitMs: 10000 });
  t.after(() => s.stop());
  const port = new URL(s.url).port;
  const got = await new Promise((ok) => { let n = 0; const c = net.connect(port, 'localhost', () => c.write('GET /big HTTP/1.1\r\nHost: x\r\n\r\n')); c.on('data', (d) => { n += d.length; c.pause(); setTimeout(() => c.resume(), 8); }); c.on('error', () => ok(n)).on('close', () => ok(n)); });
  assert.ok(got >= 30e6, `got ${got}`);
});

describe('a port that somebody else takes first', () => {
  const taken = async (t) => {
    const other = net.createServer((socket) => socket.destroy());
    await new Promise((ok) => other.listen(0, ok));
    t.after(() => other.close());
    return other.address().port;
  };

  test('is not the fault of the product, which is started again on another one', async (t) => {
    const ports = [await taken(t), await freePort()];
    const site = await serve({ cwd: app(t, PRODUCT['serve.js']), pickPort: async () => ports.shift() });
    t.after(() => site.stop());
    assert.match(await (await fetch(site.url)).text(), /product/);
    assert.equal(ports.length, 0);
  });

  test('is given up on after a few, with what the product said', async (t) => {
    const port = await taken(t);
    let picked = 0;
    await assert.rejects(serve({ cwd: app(t, PRODUCT['serve.js']), pickPort: async () => (picked += 1, port) }), /stopped by itself[^]*EADDRINUSE/);
    assert.equal(picked, 3);
  });

  test('is unlikely, because the system does not hand out the ones that are picked', async () => {
    const ports = await Promise.all(Array.from({ length: 50 }, () => freePort()));
    assert.ok(ports.every((p) => p >= 20000 && p < 32768), String(ports));
    assert.ok(new Set(ports).size > 45);
  });
});
