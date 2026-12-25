import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { settle, waitForAnswers, understand } from '../src/grill.js';
import { crew, tmp } from './helpers.js';

const questions = [
  { id: 'Q1', question: 'Who is it for?', options: ['Me', 'Teams'], recommended: 'Me', why: 'size' },
  { id: 'Q2', question: 'Keep history?', options: ['Yes', 'No'], recommended: 'Keep a week', why: 'storage' },
];

test('"yes" takes the recommendation, a number picks an option, blank leaves it open', () => {
  assert.equal(understand(questions[0], ' Yes. '), 'Me');
  assert.equal(understand(questions[0], '2'), 'Teams');
  assert.equal(understand(questions[0], '7'), '7');
  assert.equal(understand(questions[0], '  '), null);
  assert.equal(understand(questions[0], 'yes but only on weekdays'), 'yes but only on weekdays');
});

test('typed answers are taken as they come', async (t) => {
  const input = Object.assign(new PassThrough(), { isTTY: true });
  const output = new PassThrough();
  const file = path.join(tmp(t), 'answers.json');
  setTimeout(() => input.write('my "mum" $(x)\n'), 20);
  setTimeout(() => input.write('\n'), 60);
  const answers = await waitForAnswers({ file, questions, until: Date.now() + 5000, input, output });
  assert.deepEqual(answers, { Q1: 'my "mum" $(x)' });
});

test('nobody there: it stops waiting at the deadline', async (t) => {
  const file = path.join(tmp(t), 'answers.json');
  for (const input of [Object.assign(new PassThrough(), { isTTY: true }), Object.assign(new PassThrough(), { isTTY: false })]) {
    const started = Date.now();
    assert.deepEqual(await waitForAnswers({ file, questions, until: started + 200, input, output: new PassThrough(), pollMs: 20 }), {});
    assert.ok(Date.now() - started < 2000);
  }
});

test('answers can arrive from somewhere else while it waits', async (t) => {
  const file = path.join(tmp(t), 'answers.json');
  setTimeout(() => fs.writeFileSync(file, JSON.stringify({ Q2: 'yes', Q9: 'what' })), 50);
  const answers = await waitForAnswers({ file, questions, until: Date.now() + 5000, input: { isTTY: false }, output: new PassThrough(), pollMs: 20 });
  assert.deepEqual(answers, { Q2: 'Keep a week' });
});

test('your answers stay yours, and the decider only gets what is left', async () => {
  const agent = crew({
    decider: () => ({ answers: [{ id: 'Q1', answer: 'Everyone!', why: 'overruled you' }, { id: 'Q2', answer: 'A month', why: 'handy' }], further: [{ question: 'Sign in?', answer: 'No', why: 'simpler' }] }),
  });
  const decisions = await settle(agent, { about: 'x', questions, answers: { Q1: 'My mum' } });
  assert.deepEqual(decisions, [
    { question: 'Who is it for?', answer: 'My mum', by: 'you', why: '' },
    { question: 'Keep history?', answer: 'A month', by: 'machine', why: 'handy' },
    { question: 'Sign in?', answer: 'No', by: 'machine', why: 'simpler' },
  ]);
});

test('a question the decider forgets falls back to the recommendation, and says so', async () => {
  const agent = crew({ decider: () => ({ answers: [], further: [] }) });
  const [first] = await settle(agent, { about: 'x', questions, answers: {} });
  assert.equal(first.answer, 'Me');
  assert.match(first.why, /recommendation/);
});

test('stopping the program is not the same as leaving it to the machine', async (t) => {
  const file = path.join(tmp(t), 'answers.json');
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 50);
  const input = Object.assign(new PassThrough(), { isTTY: true });
  await assert.rejects(waitForAnswers({ file, questions, until: Date.now() + 5000, input, output: new PassThrough(), signal: stop.signal }), /Stopped/);
});

test('answers sent from elsewhere are heard even while it waits in a terminal', async (t) => {
  const file = path.join(tmp(t), 'answers.json');
  const input = Object.assign(new PassThrough(), { isTTY: true });
  setTimeout(() => input.write('typed\n'), 30);
  setTimeout(() => fs.writeFileSync(file, JSON.stringify({ Q2: 'sent' })), 80);
  const answers = await waitForAnswers({ file, questions, until: Date.now() + 5000, input, output: new PassThrough(), pollMs: 20 });
  assert.deepEqual(answers, { Q1: 'typed', Q2: 'sent' });
});

test('with nothing to ask it does not wait', async (t) => {
  const started = Date.now();
  await waitForAnswers({ file: path.join(tmp(t), 'a.json'), questions: [], until: started + 5000, input: { isTTY: false }, output: new PassThrough(), pollMs: 20 });
  assert.ok(Date.now() - started < 1000);
});
