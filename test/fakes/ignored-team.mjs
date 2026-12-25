// Puts source where .gitignore hides it, and moves it once told so.
import team from './team.mjs';
import { PRODUCT, write } from '../helpers.js';
export default async (call) => {
  const answer = await team(call);
  const id = call.prompt.match(/^# ([TBD]\d+):/m)?.[1];
  if (['builder', 'debugger'].includes(call.role) && ['T1', 'B1', 'B2'].includes(id)) {
    const folder = call.prompt.includes('ignored by .gitignore') && call.prompt.includes('src/build/') ? 'parts' : 'build';
    write(call.cwd, { ...PRODUCT,
    '.gitignore': 'node_modules/\ndist/\nbuild/\n.ideamill/\n',
    [`src/${folder}/greet.js`]: PRODUCT['src/app.js'], 'src/app.js': `export { greet } from './${folder}/greet.js';\n` });
  }
  return answer;
};
