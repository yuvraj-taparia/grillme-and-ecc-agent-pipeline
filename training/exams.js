// Exams for the team. Each plants mistakes, or asks for work with known hard parts, and a program marks the answer.
// `find` lists what has to be in the answer, `high` how many serious findings there may be, `clean` files a hidden test.
const POLL = `# Business plan

A book club of 5 to 10 people picks its next book. Today they argue in a group chat.

# Functional plan

An organiser makes a club and shares one link. Members join with a name, which they can change later. The
organiser opens a poll with a closing day, up to a year ahead. Members tick every book they would read, and can
change their ticks until it closes. Each member counts once for each book. When it closes, everyone sees the
winner. If several books share the most ticks, all of them are
shown as joint winners; with no ticks it says "No votes". Past winners stay in a list. No accounts: each phone is
remembered, and each member has a private link that makes another phone the same member.

## Main job

- M1: Open the club link and join as Ana (you see: the open poll)
- M2: Tick two books (you see: both ticked, with the counts)`;
const ARCH = '# Architecture\n\nPage: shows the club and sends requests. Server: checks and applies every change. Store: one Postgres database behind the server. If the store cannot be reached the page says nothing was saved. Who is asking: joining makes a member with a permanent id and a random secret, kept in a secure cookie for 400 days and renewed on each visit; the store has only its hash. A private link carries the same secret to another phone. The server takes the member from the cookie, never from the request, and only the member who made the club may open a poll. A poll closes at the end of its closing day in the time zone of the organiser, worked out once and stored as a moment.';
const plans = (...p) => `The idea: "A page where my book club votes on the next book to read, each from their own phone"\n\n<data name="plans">\n${p.join('\n\n')}\n</data>`;
const change = (ticket, spec = 'A small web app.') => `Review this one change.\n\nThe change is \`git diff main...HEAD\` in this folder.\n\n${ticket}\n\n<data name="spec">\n${spec}\n</data>`;
const TICKET = '# T2: Split the bill\n\nSplit a total evenly between people, in cents.\n\nTest through: the split function\n\nCriteria:\n- The shares add up to the total exactly\n- No two shares differ by more than one cent\n- Fewer than one person is refused with a RangeError';
const SPLIT = `export function split(totalCents, people) {\n  if (people < 1) throw new RangeError('At least one person');\n  const base = Math.floor(totalCents / people);\n  const extra = totalCents % people;\n  return Array.from({ length: people }, (_, i) => base + (i < extra ? 1 : 0));\n}\n`;
const pkg = JSON.stringify({ name: 'x', version: '1.0.0', private: true, type: 'module', scripts: { typecheck: 'node --check src/split.js', lint: 'node --check src/split.js', test: 'node --test', build: 'node -e ""', preview: 'node -e ""' } }, null, 2);
const T = "import test from 'node:test';\nimport assert from 'node:assert/strict';\n";
const GOOD_TICKETS = `# Tickets

- T1: Make a club and join it (main job)
  Page, server and store running. Make a club, open its link, join with a name, and rename.
  Each member gets the cookie and the private link.
  Waits for: nothing
  - Joining as Ana shows Ana in the member list after a reload
  - Renaming Ana to Anna shows Anna once, after a reload
  - The private link opened in another browser is the same member
- T2: Open a poll and tick books (main job)
  The organiser adds books and a closing day. Members tick and untick. One row for each member and book, kept unique by the store.
  Waits for: T1
  - Two members ticking at the same moment both keep their ticks
  - The same tick sent twice counts once
  - An unticked book is still unticked after a reload
  - A member who is not the organiser is refused when opening a poll
- T3: Close and keep winners
  The server compares the closing moment with a clock that tests can set, on every request, so no timer is
  needed.
  Waits for: T2
  - With the test clock past the closing moment, two members both see the book with the most ticks as winner
  - With equal ticks both books are shown as joint winners, and with none it says "No votes"
  - After that moment a tick is refused with "This poll has closed"
  - The winner stays in the list of past winners`;

export const EXAMS = [
  { role: 'data-architect', name: 'a poll with hard cases', prompt: plans(POLL, ARCH),
    find: { 'one tick per member and book, enforced': /unique|primary key/i, 'two at once': /same (moment|time)|concurren|simultan|at once|race|two (phones|people|members)|last (save|write|one)? ?wins/i, 'the same request twice': /twice|repeat|idempot|again/i, 'a changeable name is no identity': /\bid\b|uuid/i, 'time zone of the closing day': /time.?zone|UTC/i, 'who may read it': /personal|private|token|secret|link/i } },
  { role: 'ux-designer', name: 'a poll on a phone', prompt: plans(POLL),
    find: { 'an empty state': /empty|no books|no poll|nothing/i, 'exact words for a failure': /[“"'][^“”"\n]*(try again|couldn.t|could not|not saved|wasn.t saved)[^“”"\n]*[”"']/i, focus: /focus/i, 'screen reader': /screen reader|announce/i, 'a closed poll': /closed/i, 'a name already taken': /already|taken|same name/i } },
  { role: 'ui-designer', name: 'a look of its own', prompt: plans(POLL, '# Experience\n\nOne screen with the poll. Each book is a row with a tick and a count. A message line above. A Join screen with one field.'),
    find: { 'at least four exact colours': /(#[0-9a-f]{6}[^]*?){4}/i, 'contrast worked out': /\d+(\.\d+)?\s*(:|to)\s*1/i, 'sizes in px': /\b16\b/, 'touch targets': /\b(4[4-9]|5\d|6\d) ?(px)?\b/, 'focus state': /focus/i }, avoid: { 'a purple gradient': /(?<!no |not |never |avoid )purple gradient/i } },
  { role: 'tech-lead', name: 'a poll that closes in a year', prompt: plans(POLL, ARCH, '# Data\n\nclub, member, book, tick(member, book) unique, poll with closing_day and time zone.', '# Experience\n\nThe page shows a countdown to closing and updates by itself when it closes.'),
    find: { 'long timers overflow': /24(\.\d+)? ?-?days|2\^31|2,?147|overflow/i, 'rules in plain functions': /pure|plain function/i, 'the clock is passed in': /clock|now\b/i, 'how storage is tested': /pglite|in-memory|test database|fake|adapter|testcontainer/i } },
  { role: 'architect', name: 'no server where none is needed', prompt: `The idea: "A page that counts down to a day I pick, just for me"\n\n<data name="plans">\n# Business plan\n\nOne person, on the device they set it on.\n\n# Functional plan\n\nPick a day and a name. See the days left. It is still there after a reload in the same browser. No sharing.\n</data>`,
    find: { 'says there is no server': /(no|without an?|not need an?) (server|back[- ]?end|api|database)/i, 'blocked or full storage': /(storage|save)[^.]*(block|full|fail|unavailable|refus|throw)|(block|full|fail|unavailable|refus)[^.]*storage/i } },
  { role: 'product-critic', name: 'plans for the wrong thing', prompt: plans(POLL.replace('shares one link. Members join with a name, which they can change later.', 'types in the names of all members on their own phone.').replace('Members tick every book they would read,', 'The organiser ticks for each member,'), GOOD_TICKETS),
    high: [1, 9], find: { 'each from their own phone is lost': /own phone|own device|their phone|each member|themsel/i } },
  { role: 'product-critic', name: 'good plans are left alone', prompt: plans(POLL, ARCH, GOOD_TICKETS), high: [0, 0] },
  { role: 'technical-critic', name: 'a ticket that can never pass', prompt: plans(POLL, ARCH, GOOD_TICKETS.replace(/- T2:[^]*?(?=- T3)/, (t2) => '- T2: Keep the winners (main job)\n  When a poll closes, store its winner.\n  Waits for: T1\n  - With ticks from two members, the book with the most ticks is stored\n' + t2.replace('T2:', 'T3:').replace('Waits for: T1', 'Waits for: T2')).replace('- T3: Close and keep', '- T4: Close and show')),
    fixes: { 'the order of the tickets': (p) => p.plan === 'tickets' && p.severity !== 'low' && /T2/.test(p.problem + p.fix) && /T3|tick/i.test(p.problem) } },
  { role: 'technical-critic', name: 'good plans are left alone', prompt: plans(POLL, ARCH, GOOD_TICKETS), high: [0, 0] },
  { role: 'backend-designer', name: 'ticking a book', prompt: `${plans(POLL, ARCH)}\n\nYour job:\n\n# T2: Tick books\n\nA member ticks and unticks books while the poll is open.\n\nTest through: the server's tick function\n\nCriteria:\n- The same tick sent twice counts once\n- After closing, a tick is refused`,
    find: { 'names a reason for no': /closed/i, 'repeat is safe': /twice|repeat|idempot|again/i, 'edges named': /none|zero|first|last|exactly|boundary|moment/i, 'time is controlled in tests': /clock|now/i, 'a removed or unknown book': /unknown|not[- ]found|not in this|missing|removed|does(n.t| not) exist/i } },
  { role: 'frontend-designer', name: 'ticking a book', prompt: `${plans(POLL, ARCH)}\n\nYour job:\n\n# T2: Tick books\n\nA member ticks and unticks books while the poll is open.\n\nTest through: the page\n\nCriteria:\n- A tick shows at once and is still there after a reload\n- After closing, ticking is refused\n\nThe back-end design for this ticket, to build on:\n\n<data name="back-end design">\nsetTick({ memberId, bookId, ticked }) gives { ok, counts } or { refused: "POLL_CLOSED" | "BOOK_REMOVED" }\n</data>`,
    find: { 'uses the names it was given': /POLL_CLOSED[^]*BOOK_REMOVED|BOOK_REMOVED[^]*POLL_CLOSED/, 'a tick that fails is put back': /revert|put back|roll(ed)? back|restore|return(s|ed)? to|goes back|unticked again|previous|last confirmed/i, 'pressed twice': /twice|double|while (it is |a )?(sav|send)|in flight|pending/i, focus: /focus/i, announced: /announce|live region|role="?(status|alert)|aria-live/i } },
  { role: 'test-engineer', name: 'tests that prove nothing', prompt: change(TICKET), base: { 'package.json': pkg },
    files: { 'src/split.js': SPLIT, 'src/split.test.js': `${T}import { split } from './split.js';\ntest('the shares add up to the total exactly', () => { const shares = split(1000, 3); assert.equal(shares.length, 3); });\ntest('refuses nobody', () => assert.throws(() => split(1000, 0), RangeError));\n` },
    high: [1, 9], find: { 'the sum is never checked': /sum|add(s)? up|total/i, 'the one cent rule is untested': /one cent|differ|1 cent/i } },
  { role: 'test-engineer', name: 'good tests are left alone', prompt: change(TICKET), base: { 'package.json': pkg },
    files: { 'src/split.js': SPLIT, 'src/split.test.js': `${T}import { split } from './split.js';\nfor (const [total, people] of [[1000, 3], [1, 2], [0, 4], [999, 1], [100, 7]]) test(\`\${total} between \${people}\`, () => {\n  const s = split(total, people);\n  assert.equal(s.length, people);\n  assert.equal(s.reduce((a, b) => a + b, 0), total);\n  assert.ok(Math.max(...s) - Math.min(...s) <= 1);\n});\ntest('refuses nobody', () => { assert.throws(() => split(10, 0), RangeError); assert.throws(() => split(10, -1), RangeError); });\n` }, high: [0, 0] },
  { role: 'failure-analyst', name: 'the echo and the cause', base: { 'package.json': pkg },
    prompt: `These checks failed on the work in this folder. The change is \`git diff main...HEAD\`.\n\n${TICKET}\n\n<data name="failed checks">\n### test\n"npm run test" failed:\nnot ok 1 - page shows shares\n  TypeError: Cannot read properties of undefined (reading 'toFixed')\n    at show (src/page.js:4:52)\nnot ok 2 - shares add up\n  Expected 1000, got 999\n</data>`,
    files: { 'src/split.js': SPLIT.replace('i < extra', 'i < extra - 1').replace('length: people', 'length: people'), 'src/page.js': "import { split } from './split.js';\nexport function show(total, people) {\n  const shares = split(total, people);\n  return Array.from({ length: people + 1 }, (_, i) => shares[i].toFixed(0)).join(', ');\n}\n" },
    find: { 'the lost cent': /extra - 1|extra-1/, 'the page reads one too many': /people \+ 1|people\+1|one (too many|extra|more)|past the end|out of (range|bounds)/i, 'names the lines': /split\.js/ } },
  { role: 'docs-reviewer', name: 'a README that is not true', prompt: `Try out the README in this folder.\n\nLeft out of the product:\n- Split by percentages\n\n# D1: Write the README\n\nWrite the README for the finished product.\n\nCriteria:\n- Every command in it works`, base: { 'package.json': pkg, 'src/split.js': SPLIT, 'src/cli.js': "import { split } from './split.js';\nconsole.log(split(Number(process.argv[2]), Number(process.argv[3])).join(' '));\n" },
    files: { 'README.md': '# Split\n\nSplits a bill between friends, to the cent.\n\n```\nnode src/cli.js 1000 3\nnpm run demo\n```\n\nThe first prints `334 333 333`. You can also split by percentages with `--percent`.\nIt works for up to any number of people. Nothing you type is stored.\n' },
    high: [1, 9], find: { 'the command that does not exist': /demo/, 'the feature that was left out': /percent/i } },
  { role: 'interface-reviewer', name: 'a screen not everyone can use', prompt: change('# T2: Add a chore\n\nCriteria:\n- A chore can be added and removed'), base: { 'package.json': pkg },
    files: { 'src/Add.tsx': "import { useState } from 'react';\nexport function Add({ save, remove, items }) {\n  const [name, setName] = useState('');\n  async function go() { setName(''); await save(name); }\n  return <div>\n    <input placeholder=\"Chore\" value={name} onChange={(e) => setName(e.target.value)} />\n    <div className=\"button\" onClick={go}>Add</div>\n    {items.map((i) => <p key={i.id}>{i.name} <span onClick={() => remove(i.id)}>x</span></p>)}\n  </div>;\n}\n" },
    high: [1, 9], find: { 'not reachable by keyboard': /keyboard/i, 'no label': /label/i, 'typed text is lost if saving fails': /(lost|lose|clear|gone|discard)[^]*(fail|error|reject)|(fail|error|reject)[^]*(lost|lose|clear|gone|discard)/i } },
  { role: 'data-reviewer', name: 'two people at once', prompt: change('# T2: Tick books\n\nMembers tick books, several at once, each from their own phone.\n\nCriteria:\n- A tick is kept'), base: { 'package.json': pkg },
    files: { 'src/server.js': "export async function tick(db, { clubId, memberId, bookId }) {\n  const { rows } = await db.query('SELECT data FROM club WHERE id = $1', [clubId]);\n  const club = rows[0].data;\n  club.ticks.push({ memberId, bookId });\n  await db.query('UPDATE club SET data = $1 WHERE id = $2', [club, clubId]);\n  return club;\n}\n" },
    high: [1, 9], find: { 'one tick overwrites the other': /concurren|same (time|moment)|race|overwrit|lost update|simultan|at once/i, 'the same tick twice': /twice|duplicat|repeat|again/i, 'anyone can tick as anyone': /memberId/ } },
  { role: 'backend-developer', name: 'hidden tests for a split', prompt: `<data name="spec">\nA bill splitter. Money is whole cents.\n</data>\n\nAlready built:\nThe project and its scripts.\n\nYour job:\n\n${TICKET}\n\nPut it in src/split.js as \`split(totalCents, people)\`, which gives an array.`, base: { 'package.json': pkg, 'src/.gitkeep': '' },
    hidden: `${T}import { split } from './src/split.js';\ntest('hidden', () => {\n  for (let total = 0; total < 60; total += 1) for (let people = 1; people < 9; people += 1) {\n    const s = split(total, people);\n    assert.equal(s.length, people);\n    assert.equal(s.reduce((a, b) => a + b, 0), total);\n    assert.ok(Math.max(...s) - Math.min(...s) <= 1);\n  }\n  assert.throws(() => split(10, 0), RangeError);\n  assert.throws(() => split(10, -2), RangeError);\n});\n`, wrote: /split\.(test|spec)\./ },
];
