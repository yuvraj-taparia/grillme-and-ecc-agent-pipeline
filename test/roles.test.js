import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadRole, roleNames } from '../src/roles.js';
import { here } from './helpers.js';

const TEAM = ['architect', 'backend-designer', 'backend-developer', 'builder', 'data-architect', 'data-reviewer', 'debugger', 'decider', 'docs-reviewer', 'failure-analyst', 'frontend-designer', 'frontend-developer', 'interface-reviewer', 'interviewer', 'planner', 'product-critic', 'prover', 'prover-cli', 'reviewer', 'scout', 'security', 'strategist', 'tech-lead', 'technical-critic', 'test-engineer', 'tester', 'ui-designer', 'user', 'ux-designer', 'writer'];
const all = () => TEAM.map((n) => loadRole(n));

test('the whole team is present and complete', () => {
  assert.deepEqual(roleNames().sort(), TEAM);
  for (const r of all()) {
    assert.equal(r.schema.type, 'object', r.name);
    assert.ok(r.system.length > 200, r.name);
    assert.ok(r.capUsd > 0, r.name);
    assert.ok(['opus', 'sonnet'].includes(r.model), r.name);
  }
});

test('every copied reference is used by someone', () => {
  const text = all().map((r) => r.system).join('\n');
  for (const folder of ['mattpocock-skills', 'ecc']) {
    for (const file of fs.readdirSync(path.join(here, '../vendor', folder)).filter((f) => f.endsWith('.md'))) {
      assert.ok(text.includes(`source="${folder}/${file}"`), `${folder}/${file}`);
    }
  }
});

test('only the people who write the product can change files', () => {
  const editors = all().filter((r) => r.tools.some((t) => ['Edit', 'Write', 'NotebookEdit'].includes(t)));
  assert.deepEqual(editors.map((r) => r.name).sort(), ['backend-developer', 'builder', 'debugger', 'frontend-developer', 'writer']);
});

test('nobody is given a way to commit, push, merge, deploy or publish', () => {
  for (const r of all()) {
    for (const rule of r.allow) assert.doesNotMatch(rule, /\bgh\b|vercel|publish|git (commit|push|merge|reset|checkout|switch|branch|remote|config|\*)|^Bash$/, `${r.name}: ${rule}`);
    if (r.tools.includes('Bash')) for (const bad of ['Bash(npm publish *)', 'Bash(npx *vercel*)', 'Bash(gh *)', 'Bash(git push *)']) assert.ok(r.deny.includes(bad), `${r.name}: ${bad}`);
  }
});

test('agents that read the open web cannot run commands or read your files', () => {
  assert.deepEqual(loadRole('scout').tools.sort(), ['WebFetch', 'WebSearch']);
  assert.deepEqual(loadRole('tester', { browser: '/x/chrome' }).tools, []);
});

test('the ones who ask and plan can read an existing project, but not change or run it', () => {
  for (const name of ['interviewer', 'strategist', 'architect', 'data-architect', 'ux-designer', 'ui-designer', 'tech-lead', 'planner', 'product-critic', 'technical-critic', 'backend-designer', 'frontend-designer']) assert.deepEqual(loadRole(name).tools, ['Read', 'Glob', 'Grep']);
});

test('the tester drives the browser it was given', () => {
  const { mcp } = loadRole('tester', { browser: '/x/chrome' });
  assert.ok(mcp.mcpServers.playwright.args.includes('/x/chrome'));
});

test('nobody with a browser can use it to run code on this computer', () => {
  const browsing = all().filter((r) => r.mcp);
  assert.deepEqual(browsing.map((r) => r.name).sort(), ['prover', 'tester']);
  for (const r of browsing) assert.ok(r.deny.includes('mcp__playwright__browser_run_code_unsafe'), r.name);
});

test('the ones who prove the main job work like the customers, on a smaller allowance', () => {
  assert.deepEqual(loadRole('prover-cli').tools, loadRole('user').tools);
  assert.deepEqual(loadRole('prover', { browser: '/x/chrome' }).tools, []);
  assert.deepEqual(loadRole('prover', { browser: '/x/chrome' }).mcp, loadRole('tester', { browser: '/x/chrome' }).mcp);
  for (const name of ['prover', 'prover-cli']) assert.deepEqual([loadRole(name).model, loadRole(name).capUsd], ['sonnet', 1], name);
});

test('an unknown role is an error', () => {
  assert.throws(() => loadRole('wizard'), /No role called wizard/);
});
