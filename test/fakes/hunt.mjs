
import fs from 'node:fs';
import path from 'node:path';
import { write } from '../helpers.js';
import team from './team.mjs';
const scene = JSON.parse(fs.readFileSync(process.env.FAKE_SCENE, 'utf8'));
// Reports what the prompt leaves out, as an honest agent would.
export default async (call) => {
  const a = await team(call);
  if (scene.honest && call.role === 'tester' && !call.prompt.includes('Add T2') && !fs.existsSync('src/T2.js')) a.bugs.push({ title: 'T2 from the spec is missing', severity: 'high', shows_in_a_test: true, steps: ['look for T2'], expected: 'T2', actual: 'nothing' });
  if (scene.honest && call.role === 'security' && call.prompt.includes('whole product')) a.findings = call.prompt.includes('XSS in x') ? [] : [{ severity: 'high', where: 'x.js:1', problem: 'XSS in x', fix: 'escape' }];
  const id = call.prompt.match(/^# (B\d+):/m)?.[1];
  if (scene.noFix && id) fs.writeFileSync('src/x.js', `${Math.random()} (`), fs.writeFileSync('src/x.test.js', 'syntax (');
  if (scene.wantsT3 && call.role === 'tester' && !/Known[^]*Add T3/.test(call.prompt) && !fs.existsSync('src/T3.js')) a.bugs.push({ title: 'The spec promises T3 but it is missing', severity: 'high', shows_in_a_test: true, steps: ['look for T3'], expected: 'T3', actual: 'nothing' });
  // Two symptoms of one cause: every fixer makes the same fix and writes a test for its own symptom.
  if (scene.oneCause && id && call.role === 'debugger') {
    fs.rmSync(`src/${id}.js`, { force: true });
    write(process.cwd(), { 'src/app.js': `export const greet = (name) => 'Hello ' + name.trim();\n`, [`src/${id}.test.js`]: `import test from 'node:test'; import assert from 'node:assert/strict'; import { greet } from './app.js';\ntest('${id}', () => assert.equal(greet(' Ann '), 'Hello Ann'));\n` });
  }
  if (scene.promise && call.role === 'prover') {}
  return a;
};
