import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ownerEnv, run as exec } from './proc.js';
import { saveRun } from './store.js';

const HOLDING_PAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../templates/holding');

export async function vercelReady({ bin = 'vercel', env = ownerEnv() } = {}) {
  try {
    return (await exec(bin, ['whoami'], { env, timeoutMs: 60_000 })).code === 0;
  } catch {
    return false;
  }
}

/** The address in the command's answer, which is JSON when nobody is at the keyboard and plain text otherwise. */
function readDeploy(stdout) {
  let answer = {};
  try {
    answer = JSON.parse(stdout);
  } catch {
    /* plain text */
  }
  const found = answer.deployment ?? answer;
  const url = found.url ?? stdout.match(/https?:\/\/(?!vercel\.com)\S+/)?.[0];
  if (!url) throw new Error(`Vercel did not say where it put the site:\n${stdout.slice(-2000)}`);
  const whole = (address) => (address.startsWith('http') ? address : `https://${address}`);
  return { url: whole(url), publicUrl: whole(found.productionUrl ?? url), target: found.target };
}

/** Never creates the project, unless `flags` says so: a new project's first deploy is public. */
async function deploy({ run, folder, flags, bin = 'vercel', env = ownerEnv(), signal }) {
  const r = await exec(bin, ['deploy', folder, '--project', run.vercel.project, '--yes', ...flags], {
    cwd: folder, env, signal, timeoutMs: 20 * 60_000,
  });
  if (r.code !== 0) throw new Error(`Vercel could not deploy it: ${(r.stderr || r.stdout).trim().slice(-2000)}`);
  return readDeploy(r.stdout);
}

/** Opens the link the way a stranger would. */
export async function whoCanOpen(url) {
  try {
    const page = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    await page.body?.cancel();
    const location = page.headers.get('location');
    // Only Vercel's own sign-in counts. A product may send people to a sign-in page of its own, which anyone can open.
    const toVercel = page.status >= 300 && page.status < 400 && location && /(^|\.)vercel\.com$/.test(new URL(location, url).hostname);
    if ([401, 403].includes(page.status) || toVercel) return 'private';
    return page.ok ? 'anyone with the link' : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Vercel makes the first deploy of a new project public whatever you ask for. So a blank
 * page goes first, without the public address, and the product only ever goes up after it.
 */
export async function deployPreview({ run, cwd, ...tools }) {
  // The ending makes sure this is never the name of a project the owner already has.
  run.vercel ??= { project: `${run.options.hostName}-${Date.now().toString(36)}`, holding: false };
  saveRun(run);
  if (!run.vercel.holding) {
    await deploy({ run, folder: HOLDING_PAGE, flags: ['--create-if-missing', '--prod', '--skip-domain'], ...tools });
    run.vercel.holding = true;
    saveRun(run);
  }
  const { url, target } = await deploy({ run, folder: cwd, flags: ['--environment', 'preview'], ...tools }).catch((e) => {
    // The project is gone, so start over next time: a new one needs its own blank page first.
    if (/project[^\n]*(not found|does ?n[o']t exist)|(could not find|no such)[^\n]*project/i.test(e.message)) delete run.vercel;
    saveRun(run);
    throw e;
  });
  run.preview = { kind: 'vercel', url, access: target === 'production' ? 'anyone with the link' : await whoCanOpen(url) };
  saveRun(run);
  return run.preview;
}

/** Makes the product public. Only `ideamill publish` calls this, after the owner has typed a confirmation. */
export async function publish({ run, cwd, ...tools }) {
  if (!run.vercel?.holding) throw new Error('There is no preview to publish yet.');
  const { publicUrl } = await deploy({ run, folder: cwd, flags: ['--prod'], ...tools });
  run.published = { url: publicUrl, access: await whoCanOpen(publicUrl) };
  saveRun(run);
  return run.published;
}
