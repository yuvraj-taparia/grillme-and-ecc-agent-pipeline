#!/usr/bin/env node
// Stands in for notify-send and osascript: writes down what it was given, then behaves as told.
import fs from 'node:fs';

if (process.env.FAKE_NOTES) fs.appendFileSync(process.env.FAKE_NOTES, `${JSON.stringify(process.argv.slice(2))}\n`);
if (process.env.FAKE_NOTIFY === 'fail') {
  console.error('no notification service');
  process.exit(1);
}
if (process.env.FAKE_NOTIFY === 'hang') setInterval(() => {}, 1000);
