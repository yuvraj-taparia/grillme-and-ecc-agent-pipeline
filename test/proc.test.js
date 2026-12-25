import test from 'node:test';
import assert from 'node:assert/strict';
import { isAlive } from '../src/alive.js';
import { run, safeEnv, agentEnv } from '../src/proc.js';

const node = process.execPath;

test('product code never sees tokens or logged-in database addresses', () => {
  const env = safeEnv({
    PATH: '/bin', HOME: '/h', GH_TOKEN: 'a', VERCEL_TOKEN: 'b', MY_API_KEY: 'c', ANTHROPIC_API_KEY: 'd',
    DATABASE_URL: 'postgres://me:pw@db/x', HTTPS_PROXY: 'http://u:p@proxy:1', SSH_AUTH_SOCK: '/s', GIT_DIR: '/g',
  });
  assert.deepEqual(Object.keys(env).sort(), ['GH_CONFIG_DIR', 'HOME', 'HTTPS_PROXY', 'IDEAMILL_INSIDE', 'PATH', 'XDG_DATA_HOME']);
  for (const place of [env.GH_CONFIG_DIR, env.XDG_DATA_HOME]) assert.ok(!place.startsWith('/h'), 'saved sign-ins are not where tools look');
});

test('agents keep their own Claude sign-in but no GitHub or Vercel tokens', () => {
  const env = agentEnv({ PATH: '/bin', ANTHROPIC_API_KEY: 'd', CLAUDE_CODE_OAUTH_TOKEN: 'o', CLAUDECODE: '1', GH_TOKEN: 'a', VERCEL_TOKEN: 'b' });
  assert.deepEqual(Object.keys(env).sort(), ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'GH_CONFIG_DIR', 'IDEAMILL_INSIDE', 'PATH', 'XDG_DATA_HOME']);
});

test('returns output and exit code, and passes stdin through', async () => {
  const r = await run(node, ['-e', 'process.stdin.on("data",d=>process.stdout.write(d)).on("end",()=>{console.error("e");process.exitCode=3})'], { input: 'hi "$(x)"' });
  assert.equal(r.code, 3);
  assert.equal(r.stdout, 'hi "$(x)"');
  assert.match(r.stderr, /e/);
});

test('a command that hangs is stopped along with anything it started', async () => {
  const script = `const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'});console.log(c.pid);setInterval(()=>{},1000)`;
  const r = await run(node, ['-e', script], { timeoutMs: 700 });
  assert.equal(r.timedOut, true);
  await new Promise((ok) => setTimeout(ok, 200));
  assert.equal(isAlive(Number(r.stdout.trim())), false);
});

test('a server left running in the background does not hang the caller', async () => {
  const script = `require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'});setTimeout(()=>process.exit(0),100)`;
  const started = Date.now();
  const r = await run(node, ['-e', script], { timeoutMs: 20_000 });
  assert.equal(r.code, 0);
  assert.ok(Date.now() - started < 5000);
});

test('a missing command says so plainly', async () => {
  await assert.rejects(run('no-such-command-xyz'), /no-such-command-xyz is not installed/);
});
