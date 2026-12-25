import { findBrowser } from './browser.js';
import { ownerEnv, run as exec } from './proc.js';
import { vercelReady } from './preview.js';

const NEEDED_FLAGS = ['--restricted', '--json-schema', '--max-budget-usd', '--permission-prompts'];

async function ask(command, args) {
  try {
    const r = await exec(command, args, { env: ownerEnv(), timeoutMs: 60_000 });
    return { ok: r.code === 0, text: r.stdout + r.stderr };
  } catch {
    return { ok: false, text: '', missing: true };
  }
}

/** What is installed and signed in. `needed` things stop a run; the others only limit it. */
export async function examine() {
  const [git, npm, claude, gh, vercel] = await Promise.all([
    ask('git', ['--version']), ask('npm', ['--version']), ask('claude', ['--help']), ask('gh', ['auth', 'status']), vercelReady(),
  ]);
  const lacks = NEEDED_FLAGS.filter((flag) => !claude.text.includes(flag));
  const browser = findBrowser();
  const scopes = gh.text.match(/Token scopes:.*/)?.[0];
  const workflows = !scopes || scopes.includes('workflow');
  return [
    { id: 'system', name: 'Computer', needed: true, ok: process.platform !== 'win32', good: 'macOS or Linux', fix: 'on Windows, run this inside WSL' },
    { id: 'git', name: 'git', needed: true, ok: git.ok, good: 'installed', fix: 'install it from https://git-scm.com' },
    { id: 'npm', name: 'npm', needed: true, ok: npm.ok, good: 'installed', fix: 'it comes with Node.js, from https://nodejs.org' },
    { id: 'claude', name: 'Claude Code', needed: true, ok: claude.ok && !lacks.length, good: 'installed', fix: claude.ok ? 'too old, so run "claude update"' : 'install it from https://claude.com/claude-code' },
    { id: 'browser', name: 'Chrome', needed: true, ok: Boolean(browser), good: browser, fix: 'install Chrome, or set IDEAMILL_BROWSER to a Chromium browser. The tester needs it to try the product' },
    { id: 'github', name: 'GitHub', ok: gh.ok, workflows, good: `signed in${workflows ? '' : ', but it may not add automated checks. Run "gh auth refresh -s workflow" to allow that'}`, fix: 'not signed in, so everything stays on this computer. Run "gh auth login" to use issues and pull requests' },
    { id: 'vercel', name: 'Vercel', ok: vercel, good: 'signed in', fix: 'not signed in, so previews only open on this computer. Run "npm i -g vercel" and "vercel login" for a private link' },
  ];
}
