import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { schemas } from './schemas.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const rolesDir = path.join(root, 'roles');

// Refused even where a broader rule, such as "npx *", would let it through.
const NEVER = [
  'gh', 'git push', 'git commit', 'git remote', 'git config', 'npm publish', 'npm login', 'npm token', 'npm unpublish',
  'vercel', 'claude',
].map((command) => `Bash(${command} *)`).concat(['vercel', 'wrangler', 'netlify', 'firebase', 'surge', 'gh-pages', 'claude-code'].map((tool) => `Bash(npx *${tool}*)`));

// Of the browser's tools, the one that runs code on this computer instead of in the page.
const NEVER_IN_A_BROWSER = ['mcp__playwright__browser_run_code_unsafe'];

const playwright = (browser) => ({
  mcpServers: {
    playwright: {
      command: 'npx',
      args: [
        '-y', '@playwright/mcp@0.0.88', '--headless', '--isolated',
        ...(browser ? ['--executable-path', browser] : []),
        ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), // Chrome refuses to start as root otherwise
      ],
    },
  },
});

export const roleNames = () =>
  fs.readdirSync(rolesDir).filter((f) => f.endsWith('.md') && !f.startsWith('_')).map((f) => f.slice(0, -3));

function parse(file) {
  const [, head, body] = fs.readFileSync(file, 'utf8').match(/^---\n(.*?)\n---\n(.*)$/s);
  const fields = Object.fromEntries(head.split('\n').map((line) => line.split(/:\s*(.*)/s).slice(0, 2)));
  const items = (value) => (value ? value.split(',').map((v) => v.trim()) : []);
  return { ...fields, tools: items(fields.tools), allow: items(fields.allow), uses: items(fields.uses), body: body.trim() };
}

const include = (name) => {
  const file = name.startsWith('_') ? path.join(rolesDir, `${name}.md`) : path.join(root, 'vendor', `${name}.md`);
  return `<reference source="${name}.md">\n${fs.readFileSync(file, 'utf8').trim()}\n</reference>`;
};

/** A role file holds who the agent is, what it may touch, and which reference material it works from. */
export function loadRole(name, { browser } = {}) {
  if (!roleNames().includes(name)) throw new Error(`No role called ${name}.`);
  const role = parse(path.join(rolesDir, `${name}.md`));
  const common = fs.readFileSync(path.join(rolesDir, '_common.md'), 'utf8').trim();
  return {
    name,
    model: role.model,
    capUsd: Number(role.cap),
    tools: role.tools,
    allow: role.allow,
    deny: [...(role.tools.includes('Bash') ? NEVER : []), ...(role.mcp ? NEVER_IN_A_BROWSER : [])],
    mcp: role.mcp === 'playwright' ? playwright(browser) : null,
    schema: schemas[name],
    system: [role.body, common, ...role.uses.map(include)].join('\n\n'),
  };
}
