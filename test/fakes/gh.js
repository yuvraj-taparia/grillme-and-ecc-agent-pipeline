#!/usr/bin/env node
// Stands in for the gh command. "GitHub" is a bare repository plus a JSON file in FAKE_GITHUB.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const home = process.env.FAKE_GITHUB;
const file = path.join(home, 'state.json');
const bare = path.join(home, 'remote.git');
const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { log: [], issues: [], prs: [], releases: [], labels: [] };
const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const git = (...a) => execFileSync('git', a, { cwd: bare, encoding: 'utf8' }).trim();
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const fail = (m) => (save(), console.error(m), process.exit(1));
const body = () => (flag('--body-file') === '-' ? fs.readFileSync(0, 'utf8') : flag('--body'));
state.log.push(args.slice(0, 3).join(' '));

switch (`${args[0]} ${args[1]}`) {
  case 'auth status':
    if (state.signedIn === false) fail('You are not logged into any GitHub hosts.');
    console.log("  - Token scopes: 'repo', 'workflow'");
    break;
  case 'repo create': {
    if (state.taken?.includes(args[2])) fail('GraphQL: Name already exists on this account (createRepository)');
    if (!args.includes('--private')) fail('not private!');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    execFileSync('git', ['remote', 'add', 'origin', bare], { cwd: flag('--source') });
    state.name = args[2];
    if (state.refusePush) (delete state.refusePush, fail('error: failed to push some refs (GH007: Your push would publish a private email address.)'));
    execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: flag('--source') });
    break;
  }
  case 'repo view':
    console.log(JSON.stringify({ nameWithOwner: `me/${state.name}`, url: `https://github.com/me/${state.name}` }));
    break;
  case 'label create':
    state.labels.push(args[2]);
    break;
  case 'issue create':
    if (!flag('--title') || flag('--title').length > 256) fail('GraphQL: Title is too long (maximum is 256 characters)');
    state.issues.push({ title: flag('--title'), body: body(), comments: [], labels: [] });
    console.log(`https://github.com/me/${state.name}/issues/${state.issues.length}`);
    break;
  case 'issue comment':
    state.issues[args[2] - 1].comments.push(body());
    break;
  case 'issue edit':
    state.issues[args[2] - 1].labels.push(flag('--add-label'));
    break;
  case 'pr list': {
    const found = state.prs.filter((p) => p.head === flag('--head') && p.state === 'open');
    console.log(JSON.stringify(found.map((p) => ({ number: p.number }))));
    break;
  }
  case 'pr create':
    state.prs.push({ number: 100 + state.prs.length, head: flag('--head'), title: flag('--title'), body: body(), state: 'open' });
    console.log(`https://github.com/me/${state.name}/pull/${state.prs.at(-1).number}`);
    break;
  case 'pr merge': {
    const pr = state.prs.find((p) => String(p.number) === args[2]);
    if (state.flaky-- > 0) fail('GraphQL: Base branch was modified. Review and try the merge again.');
    const commit = git('-c', 'user.name=g', '-c', 'user.email=g@g', 'commit-tree', `${pr.head}^{tree}`, '-p', 'main', '-m', `${flag('--subject')}\n\n${flag('--body')}`);
    git('update-ref', 'refs/heads/main', commit);
    pr.state = 'merged';
    if (state.crashAfterMerge) (delete state.crashAfterMerge, fail('connection reset'));
    break;
  }
  case 'run list':
    console.log(JSON.stringify(state.runs ?? []));
    break;
  case 'release view': {
    if (!state.releases.some((r) => r.tag === args[2])) fail('release not found');
    console.log(JSON.stringify({ url: `https://github.com/me/${state.name}/releases/tag/${args[2]}` }));
    break;
  }
  case 'release create':
    if (state.releases.some((r) => r.tag === args[2])) fail('a release with the same tag name already exists');
    state.releases.push({ tag: args[2], notes: fs.readFileSync(0, 'utf8') });
    console.log(`https://github.com/me/${state.name}/releases/tag/${args[2]}`);
    break;
  default:
    fail(`fake gh does not know: ${args.join(' ')}`);
}
save();
