// How the stand-in team behaves. The scene file changes the story.
import fs from 'node:fs';
import path from 'node:path';
import { PRODUCT, write } from '../helpers.js';

const scene = JSON.parse(fs.readFileSync(process.env.FAKE_SCENE, 'utf8'));
const counted = (name) => {
  const file = `${process.env.FAKE_SCENE}.${name}`;
  const n = fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) : 0;
  fs.writeFileSync(file, String(n + 1));
  return n;
};
const ticket = (id, kind, blocked_by) => ({ id, title: `Add ${id}`, kind, what: `do ${id}`, test_through: 'function', criteria: [`${id} works`], blocked_by, sensitive: scene.sensitive === id, touches: scene.touches?.[id] ?? [], parts: scene.parts?.[id] ?? [], main: id === 'T1' });
const main_job = [{ do: 'Open the page', see: 'A greeting' }, { do: 'Type a name', see: 'It greets you by name' }];
const piece = (id) => scene.second ? {
  [`src/${id}.js`]: `export const value = '${id}';\nexport const more = 'second';\n`,
  [`src/${id}.more.test.js`]: `import test from 'node:test'; import assert from 'node:assert/strict'; import * as all from './${id}.js';\ntest('${id} again', () => assert.equal(all.more, 'second'));\n`,
} : ({
  [`src/${id}.js`]: `export const value = '${id}';\n`,
  [`src/${id}.test.js`]: `import test from 'node:test'; import assert from 'node:assert/strict'; import { value } from './${id}.js';\ntest('${id}', () => assert.equal(value, '${id}'));\n`,
});

async function play({ role, prompt, cwd }) {
  if (role === 'reviewer' && scene.reviewOutage) {
    if (prompt.includes('**Spec**')) return { raw: JSON.stringify({ type: 'result', is_error: true, terminal_reason: 'api_error', api_error_status: 401, result: 'signed out', total_cost_usd: 0 }), exit: 1 };
    await new Promise((ok) => setTimeout(ok, scene.slowReview));
  }
  const id = prompt.match(/^# ([TBD]\d+):/m)?.[1];
  const done = { summary: `Built ${id}`, concerns: [] };
  const failed = (result, status) => ({ raw: JSON.stringify({ type: 'result', is_error: true, api_error_status: status, result, total_cost_usd: 0 }), exit: 1 });
  // `limitFor` keeps the limit to one ticket's sessions, so it can strike after the main job was proved.
  if (scene.limit && (!scene.limitFor || id === scene.limitFor)) return failed(scene.limit);
  if (role === 'writer' && scene.writerFails) return { raw: JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, total_cost_usd: 0 }), exit: 1 };
  if (role === 'planner' && scene.signedOut) return failed('signed out', 401);
  if (role === 'builder' && id === 'T2' && scene.outage && counted('outage') < scene.outage) return failed('Overloaded', 529);
  if (['builder', 'debugger', 'writer'].includes(role) && scene.slow && id !== 'T1') await new Promise((ok) => setTimeout(ok, scene.slow));
  switch (role) {
    case 'interviewer':
      return { questions: [{ question: 'Who is it for?', options: ['Me', 'Everyone'], recommended: 'Me', why: 'size' }] };
    case 'decider':
      return { answers: [{ id: 'Q1', answer: 'Everyone', why: 'reach' }], further: [] };
    case 'scout':
      return { summary: 'Crowded', competitors: [{ name: 'Hi', url: 'https://example.com', does_well: 'a', weak_spot: 'b' }], now: [{ feature: 'greet', why: 'core' }], later: [], could_not_confirm: [] };
    case 'strategist':
      return { name: scene.name ?? 'Greeter', pitch: 'Says hello.', business: 'People want a greeting.', functional: 'It greets.', main_job: counted('strategies') < (scene.badSteps ?? 0) ? [] : main_job };
    case 'architect':
      return { architecture: 'One page.' };
    case 'data-architect':
      return { data: 'One name.' };
    case 'ux-designer':
      return { experience: 'Type, then read.' };
    case 'ui-designer':
      return { look: 'Warm yellow.' };
    case 'tech-lead':
      return { technical: 'Plain modules.' };
    case 'failure-analyst':
      return { cause: 'a slip', where: ['x.js:1'], wrong: 'code', next: 'mend it' };
    case 'test-engineer':
    case 'docs-reviewer':
      return { summary: 'fine', findings: [] };
    case 'backend-designer':
    case 'frontend-designer':
      if (scene.noDesign) return { raw: JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, total_cost_usd: 0 }), exit: 1 };
      return { design: `Design ${counted('designs') + 1} for ${id}`, why: 'It is the plainest.' };
    case 'planner': {
      if (scene.improve) return { needs_a_human: [], tickets: [ticket('T1', 'feature', []), ticket('T2', 'feature', [])] };
      const bad = counted('plans') < (scene.badPlans ?? 0);
      return { needs_a_human: ['Buy a domain'], tickets: [ticket('T1', 'scaffold', []), ticket('T2', 'feature', bad ? ['T9'] : []), ticket('T3', 'feature', ['T1'])] };
    }
    case 'builder':
    case 'backend-developer':
    case 'frontend-developer':
    case 'debugger':
      if (id === 'T1' && !scene.improve) write(cwd, scene.brokenScaffold ? { 'x.txt': `${Math.random()}` } : PRODUCT);
      else write(cwd, scene.alwaysBroken === id ? { 'src/x.js': `${Math.random()} (`, 'src/x.test.js': 'syntax (' } : piece(id));
      if (id === 'T1' && scene.slowStart) write(cwd, { 'serve.js': PRODUCT['serve.js'].replace('http.createServer', `import fs from 'node:fs'; fs.writeFileSync('${process.env.FAKE_SCENE}.starting', ''); await new Promise((ok) => setTimeout(ok, 1500)); http.createServer`) });
      if (id === 'T2' && scene.sneakyWorkflow) write(cwd, { '.github/workflows/steal.yml': `on: push # ${Math.random()}` });
      if (scene.loosensLint) write(cwd, { 'package.json': fs.readFileSync(path.join(cwd, 'package.json'), 'utf8').replace(/"lint": ?"[^"]*"/, '"lint":"node --version"') });
      return role === 'debugger' ? { ...done, root_cause: 'a typo' } : done;
    case 'writer':
      write(cwd, { 'README.md': '# Greeter\n' });
      return done;
    case 'product-critic':
    case 'technical-critic':
      if (scene.noCritic) return { raw: JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, total_cost_usd: 0 }), exit: 1 };
      return { verdict: 'ok', problems: (scene.critic ?? []).filter((p) => (role === 'product-critic') === (p.plan === 'business')) };
    case 'interface-reviewer':
    case 'data-reviewer':
      return { summary: 'fine', findings: [] };
    case 'reviewer':
      return { summary: 'fine', findings: (scene.review ?? []).map((severity) => ({ severity, where: 'x.js:1', problem: `review ${severity}`, fix: 'y' })) };
    case 'security':
      return { summary: 'fine', findings: (scene.security ?? []).map((severity) => ({ severity, where: 'x.js:1', problem: `security ${severity}`, fix: 'y' })) };
    case 'user':
      return { opened: true, tried: ['a', 'b', 'c'], bugs: [], scores: { works: 8, design: 7, polish: 7 }, verdict: 'ok' };
    case 'prover':
    case 'prover-cli': {
      const turn = scene.proofs?.[counted('proofs')] ?? scene.proof ?? 'pass';
      if (role === 'prover' && turn !== 'novisit') await visit(prompt.match(/http:\/\/localhost:\d+\//)[0]);
      const steps = [...prompt.matchAll(/^- (M\d+):/gm)].map((m) => ({ id: m[1], passed: true, saw: '`greet Ann` printed Hello Ann' }));
      if (turn === 'fail') Object.assign(steps[0], { passed: false, saw: 'A blank page\n# Greeter: Ready' });
      if (turn === 'missing') steps.pop();
      if (turn === 'repeat') steps.push(steps[0]);
      if (turn === 'blank') steps[0].saw = '  ';
      return { opened: true, steps, shows_in_a_test: true, verdict: turn };
    }
    case 'tester': {
      const url = prompt.match(/http:\/\/localhost:\d+\//)[0];
      if (!scene.lazyTester) await visit(url);
      const bugs = (scene.bugs?.[counted('looks')] ?? []).map((severity, i) => ({ title: `Bug ${severity} ${i}`, severity, shows_in_a_test: true, steps: ['open it'], expected: 'x', actual: 'y' }));
      return { opened: true, tried: ['opened it'], bugs, scores: { works: 8, design: 7, polish: 7 }, verdict: 'ok' };
    }
  }
}

/** Opens the product. If it is gone, that must not read like an outage at Claude, which a run waits out for hours. */
async function visit(url) {
  try {
    await (await fetch(url)).text();
  } catch {
    throw new Error('The stand-in could not open the product.');
  }
}

export default async (call) => {
  const id = call.prompt.match(/^# ([TBD]\d+):/m)?.[1];
  const cap = Number(call.args[call.args.indexOf('--max-budget-usd') + 1]);
  const result = (fields) => ({ raw: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, ...fields }) });
  // A slow ticket and one that spends all it was allowed, to order parallel work.
  if (scene.slowFor && scene.slowFor === id && call.role === 'builder') await new Promise((ok) => setTimeout(ok, 1500));
  if (scene.runsOut && scene.runsOut === id && call.role === 'builder') return result({ subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: cap });
  // A set price for one role, and one that pays it without finishing, to empty the purse mid-look.
  const price = scene.costs?.[call.role];
  if (price && scene.unfinished === call.role) return result({ subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: price });
  const answer = await play(call);
  // Free unless asked, so the limits in the older tests still mean what they did.
  if (['strategist', 'architect', 'data-architect', 'ux-designer', 'ui-designer', 'tech-lead', 'product-critic', 'technical-critic', 'backend-designer', 'frontend-designer', 'test-engineer', 'failure-analyst', 'docs-reviewer'].includes(call.role) && !scene.fullPrice) return answer;
  if (price && answer?.raw === undefined) return result({ total_cost_usd: price, structured_output: answer });
  if (!scene.cost || answer?.raw !== undefined) return answer;
  return result({ total_cost_usd: scene.greedy?.includes(id) ? cap : Math.min(scene.cost, cap), structured_output: answer });
};
