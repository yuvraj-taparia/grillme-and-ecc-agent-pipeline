#!/usr/bin/env node
// Has the real team sit its exams: npm run train [role ...]. Add -- --without-handbook to compare. This calls Claude, so it uses your usage.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAgent } from '../src/agent.js';
import { Budget } from '../src/budget.js';
import { agentEnv, safeEnv } from '../src/proc.js';
import { loadRole } from '../src/roles.js';
import { createRun } from '../src/store.js';
import { EXAMS } from './exams.js';

/** Marks an answer. Every line says what was looked for and whether it was there. */
export function mark(exam, answer, { hidden, files = [] } = {}) {
  const text = JSON.stringify(answer).replaceAll('\\"', '"').replaceAll('\\n', '\n');
  const problems = answer.findings ?? answer.problems ?? [];
  const serious = problems.filter((p) => p.severity === 'high').length;
  return [
    ...Object.entries(exam.find ?? {}).map(([what, how]) => [what, how.test(text)]),
    ...Object.entries(exam.avoid ?? {}).map(([what, how]) => [`avoids ${what}`, !how.test(text)]),
    ...Object.entries(exam.fixes ?? {}).map(([what, how]) => [what, problems.some(how)]),
    ...(exam.high ? [[exam.high[1] ? 'calls it serious' : 'raises no false alarm', serious >= exam.high[0] && serious <= exam.high[1]]] : []),
    ...(exam.hidden ? [['passes hidden tests', hidden]] : []),
    ...(exam.wrote ? [['wrote its own tests', files.some((f) => exam.wrote.test(f))]] : []),
  ];
}

function setUp(exam, home) {
  const cwd = path.join(home, 'work');
  fs.mkdirSync(cwd, { recursive: true });
  const git = (...a) => execFileSync('git', ['-c', 'user.name=exam', '-c', 'user.email=exam@localhost', ...a], { cwd });
  const put = (files) => { for (const [f, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true }); fs.writeFileSync(path.join(cwd, f), body); } };
  git('init', '-q', '-b', 'main');
  put(exam.base ?? { 'notes.txt': 'Nothing is built yet.\n' });
  git('add', '-A'); git('commit', '-qm', 'start'); git('switch', '-qc', 'work');
  if (exam.files) { put(exam.files); git('add', '-A'); git('commit', '-qm', 'the change'); }
  return cwd;
}

/** The same Claude with the same tools, but only a job title. Shows what a handbook is worth. */
const bare = (name, options) => ({ ...loadRole(name, options), system: `You are the ${name.replaceAll('-', ' ')} of a software team. Answer in the shape you are asked for.` });

async function sit(exam, options = {}) {
  const home = fs.mkdtempSync(path.join(process.env.IDEAMILL_EXAMS ?? os.tmpdir(), 'exam-'));
  const cwd = setUp(exam, home);
  const run = createRun(path.join(home, 'run'), 'exam', {});
  const budget = new Budget({ limit: 5 });
  const agent = createAgent({ run, budget, env: agentEnv(process.env), ...(options.bare && { loadRole: bare }) });
  try {
    const answer = await agent.insist(exam.role, exam.prompt, { cwd });
    let hidden;
    if (exam.hidden) {
      fs.writeFileSync(path.join(cwd, 'hidden.test.js'), exam.hidden);
      try { execFileSync(process.execPath, ['--test', 'hidden.test.js'], { cwd, env: safeEnv(), stdio: 'ignore' }); hidden = true; } catch { hidden = false; }
    }
    return { marks: mark(exam, answer, { hidden, files: fs.readdirSync(cwd, { recursive: true }).map(String).filter((f) => !f.includes('node_modules')) }), cost: budget.spent, answer };
  } catch (e) {
    return { marks: [[`answers at all (${e.message.split('\n')[0]})`, false]], cost: budget.spent };
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const without = process.argv.includes('--without-handbook');
  const wanted = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const exams = EXAMS.filter((e) => !wanted.length || wanted.includes(e.role));
  if (!exams.length) throw new Error(`No exam for ${wanted.join(', ')}. There are exams for: ${[...new Set(EXAMS.map((e) => e.role))].join(', ')}`);
  const waiting = [...exams];
  let cost = 0, right = 0, all = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let exam; (exam = waiting.shift()); ) {
      const r = await sit(exam, { bare: without });
      const ok = r.marks.filter(([, yes]) => yes).length;
      cost += r.cost; right += ok; all += r.marks.length;
      console.log(`${ok === r.marks.length ? 'PASS' : 'MISS'} ${exam.role}: ${exam.name} ${ok}/${r.marks.length} ($${r.cost.toFixed(2)})${r.marks.filter(([, yes]) => !yes).map(([what]) => `\n     missed: ${what}`).join('')}`);
      if (process.env.IDEAMILL_EXAMS) fs.appendFileSync(path.join(process.env.IDEAMILL_EXAMS, 'answers.jsonl'), `${JSON.stringify({ role: exam.role, name: exam.name, ...r })}\n`);
    }
  }));
  console.log(`\n${right} of ${all} marks. Cost: $${cost.toFixed(2)}.`);
}
