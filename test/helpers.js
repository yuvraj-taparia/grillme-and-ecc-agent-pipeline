import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const fake = (name) => path.join(here, 'fakes', name);

/** Puts stand-ins for the notification commands of Linux and macOS in a folder. */
export function standInNotifier(dir) {
  const script = `#!${process.execPath}\nimport(${JSON.stringify(pathToFileURL(fake('notify.js')).href)});\n`;
  for (const name of ['notify-send', 'osascript']) fs.writeFileSync(path.join(dir, name), script, { mode: 0o755 });
}

export function tmp(t, prefix = 'ideamill-test-') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  return dir;
}

export function write(root, files) {
  for (const [name, body] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (body === null) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, body);
  }
}

/** A tiny real product with no packages to download. */
export const PRODUCT = {
  '.gitignore': 'node_modules/\ndist/\n.ideamill/\n',
  'package.json': JSON.stringify({
    name: 'product', version: '1.0.0', private: true, type: 'module',
    scripts: {
      typecheck: 'node --check src/app.js', lint: 'node --check src/app.js', test: 'node --test',
      build: 'node build.js', preview: 'node serve.js',
    },
  }, null, 2),
  'package-lock.json': JSON.stringify({
    name: 'product', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'product', version: '1.0.0' } },
  }),
  'build.js': `import fs from 'node:fs'; fs.mkdirSync('dist', { recursive: true }); fs.copyFileSync('src/app.js', 'dist/app.js');\n`,
  'serve.js': `import http from 'node:http'; http.createServer((q, r) => r.end('<h1>product</h1>')).listen(process.env.PORT);\n`,
  'src/app.js': `export const greet = (name) => 'Hello ' + name;\n`,
  'src/app.test.js': `import test from 'node:test'; import assert from 'node:assert/strict'; import { greet } from './app.js';\ntest('greets', () => assert.equal(greet('Ann'), 'Hello Ann'));\n`,
};

/** A team member for tests: `team` maps each role to a function that plays it. */
export function crew(team) {
  const calls = [];
  const agent = {
    calls,
    async call(role, task, { cwd, label } = {}) {
      // Left out of `calls` unless a test cares about them.
      const quiet = {
        'backend-designer': { design: 'The plain way.', why: 'It is enough.' }, 'frontend-designer': { design: 'The plain way.', why: 'It is enough.' },
        'test-engineer': clean(), 'docs-reviewer': clean(), 'failure-analyst': { cause: 'a slip', where: ['x.js:1'], wrong: 'code', next: 'mend it' },
      };
      if (quiet[role] && !team[role]) return quiet[role];
      calls.push({ role, task, cwd, label });
      if (!team[role]) throw new Error(`nobody plays ${role}`);
      return team[role]({ role, task, cwd, label });
    },
  };
  agent.insist = agent.call;
  return agent;
}
export const clean = () => ({ summary: 'fine', findings: [] });
