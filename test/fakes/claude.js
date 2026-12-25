#!/usr/bin/env node
// Stands in for the claude command. The behaviour for each role comes from the module in FAKE_CLAUDE.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('--restricted --json-schema --max-budget-usd --permission-prompts');
  process.exit(0);
}
const value = (flag) => args[args.indexOf(flag) + 1];
const role = path.basename(value('--append-system-prompt-file') ?? 'none', '.md');
const prompt = fs.readFileSync(0, 'utf8');
if (process.env.FAKE_CALLS_FILE) fs.appendFileSync(process.env.FAKE_CALLS_FILE, JSON.stringify({ role, args, prompt, cwd: process.cwd() }) + '\n');
const { default: behave } = await import(pathToFileURL(process.env.FAKE_CLAUDE));
const answer = await behave({ role, prompt, args, cwd: process.cwd() });
if (answer?.raw !== undefined) {
  process.stdout.write(answer.raw);
  process.exit(answer.exit ?? 0);
}
process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.01, permission_denials: [], structured_output: answer }));
