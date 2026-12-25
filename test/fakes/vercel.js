#!/usr/bin/env node
// Stands in for the vercel command, including its rule that a project's first deploy is always production.
import fs from 'node:fs';
import path from 'node:path';

const file = path.join(process.env.FAKE_VERCEL, 'vercel.json');
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
const flag = (name) => args[args.indexOf(name) + 1];
if (args[0] === 'whoami') process.exit(state.signedIn ? 0 : 1);
const page = path.join(args[1], 'index.html');
const what = fs.existsSync(page) && fs.readFileSync(page, 'utf8').includes('Nothing here yet') ? 'holding' : 'product';
const first = !state.deploys.some((d) => d.project === flag('--project'));
if (first && !args.includes('--create-if-missing')) (console.error('Error: Project not found'), process.exit(1));
const target = args.includes('--prod') || first ? 'production' : 'preview';
state.deploys.push({ project: flag('--project'), what, target, domain: target === 'production' && !args.includes('--skip-domain'), files: fs.readdirSync(args[1]), src: fs.existsSync(path.join(args[1], 'src')) ? fs.readdirSync(path.join(args[1], 'src')) : [] });
fs.writeFileSync(file, JSON.stringify(state));
if (state.failOn === what) (console.error('Error: something went wrong'), process.exit(1));
console.log(JSON.stringify({ status: 'ok', deployment: { url: state.url, target, ...(target === 'production' ? { productionUrl: `${state.url}/public` } : {}), inspectorUrl: 'https://vercel.com/me/x/1' } }));
