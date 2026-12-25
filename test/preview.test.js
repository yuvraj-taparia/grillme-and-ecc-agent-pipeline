import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { deployPreview, publish, whoCanOpen } from '../src/preview.js';
import { createRun } from '../src/store.js';
import { fake, tmp, write } from './helpers.js';

async function setup(t, { status = 401, ...state } = {}) {
  const home = tmp(t);
  const page = http.createServer((q, r) => { r.statusCode = status; if (status === 302) r.setHeader('location', 'https://vercel.com/sso-api?url=x'); r.end(); });
  await new Promise((ok) => page.listen(0, ok));
  t.after(() => page.close());
  const url = `http://localhost:${page.address().port}`;
  fs.writeFileSync(path.join(home, 'vercel.json'), JSON.stringify({ signedIn: true, deploys: [], url, ...state }));
  const run = createRun(path.join(home, 'app'), 'idea', { hostName: 'app' });
  const cwd = path.join(home, 'product');
  write(cwd, { 'package.json': '{}' });
  const options = { bin: fake('vercel.js'), env: { ...process.env, FAKE_VERCEL: home } };
  const forget = () => fs.writeFileSync(path.join(home, 'vercel.json'), JSON.stringify({ signedIn: true, deploys: [], url }));
  return { url, run, cwd, options, forget, deploys: () => JSON.parse(fs.readFileSync(path.join(home, 'vercel.json'), 'utf8')).deploys };
}

test('the first, always-public deploy is a blank page; the product only ever goes up as a preview', async (t) => {
  const s = await setup(t);
  const preview = await deployPreview({ run: s.run, cwd: s.cwd, ...s.options });
  assert.deepEqual(s.deploys().map((d) => [d.what, d.target, d.domain]), [['holding', 'production', false], ['product', 'preview', false]]);
  assert.deepEqual(preview, { kind: 'vercel', url: s.url, access: 'private' });
});

test('doing it again reuses the project', async (t) => {
  const s = await setup(t);
  await deployPreview({ run: s.run, cwd: s.cwd, ...s.options });
  await deployPreview({ run: s.run, cwd: s.cwd, ...s.options });
  assert.deepEqual(s.deploys().map((d) => d.what), ['holding', 'product', 'product']);
  assert.equal(new Set(s.deploys().map((d) => d.project)).size, 1);
});

test('the project name cannot be one the owner already uses', async (t) => {
  const s = await setup(t);
  await deployPreview({ run: s.run, cwd: s.cwd, ...s.options });
  assert.match(s.deploys()[0].project, /^app-[a-z0-9]{6,}$/);
});

test('if the blank page fails, the product is not sent at all', async (t) => {
  const s = await setup(t, { failOn: 'holding' });
  await assert.rejects(deployPreview({ run: s.run, cwd: s.cwd, ...s.options }), /something went wrong/);
  assert.deepEqual(s.deploys().map((d) => d.what), ['holding']);
});

test('who can open the link is tested, not assumed', async (t) => {
  assert.equal(await whoCanOpen((await setup(t, { status: 401 })).url), 'private');
  assert.equal(await whoCanOpen((await setup(t, { status: 302 })).url), 'private');
  assert.equal(await whoCanOpen((await setup(t, { status: 200 })).url), 'anyone with the link');
  assert.equal(await whoCanOpen((await setup(t, { status: 500 })).url), 'unknown');
  assert.equal(await whoCanOpen('http://localhost:1'), 'unknown');
});

test('publishing is the one thing that goes to the public address', async (t) => {
  const s = await setup(t);
  await assert.rejects(publish({ run: s.run, cwd: s.cwd, ...s.options }), /no preview/);
  await deployPreview({ run: s.run, cwd: s.cwd, ...s.options });
  await publish({ run: s.run, cwd: s.cwd, ...s.options });
  assert.deepEqual(s.deploys().at(-1).domain, true);
});

test('if the project was deleted on Vercel, the product does not become a new project\'s public first deploy', async (t) => {
  const s = await setup(t);
  await deployPreview({ run: s.run, cwd: s.cwd, ...s.options });
  s.forget();
  await assert.rejects(deployPreview({ run: s.run, cwd: s.cwd, ...s.options }), /not found/i);
  assert.deepEqual(s.deploys(), []);
  await deployPreview({ run: s.run, cwd: s.cwd, ...s.options });
  assert.deepEqual(s.deploys().map((d) => [d.what, d.target]), [['holding', 'production'], ['product', 'preview']]);
});

test('publishing gives the public address, and says if strangers still cannot open it', async (t) => {
  const s = await setup(t);
  await deployPreview({ run: s.run, cwd: s.cwd, ...s.options });
  assert.deepEqual(await publish({ run: s.run, cwd: s.cwd, ...s.options }), { url: `${s.url}/public`, access: 'private' });
});
