# Task 3 brief

## Global Constraints

- Spec: `docs/superpowers/specs/2026-07-23-social-memory-design.md`
- **THE FREE-WILL INVARIANT:** no code path outside the `adopt_home` executor may call `setHome`. Structurally enforced: `trust.js`, `people.js`, `player-memory.js`, `social-signals.js` must not import `stats.js` at all. A test asserting auto-adoption is asserting a bug.
- Trust weights, exact: chat +2, presence +1 per 30 ticks, gift +6, helpful +3, apology +3 (max once per betrayal, post-betrayal only), hostile −4, suspected_attack −8, kill −25. Betrayal discount: positive contributions after an uncleared betrayal count at **1/3**. Forgiveness threshold: **+15 full-value post-betrayal goodwill** clears the mark. Score clamps to [−50, 50].
- Trust **bands must keep the existing label strings** from `people.js` (`'a trusted friend'` ≥15, `'a friendly face'` ≥4, `'an acquaintance'`, `'someone I do not trust'` ≤−10, `'a stranger'`) — the persona and tests already speak this vocabulary.
- Prompt budgets, hard-capped and tested: chat injection ≤ **700** chars; planner people line ≤ **300** chars.
- Player files live at `memory/players/<username>.md`; usernames sanitised to `/^[A-Za-z0-9_]{1,16}$/`. The memory vault reads `memory/` flat (verified) — never move player files up a level.
- **No git repository exists.** Skip all commit steps; each task ends by running the tests shown.
- `npm test` runs ESLint then the suite; both must be clean. Baseline entering this plan: **742 tests passing, 0 lint errors.**
- ESLint `no-unused-vars` and `no-undef` are errors.
- **Zero import cycles**, as today. New modules' allowed imports — `trust.js`: nothing local. `people.js`: `util.js`, `trust.js`. `player-memory.js`: `people.js`, `trust.js`, node builtins. `social-signals.js`: `llm.js`, `people.js`, `places.js`.
- **A human may edit other files concurrently.** Touch only the files each task names; report foreign lint/test failures, don't fix them. `npm run test:only` bypasses the lint gate.
- Comments explain WHY, not what. Preserve given comments verbatim.
- **Mutation-check every named guard**: remove it, watch the named test fail, restore exactly, confirm green. Three prior plans shipped tests that passed regardless of implementation; the checks are steps, not suggestions.

---

### Task 3: Markdown relationship files — `lib/player-memory.js`

**Files:**
- Create: `LORE-Agent/lib/player-memory.js`
- Test: `LORE-Agent/test/player-memory.test.mjs`

**Interfaces:**
- Consumes: `getPerson`, `commitmentsOf` from `./people.js`; `trustOf`, `trustLabel`, `isBetrayed` from `./trust.js`
- Produces:
  - `initPlayerMemory(baseDir) -> Promise<void>`
  - `appendConversation(username, speaker, text, day) -> Promise<void>`
  - `rebuildHeader(username) -> Promise<void>`
  - `loadPlayerContext(username, { maxChars = 700 }) -> Promise<string>`
  - `CHAT_CONTEXT_BUDGET = 700`

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/player-memory.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import { initPeople, noteChat, recordGift, recordCommitment } from '../lib/people.js';
import {
    initPlayerMemory, appendConversation, rebuildHeader, loadPlayerContext,
    CHAT_CONTEXT_BUDGET
} from '../lib/player-memory.js';

async function freshDir() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-pm-'));
    await initPeople(dir);
    await initPlayerMemory(dir);
    return dir;
}

const fileOf = (dir, name) => path.join(dir, 'memory', 'players', `${name}.md`);

test('conversation appends into day sections, in order, both speakers', async () => {
    const dir = await freshDir();
    await appendConversation('TeckRader', 'TeckRader', 'Hello, anyone there?', 11);
    await appendConversation('TeckRader', 'LORE', 'Hey TeckRader, I am here.', 11);
    await appendConversation('TeckRader', 'TeckRader', 'take that pickaxe', 13);
    const md = await fs.readFile(fileOf(dir, 'TeckRader'), 'utf8');
    const day11 = md.indexOf('## Day 11');
    const day13 = md.indexOf('## Day 13');
    assert.ok(day11 > -1 && day13 > day11, 'days appear once each, chronologically');
    assert.ok(md.indexOf('Hello, anyone there?') < md.indexOf('Hey TeckRader'),
        'lines keep their order');
});

test('the header regenerates from facts without touching the day log', async () => {
    const dir = await freshDir();
    noteChat('TeckRader', 11);
    await appendConversation('TeckRader', 'TeckRader', 'Hello!', 11);
    recordGift('TeckRader', 'bread', 4, 13);
    recordCommitment('TeckRader', { kind: 'home', x: -98, y: 63, z: -36, what: 'their house', day: 13 });
    await rebuildHeader('TeckRader');
    const md = await fs.readFile(fileOf(dir, 'TeckRader'), 'utf8');
    assert.match(md, /Trust: -?\d+/, 'the header states the derived trust score');
    assert.match(md, /bread ×4/, 'gifts render');
    assert.match(md, /-98, 63, -36/, 'commitments render with coordinates');
    assert.match(md, /Hello!/, 'the day log survives every header rebuild');
    assert.ok(md.indexOf('## Day 11') > md.indexOf('Trust:'), 'header precedes the log');
});

test('loadPlayerContext returns header plus recent lines, inside the budget', async () => {
    await freshDir();
    noteChat('TeckRader', 11);
    for (let i = 0; i < 200; i++) {
        await appendConversation('TeckRader', 'TeckRader', `message number ${i} with some padding text`, 11);
    }
    await rebuildHeader('TeckRader');
    const ctx = await loadPlayerContext('TeckRader');
    assert.ok(ctx.length <= CHAT_CONTEXT_BUDGET, `budget is load-bearing on 4096 ctx: ${ctx.length}`);
    assert.match(ctx, /message number 199/, 'the NEWEST lines are the ones kept');
    assert.match(ctx, /Trust:/, 'the header rides along');
});

test('an unknown player yields empty context, not a crash', async () => {
    await freshDir();
    assert.equal(await loadPlayerContext('NeverMet'), '');
});

test('hostile usernames cannot escape the players directory', async () => {
    await freshDir();
    await assert.rejects(appendConversation('../../etc/passwd', 'x', 'hi', 1),
        /username/, 'path traversal via username must be rejected outright');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/player-memory.test.mjs`
Expected: FAIL — `Cannot find module '.../lib/player-memory.js'`

- [ ] **Step 3: Write minimal implementation**

Create `LORE-Agent/lib/player-memory.js`:

```javascript
// The per-player relationship file: memory/players/<name>.md.
//
// One file per human, readable by the user, appendable forever. The HEADER (trust,
// standing, commitments, gifts) is code-owned and regenerated from structured facts;
// the DAY LOG below it is append-only conversation. That split is the
// anti-confabulation line: conversation is free text, but nothing the LLM composes
// can ever change what the record says happened.
//
// The memory vault reads memory/ flat (verified), so this subdirectory is invisible
// to journal/breakthrough recall — player logs can never be mistaken for the agent's
// own memories.

import fs from 'node:fs/promises';
import path from 'node:path';
import { getPerson, commitmentsOf } from './people.js';
import { trustOf, trustLabel, isBetrayed } from './trust.js';

export const CHAT_CONTEXT_BUDGET = 700;   // load-bearing: the 3B runs a 4096 context

const LOG_MARKER = '\n## Day ';
let playersDir = path.join(process.cwd(), 'memory', 'players');

export async function initPlayerMemory(baseDir = process.cwd()) {
    playersDir = path.join(baseDir, 'memory', 'players');
    await fs.mkdir(playersDir, { recursive: true }).catch(() => {});
}

// Minecraft's own username charset. Anything else is an attack, not a player.
function fileFor(username) {
    if (!/^[A-Za-z0-9_]{1,16}$/.test(username)) {
        throw new Error(`invalid username for player memory: ${String(username).slice(0, 32)}`);
    }
    return path.join(playersDir, `${username}.md`);
}

function renderHeader(username) {
    const p = getPerson(username);
    const trust = trustOf(p);
    const lines = [
        `# ${username}`,
        '<!-- header is code-owned; regenerated on every change. The log below is append-only. -->',
        `Trust: ${trust} — ${trustLabel(p)}        Standing: ${isBetrayed(p) ? 'BETRAYED — trust must be re-earned' : 'good'}`,
        `First met: day ${p?.firstSeenDay ?? '?'} · Chats: ${p?.chats ?? 0} · Gifts received: ${p?.gifts?.length ?? 0} · Has killed me: ${p?.kills ?? 0} time${(p?.kills ?? 0) === 1 ? '' : 's'}`
    ];
    const commitments = commitmentsOf(username);
    if (commitments.length) {
        lines.push('', '## Commitments');
        for (const c of commitments) {
            lines.push(`- day ${c.day} — ${c.kind}: ${c.what} at (${c.x}, ${c.y}, ${c.z}) — ${c.status.toUpperCase()}`);
        }
    }
    if (p?.gifts?.length) {
        lines.push('', '## Gifts');
        for (const g of p.gifts) lines.push(`- day ${g.day} — ${g.item} ×${g.count}`);
    }
    return lines.join('\n') + '\n';
}

async function readFileOrEmpty(file) {
    try { return await fs.readFile(file, 'utf8'); } catch { return ''; }
}

// Everything from the first day heading onward is the log; the header is whatever
// precedes it. Regeneration replaces only the header.
function splitLog(content) {
    const at = content.indexOf(LOG_MARKER);
    return at === -1 ? '' : content.slice(at);
}

export async function rebuildHeader(username) {
    const file = fileFor(username);
    const log = splitLog(await readFileOrEmpty(file));
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, renderHeader(username) + log);
    await fs.rename(tmp, file).catch(() => fs.writeFile(file, renderHeader(username) + log));
}

export async function appendConversation(username, speaker, text, day) {
    const file = fileFor(username);
    const clean = String(text).replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!clean) return;
    let content = await readFileOrEmpty(file);
    if (!content) content = renderHeader(username);
    const dayHeading = `## Day ${day}`;
    const entry = content.includes(`\n${dayHeading}\n`) || content.endsWith(`${dayHeading}\n`)
        ? `${speaker}: ${clean}\n`
        : `\n${dayHeading}\n${speaker}: ${clean}\n`;
    await fs.appendFile(file, content === renderHeader(username) && !(await readFileOrEmpty(file))
        ? content + entry
        : entry).catch(() => {});
    // First write needs the header too; appendFile above handles the common case.
    if (!(await readFileOrEmpty(file)).startsWith('# ')) {
        await fs.writeFile(file, renderHeader(username) + entry).catch(() => {});
    }
}

// Header + the newest conversation lines that fit the budget. The tail matters more
// than the head: picking up where you left off means remembering LAST time first.
export async function loadPlayerContext(username, { maxChars = CHAT_CONTEXT_BUDGET } = {}) {
    let content;
    try { content = await fs.readFile(fileFor(username), 'utf8'); } catch { return ''; }
    const log = splitLog(content);
    const header = content.slice(0, content.length - log.length).trim();
    const room = maxChars - Math.min(header.length, maxChars);
    const tail = log.length > room ? log.slice(log.length - room) : log;
    return (header.slice(0, maxChars) + tail).slice(-maxChars * 2).slice(0, maxChars)
        || '';
}
```

**Note to implementer:** `appendConversation`'s first-write handling above is intentionally belt-and-braces; simplify it if you can make the three cases (no file / file without this day / file with this day) cleaner — the TESTS are the contract, not this sketch. `loadPlayerContext` must keep: header first, newest lines win, hard cap.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd LORE-Agent && node --test --test-concurrency=1 test/player-memory.test.mjs`
Expected: PASS, 5 tests. Iterate on the append/load logic until they pass — the budget test with 200 lines and the traversal rejection are the two most likely to catch a sloppy first draft.

- [ ] **Step 5: Confirm no regression**

Run: `cd LORE-Agent && npm test` → `ℹ fail 0`, lint clean.
