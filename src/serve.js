import net from 'node:net';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { RunStopped } from './errors.js';
import { safeEnv } from './proc.js';

const listen = (server) =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });

async function freePort() {
  const probe = net.createServer();
  const port = await listen(probe);
  await new Promise((ok) => probe.close(ok));
  return port;
}

/** Ports a server says it is on. Many ignore PORT and pick their own. */
const printedPorts = (output) => [...stripVTControlCharacters(output).matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1|\[::1?\]|0\.0\.0\.0):(\d+)/g)].map((m) => Number(m[1]));

const connect = (port) => net.connect({ port, host: 'localhost', autoSelectFamily: true });

/**
 * Starts the built product and waits until its front page opens.
 * `visits()` counts connections made through `url`, so a tester cannot claim to have looked when it did not.
 */
export async function serve({ cwd, signal, waitMs = 60_000 }) {
  const wanted = await freePort();
  let port = wanted;
  const child = spawn('npm', ['run', 'preview'], {
    cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...safeEnv(), PORT: String(wanted), CI: '1' },
  });
  let output = '';
  let exited = false;
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => (output = (output + d).slice(-8000)));
  child.on('error', (e) => ((output += e.message), (exited = true)));
  child.on('exit', () => (exited = true));

  let visits = 0;
  const door = net.createServer((visitor) => {
    visits += 1;
    const product = connect(port);
    const end = () => (visitor.destroy(), product.destroy());
    visitor.on('error', end).on('close', end);
    // When the product is done, what it sent may still be on its way: only cut the visitor off if it broke down.
    product.on('error', end).on('close', () => product.readableEnded || end());
    visitor.pipe(product).pipe(visitor);
  });

  const stop = async () => {
    door.close();
    for (const how of ['SIGTERM', 'SIGKILL']) {
      try {
        process.kill(-child.pid, how);
      } catch {
        break;
      }
      await sleep(300);
    }
  };

  const deadline = Date.now() + waitMs;
  for (;;) {
    let page = null;
    for (port of [wanted, ...printedPorts(output)]) {
      const answer = await fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
      await answer?.body?.cancel();
      page = answer ?? page;
      if (page?.ok) break; // an API may answer first, with an error for its front page
    }
    if (page?.ok) break;
    if (exited || Date.now() > deadline || signal?.aborted) {
      await stop();
      if (signal?.aborted) throw new RunStopped();
      const why = page ? `The front page answered with error ${page.status}.` : exited ? '"npm run preview" stopped by itself.' : `Nothing answered on PORT=${wanted}.`;
      throw new Error(`${why}\n${output}`);
    }
    await sleep(250);
  }
  const doorPort = await listen(door);
  return { url: `http://localhost:${doorPort}/`, visits: () => visits, stop, output: () => output };
}
