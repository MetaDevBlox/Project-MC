# Cerebrum Master Memory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace LORE's loose `.md` recall corpus with one trust-zoned `CEREBRUM.md`, backed by a deterministic 4-confirmation learning engine that promotes observed world mechanics from "testing" to "known" with no LLM in the verification loop.

**Architecture:** A new `lib/cerebrum.js` module owns machine state in `memory/.cerebrum.json` and renders the human-readable `memory/CEREBRUM.md`. The body loop emits a per-item "observation" (which items an action produced) after each recorded action; the module auto-discovers hypotheses and counts confirmations, promoting at 4. `buildPersona` injects the rendered file in place of the tragedies/breakthroughs/journals blocks. The existing daily journal LLM call is retired. Everything in v1 is deterministic — zero new LLM calls.

**Tech Stack:** Node.js ≥22, ES modules, `node:test` + `node:assert/strict`, `node --test --test-concurrency=1`. Atomic JSON writes via existing `atomicWriteJSON` (`lib/util.js`). No new dependencies.

## Global Constraints

- **Spec:** `docs/superpowers/specs/2026-07-20-cerebrum-master-memory-design.md` — implement v1 only.
- **Node ≥22**, ES modules (`import`/`export`), `"type": "module"`.
- **Test runner:** `node --test --test-concurrency=1 test/*.mjs` (concurrency 1 is mandatory on Node 26; tests share the `memory/` dir).
- **Promotion threshold:** exactly **4** confirmations. Counted **once per action-run**, never per item quantity.
- **Integrity wall:** a hypothesis count is incremented ONLY by a code-emitted observation. No code path may increment a count from LLM text or by parsing counts out of `CEREBRUM.md`.
- **No-op runs** (0 ms precondition bails, `wasNoOp`/`noop` flag) must NOT confirm hypotheses.
- **v1 is deterministic:** no new LLM calls; the existing `writeDawnJournal` call is retired.
- **LAWS section** of `CEREBRUM.md` is user-authored and must be preserved byte-for-byte across every render.
- **Persist with** `atomicWriteJSON` (crash-safe), matching `.ledger-summary.json` / `.lab.json` convention.
- **Git:** this project is **not** under version control by choice (project memory). If `git` is unavailable, treat every "Commit" step as a no-op — skip it, do not block.
- **Follow existing style:** small focused modules, comments explaining *why*, pure exported functions for unit testing (the `woodStarved` / `isNoOp` pattern).

---

## File Structure

- **Create** `lib/cerebrum.js` — all Cerebrum state, logic, and rendering. One responsibility: the master memory.
- **Create** `test/cerebrum-engine.test.mjs` — pure-logic tests (counter, promotion, auto-discovery, diff, seed).
- **Create** `test/cerebrum-render.test.mjs` — rendering + LAWS preservation.
- **Create** `test/cerebrum-wiring.test.mjs` — integrity + planner/persona/bot integration (source-scan tests).
- **Modify** `lib/persona.js` — `buildPersona` takes a rendered cerebrum block instead of tragedies/breakthroughs/journals.
- **Modify** `lib/planner.js` — capture per-item inventory delta in the body loop and emit an observation; render + inject the Cerebrum instead of `retrieveRelevant`; delete `writeDawnJournal`.
- **Modify** `bot.js` — `initCerebrum()` + seed + first render at boot; record deaths into the Cerebrum.

---

## Task 1: Cerebrum state module — load, persist, observe, promote

**Files:**
- Create: `lib/cerebrum.js`
- Test: `test/cerebrum-engine.test.mjs`

**Interfaces:**
- Consumes: `atomicWriteJSON` from `lib/util.js`.
- Produces:
  - `initCerebrum(baseDir?: string): Promise<void>` — loads `memory/.cerebrum.json` (or seeds an empty state).
  - `diffInventory(before: Record<string,number>, after: Record<string,number>): string[]` — item names whose count increased.
  - `observe({ action: string, gained: string[], productive: boolean, noop: boolean, day: number }): Promise<{promoted: string[]}>` — auto-discovers/increments hypotheses; returns ids promoted this call. Code-only counting.
  - `recordDeath({ day: number, action: string|null, cause: string|null }): Promise<void>` — appends a death entry (dedups an identical rapid repeat).
  - `getState(): object` — the in-memory state (for render + tests).
  - `__dirForTest(): string` — the baseDir this module is bound to (tests only).
  - Constant `PROMOTE_AT = 4`.

- [ ] **Step 1: Write the failing test**

Create `test/cerebrum-engine.test.mjs`:

```javascript
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import {
    initCerebrum, diffInventory, observe, recordDeath, getState, PROMOTE_AT, __dirForTest
} from '../lib/cerebrum.js';

// Each test runs against a throwaway memory dir so the real vault is never touched.
async function freshDir() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cereb-'));
    await fs.mkdir(path.join(dir, 'memory'), { recursive: true });
    return dir;
}

beforeEach(async () => { await initCerebrum(await freshDir()); });

test('diffInventory returns only item names whose count rose', () => {
    const before = { cobblestone: 2, dirt: 5 };
    const after = { cobblestone: 7, dirt: 5, coal: 1 };
    assert.deepEqual(diffInventory(before, after).sort(), ['coal', 'cobblestone']);
});

test('PROMOTE_AT is exactly 4', () => {
    assert.equal(PROMOTE_AT, 4);
});

test('first observation of an (action,item) pair auto-discovers a hypothesis at count 1', async () => {
    await observe({ action: 'mine_stone', gained: ['cobblestone'], productive: true, noop: false, day: 1 });
    const h = getState().hypotheses.find(x => x.id === 'mine_stone->cobblestone');
    assert.ok(h, 'hypothesis was created');
    assert.equal(h.count, 1);
    assert.equal(h.origin, 'auto');
});

test('four confirmations promote to proven; three do not', async () => {
    for (let i = 0; i < 3; i++) {
        await observe({ action: 'mine_stone', gained: ['cobblestone'], productive: true, noop: false, day: 1 });
    }
    assert.equal(getState().proven.length, 0, 'still testing at 3');
    const res = await observe({ action: 'mine_stone', gained: ['cobblestone'], productive: true, noop: false, day: 2 });
    assert.deepEqual(res.promoted, ['mine_stone->cobblestone']);
    assert.equal(getState().hypotheses.length, 0, 'moved out of testing');
    const p = getState().proven[0];
    assert.equal(p.confirmations, PROMOTE_AT);
    assert.equal(p.promotedDay, 2);
});

test('a no-op run never confirms, even if items appear to have changed', async () => {
    await observe({ action: 'mine_stone', gained: ['cobblestone'], productive: false, noop: true, day: 1 });
    assert.equal(getState().hypotheses.length, 0);
});

test('an unproductive (but real) run does not create or increment a hypothesis', async () => {
    await observe({ action: 'mine_stone', gained: [], productive: false, noop: false, day: 1 });
    assert.equal(getState().hypotheses.length, 0);
});

test('counting is once-per-run regardless of quantity (gained is a set of names)', async () => {
    await observe({ action: 'mine_stone', gained: ['cobblestone'], productive: true, noop: false, day: 1 });
    await observe({ action: 'mine_stone', gained: ['cobblestone'], productive: true, noop: false, day: 1 });
    assert.equal(getState().hypotheses[0].count, 2);
});

test('an already-proven mechanic stops accumulating new hypotheses', async () => {
    for (let i = 0; i < 4; i++) {
        await observe({ action: 'mine_stone', gained: ['cobblestone'], productive: true, noop: false, day: 1 });
    }
    await observe({ action: 'mine_stone', gained: ['cobblestone'], productive: true, noop: false, day: 2 });
    assert.equal(getState().hypotheses.length, 0, 'no new testing entry for a known fact');
    assert.equal(getState().proven.length, 1);
});

test('recordDeath appends an entry and dedups an identical rapid repeat', async () => {
    await recordDeath({ day: 3, action: 'hunt_food', cause: 'LORE was slain by Zombie' });
    await recordDeath({ day: 3, action: 'hunt_food', cause: 'LORE was slain by Zombie' });
    assert.equal(getState().deaths.length, 1);
    await recordDeath({ day: 4, action: 'mine_stone', cause: 'LORE hit the ground too hard' });
    assert.equal(getState().deaths.length, 2);
});

test('state persists across a reload of the same dir', async () => {
    await observe({ action: 'gather_wood', gained: ['oak_log'], productive: true, noop: false, day: 1 });
    await initCerebrum(__dirForTest()); // reload same dir
    assert.equal(getState().hypotheses.length, 1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --test-concurrency=1 test/cerebrum-engine.test.mjs`
Expected: FAIL — no export named `initCerebrum` (module not found).

- [ ] **Step 3: Write minimal implementation**

Create `lib/cerebrum.js`:

```javascript
// The Cerebrum: LORE's master memory. Deterministic v1 — no LLM writes anything here.
// State lives in memory/.cerebrum.json; the human-readable memory/CEREBRUM.md is
// rendered from it (see render() in Task 2). Integrity rule for this whole file:
// a hypothesis count is only ever incremented by observe(), fed by a real measured
// inventory delta from the body loop — never by model output, never parsed from prose.

import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteJSON } from './util.js';

export const PROMOTE_AT = 4;

let memoryDir = path.join(process.cwd(), 'memory');
let state = emptyState();

function emptyState() {
    return { hypotheses: [], proven: [], life: [], deaths: [] };
}

const stateFile = () => path.join(memoryDir, '.cerebrum.json');

// Tests only: which baseDir this module is currently bound to.
export function __dirForTest() { return path.dirname(memoryDir); }

export async function initCerebrum(baseDir = process.cwd()) {
    memoryDir = path.join(baseDir, 'memory');
    state = emptyState();
    try {
        const loaded = JSON.parse(await fs.readFile(stateFile(), 'utf-8'));
        state = { ...emptyState(), ...loaded };
    } catch { /* first run — empty state */ }
}

export function getState() { return state; }

async function persist() {
    try { await atomicWriteJSON(stateFile(), state); } catch { /* memory, not truth */ }
}

// Item names whose count strictly rose between two name->count snapshots.
export function diffInventory(before, after) {
    const gained = [];
    for (const [name, count] of Object.entries(after)) {
        if (count > (before[name] ?? 0)) gained.push(name);
    }
    return gained;
}

function hypId(action, item) { return `${action}->${item}`; }

// The counting core. Code-only: called from the body loop with a measured outcome.
// Returns the ids promoted on this call so the caller can log them.
export async function observe({ action, gained, productive, noop, day }) {
    const promoted = [];
    // A run that did not actually run, or produced nothing, is evidence of nothing.
    if (noop || !productive || !gained?.length) return { promoted };

    const provenIds = new Set(state.proven.map(p => p.id));
    let changed = false;

    for (const item of gained) {
        const id = hypId(action, item);
        if (provenIds.has(id)) continue; // already known — stop counting it

        let h = state.hypotheses.find(x => x.id === id);
        if (!h) {
            // Auto-discovery: the agent learns a mechanic by doing it the first time.
            h = { id, text: `${action} gives me ${item}.`, trigger: { action, gained: item },
                  count: 0, proposedDay: day, origin: 'auto', promotedDay: null };
            state.hypotheses.push(h);
        }
        h.count++;
        changed = true;
        if (h.count >= PROMOTE_AT) {
            state.hypotheses = state.hypotheses.filter(x => x.id !== id);
            state.proven.push({ id, text: h.text, trigger: h.trigger,
                                promotedDay: day, confirmations: h.count });
            promoted.push(id);
        }
    }

    if (changed) await persist();
    return { promoted };
}

// Deaths come only from the real death handler. Dedup an identical (day,cause) repeat
// so a rapid death cascade does not write the same line several times.
export async function recordDeath({ day, action, cause }) {
    const last = state.deaths[state.deaths.length - 1];
    if (last && last.day === day && last.cause === cause) return;
    state.deaths.push({ day, action: action ?? null, cause: cause ?? null });
    await persist();
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test --test-concurrency=1 test/cerebrum-engine.test.mjs`
Expected: PASS — all 11 tests green.

- [ ] **Step 5: Commit**

```bash
git add lib/cerebrum.js test/cerebrum-engine.test.mjs
git commit -m "feat(cerebrum): state module with 4-confirmation promotion engine"
```

---

## Task 2: Render CEREBRUM.md with byte-preserved LAWS

**Files:**
- Modify: `lib/cerebrum.js`
- Test: `test/cerebrum-render.test.mjs`

**Interfaces:**
- Consumes: module state + `getState()` from Task 1.
- Produces:
  - `renderCerebrum(): Promise<string>` — writes `memory/CEREBRUM.md` from current state + preserved LAWS; returns the full markdown. Also refreshes the in-memory LAWS cache so hand-edits are picked up.
  - `cerebrumBlock(): string` — the file body WITHOUT the top-level H1, for prompt injection (synchronous; uses the cached LAWS + live state).
  - `DEFAULT_LAWS: string` — the seed LAWS section used only when no file exists yet.

- [ ] **Step 1: Write the failing test**

Create `test/cerebrum-render.test.mjs`:

```javascript
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { initCerebrum, observe, recordDeath, renderCerebrum, cerebrumBlock } from '../lib/cerebrum.js';

let dir;
async function freshDir() {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cereb-r-'));
    await fs.mkdir(path.join(dir, 'memory'), { recursive: true });
    return dir;
}
const readMd = () => fs.readFile(path.join(dir, 'memory', 'CEREBRUM.md'), 'utf-8');

beforeEach(async () => { await initCerebrum(await freshDir()); });

test('render writes CEREBRUM.md containing all five zone headers', async () => {
    await renderCerebrum();
    const md = await readMd();
    for (const h of ['## ⚖️ LAWS', '## ✅ WHAT I KNOW WORKS', '## 💀 WHAT HAS KILLED ME',
                     '## 🌱 MY LIFE', "## 🔬 THINGS I'M TESTING"]) {
        assert.ok(md.includes(h), `missing zone header: ${h}`);
    }
});

test('a proven fact renders under WHAT I KNOW WORKS with its confirmation count', async () => {
    for (let i = 0; i < 4; i++) {
        await observe({ action: 'mine_stone', gained: ['cobblestone'], productive: true, noop: false, day: 2 });
    }
    await renderCerebrum();
    const md = await readMd();
    const known = md.split('## ✅ WHAT I KNOW WORKS')[1].split('## ')[0];
    assert.ok(known.includes('mine_stone gives me cobblestone'));
    assert.ok(known.includes('4×'));
});

test('a testing hypothesis renders with its progress under THINGS I\'M TESTING', async () => {
    await observe({ action: 'gather_wood', gained: ['oak_log'], productive: true, noop: false, day: 1 });
    await renderCerebrum();
    const testing = (await readMd()).split("## 🔬 THINGS I'M TESTING")[1];
    assert.ok(testing.includes('gather_wood gives me oak_log'));
    assert.ok(testing.includes('1/4'));
});

test('a death renders under WHAT HAS KILLED ME', async () => {
    await recordDeath({ day: 3, action: 'hunt_food', cause: 'LORE was slain by Zombie' });
    await renderCerebrum();
    assert.ok((await readMd()).includes('slain by Zombie'));
});

test('user edits to the LAWS section are preserved byte-for-byte across a render', async () => {
    await renderCerebrum();
    let md = await readMd();
    // Simulate the user appending a law right after the LAWS header line.
    const customLaw = '- Never swim in lava. Obviously.';
    md = md.replace('## ⚖️ LAWS\n', `## ⚖️ LAWS\n${customLaw}\n`);
    await fs.writeFile(path.join(dir, 'memory', 'CEREBRUM.md'), md);

    // A later state change re-renders; the hand-written law must survive.
    await observe({ action: 'mine_stone', gained: ['cobblestone'], productive: true, noop: false, day: 1 });
    await renderCerebrum();
    assert.ok((await readMd()).includes('Never swim in lava. Obviously.'));
});

test('cerebrumBlock omits the top-level H1 but keeps the zones', () => {
    const block = cerebrumBlock();
    assert.ok(!block.includes('# 🧠 CEREBRUM'), 'no H1 in the injected block');
    assert.ok(block.includes('## ⚖️ LAWS'));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --test-concurrency=1 test/cerebrum-render.test.mjs`
Expected: FAIL — no export named `renderCerebrum`.

- [ ] **Step 3: Write minimal implementation**

3a. Add rendering to `lib/cerebrum.js` (append these exports and helpers):

```javascript
const CEREBRUM_MD = () => path.join(memoryDir, 'CEREBRUM.md');
const DIVIDER = '<!-- === everything below is rendered automatically — do not hand-edit === -->';

export const DEFAULT_LAWS = [
    '## ⚖️ LAWS',
    '<!-- Authored by you. LORE reads these every cycle and obeys them. LORE never edits this section. -->',
    '- Never mine in the dark. Place a torch every 8 blocks in a tunnel.',
    '- Never dig straight down.'
].join('\n');

// The in-memory LAWS cache. cerebrumBlock() must be synchronous for the prompt path,
// so it reads this rather than hitting disk; renderCerebrum()/initCerebrum() refresh it.
let cachedLaws = DEFAULT_LAWS;

// Read the user's LAWS section verbatim if a file exists — everything from the LAWS
// header up to the machine divider is theirs, reproduced byte-for-byte. Falls back to
// the seed on first run.
async function readLawsSection() {
    try {
        const existing = await fs.readFile(CEREBRUM_MD(), 'utf-8');
        const start = existing.indexOf('## ⚖️ LAWS');
        const end = existing.indexOf(DIVIDER);
        if (start !== -1 && end !== -1 && end > start) {
            return existing.slice(start, end).replace(/\s+$/, '');
        }
    } catch { /* no file yet */ }
    return DEFAULT_LAWS;
}

function bar(count, total) {
    const filled = Math.min(count, total);
    return '▓'.repeat(filled) + '░'.repeat(Math.max(0, total - filled)) + ` ${count}/${total}`;
}

function renderAgentSections() {
    const known = state.proven.length
        ? state.proven.map(p => `- ${p.text}${p.confirmations ? ` (proven day ${p.promotedDay} — ${p.confirmations}×)` : ''}`).join('\n')
        : '- Nothing proven yet.';
    const deaths = state.deaths.length
        ? state.deaths.map(d => `- Day ${d.day}: ${d.cause || 'unknown cause'} (while ${d.action || 'idle'}).`).join('\n')
        : '- No deaths recorded yet.';
    const life = state.life.length
        ? state.life.map(l => `- ${l.text}`).join('\n')
        : '- (empty — I have not written my own goals here yet.)';
    const testing = state.hypotheses.length
        ? state.hypotheses.map(h => `- ${h.text}  [${h.trigger.action} → ${h.trigger.gained}]  ${bar(h.count, PROMOTE_AT)}`).join('\n')
        : '- Nothing under test right now.';

    return [
        '## ✅ WHAT I KNOW WORKS',
        '<!-- Facts proven by 4+ measured confirmations. -->',
        known, '',
        '## 💀 WHAT HAS KILLED ME',
        '<!-- Drawn from real recorded deaths. -->',
        deaths, '',
        '## 🌱 MY LIFE',
        '<!-- My own goals and how I feel. Free to hand-edit; no auto-writer yet. -->',
        life, '',
        "## 🔬 THINGS I'M TESTING",
        '<!-- Hunches. Each needs 4 confirmations to graduate. -->',
        testing
    ].join('\n');
}

// The injected prompt block: everything except the top-level H1. Synchronous — uses
// the cached LAWS and the live state.
export function cerebrumBlock() {
    return [cachedLaws, '', DIVIDER, '', renderAgentSections()].join('\n');
}

export async function renderCerebrum() {
    cachedLaws = await readLawsSection(); // pick up any hand-edited LAWS
    const md = ['# 🧠 CEREBRUM — LORE\'s master memory', '', cachedLaws, '', DIVIDER, '', renderAgentSections(), ''].join('\n');
    try { await fs.writeFile(CEREBRUM_MD(), md); } catch { /* best effort */ }
    return md;
}
```

3b. Refresh the LAWS cache on load. At the very end of `initCerebrum` (after the try/catch), add:

```javascript
    cachedLaws = await readLawsSection();
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test --test-concurrency=1 test/cerebrum-render.test.mjs`
Expected: PASS — all 6 tests green.

- [ ] **Step 5: Commit**

```bash
git add lib/cerebrum.js test/cerebrum-render.test.mjs
git commit -m "feat(cerebrum): render CEREBRUM.md with byte-preserved LAWS section"
```

---

## Task 3: Emit per-item observations from the body loop

**Files:**
- Modify: `lib/planner.js` (import near line 16; body-loop snapshots at lines 385 and 407; emit inside the `shouldRecordOutcome` block near line 475)
- Test: `test/cerebrum-wiring.test.mjs`

**Interfaces:**
- Consumes: `observe`, `diffInventory` from `lib/cerebrum.js`; `wasNoOp`, `productive`, `act`, `invByNameBefore`, `invByNameAfter` in the body loop.
- Produces: an `observe(...)` call fired un-awaited (like the ledger write) once per RECORDED action-run with the real per-item gain. Placing it inside the `shouldRecordOutcome` block means superseded runs — which are "evidence of nothing" — are correctly not observed.

- [ ] **Step 1: Write the failing test**

Create `test/cerebrum-wiring.test.mjs`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const planner = () => fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf-8');
const cerebrum = () => fs.readFile(new URL('../lib/cerebrum.js', import.meta.url), 'utf-8');

test('planner imports the cerebrum observation API', async () => {
    assert.match(await planner(), /from '\.\/cerebrum\.js'/);
});

test('planner snapshots inventory by-name before and after the action', async () => {
    const src = await planner();
    assert.match(src, /invByNameBefore/);
    assert.match(src, /invByNameAfter/);
});

test('planner emits an observation carrying the noop flag so no-ops cannot confirm', async () => {
    const src = await planner();
    const i = src.indexOf('cerebrumObserve({');
    assert.ok(i !== -1, 'observation emit is present');
    const call = src.slice(i, i + 260);
    assert.match(call, /action:\s*act/);
    assert.match(call, /gained:\s*diffInventory\(/);
    assert.match(call, /noop:\s*wasNoOp/);
    assert.match(call, /productive/);
});

test('cerebrum has no LLM dependency and never parses counts from prose (integrity wall)', async () => {
    const src = await cerebrum();
    assert.ok(!/from 'ollama'|from '\.\/llm\.js'|require\(['"]ollama/.test(src), 'cerebrum must not import any LLM');
    // The only disk read is for the LAWS section; counts come solely from observe().
    assert.ok(!/parseInt|Number\(|\.match\(\/\\d/.test(src), 'counts must not be parsed out of text');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --test-concurrency=1 test/cerebrum-wiring.test.mjs`
Expected: FAIL — planner has no cerebrum import / no `invByNameBefore`.

- [ ] **Step 3: Write minimal implementation**

3a. Add the import. In `lib/planner.js`, immediately after line 16 (`import * as ledger from './ledger.js';`), add:

```javascript
import { observe as cerebrumObserve, diffInventory } from './cerebrum.js';
```

3b. Add a by-name snapshot helper. Just after the `sleep` const (around line 46), add:

```javascript
// Inventory as a name->count map, for per-item gain detection — the scalar ledger
// yield cannot say WHICH item appeared. Cheap: one pass over the item list.
function invByName(bot) {
    const m = {};
    for (const it of bot.inventory.items()) m[it.name] = (m[it.name] ?? 0) + it.count;
    return m;
}
```

3c. Capture the before-snapshot. Immediately after line 385 (`const invBefore = ...`), add:

```javascript
            const invByNameBefore = invByName(bot);
```

3d. Capture the after-snapshot. Immediately after line 407 (`const invAfter = ...`), add:

```javascript
            const invByNameAfter = invByName(bot);
```

3e. Emit the observation. Inside the `if (shouldRecordOutcome(intent.version, v)) {` block, immediately after the `resolveDecision(decId, {...}).catch(() => {});` call (near line 483), add:

```javascript
                // Cerebrum: feed the real per-item gain to the learning engine. Fired
                // un-awaited like the ledger write; observe() ignores no-ops and
                // unproductive runs, so it can never confirm a mechanic that did not happen.
                cerebrumObserve({
                    action: act,
                    gained: diffInventory(invByNameBefore, invByNameAfter),
                    productive,
                    noop: wasNoOp,
                    day: Math.floor((bot.time?.age ?? 0) / 24000)
                }).then(r => { if (r.promoted.length) console.log(`🧠 Promoted to KNOWN: ${r.promoted.join(', ')}`); })
                  .catch(() => {});
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test --test-concurrency=1 test/cerebrum-wiring.test.mjs`
Expected: PASS — 4 tests green.

Run the full suite to confirm the planner still parses/loads: `npm test`
Expected: PASS — all prior tests still green.

- [ ] **Step 5: Commit**

```bash
git add lib/planner.js test/cerebrum-wiring.test.mjs
git commit -m "feat(cerebrum): emit per-item observations from the body loop"
```

---

## Task 4: Rewire the persona to inject the Cerebrum, retire the journal

**Files:**
- Modify: `lib/persona.js` (`buildPersona`, lines 34-99)
- Modify: `lib/planner.js` (imports lines 8 and 19; persona fill lines 570-580; dawn journal lines 598-600; delete `writeDawnJournal` lines 296-312)
- Test: `test/cerebrum-wiring.test.mjs` (extend)

**Interfaces:**
- Consumes: `cerebrumBlock()`, `renderCerebrum()` from `lib/cerebrum.js`.
- Produces: `buildPersona({ cerebrum })` — one block replaces the three memory blocks. `retrieveRelevant` no longer fills the persona; `writeDawnJournal` is deleted.

- [ ] **Step 1: Write the failing tests**

Add to `test/cerebrum-wiring.test.mjs`:

```javascript
import { buildPersona } from '../lib/persona.js';

test('buildPersona injects the cerebrum block and drops the three old memory headers', () => {
    const persona = buildPersona({ cerebrum: '## ⚖️ LAWS\n- test law\n## ✅ WHAT I KNOW WORKS\n- x' });
    assert.ok(persona.includes('## ⚖️ LAWS'));
    assert.ok(persona.includes('WHAT I KNOW WORKS'));
    assert.ok(!persona.includes('### TRAGEDIES'), 'no TRAGEDIES block');
    assert.ok(!persona.includes('### BREAKTHROUGHS'), 'no BREAKTHROUGHS block');
    assert.ok(!persona.includes('### MY JOURNAL'), 'no MY JOURNAL block');
});

test('planner fills the persona from the cerebrum, not retrieveRelevant', async () => {
    const src = await planner();
    assert.match(src, /buildPersona\(\s*\{\s*cerebrum:/);
    assert.ok(!/retrieveRelevant\(/.test(src), 'retrieveRelevant no longer called in planner');
});

test('planner no longer defines or calls writeDawnJournal (journal retired in v1)', async () => {
    const src = await planner();
    assert.ok(!/writeDawnJournal/.test(src), 'writeDawnJournal must be gone from planner');
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test --test-concurrency=1 test/cerebrum-wiring.test.mjs`
Expected: FAIL — `buildPersona` still expects `{tragedies,...}`; planner still defines/calls `writeDawnJournal`.

- [ ] **Step 3: Write minimal implementation**

3a. In `lib/persona.js`, change the signature at line 34:

```javascript
export function buildPersona({ cerebrum }) {
```

Then replace the entire tail — from line 87 (`You learn only through experience...`) through the three `###` blocks ending at line 97 — with:

```javascript
You learn only through experience. Your CEREBRUM below is your accumulated life — your
Laws (obey every one), what you have proven works, what has killed you, your own goals,
and the hunches you are still testing. Respect every Law; they are not yours to change.

### 🧠 CEREBRUM (my master memory):
${cerebrum || 'Empty for now — everything is still ahead of me.'}
`;
```

3b. In `lib/planner.js`, fix the imports:
- Line 8: change `import { retrieveRelevant, logJournal, logBreakthrough } from './memory.js';` to `import { logBreakthrough } from './memory.js';`
- Line 19: change `import { buildMatrix, validateMatrix, appendMatrix, readLatestMatrix } from './telemetry-matrix.js';` to `import { buildMatrix, validateMatrix, readLatestMatrix } from './telemetry-matrix.js';` (appendMatrix was only used by the journal).
- Add after the Task 3 import line:

```javascript
import { cerebrumBlock, renderCerebrum } from './cerebrum.js';
```

3c. Replace the persona-fill branch at lines 570-580 with (this also satisfies spec §7: the human file + LAWS cache refresh every MEMORY_REFRESH_CYCLES, naturally debounced):

```javascript
                if (!cachedSystemPrompt || cycle % MEMORY_REFRESH_CYCLES === 0) {
                    // v1: the Cerebrum IS the whole memory. No semantic recall, no journal
                    // echo — one curated, trust-ranked document injected verbatim. Rendering
                    // here refreshes the human-readable file and picks up hand-edited LAWS.
                    await renderCerebrum();
                    cachedSystemPrompt = buildPersona({ cerebrum: cerebrumBlock() });
                }
```

3d. Retire the dawn journal. In `lib/planner.js` lines 598-600, remove the `writeDawnJournal(...)` line, keeping the reviews:

```javascript
                if (dayNumber > lastJournalDay) {
                    lastJournalDay = dayNumber;
                    // Journal retired in v1 (compute saving); the Cerebrum updates
                    // deterministically on observation, not at dawn.
                    dawnProjectReview(bot, dayNumber).catch(err => console.log('🏗️ Project review failed:', err.message));
                    dawnReview(bot, buildSkillContext(bot), dayNumber).catch(err => console.log('🧪 Lab failed:', err.message));
```

3e. Delete the `writeDawnJournal` function definition entirely (lines 296-312, including its `// Dawn ritual:` comment block on lines 296-297).

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test --test-concurrency=1 test/cerebrum-wiring.test.mjs`
Expected: PASS.

Run: `npm test`
Expected: PASS. If any existing test breaks, it will be one asserting the old persona shape — search and update: `grep -rn "buildPersona\|### TRAGEDIES\|### MY JOURNAL" test/`. (Verified during planning: `memory-budget.test.mjs` tests `retrieveRelevant` directly and is unaffected; no existing test calls `buildPersona` with the old shape.)

- [ ] **Step 5: Commit**

```bash
git add lib/persona.js lib/planner.js test/cerebrum-wiring.test.mjs
git commit -m "feat(cerebrum): inject Cerebrum into persona, retire dawn journal"
```

---

## Task 5: Boot init + seed + death capture

**Files:**
- Modify: `bot.js` (imports ~line 24; init sequence after line 45; death handler after line 166)
- Test: `test/cerebrum-wiring.test.mjs` (extend), plus a boot smoke check

**Interfaces:**
- Consumes: `initCerebrum`, `renderCerebrum`, `seedProven` (Task 6), `recordDeath as cerebrumRecordDeath` from `lib/cerebrum.js`; `mind.getIntent()` (module-scoped `mind`, assigned bot.js:255, defined by the time any death fires at runtime); `state.lastDeathMessage`.
- Produces: Cerebrum initialized + rendered at boot; deaths recorded into it and re-rendered.

- [ ] **Step 1: Write the failing wiring test**

Add to `test/cerebrum-wiring.test.mjs`:

```javascript
test('bot.js initializes the cerebrum, renders it, and records deaths into it', async () => {
    const src = await fs.readFile(new URL('../bot.js', import.meta.url), 'utf-8');
    assert.match(src, /initCerebrum\(/);
    assert.match(src, /renderCerebrum\(/);
    assert.match(src, /cerebrumRecordDeath\(/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --test-concurrency=1 test/cerebrum-wiring.test.mjs`
Expected: FAIL — `bot.js` has no `initCerebrum`.

- [ ] **Step 3: Write minimal implementation**

3a. Import in `bot.js` (near line 24, with the other lib imports). Includes `seedProven` from Task 6:

```javascript
import { initCerebrum, renderCerebrum, seedProven, recordDeath as cerebrumRecordDeath } from './lib/cerebrum.js';
```

3b. Initialize at boot. After line 45 (`await initLedger();`), add (the `seedProven` list is finalized in Task 6 — a placeholder empty seed is fine until then):

```javascript
await initCerebrum();      // master memory: state + CEREBRUM.md
await seedProven([]);       // Task 6 fills this with already-earned milestones
await renderCerebrum();     // ensure the file exists from the first boot
```

3c. Record deaths into the Cerebrum. In the death handler, immediately after line 166 (`ledgerRecordDeath().catch(() => {});`), add:

```javascript
    cerebrumRecordDeath({
        day: Math.floor((bot.time?.age ?? 0) / 24000),
        action: mind?.getIntent?.() ?? null,   // module-scoped mind (bot.js:255); defined at runtime
        cause: state.lastDeathMessage ?? null
    }).then(() => renderCerebrum()).catch(() => {});
```

- [ ] **Step 4: Run test + boot smoke check**

Run: `node --test --test-concurrency=1 test/cerebrum-wiring.test.mjs`
Expected: PASS.

Module-load check (no server needed):
Run: `node -e "import('./lib/cerebrum.js').then(m => console.log('cerebrum ok', typeof m.initCerebrum, typeof m.seedProven))"`
Expected: prints `cerebrum ok function function`. (If `seedProven` is `undefined`, Task 6 has not landed yet — that is expected if running Task 5 before Task 6; the bot.js `seedProven([])` call will still resolve once Task 6 adds the export.)

- [ ] **Step 5: Commit**

```bash
git add bot.js test/cerebrum-wiring.test.mjs
git commit -m "feat(cerebrum): init + render at boot, capture deaths"
```

---

## Task 6: Seed already-earned milestones + full-suite verification

**Files:**
- Modify: `lib/cerebrum.js` (add `seedProven`)
- Modify: `bot.js` (fill the `seedProven([...])` list from Task 5)
- Test: `test/cerebrum-engine.test.mjs` (extend)

**Interfaces:**
- Produces: `seedProven(entries: {id: string, text: string, day: number}[]): Promise<void>` — idempotent seed of facts the agent already truly achieved, so it need not re-earn them. Skips any id already present in `proven`.

**Decision (spec §10, resolved here):** seed the real crafted/shelter milestones as proven (genuinely true; re-earning wastes days). Do NOT migrate any `experiment_*` or `failure_reflection_*` — those contained fabrications.

- [ ] **Step 1: Write the failing test**

Add to `test/cerebrum-engine.test.mjs`:

```javascript
import { seedProven } from '../lib/cerebrum.js';

test('seedProven adds entries once and is idempotent', async () => {
    await seedProven([{ id: 'milestone:furnace', text: 'I have built a furnace before.', day: 0 }]);
    await seedProven([{ id: 'milestone:furnace', text: 'I have built a furnace before.', day: 0 }]);
    const hits = getState().proven.filter(p => p.id === 'milestone:furnace');
    assert.equal(hits.length, 1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --test-concurrency=1 test/cerebrum-engine.test.mjs`
Expected: FAIL — no export `seedProven`.

- [ ] **Step 3: Write minimal implementation**

3a. Add to `lib/cerebrum.js`:

```javascript
// One-time seed of facts the agent has ALREADY genuinely achieved, so v1 does not
// force it to re-earn known-true milestones. Idempotent by id. confirmations:null
// marks a seeded (not observation-earned) fact so the render omits the "N×" tag.
export async function seedProven(entries) {
    const have = new Set(state.proven.map(p => p.id));
    let changed = false;
    for (const e of entries) {
        if (have.has(e.id)) continue;
        state.proven.push({ id: e.id, text: e.text, trigger: null, promotedDay: e.day, confirmations: null });
        changed = true;
    }
    if (changed) await persist();
}
```

3b. In `bot.js`, replace the Task 5 placeholder `await seedProven([]);` with the real list:

```javascript
await seedProven([
    { id: 'milestone:crafting_table', text: 'I know how to craft a crafting table.', day: 0 },
    { id: 'milestone:wooden_pickaxe', text: 'I know how to craft a wooden pickaxe.', day: 0 },
    { id: 'milestone:stone_pickaxe', text: 'I know how to craft a stone pickaxe.', day: 0 },
    { id: 'milestone:furnace', text: 'I know how to craft a furnace.', day: 0 },
    { id: 'milestone:shelter', text: 'I can seal myself into a shelter to survive the night.', day: 0 }
]);
```

- [ ] **Step 4: Run full verification**

Run: `node --test --test-concurrency=1 test/cerebrum-engine.test.mjs`
Expected: PASS.

Run: `npm test`
Expected: PASS — entire suite green (349 pre-existing + the new Cerebrum tests; none removed).

- [ ] **Step 5: Commit**

```bash
git add lib/cerebrum.js bot.js test/cerebrum-engine.test.mjs
git commit -m "feat(cerebrum): seed already-earned milestones as proven facts"
```

---

## Post-implementation manual verification

After Task 6, do one real run — this is what the whole effort is for:

1. Start the server + agent; let it run ~2 in-game days.
2. Open `memory/CEREBRUM.md`. Confirm: LAWS intact at top; the five milestone facts under WHAT I KNOW WORKS; real hypotheses accumulating under THINGS I'M TESTING with progress bars; at least one promotion into WHAT I KNOW WORKS if the agent gathered/mined ≥4 times.
3. Confirm the console shows `🧠 Promoted to KNOWN: ...` at least once, and `gather_wood` now appears in `memory/.ledger-summary.json` (the earlier RC2 fix).
4. Confirm NO `journal_*.md` file was written for the new run (journal retired).
5. Hand-edit a new line into the LAWS section mid-run; wait for a promotion or ~4 mind cycles; confirm your line survived the re-render and that it now appears in the agent's spoken/logged behavior.
```
