import fs from 'node:fs';
import readline from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { RunStopped } from './errors.js';
import { data } from './words.js';

/** `about` says what the team is working on: a new idea, or a project that already exists. */
export async function askQuestions(agent, about, cwd) {
  const { questions } = await agent.insist('interviewer', about, { cwd });
  return questions.slice(0, 8).map((q, i) => ({ id: `Q${i + 1}`, ...q }));
}

export const showQuestion = (q) =>
  [`${q.id}. ${q.question}`, ...q.options.map((o, i) => `     ${i + 1}) ${o}`), `   → I'd go with: ${q.recommended}`, `     (${q.why})`].join('\n');

/** What someone meant by a typed answer, or null if they left it open. */
export function understand(question, typed) {
  const text = String(typed ?? '').trim();
  if (!text) return null;
  if (/^(y|yes|yep|yeah|ok|okay|sure)[.!]?$/i.test(text)) return question.recommended;
  return (/^\d$/.test(text) && question.options[Number(text) - 1]) || text;
}

const understandAll = (questions, typed) =>
  Object.fromEntries(questions.map((q) => [q.id, understand(q, typed[q.id])]).filter(([, a]) => a !== null));

/**
 * Waits for answers typed here, or for an answers file written by `ideamill answer`.
 * At the deadline it returns whatever it has.
 */
export async function waitForAnswers({ file, questions, until, input = process.stdin, output = process.stdout, signal, pollMs = 1000 }) {
  const fromFile = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
  const typed = fromFile();
  if (typed) return understandAll(questions, typed);
  if (!questions.length) return {};

  const left = Math.max(0, until - Date.now());
  const over = new AbortController();
  const timer = setTimeout(() => over.abort(), left); // AbortSignal.timeout would not keep the program alive
  const deadline = signal ? AbortSignal.any([over.signal, signal]) : over.signal;
  try {
    const said = input.isTTY ? await typedHere() : await sentFromElsewhere();
    if (signal?.aborted) throw new RunStopped(); // stopping is not the same as leaving it to the machine
    return understandAll(questions, said);
  } finally {
    clearTimeout(timer);
  }

  async function sentFromElsewhere() {
    while (!deadline.aborted) {
      await sleep(pollMs, undefined, { signal: deadline }).catch(() => {});
      const found = fromFile();
      if (found) return found;
    }
    return {};
  }

  async function typedHere() {
    const answers = {};
    const reader = readline.createInterface({ input, output });
    const closed = new Promise((ok) => reader.once('close', () => ok(null)));
    let sent = null;
    const watch = setInterval(() => (sent = fromFile()) && reader.close(), pollMs); // `ideamill answer` works from another window too
    reader.once('SIGINT', () => process.emit('SIGINT'));
    output.write(`\nA few questions. Type an answer or a number, "yes" to take my suggestion, or just press Enter to leave it to me.\nIf I hear nothing for ${Math.ceil(left / 60_000)} minutes I'll decide and write down why.\n`);
    for (const q of questions) {
      const line = reader.question(`\n${showQuestion(q)}\n> `, { signal: deadline }).catch(() => null);
      const answer = await Promise.race([line, closed]);
      if (answer === null) break;
      answers[q.id] = answer;
    }
    clearInterval(watch);
    reader.close();
    return { ...sent, ...answers };
  }
}

/** Turns answers into decisions. Yours are kept word for word; the decider settles only what is open. */
export async function settle(agent, { about, questions, answers, cwd }) {
  const open = questions.filter((q) => !(q.id in answers));
  const yours = questions.filter((q) => q.id in answers).map((q) => ({ question: q.question, answer: answers[q.id], by: 'you', why: '' }));
  const { answers: decided, further } = await agent.insist(
    'decider',
    [
      about,
      data('what they answered', yours.length ? yours.map((d) => `- ${d.question}\n  ${d.answer}`).join('\n') : 'Nothing. It is all yours.'),
      `Open questions:\n\n${open.length ? open.map(showQuestion).join('\n\n') : 'None. Only the branches their answers open up.'}`,
    ].join('\n\n'),
    { cwd },
  );
  const rest = open.map((q) => {
    const d = decided.find((a) => a.id === q.id);
    return d?.answer.trim()
      ? { question: q.question, answer: d.answer, by: 'machine', why: d.why }
      : { question: q.question, answer: q.recommended, by: 'machine', why: 'Took the recommendation, because the decider gave no answer.' };
  });
  return [...yours, ...rest, ...further.slice(0, 8).map((f) => ({ ...f, by: 'machine' }))].map(({ question, answer, by, why }) => ({ question, answer, by, why }));
}
