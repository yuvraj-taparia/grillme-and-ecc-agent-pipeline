// A notification on this computer, and nowhere else. It is a courtesy: nothing may depend on it.
import { oneLine } from './plan.js';
import { ownerEnv, run } from './proc.js';

const cut = (text) => {
  const letters = [...oneLine(String(text))];
  return letters.length > 200 ? `${letters.slice(0, 199).join('')}…` : letters.join('');
};

// notify-send reads the text, though not the title, as markup and backslash escapes.
const literal = (text) => text.replace(/\\/g, '\\\\').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// The words are always arguments after "--": never an option, and never part of a script.
const COMMANDS = {
  linux: (title, text) => ['notify-send', ['--', title, literal(text)]],
  darwin: (title, text) => ['osascript', ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title (item 2 of argv)', '-e', 'end run', '--', text, title]],
};

/** Returns `notify(title, text)`, which never fails and gives up on a command that hangs. */
export function createNotifier({ platform = process.platform, env = process.env, timeoutMs = 5000 } = {}) {
  return async (title, text) => {
    try {
      const command = COMMANDS[platform]?.(cut(title), cut(text));
      // The owner's own environment: the desktop is found through it.
      if (command) await run(...command, { env: ownerEnv(env), timeoutMs });
    } catch {
      /* no way to show one here */
    }
  };
}
