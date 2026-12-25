import fs from 'node:fs';

const PLACES = [
  process.env.IDEAMILL_BROWSER,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
  '/opt/pw-browsers/chromium',
];

/** A Chrome or Chromium the tester can drive, or null. */
export const findBrowser = () => PLACES.find((p) => p && fs.existsSync(p)) ?? null;
