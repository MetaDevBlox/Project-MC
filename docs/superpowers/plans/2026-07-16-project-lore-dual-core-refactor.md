# Project LORE Dual-Core Refactor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebrand the GEMMA-VOYAGER agent to Project LORE / agent LOR, formalize its Cerebral (LLM planner) vs Brainstem (deterministic reflex) split, add a sandboxed Telemetry-Matrix journaling firewall with stagnation-triggered context flushing, install the four specified survival reflexes, and ship a clean-slate world reset.

**Architecture:** The existing planner already runs a concurrent MIND loop (slow LLM deliberation) and BODY loop (continuous execution); reflexes already exist in `lib/reflex.js`. This refactor extracts the deterministic survival layer into a dedicated **Brainstem** (`lib/brainstem.js`) with a priority arbiter and thrashing guard, keeps the **Cerebral Cortex** (LLM planner) free-willed and telemetry-driven, and firewalls the two through a validated **Telemetry Matrix** (JSON block) that is the *only* state the execution wrapper reads back. No reflex ever awaits the LLM.

**Tech Stack:** Node.js ESM (`"type": "module"`), mineflayer 4.x + mineflayer-pathfinder 2.x + mineflayer-pvp, Ollama (gemma4:e4b), `node:test` built-in runner, `node:assert/strict`.

## Global Constraints

- **Rename:** Project name is **LORE**; agent name is ~~**LOR**~~ → **SUPERSEDED 2026-07-18: the agent is now also named LORE** (user decision after completion; see the ledger's "AGENT RENAMED" entry — do not revert LORE to LOR). Update every agent-identity reference: bot username, persona text, dashboard titles, chat reply instructions, `package.json` name, batch-file titles, and code comments that say "Gemma"/"META"/"Voyager" as the agent's name.
- **Do NOT rename the LLM:** the env var `GEMMA_MODEL` and default `gemma4:e4b` name Google's Gemma model (the brain hardware), not the agent. Leave them and the model behavior untouched.
- **Never regress `lib/llm.js` options:** must stay `num_gpu: 0`, `think: false`, `num_ctx: 8192` (4GB-VRAM crash + hidden-thinking-channel + memory-injection constraints).
- **Reflexes are 100% deterministic code.** They must NEVER `await` an LLM call — LLM planning latency is 45–90s on CPU. Reflexes read telemetry and act within one tick.
- **Telemetry Matrix schema (exact):** `{ "day": int, "last_known_gps": [x, y, z], "actual_inventory": {"item_name": int}, "active_objective": string }`. The execution wrapper reads ONLY this JSON block and is firewalled from the prose Chronicle.
- **Stagnation flush:** when consecutive daily Telemetry Matrix snapshots show **≥ 0.85 spatial AND ≥ 0.85 inventory similarity across 2 game days**, flush stale conversational context (drop injected memory text + chat history), retaining only raw inventory counts and coordinates.
- **Unstick reflex:** sample displacement every **500ms** during long-horizon actions; **Δ ≤ 0.5 blocks over a 2000ms window ⇒ `PHYSICALLY_STUCK`**; terminate goal, reverse **1.5 blocks**, `bot.jump()` + raycast, mine a low-tier obstruction if the right tool is held.
- **Gasp reflex (highest priority):** `bot.oxygenLevel < 20` ⇒ abort active objective, pitch straight up (`-Math.PI/2`), hold `jump` until oxygen resets to max.
- **Flee reflex:** creeper within **5–7 blocks** ⇒ back-run vector + place a block in the line-of-sight to the creeper; skeleton within **15 blocks** ⇒ path to nearest cover that breaks line-of-sight.
- **Thrashing guard:** minimum **500ms** cooldown between physical state changes; suppress any switch within a **10-tick (≈500ms)** window of the last transition.
- **NO GIT:** this is not a git repo (`git init` was declined). Do not run git. Each task ends with a **Snapshot** step: full test suite green + copy the touched files into the session scratchpad under `sdd/taskN-base/`. Diffs use `git diff --no-index`.
- **Test runner:** `node --test test/*.mjs` (the directory form `node --test test/` is broken on Node 26 in this environment — always use the glob).
- **Reset is reversible:** the world reset **archives** memory into `memory/_archive_<timestamp>/` and then clears live indexes — it does NOT hard-delete. `scripts/reset-world.mjs` requires `--confirm` to run.

---

## Evidence from the Prior Run (measured, not assumed)

Extracted from `memory/Historical Memory/*.pdf` (the ~3.5h session ending 22:14) and the live `ledger-3*.jsonl` files. **Every reflex in this plan is justified by a measured failure below** — and two of these numbers overturned a design decision, so do not skip this section.

**Deaths by cause — 38 total in one session:**

| Cause | Deaths | Share | Covered by brief's reflexes? |
|---|---|---|---|
| Zombie | 17 | 45% | **No** — no zombie rule specified |
| Skeleton | 9 | 24% | Yes — §4C skeleton reflex |
| Llama | 4 | 11% | **No** — retaliation during `hunt_food` |
| Spider | 2 | 5% | No |
| Drowned (mob) | 2 | 5% | No |
| Creeper | 1 | 3% | Yes — §4C creeper reflex |
| Drowning | 1 | 3% | Yes — §4B gasp reflex |
| Fall damage | 1 | 3% | No |
| Kicked (anti-fly) | 1 | — | **Risk introduced by §4A/§4B** |

**Execution thrashing — 217 of 993 ledger records (21.9%) completed in `ms ≤ 1`:**

| Action | Records | `ms ≤ 1` | Thrash rate |
|---|---|---|---|
| `mine_tunnel` | 61 | 60 | **98%** |
| `recover_items` | 17 | 12 | 71% |
| `return_home` | 246 | 93 | 38% |
| `flee` | 170 | 46 | 27% |
| `craft_tools` | 15 | 4 | 27% |
| `hunt_food` | 335 | 0 | 0% |

**Deadlocks:** `return_home timed out after 60000ms` fires in long consecutive runs (entity log lines 3376–3483, 5130–5145) — this is precisely the "60-second deadlock" §4A names. `explore timed out after 30000ms` occurs 40+ times. From 20:33–22:13 (100 minutes) the agent was almost continuously in `return_home` and never arrived.

**Stagnation:** the thought log shows the same reasoning repeated verbatim for hours ("first things first: food", "gotta get back to the house") across ~200 planning cycles, with `hunt_food` alone consuming 34% of all executions. This is the state-loop stagnation §3's cache flush targets — confirmed real.

**Session-ending failure:** `META was kicked for floating too long! / Flying is not enabled on this server`. The server also logged `moved wrongly` warnings and `Can't keep up! Running 2221ms or 44 ticks behind`.

### Three consequences that change this plan

1. **Do NOT delete the generic hostile flee.** Zombies cause 45% of deaths and the brief specifies no zombie rule. The existing `lib/reflex.js` 8-block generic flee is what currently covers them. Task 9 therefore *absorbs* generic-hostile handling into the brainstem rather than replacing it with creeper/skeleton-only logic — deleting it would regress the single largest killer. The brief's creeper/skeleton rules are *additional specialisations*, not a replacement set.
2. **The gasp/unstick reflexes must not trip anti-fly.** Holding `jump` (§4B) or forcing vertical velocity while wedged is exactly what got the agent kicked and ended the last session. Task 7 gates jump-holding on actually being submerged, caps its duration, and releases when Y stops increasing.
3. **The arbiter alone will not fix `ms ≤ 1` thrashing.** A 98%-no-op `mine_tunnel` is a *precondition bug* — the action returns instantly rather than being switched away from. A cooldown cannot fix an action that does nothing when invoked. Task 13 fixes the root cause; the arbiter (Task 6) handles the flee/return_home flicker.

---

## File Structure

**New files:**
- `LORE-Agent/lib/telemetry-matrix.js` — build/validate/append/read the deterministic Telemetry Matrix (the firewall).
- `LORE-Agent/lib/stagnation.js` — pure similarity math + `shouldFlush` stagnation trigger.
- `LORE-Agent/lib/brainstem.js` — deterministic reflex layer: priority arbiter, thrashing guard, gasp/unstick/flee reflexes.
- `LORE-Agent/scripts/reset-world.mjs` — archive + clear + reseed a clean-slate world run.
- `LORE-Agent/test/telemetry-matrix.test.mjs`, `test/stagnation.test.mjs`, `test/brainstem.test.mjs`, `test/rename.test.mjs` — tests.

**Modified files:**
- `LORE-Agent/bot.js` — rename identity, wire matrix bootstrap at spawn, start the brainstem.
- `LORE-Agent/lib/persona.js`, `lib/chat.js`, `lib/dashboard.js` — rename identity.
- `LORE-Agent/lib/planner.js` — write matrix at dawn, consult stagnation flush, seed active objective.
- `LORE-Agent/lib/reflex.js` — hand the specified reflexes to the brainstem; keep only non-overlapping helpers.
- `LORE-Agent/package.json`, `run-agent.bat`, `../start.bat` — rename identity, env-driven server config.

**Naming note:** files/dirs `LORE-Agent/`, `memory/`, `skills/` keep their on-disk names (renaming directories would churn every path constant for no functional gain and break the running launcher). Only *agent-identity strings inside* files change. This is called out here so a reviewer does not flag the retained directory names as an incomplete rename.

---

## Phase A — Rebrand to Project LORE / Agent LOR

### Task 1: Rename agent identity across code

**Files:**
- Modify: `LORE-Agent/lib/persona.js:5` (and any other `META` occurrences)
- Modify: `LORE-Agent/lib/chat.js:1,30,39`
- Modify: `LORE-Agent/lib/dashboard.js:14-15,92`
- Modify: `LORE-Agent/lib/planner.js:1-5` (header comment only)
- Modify: `LORE-Agent/lib/actions.js:2,946` (comments only)
- Modify: `LORE-Agent/lib/telemetry.js:26` (comment only)
- Modify: `LORE-Agent/bot.js:1,37,150`
- Modify: `LORE-Agent/package.json:2`
- Modify: `LORE-Agent/run-agent.bat:2`
- Modify: `start.bat:3,8,36,43,44` (titles/labels)
- Create: `LORE-Agent/test/rename.test.mjs`

**Interfaces:**
- Consumes: nothing (leaf task).
- Produces: agent identity string `LOR` and project string `LORE` used everywhere downstream; `bot.username === 'LOR'`.

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/rename.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import { fileURLToPath } from 'url';
import path from 'path';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = f => fs.readFile(path.join(here, '..', f), 'utf-8');

test('persona introduces the agent as LOR, not META', async () => {
    const persona = await read('lib/persona.js');
    assert.ok(persona.includes('You are LOR'), 'persona must call the agent LOR');
    assert.ok(!/\bYou are META\b/.test(persona), 'persona must not call the agent META');
});

test('bot logs in as LOR', async () => {
    const bot = await read('bot.js');
    // Tolerant of Task 12, which rewrites this line to `process.env.LORE_NAME || 'LOR'`.
    // Asserting the literal `username: 'LOR'` here would turn green now and red at Task 12.
    assert.ok(/username:[^\n]*'LOR'/.test(bot), "bot username must default to 'LOR'");
    assert.ok(!/'META'/.test(bot), "bot must not reference the old agent name");
});

test('chat replies in-character as LOR', async () => {
    const chat = await read('lib/chat.js');
    assert.ok(chat.includes('Reply as LOR'), 'chat must instruct replies as LOR');
    assert.ok(!chat.includes('Reply as META'), 'chat must not instruct replies as META');
});

test('the underlying Gemma LLM env var is preserved', async () => {
    const llm = await read('lib/llm.js');
    assert.ok(llm.includes('GEMMA_MODEL'), 'GEMMA_MODEL names the LLM, not the agent — keep it');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/rename.test.mjs`
Expected: FAIL — persona still says "You are META", bot username is 'META', chat says "Reply as META".

- [ ] **Step 3: Apply the renames**

In `LORE-Agent/lib/persona.js` line 4-5, change the function-body opening and every `META` agent reference:
```js
export function buildPersona({ tragedies, breakthroughs, journals }) {
    return `You are LOR, a living survivor inside a real, persistent, dangerous world.
```
(Only the agent-name token changes; leave all survival lore intact.)

In `LORE-Agent/lib/chat.js`:
- Line 1 comment: `// Companionship layer: real-time, persona-driven conversation with players.` (unchanged wording is fine; no agent name there).
- Line 30: change `Reply as META in ONE short` → `Reply as LOR in ONE short`.
- Line 39: change `console.log(\`💬 Gemma: ${clean}\`);` → `console.log(\`💬 LOR: ${clean}\`);`

In `LORE-Agent/lib/dashboard.js`:
- Line 15: `<title>Project LORE — Agent Cam</title>`
- Line 92: `<h1><span class="dot" id="dot"></span>PROJECT LORE — AGENT CAM</h1>`

In `LORE-Agent/bot.js`:
- Line 1: `// Project LORE — orchestrator.`
- Line 37: `username: 'LOR'`
- Line 150: `bot.once('spawn', () => console.log('🌍 LOR is alive (Project LORE). Planning begins shortly.'));`

In `LORE-Agent/lib/planner.js` line 4 comment: change `META acts while it thinks` → `LOR acts while it thinks`.

In `LORE-Agent/lib/actions.js` lines 2 and 946: change `Gemma-generated skills` → `LOR-generated skills`.

In `LORE-Agent/lib/telemetry.js` line 26 comment: change the example `"Gemma_Companion was slain by Zombie"` → `"LOR was slain by Zombie"`.

In `LORE-Agent/package.json` line 2: `"name": "project-lore",`

In `LORE-Agent/run-agent.bat` line 2: `title LOR Agent (self-healing)`

In `start.bat`: replace the five `META` labels — line 3 `title Project LORE - Launcher`, line 8 `echo   PROJECT LORE - Full Stack Launcher`, line 36 `:: ---------- Phase 2: LOR agent (self-healing supervisor) ----------`, line 43 `echo [agent] Starting LOR agent...`, line 44 window title `start "LOR Agent" ...`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/rename.test.mjs`
Expected: PASS (4/4).

- [ ] **Step 5: Run the full suite to confirm no regressions**

Run: `node --test test/*.mjs`
Expected: PASS — all pre-existing tests plus the new rename tests.

- [ ] **Step 6: Snapshot**

Copy `LORE-Agent/lib/persona.js`, `lib/chat.js`, `lib/dashboard.js`, `bot.js`, `package.json`, `test/rename.test.mjs` into the scratchpad `sdd/task1-base/`. Record "Task 1 complete" in the SDD progress ledger.

---

## Phase B — Sandboxed Journaling & Telemetry Matrix (the firewall)

### Task 2: The Telemetry Matrix module

**Files:**
- Create: `LORE-Agent/lib/telemetry-matrix.js`
- Create: `LORE-Agent/test/telemetry-matrix.test.mjs`

**Interfaces:**
- Consumes: nothing (pure module; `bot` is passed in but only `.entity.position`, `.inventory.items()`, `.time.age` are read).
- Produces:
  - `buildMatrix(bot, activeObjective) -> { day, last_known_gps:[x,y,z], actual_inventory:{name:int}, active_objective:string }`
  - `validateMatrix(obj) -> matrix | null` (null on any schema violation)
  - `appendMatrix(journalPath, memDir, matrix) -> Promise<matrix>` (appends JSON block to the Chronicle AND mirrors to the authoritative `.telemetry-matrix.json`)
  - `readLatestMatrix(memDir) -> Promise<matrix | null>` (firewalled: reads the JSON only)

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/telemetry-matrix.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

import { buildMatrix, validateMatrix, appendMatrix, readLatestMatrix } from '../lib/telemetry-matrix.js';

function fakeBot({ pos = { x: 10.7, y: 64.2, z: -5.9 }, items = [], age = 48000 } = {}) {
    return {
        entity: { position: pos },
        time: { age },
        inventory: { items: () => items }
    };
}

test('buildMatrix rounds coords, aggregates inventory, derives day', () => {
    const bot = fakeBot({ items: [{ name: 'oak_log', count: 3 }, { name: 'oak_log', count: 2 }, { name: 'cobblestone', count: 8 }] });
    const m = buildMatrix(bot, 'build a home');
    assert.deepEqual(m.last_known_gps, [11, 64, -6]);
    assert.deepEqual(m.actual_inventory, { oak_log: 5, cobblestone: 8 });
    assert.equal(m.day, 2); // 48000 / 24000
    assert.equal(m.active_objective, 'build a home');
});

test('validateMatrix rejects malformed shapes', () => {
    assert.equal(validateMatrix(null), null);
    assert.equal(validateMatrix({ day: 1.5, last_known_gps: [0, 0, 0], actual_inventory: {}, active_objective: 'x' }), null);
    assert.equal(validateMatrix({ day: 1, last_known_gps: [0, 0], actual_inventory: {}, active_objective: 'x' }), null);
    assert.equal(validateMatrix({ day: 1, last_known_gps: [0, 0, 0], actual_inventory: { log: -1 }, active_objective: 'x' }), null);
    assert.ok(validateMatrix({ day: 1, last_known_gps: [0, 0, 0], actual_inventory: { log: 3 }, active_objective: 'x' }));
});

test('appendMatrix writes the standalone file and a fenced block; readLatestMatrix reads only JSON', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-matrix-'));
    const journal = path.join(dir, 'journal_1.md');
    await fs.writeFile(journal, '# Chronicle\nToday I felt hopeful and wandered the coast.\n');
    const m = buildMatrix(fakeBot({ items: [{ name: 'dirt', count: 4 }] }), 'explore');
    await appendMatrix(journal, dir, m);

    const journalText = await fs.readFile(journal, 'utf-8');
    assert.ok(journalText.includes('```json'), 'JSON block appended to Chronicle');
    assert.ok(journalText.includes('hopeful'), 'prose preserved');

    const back = await readLatestMatrix(dir);
    assert.deepEqual(back.actual_inventory, { dirt: 4 });
    assert.equal(back.active_objective, 'explore');
});

test('readLatestMatrix ignores prose and falls back to the newest journal JSON block when the standalone file is missing', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-matrix2-'));
    const journal = path.join(dir, 'journal_5.md');
    const m = { day: 5, last_known_gps: [1, 2, 3], actual_inventory: { stone: 9 }, active_objective: 'mine' };
    await fs.writeFile(journal, '# Chronicle\nprose prose prose\n\n```json\n' + JSON.stringify(m) + '\n```\n');
    const back = await readLatestMatrix(dir);
    assert.deepEqual(back.last_known_gps, [1, 2, 3]);
    assert.equal(back.active_objective, 'mine');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/telemetry-matrix.test.mjs`
Expected: FAIL with "Cannot find module '../lib/telemetry-matrix.js'".

- [ ] **Step 3: Write the implementation**

Create `LORE-Agent/lib/telemetry-matrix.js`:

```js
// The Telemetry Matrix: the deterministic state firewall between the creative
// Chronicle (prose journal) and the execution wrapper. The wrapper reads ONLY the
// validated JSON produced here — never the prose — so narrative can never corrupt
// the bot's actual physical state.

import fs from 'fs/promises';
import path from 'path';

const MATRIX_FILE = memDir => path.join(memDir, '.telemetry-matrix.json');

// Snapshot live physical telemetry into the schema block.
export function buildMatrix(bot, activeObjective) {
    const p = bot.entity?.position;
    const inv = {};
    for (const i of bot.inventory.items()) inv[i.name] = (inv[i.name] || 0) + i.count;
    return {
        day: Math.floor((bot.time?.age ?? 0) / 24000),
        last_known_gps: p ? [Math.round(p.x), Math.round(p.y), Math.round(p.z)] : [0, 0, 0],
        actual_inventory: inv,
        active_objective: String(activeObjective || 'survive').slice(0, 200)
    };
}

// Strict schema gate. Returns a normalized copy, or null on ANY violation — a
// malformed block must never be trusted as state.
export function validateMatrix(m) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
    if (!Number.isInteger(m.day)) return null;
    if (!Array.isArray(m.last_known_gps) || m.last_known_gps.length !== 3
        || !m.last_known_gps.every(n => typeof n === 'number' && Number.isFinite(n))) return null;
    if (!m.actual_inventory || typeof m.actual_inventory !== 'object' || Array.isArray(m.actual_inventory)) return null;
    for (const [k, v] of Object.entries(m.actual_inventory)) {
        if (typeof k !== 'string' || !Number.isInteger(v) || v < 0) return null;
    }
    if (typeof m.active_objective !== 'string') return null;
    return {
        day: m.day,
        last_known_gps: m.last_known_gps.map(n => Math.round(n)),
        actual_inventory: { ...m.actual_inventory },
        active_objective: m.active_objective
    };
}

// Append the JSON block to the Chronicle (human-readable audit) AND mirror it to the
// standalone authoritative file the wrapper reads. Refuses to persist invalid state.
export async function appendMatrix(journalPath, memDir, matrix) {
    const valid = validateMatrix(matrix);
    if (!valid) throw new Error('invalid telemetry matrix — refusing to persist');
    const block = `\n\n<!-- TELEMETRY MATRIX (deterministic; the execution wrapper reads only this) -->\n`
        + '```json\n' + JSON.stringify(valid, null, 2) + '\n```\n';
    await fs.appendFile(journalPath, block);
    await fs.writeFile(MATRIX_FILE(memDir), JSON.stringify(valid));
    return valid;
}

// Firewalled read: prefer the standalone file; else scan journals newest-first for the
// LAST fenced ```json block. Prose is never parsed as state.
export async function readLatestMatrix(memDir) {
    try {
        const v = validateMatrix(JSON.parse(await fs.readFile(MATRIX_FILE(memDir), 'utf-8')));
        if (v) return v;
    } catch { /* fall through to journal scan */ }
    try {
        const files = (await fs.readdir(memDir))
            .filter(f => f.startsWith('journal_') && f.endsWith('.md')).sort();
        for (let i = files.length - 1; i >= 0; i--) {
            const text = await fs.readFile(path.join(memDir, files[i]), 'utf-8');
            const blocks = [...text.matchAll(/```json\s*([\s\S]*?)```/g)];
            for (let b = blocks.length - 1; b >= 0; b--) {
                try {
                    const v = validateMatrix(JSON.parse(blocks[b][1]));
                    if (v) return v;
                } catch { /* try an earlier block/journal */ }
            }
        }
    } catch { /* no journals */ }
    return null;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/telemetry-matrix.test.mjs`
Expected: PASS (4/4).

- [ ] **Step 5: Snapshot**

Copy `lib/telemetry-matrix.js` + `test/telemetry-matrix.test.mjs` into `sdd/task2-base/`. Run `node --test test/*.mjs` (all green). Record "Task 2 complete."

---

### Task 3: Wire the Matrix into dawn-write and spawn-bootstrap

**Files:**
- Modify: `LORE-Agent/lib/planner.js:92-100` (`writeDawnJournal`), `:274-278` (dawn hook)
- Modify: `LORE-Agent/bot.js` (spawn bootstrap + import)

**Interfaces:**
- Consumes: `buildMatrix`, `appendMatrix`, `readLatestMatrix` from Task 2; `status.currentGoal` from `lib/status.js`; `logJournal` returns the written filename (already does, `lib/memory.js:29`).
- Produces: `bootstrapMatrix(bot)` behavior — at spawn, seeds `status.currentGoal` from the last matrix's `active_objective` and writes a fresh Day-N matrix from live telemetry (satisfies "first physical telemetry block on spawn populates the starting JSON").

- [ ] **Step 1: Add a test for the dawn-journal wiring contract**

Extend `LORE-Agent/test/telemetry-matrix.test.mjs` with a round-trip that mimics what the planner does at dawn (write journal via a filename, then append the matrix to that same file, then read it back):

```js
test('dawn round-trip: prose journal file receives an appended matrix that reads back', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-dawn-'));
    const journalName = `journal_${Date.now()}.md`;
    const journalPath = path.join(dir, journalName);
    await fs.writeFile(journalPath, '## Journal — day 3\nI finally have a roof over my head.\n');
    const bot = fakeBot({ items: [{ name: 'iron_ingot', count: 2 }], age: 72000 });
    await appendMatrix(journalPath, dir, buildMatrix(bot, 'forge iron gear'));
    const back = await readLatestMatrix(dir);
    assert.equal(back.day, 3);
    assert.deepEqual(back.actual_inventory, { iron_ingot: 2 });
    assert.equal(back.active_objective, 'forge iron gear');
});
```

- [ ] **Step 2: Run the test — this one is a contract lock, not a red test**

Run: `node --test test/telemetry-matrix.test.mjs`
Expected: **PASS.** This is deliberately not a red-green step: Task 2 already built the module, and this test pins the exact round-trip the planner wiring in Step 3 depends on *before* that wiring is written. If it FAILS, the Task 2 module is wrong — stop and fix `lib/telemetry-matrix.js`, do not proceed to Step 3.

- [ ] **Step 3: Wire the dawn write into the planner**

In `LORE-Agent/lib/planner.js`, add to the imports at the top (after line 18):
```js
import { buildMatrix, appendMatrix, readLatestMatrix } from './telemetry-matrix.js';
import path from 'path';
```

Replace `writeDawnJournal` (lines 92-100) so it captures the written journal path and appends the matrix to it:
```js
// Dawn ritual: one short first-person journal entry per in-game day (the Chronicle),
// with the deterministic Telemetry Matrix appended to the same file.
async function writeDawnJournal(bot, systemPrompt) {
    const entry = await llm.chat({
        system: systemPrompt,
        user: 'A new day is dawning. Write a short first-person journal entry (4-7 sentences): what happened recently, what you learned, how you feel, and what YOU want to pursue next — your own ambitions, not orders. Plain prose, no headers.',
        maxTokens: 250
    });
    if (!entry?.trim()) return;
    const filename = await logJournal(`## 📓 Journal — day ${Math.floor((bot.time?.age ?? 0) / 24000)}\n${entry.trim()}`);
    try {
        const memDir = path.join(process.cwd(), 'memory');
        await appendMatrix(path.join(memDir, filename), memDir, buildMatrix(bot, status.currentGoal));
    } catch (err) {
        console.log('🧭 Telemetry Matrix write failed:', err.message);
    }
}
```
(`status` is already imported at `lib/planner.js:13`; `logJournal` at `:8`.)

- [ ] **Step 4: Wire the spawn bootstrap into bot.js**

In `LORE-Agent/bot.js`, add the import near the other lib imports:
```js
import { buildMatrix, appendMatrix, readLatestMatrix, journalSeq } from './lib/telemetry-matrix.js';
import { status } from './lib/status.js';
import path from 'path';
```
(`journalSeq` is the numeric journal-ordering helper from Task 2, exported so the spawn stamp reuses it instead of a weaker lexicographic sort.)

Add a spawn handler (place it alongside the other `bot.on('spawn', ...)` blocks, after line 60):
```js
// Bootstrap the deterministic starting state from the last Telemetry Matrix, then
// stamp a fresh one from real spawn telemetry so the current day's JSON is accurate.
bot.once('spawn', async () => {
    const memDir = path.join(process.cwd(), 'memory');
    try {
        const prior = await readLatestMatrix(memDir);
        if (prior?.active_objective) {
            status.currentGoal = prior.active_objective.slice(0, 120);
            console.log(`🧭 Resumed objective from Telemetry Matrix: ${status.currentGoal}`);
        }
        // Delay so inventory/position finish populating after spawn, then stamp Day-N.
        // NOTE: appendMatrixOnSpawn is async — a synchronous try/catch cannot catch its
        // rejection, and an unhandled rejection crashes the process on Node 26. Use .catch().
        setTimeout(() => {
            appendMatrixOnSpawn(bot, memDir).catch(err => console.log('🧭 Matrix spawn-stamp failed:', err.message));
        }, 4000);
    } catch (err) {
        console.log('🧭 Matrix bootstrap skipped:', err.message);
    }
});

async function appendMatrixOnSpawn(bot, memDir) {
    // Stamp into the newest journal if one exists this run; otherwise a standalone
    // mirror is still written by appendMatrix via a synthetic boot journal.
    const fs = await import('fs/promises');
    const files = (await fs.readdir(memDir).catch(() => []))
        .filter(f => f.startsWith('journal_') && f.endsWith('.md'))
        .sort((a, b) => journalSeq(a) - journalSeq(b)); // numeric, not lexicographic (journal_10 > journal_9)
    const journalPath = files.length
        ? path.join(memDir, files[files.length - 1])
        : path.join(memDir, `journal_${Date.now()}.md`);
    if (!files.length) await fs.writeFile(journalPath, `## 📓 Journal — boot\nA fresh start.\n`);
    await appendMatrix(journalPath, memDir, buildMatrix(bot, status.currentGoal));
}
```

- [ ] **Step 5: Run tests + a syntax/boot check**

Run: `node --test test/*.mjs`
Expected: PASS (all).
Run: `node --check bot.js && node --check lib/planner.js`
Expected: no output (syntax valid).

- [ ] **Step 6: Snapshot**

Copy `bot.js`, `lib/planner.js`, `test/telemetry-matrix.test.mjs` into `sdd/task3-base/`. Record "Task 3 complete."

---

## Phase C — Stagnation Detection & Context Flushing

### Task 4: The stagnation module (pure similarity math)

**Files:**
- Create: `LORE-Agent/lib/stagnation.js`
- Create: `LORE-Agent/test/stagnation.test.mjs`

**Interfaces:**
- Consumes: two Telemetry Matrix objects (Task 2 shape).
- Produces:
  - `spatialSimilarity([x,y,z], [x,y,z]) -> number` in `[0,1]`
  - `inventorySimilarity({name:int}, {name:int}) -> number` in `[0,1]`
  - `shouldFlush(prevMatrix, currMatrix) -> boolean` (true when both ≥ 0.85)
  - constants `FLUSH_THRESHOLD = 0.85`, `SPATIAL_SCALE = 64`

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/stagnation.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spatialSimilarity, inventorySimilarity, shouldFlush, FLUSH_THRESHOLD } from '../lib/stagnation.js';

test('spatialSimilarity is 1 at same point, decays to 0 past the scale', () => {
    assert.equal(spatialSimilarity([0, 0, 0], [0, 0, 0]), 1);
    assert.equal(spatialSimilarity([0, 0, 0], [64, 0, 0]), 0);
    assert.ok(spatialSimilarity([0, 0, 0], [4, 0, 0]) > 0.9);
});

test('inventorySimilarity is weighted Jaccard over counts', () => {
    assert.equal(inventorySimilarity({}, {}), 1);
    assert.equal(inventorySimilarity({ log: 10 }, { log: 10 }), 1);
    // intersection 5, union 15 => 1/3
    assert.ok(Math.abs(inventorySimilarity({ log: 5 }, { log: 5, stone: 10 }) - 1 / 3) < 1e-9);
});

test('shouldFlush true only when BOTH spatial and inventory are >= 0.85', () => {
    const near = { last_known_gps: [0, 0, 0], actual_inventory: { log: 10, stone: 5 } };
    const nearlyIdentical = { last_known_gps: [2, 0, 1], actual_inventory: { log: 10, stone: 4 } };
    assert.equal(shouldFlush(near, nearlyIdentical), true);

    const movedFar = { last_known_gps: [200, 0, 0], actual_inventory: { log: 10, stone: 5 } };
    assert.equal(shouldFlush(near, movedFar), false);

    const invChanged = { last_known_gps: [1, 0, 0], actual_inventory: { diamond: 40 } };
    assert.equal(shouldFlush(near, invChanged), false);

    assert.equal(shouldFlush(null, near), false);
});

test('threshold constant is 0.85 per spec', () => {
    assert.equal(FLUSH_THRESHOLD, 0.85);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/stagnation.test.mjs`
Expected: FAIL with "Cannot find module '../lib/stagnation.js'".

- [ ] **Step 3: Write the implementation**

Create `LORE-Agent/lib/stagnation.js`:

```js
// Stagnation detection: consecutive Telemetry Matrix snapshots that barely differ
// mean the agent is stuck in a state loop. When both spatial AND inventory similarity
// cross the threshold across two game days, the mind flushes stale conversational
// context, keeping only raw coordinates and inventory counts.

export const FLUSH_THRESHOLD = 0.85;
export const SPATIAL_SCALE = 64; // blocks of displacement that maps to 0% similarity

export function spatialSimilarity(a, b) {
    const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    return Math.max(0, 1 - dist / SPATIAL_SCALE);
}

// Weighted Jaccard: sum(min) / sum(max) over the union of item names.
export function inventorySimilarity(a, b) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    if (keys.size === 0) return 1;
    let inter = 0, uni = 0;
    for (const k of keys) {
        const va = a[k] || 0, vb = b[k] || 0;
        inter += Math.min(va, vb);
        uni += Math.max(va, vb);
    }
    return uni === 0 ? 1 : inter / uni;
}

export function shouldFlush(prev, curr) {
    if (!prev || !curr) return false;
    return spatialSimilarity(prev.last_known_gps, curr.last_known_gps) >= FLUSH_THRESHOLD
        && inventorySimilarity(prev.actual_inventory, curr.actual_inventory) >= FLUSH_THRESHOLD;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/stagnation.test.mjs`
Expected: PASS (4/4).

- [ ] **Step 5: Snapshot**

Copy `lib/stagnation.js` + `test/stagnation.test.mjs` into `sdd/task4-base/`. Run `node --test test/*.mjs` (green). Record "Task 4 complete."

---

### Task 5: Flush stale context in the mind loop at dawn

**Files:**
- Modify: `LORE-Agent/lib/planner.js` (dawn hook near `:274-278`, mind-loop state near `:248-272`)

**Interfaces:**
- Consumes: `readLatestMatrix` (Task 2), `shouldFlush` (Task 4).
- Produces: a per-planner `flushContext()` that (a) forces `cachedSystemPrompt = null` and (b) rebuilds the very next system prompt in a **minimal** form containing only coordinates + inventory counts (no injected memory text) for one cycle.

- [ ] **Step 1: Add a focused test for the minimal-prompt builder**

The flush's user-observable pure piece is "build a minimal system prompt from coords + inventory only." Extract it as an exported helper so it is testable. Add to `LORE-Agent/test/stagnation.test.mjs`:

```js
import { minimalSystemPrompt } from '../lib/stagnation.js';

test('minimalSystemPrompt contains only coords and inventory, no memory lore', () => {
    const p = minimalSystemPrompt({ last_known_gps: [12, 64, -8], actual_inventory: { oak_log: 6 } });
    assert.ok(p.includes('12') && p.includes('64') && p.includes('-8'));
    assert.ok(p.includes('oak_log') && p.includes('6'));
    assert.ok(!/TRAGEDIES|BREAKTHROUGHS|JOURNAL/i.test(p), 'stale memory lore must be flushed out');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/stagnation.test.mjs`
Expected: FAIL — `minimalSystemPrompt` is not exported yet.

- [ ] **Step 3: Add `minimalSystemPrompt` to `lib/stagnation.js`**

Append to `LORE-Agent/lib/stagnation.js`:
```js
// The post-flush system prompt: no accumulated memory text — only the raw physical
// state the wrapper trusts, so a stuck agent restarts reasoning from ground truth.
export function minimalSystemPrompt(matrix) {
    const [x, y, z] = matrix.last_known_gps;
    const inv = Object.entries(matrix.actual_inventory).map(([n, c]) => `${c} ${n}`).join(', ') || 'nothing';
    return `You are LOR. Context was flushed after a stagnation loop — reason only from ground truth now.\n`
        + `Position: X:${x} Y:${y} Z:${z}. Inventory: ${inv}.\n`
        + `Pick a genuinely different action to break the loop.`;
}
```

- [ ] **Step 4: Wire the flush into the dawn hook**

In `LORE-Agent/lib/planner.js`, add to imports:
```js
import { shouldFlush, minimalSystemPrompt } from './stagnation.js';
```

Inside `mindLoop`, add state near the other locals (after `let lastJournalDay = null;` at ~line 251):
```js
        let lastMatrix = null;    // previous day's Telemetry Matrix, for stagnation checks
        let flushNextPrompt = false;
```

In the dawn branch (the `if (dayNumber > lastJournalDay)` block, ~lines 274-278), after the existing `writeDawnJournal(...)` and `dawnReview(...)` calls, add:
```js
                    // Stagnation guard: compare today's matrix to yesterday's.
                    try {
                        const memDir = path.join(process.cwd(), 'memory');
                        const curr = await readLatestMatrix(memDir);
                        if (shouldFlush(lastMatrix, curr)) {
                            console.warn('🧹 Stagnation detected (>=85% spatial+inventory over 2 days) — flushing stale context.');
                            cachedSystemPrompt = null;   // drop injected memory text
                            flushNextPrompt = curr;      // next prompt is minimal (coords+inv only)
                        }
                        lastMatrix = curr;
                    } catch { /* matrix unavailable — skip flush this dawn */ }
```

Then replace the existing `const systemPrompt = cachedSystemPrompt;` (line 272) with the `let` + override below:
```js
                let systemPrompt = cachedSystemPrompt;
                if (flushNextPrompt) {
                    systemPrompt = minimalSystemPrompt(flushNextPrompt);
                    cachedSystemPrompt = null; // force a full rebuild next cycle
                    flushNextPrompt = false;
                }
```

**Ordering note (read before implementing):** in `mindLoop` the prompt is selected at line ~272 but the dawn hook that detects stagnation runs *after* it, at ~line 274. That ordering is intentional and must be preserved — the dawn hook sets `flushNextPrompt`, and the override above consumes it on the **next** mind cycle (~2s later), which is what the variable name means. Do not "fix" this by moving the dawn hook above the prompt selection: `writeDawnJournal` needs the fully-built `systemPrompt` for this cycle, and hoisting the hook would hand it the flushed minimal prompt and wreck the day's Chronicle entry.

Also clear the companion chat history on flush: `lib/chat.js` keeps its own `history`. Export a resettable hook — add to `lib/chat.js` after line 9:
```js
let _resetHistory = () => {};
export function flushChatHistory() { _resetHistory(); }
```
and inside `initChat`, right after `const history = [];`, add:
```js
    _resetHistory = () => { history.length = 0; };
```
Then in `planner.js` import and call it in the flush branch:
```js
import { flushChatHistory } from './chat.js';
```
add `flushChatHistory();` immediately after setting `flushNextPrompt = curr;`.

- [ ] **Step 5: Run tests + syntax check**

Run: `node --test test/*.mjs`
Expected: PASS (all).
Run: `node --check lib/planner.js && node --check lib/chat.js && node --check lib/stagnation.js`
Expected: clean.

- [ ] **Step 6: Snapshot**

Copy `lib/planner.js`, `lib/chat.js`, `lib/stagnation.js`, `test/stagnation.test.mjs` into `sdd/task5-base/`. Record "Task 5 complete."

---

## Phase D — The Brainstem: Deterministic Survival Reflexes

> All four reflexes live in `lib/brainstem.js` behind a priority arbiter. Priority order (highest first): **Gasp → Unstick → Flee**. Each reflex has a **pure decision core** (unit-tested) and a thin imperative wrapper that drives the bot. The arbiter enforces the thrashing guard. `lib/reflex.js` keeps auto-eat and low-health recovery (which steer the mind's *intent*, not the body directly) and delegates the four specified reflexes to the brainstem.

### Task 6: Brainstem scaffold — arbiter + thrashing guard + stuck detector

**Files:**
- Create: `LORE-Agent/lib/brainstem.js`
- Create: `LORE-Agent/test/brainstem.test.mjs`

**Interfaces:**
- Consumes: nothing pure; `startBrainstem(bot, mind)` will read `bot.oxygenLevel`, `bot.entity`, `bot.entities`, pathfinder (added in later tasks).
- Produces:
  - `createArbiter(now?) -> { request(state):boolean, current():string|null }` (thrashing guard: min 500ms + 10-tick window)
  - `createStuckDetector() -> { sample([x,y,z], now):boolean, reset() }` (Δ≤0.5 over 2000ms)
  - constants `MIN_STATE_MS = 500`, `THRASH_TICKS = 10`, `MS_PER_TICK = 50`, `STUCK_DELTA = 0.5`, `STUCK_WINDOW_MS = 2000`

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/brainstem.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createArbiter, createStuckDetector, MIN_STATE_MS, STUCK_DELTA } from '../lib/brainstem.js';

test('arbiter suppresses state switches inside the cooldown window', () => {
    let t = 1000;
    const arb = createArbiter(() => t);
    assert.equal(arb.request('flee'), true);   // first switch allowed
    t += 100;
    assert.equal(arb.request('gather'), false); // within 500ms window -> suppressed
    assert.equal(arb.request('flee'), true);    // re-affirming SAME state is always free
    t += 600;
    assert.equal(arb.request('gather'), true);  // past the window -> allowed
    assert.equal(arb.current(), 'gather');
});

test('arbiter cooldown equals max(500ms, 10 ticks)', () => {
    assert.equal(MIN_STATE_MS, 500);
});

test('stuck detector fires only after <=0.5 blocks across a 2000ms window', () => {
    const d = createStuckDetector();
    assert.equal(d.sample([0, 0, 0], 0), false);      // anchor set
    assert.equal(d.sample([0.2, 0, 0.2], 500), false); // still moving-ish, within window
    assert.equal(d.sample([0.3, 0, 0.1], 1500), false); // < 2000ms since anchor
    assert.equal(d.sample([0.3, 0, 0.1], 2100), true);  // >= 2000ms, displacement <= 0.5
});

test('stuck detector re-anchors when the bot actually moves', () => {
    const d = createStuckDetector();
    d.sample([0, 0, 0], 0);
    assert.equal(d.sample([10, 0, 0], 800), false); // moved > 0.5 -> re-anchor
    assert.equal(d.sample([10.1, 0, 0], 2900), true); // stuck again 2000ms after re-anchor (800+2100)
});

test('STUCK_DELTA is 0.5 per spec', () => {
    assert.equal(STUCK_DELTA, 0.5);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/brainstem.test.mjs`
Expected: FAIL with "Cannot find module '../lib/brainstem.js'".

- [ ] **Step 3: Write the scaffold**

Create `LORE-Agent/lib/brainstem.js`:

```js
// The Brainstem: the deterministic reflex layer of the dual-core mind. It runs silent,
// low-level autonomic routines that never wait for the LLM. Priority order: Gasp
// (drowning) > Unstick (deadlock) > Flee (threat proximity). A thrashing guard stops
// the physical state from flickering. Reflexes resolve the hazard, then return control
// to the Cerebral Cortex's chosen goal.

export const MIN_STATE_MS = 500;   // minimum cooldown between physical state changes
export const THRASH_TICKS = 10;    // no switch within this many ticks of the last
export const MS_PER_TICK = 50;     // Minecraft tick length
export const STUCK_DELTA = 0.5;    // blocks; displacement at or under this counts as stuck
export const STUCK_WINDOW_MS = 2000;

// Thrashing guard: re-affirming the current state is free; a genuine switch is allowed
// only once max(500ms, 10 ticks) has elapsed since the last switch.
export function createArbiter(now = () => Date.now()) {
    const cooldown = Math.max(MIN_STATE_MS, THRASH_TICKS * MS_PER_TICK);
    let lastState = null;
    let lastAt = -Infinity;
    return {
        request(state) {
            if (state === lastState) return true;
            const t = now();
            if (t - lastAt < cooldown) return false;
            lastState = state;
            lastAt = t;
            return true;
        },
        current: () => lastState
    };
}

// PHYSICALLY_STUCK when displacement stays <= STUCK_DELTA across a >= STUCK_WINDOW_MS
// window. Any real movement re-anchors and clears the timer.
export function createStuckDetector() {
    let anchor = null; // { pos:[x,y,z], at }
    return {
        sample(pos, now) {
            if (!anchor) { anchor = { pos, at: now }; return false; }
            const dx = pos[0] - anchor.pos[0], dy = pos[1] - anchor.pos[1], dz = pos[2] - anchor.pos[2];
            const disp = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (disp > STUCK_DELTA) { anchor = { pos, at: now }; return false; }
            return now - anchor.at >= STUCK_WINDOW_MS;
        },
        reset() { anchor = null; }
    };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/brainstem.test.mjs`
Expected: PASS (5/5).

- [ ] **Step 5: Snapshot**

Copy `lib/brainstem.js` + `test/brainstem.test.mjs` into `sdd/task6-base/`. Run `node --test test/*.mjs` (green). Record "Task 6 complete."

---

### Task 7: The Gasp reflex (drowning abatement — highest priority)

> **IMPLEMENTED WITH FIXES (see ledger Task 7).** Review found three integration bugs in the loop code below — all now fixed in `lib/brainstem.js`. The shipped design differs from the snippet in this section: (1) gasp engagement is NOT gated on `arbiter.request('gasp')` (it's record-only — gasp is priority-1 and must never be starved), and the drowning tick ends in an unconditional `return`; (2) the per-tick decision is extracted into a pure, unit-tested `gaspStep(prev, {needs,y,now})` that seeds `startedAt` once per drowning episode and preserves it across intra-episode releases, so the `GASP_MAX_MS` cap is CUMULATIVE (the code below reset it on every re-engage, defeating the anti-fly cap); (3) the `if (!bot.entity)` guard clears the jump control before returning so a death/respawn gap can't leave jump held. Read `lib/brainstem.js` for the authoritative implementation.


**Files:**
- Modify: `LORE-Agent/lib/brainstem.js` (add `needsGasp` + `startBrainstem` gasp tick)
- Modify: `LORE-Agent/test/brainstem.test.mjs`

**Interfaces:**
- Consumes: `bot.oxygenLevel` (mineflayer air level, 0–20), `bot.look`, `bot.setControlState`, `mind.setIntent`.
- Produces: `needsGasp(oxygenLevel, submerged) -> boolean`; `gaspShouldRelease(state, now) -> boolean` (anti-fly guard); a `startBrainstem(bot, mind)` that runs the gasp check at the highest priority every tick.

**⚠ Anti-fly constraint (from the prior run):** the last session ended with `kicked for floating too long / Flying is not enabled on this server`. A gasp reflex that holds `jump` unconditionally recreates that kick. Jump-holding is therefore gated on **actually being submerged**, capped at `GASP_MAX_MS`, and released as soon as Y stops rising. A false-positive `oxygenLevel` reading must never hold jump.

- [ ] **Step 1: Write the failing test**

Add to `LORE-Agent/test/brainstem.test.mjs`:

```js
import { needsGasp, gaspShouldRelease, GASP_MAX_MS } from '../lib/brainstem.js';

test('needsGasp fires only when air is low AND we are actually submerged', () => {
    assert.equal(needsGasp(20, true), false);  // full air, in water -> no gasp
    assert.equal(needsGasp(19, true), true);   // losing air while submerged -> gasp
    assert.equal(needsGasp(0, true), true);
    assert.equal(needsGasp(19, false), false); // low air but NOT in water -> never hold jump (anti-fly)
    assert.equal(needsGasp(undefined, true), false); // no reading -> do not thrash
});

test('gaspShouldRelease breaks off when Y stops rising or the cap is hit (anti-fly)', () => {
    // Rising normally: keep going.
    assert.equal(gaspShouldRelease({ startedAt: 0, startY: 60, lastY: 62, y: 63 }, 1000), false);
    // Y flat for a sample while "surfacing" -> we are wedged, not swimming: release.
    assert.equal(gaspShouldRelease({ startedAt: 0, startY: 60, lastY: 62, y: 62 }, 1000), true);
    // Hard duration cap: never hold jump forever, whatever the oxygen reading says.
    assert.equal(gaspShouldRelease({ startedAt: 0, startY: 60, lastY: 62, y: 63 }, GASP_MAX_MS + 1), true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/brainstem.test.mjs`
Expected: FAIL — `needsGasp` is not exported.

- [ ] **Step 3: Implement `needsGasp` and the brainstem loop with the gasp tick**

Append to `LORE-Agent/lib/brainstem.js`:

```js
import pathfinderPkg from 'mineflayer-pathfinder';
const { goals } = pathfinderPkg;

// Hard cap on how long the surfacing controls may be held. The prior session ended in
// "kicked for floating too long"; an uncapped jump-hold recreates that kick exactly.
export const GASP_MAX_MS = 8000;

// Air is 0..20 in mineflayer. Gasp requires BOTH low air and real submersion: a stale or
// spurious oxygen reading must never hold jump on dry land (that is what trips anti-fly).
export function needsGasp(oxygenLevel, submerged) {
    return typeof oxygenLevel === 'number' && oxygenLevel < 20 && submerged === true;
}

// Anti-fly guard: stop holding jump if we are not actually ascending, or if the cap is hit.
// Wedged-under-a-ledge looks identical to swimming from the oxygen reading alone — only Y
// progress distinguishes them, and holding jump while wedged is what gets us kicked.
export function gaspShouldRelease(state, now) {
    if (now - state.startedAt >= GASP_MAX_MS) return true;
    return state.y <= state.lastY; // no upward progress since the last sample
}

// The single reflex driver. A short tick evaluates hazards in strict priority order.
// Gasp is checked first and short-circuits everything below it.
export function startBrainstem(bot, mind) {
    const arbiter = createArbiter();
    let gasping = false;
    let gaspState = null;

    setInterval(() => {
        if (!bot.entity) return;

        // ---- PRIORITY 1: GASP (drowning) ----
        const submerged = !!bot.entity.isInWater;
        if (needsGasp(bot.oxygenLevel, submerged)) {
            const y = bot.entity.position.y;
            if (!gasping && arbiter.request('gasp')) {
                console.warn(`🫧 GASP reflex: oxygen ${bot.oxygenLevel}/20 — surfacing.`);
                gasping = true;
                gaspState = { startedAt: Date.now(), startY: y, lastY: y - 1, y };
                try { bot.pathfinder.setGoal(null); } catch { /* not ready */ }
                try { if (bot.pvp?.target) bot.pvp.stop(); } catch { /* ignore */ }
                mind?.setIntent?.('flee', {}, null); // abort the LLM objective
                bot.look(bot.entity.yaw, -Math.PI / 2, true).catch(() => {}); // straight up
                bot.setControlState('jump', true);
                return;
            }
            if (gasping) {
                gaspState = { ...gaspState, lastY: gaspState.y, y };
                if (gaspShouldRelease(gaspState, Date.now())) {
                    // Not ascending (wedged) or capped out — release rather than risk the
                    // anti-fly kick. Swim sideways instead of floating in place.
                    console.warn('🫧 GASP reflex: no ascent — releasing jump to avoid an anti-fly kick.');
                    bot.setControlState('jump', false);
                    bot.setControlState('forward', true);
                    setTimeout(() => bot.setControlState('forward', false), 600);
                    gasping = false;
                    gaspState = null;
                }
                return; // nothing lower priority runs while drowning
            }
        }
        if (gasping) {
            // Air restored — release the surfacing controls and hand control back.
            gasping = false;
            gaspState = null;
            bot.setControlState('jump', false);
            console.log('🫧 GASP reflex: air restored — control returned to the mind.');
        }

        // Lower-priority reflexes (Unstick, Flee) are added in later tasks.
    }, 100);

    // Exposed so later tasks and tests can share the arbiter instance.
    return { arbiter };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/brainstem.test.mjs`
Expected: PASS (gasp test + all prior).

- [ ] **Step 5: Syntax check the module against its real imports**

Run: `node --check lib/brainstem.js`
Expected: clean (mineflayer-pathfinder resolves from node_modules).

- [ ] **Step 6: Snapshot**

Copy `lib/brainstem.js` + `test/brainstem.test.mjs` into `sdd/task7-base/`. Run `node --test test/*.mjs` (green). Record "Task 7 complete."

---

### Task 8: The Unstick reflex (60-second deadlock eradication)

**Files:**
- Modify: `LORE-Agent/lib/brainstem.js` (add unstick sampling + recovery to the loop)
- Modify: `LORE-Agent/test/brainstem.test.mjs`

**Interfaces:**
- Consumes: `createStuckDetector` (Task 6), `bot.entity.position`, `bot.entity.yaw`, `bot.blockAt`, `bot.canDigBlock`, `bot.dig`, `bot.pathfinder`, `mind.getIntent`.
- Produces: `LONG_HORIZON` set (`return_home`, `explore`, `recover_items`, `mine_tunnel`, `hunt_food`) and a `reverseVector(pos, yaw, blocks) -> [x,y,z]` pure helper for the backward clearing vector.

- [ ] **Step 1: Write the failing test**

Add to `LORE-Agent/test/brainstem.test.mjs`:

```js
import { reverseVector, LONG_HORIZON } from '../lib/brainstem.js';

test('reverseVector steps backward along the facing yaw', () => {
    // yaw 0 faces -Z in mineflayer; backward is +Z.
    const [x, y, z] = reverseVector([100, 64, 100], 0, 1.5);
    assert.ok(Math.abs(x - 100) < 1e-6);
    assert.equal(y, 64);
    assert.ok(Math.abs(z - 101.5) < 1e-6);
});

test('LONG_HORIZON covers the spec-named long actions', () => {
    for (const a of ['return_home', 'explore']) assert.ok(LONG_HORIZON.has(a));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/brainstem.test.mjs`
Expected: FAIL — `reverseVector` / `LONG_HORIZON` not exported.

- [ ] **Step 3: Implement the unstick reflex**

Add near the top of `LORE-Agent/lib/brainstem.js` (after the constants):
```js
// Long-horizon actions are the ones prone to pathfinder deadlocks — only these are
// monitored for the stuck reflex, so short one-shots don't false-trigger.
export const LONG_HORIZON = new Set(['return_home', 'explore', 'recover_items', 'mine_tunnel', 'hunt_food']);

// Backward clearing vector: mineflayer yaw 0 faces -Z, so "behind" is +(sin,cos).
export function reverseVector(pos, yaw, blocks) {
    return [pos[0] + Math.sin(yaw) * blocks, pos[1], pos[2] + Math.cos(yaw) * blocks];
}
```

Inside `startBrainstem`, add a `stuck` detector and a 500ms sampler, plus the recovery. Add before the `setInterval(..., 100)` gasp loop:
```js
    const stuck = createStuckDetector();
    let recovering = false;

    // Displacement monitor: sample every 500ms, but only while a long-horizon action runs.
    setInterval(async () => {
        if (!bot.entity || recovering || gasping) return;
        const action = mind?.getIntent?.();
        if (!LONG_HORIZON.has(action)) { stuck.reset(); return; }
        const p = bot.entity.position;
        if (!stuck.sample([p.x, p.y, p.z], Date.now())) return;
        if (!arbiter.request('unstick')) return;

        recovering = true;
        stuck.reset();
        console.warn(`🔓 UNSTICK reflex: PHYSICALLY_STUCK during ${action} — breaking free.`);
        try {
            try { bot.pathfinder.setGoal(null); } catch { /* ignore */ }
            // 1. Reverse 1.5 blocks to clear the wedge.
            const back = reverseVector([p.x, p.y, p.z], bot.entity.yaw, 1.5);
            try { await bot.pathfinder.goto(new goals.GoalXZ(back[0], back[2])); } catch { /* best effort */ }
            // 2. Jump + raycast for a blocking solid ahead.
            bot.setControlState('jump', true);
            await new Promise(r => setTimeout(r, 350));
            bot.setControlState('jump', false);
            // 3. Mine a low-tier obstruction directly ahead if a tool is available.
            await mineObstructionAhead(bot);
        } finally {
            recovering = false;
        }
    }, 500);
```

Add the helper at module scope (below `startBrainstem`):
```js
const MINEABLE_LOW_TIER = ['dirt', 'grass_block', 'sand', 'gravel', 'cobblestone', 'stone'];

async function mineObstructionAhead(bot) {
    const yaw = bot.entity.yaw;
    const dx = -Math.sin(yaw), dz = -Math.cos(yaw); // forward
    for (const dy of [0, 1]) {
        const ahead = bot.entity.position.offset(dx, dy, dz).floored();
        const blk = bot.blockAt(ahead);
        if (blk && blk.boundingBox === 'block' && MINEABLE_LOW_TIER.includes(blk.name) && bot.canDigBlock(blk)) {
            try { await bot.dig(blk); } catch { /* ignore */ }
            return;
        }
    }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/brainstem.test.mjs`
Expected: PASS (unstick pure tests + all prior).

- [ ] **Step 5: Syntax check**

Run: `node --check lib/brainstem.js`
Expected: clean.

- [ ] **Step 6: Snapshot**

Copy `lib/brainstem.js` + `test/brainstem.test.mjs` into `sdd/task8-base/`. Run `node --test test/*.mjs` (green). Record "Task 8 complete."

---

### Task 9: The Flee reflex (dynamic threat proximity — creeper & skeleton)

**Files:**
- Modify: `LORE-Agent/lib/brainstem.js` (add flee decision + tick)
- Modify: `LORE-Agent/test/brainstem.test.mjs`

**Interfaces:**
- Consumes: `bot.entities`, `bot.entity.position`, `fleePoint` (from `lib/actions.js`), `bot.findBlock`, `bot.pathfinder`, `mind.setIntent`.
- Produces:
  - constants `CREEPER_RANGE = 7`, `SKELETON_RANGE = 15`, `MELEE_RANGE = 8`
  - `classifyThreat(name, distance, type) -> 'creeper' | 'skeleton' | 'melee' | null` (pure)
  - flee behavior in the brainstem loop, placed *below* Gasp and Unstick priority.

**⚠ Evidence-driven deviation from a literal reading of §4C:** zombies caused **17 of 38 deaths (45%)** last session — the single largest killer — and the brief specifies no zombie rule. The existing `lib/reflex.js` generic 8-block hostile flee is what covers them today. This task therefore adds a third `'melee'` class that **absorbs** the existing generic-hostile behavior into the brainstem (so it lives under one arbiter), rather than narrowing the reflex set to creeper+skeleton only. Implementing §4C literally would have deleted coverage for 45% of deaths. Creeper/skeleton rules remain exactly as specified, as *specialisations* on top.

- [ ] **Step 1: Write the failing test**

Add to `LORE-Agent/test/brainstem.test.mjs`:

```js
import { classifyThreat, CREEPER_RANGE, SKELETON_RANGE, MELEE_RANGE } from '../lib/brainstem.js';

test('classifyThreat honors the spec radii for the specialised threats', () => {
    assert.equal(classifyThreat('creeper', 6, 'hostile'), 'creeper');   // within 5-7
    assert.equal(classifyThreat('creeper', 9, 'hostile'), null);        // too far for creeper
    assert.equal(classifyThreat('skeleton', 14, 'hostile'), 'skeleton'); // within 15
    assert.equal(classifyThreat('skeleton', 20, 'hostile'), null);
    assert.equal(CREEPER_RANGE, 7);
    assert.equal(SKELETON_RANGE, 15);
});

test('zombies and other melee hostiles still trigger a flee (45% of prior deaths)', () => {
    assert.equal(classifyThreat('zombie', 3, 'hostile'), 'melee');
    assert.equal(classifyThreat('zombie', 12, 'hostile'), null); // outside melee range
    assert.equal(classifyThreat('spider', 5, 'hostile'), 'melee');
    assert.equal(classifyThreat('drowned', 5, 'hostile'), 'melee');
    assert.equal(MELEE_RANGE, 8);
});

test('passive mobs are never threats', () => {
    assert.equal(classifyThreat('sheep', 2, 'animal'), null);
    assert.equal(classifyThreat('llama', 2, 'animal'), null);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/brainstem.test.mjs`
Expected: FAIL — `classifyThreat` not exported.

- [ ] **Step 3: Implement the flee reflex**

Add the import at the top of `LORE-Agent/lib/brainstem.js` (with the others):
```js
import { fleePoint, isPlaceable, invItem, equipBestWeapon } from './actions.js';
```

Add constants + classifier near the other constants:
```js
export const CREEPER_RANGE = 7;    // creepers get a wider trigger than melee mobs
export const SKELETON_RANGE = 15;  // skeletons out-range us; react early and seek cover
export const MELEE_RANGE = 8;      // zombies et al — 45% of last session's deaths

// Creeper and skeleton get the specialised reactions the brief specifies; every other
// hostile keeps the generic melee flee that previously lived in reflex.js. Passive mobs
// (sheep, llama) are never threats — we only die to llamas by attacking them first.
export function classifyThreat(name, distance, type) {
    if (type !== 'hostile' && type !== 'mob') return null;
    if (name === 'creeper') return distance <= CREEPER_RANGE ? 'creeper' : null;
    if (name === 'skeleton') return distance <= SKELETON_RANGE ? 'skeleton' : null;
    return distance <= MELEE_RANGE ? 'melee' : null;
}
```

In `startBrainstem`, add a flee tick AFTER the gasp/unstick logic. Place this as a third `setInterval` (750ms cadence, matching the old reflex.js flee rhythm):
```js
    setInterval(async () => {
        if (!bot.entity || gasping || recovering) return;

        // Nearest threat in range. Creepers win ties at equal distance — they are the only
        // threat that kills through a wall.
        let threat = null, kind = null, best = Infinity;
        for (const e of Object.values(bot.entities)) {
            if (!e?.position || !e.name) continue;
            const d = bot.entity.position.distanceTo(e.position);
            const k = classifyThreat(e.name, d, e.type);
            if (!k) continue;
            const priority = k === 'creeper' ? -100 : 0; // creepers jump the queue
            if (d + priority < best) { best = d + priority; threat = e; kind = k; }
        }
        if (!threat) return;
        if (!arbiter.request('flee')) return;
        const dist = bot.entity.position.distanceTo(threat.position);

        try { if (bot.pvp?.target) bot.pvp.stop(); } catch { /* ignore */ }
        mind?.setIntent?.('flee', {}, null);

        if (kind === 'creeper') {
            console.warn(`💥 FLEE reflex: creeper at ${Math.round(dist)} blocks — backing off and walling up.`);
            const away = fleePoint(bot, threat, 12);
            try { bot.pathfinder.setGoal(new goals.GoalXZ(away.x, away.z)); } catch { /* ignore */ }
            await placeBlastWall(bot, threat).catch(() => {});
        } else if (kind === 'skeleton') {
            console.warn(`🏹 FLEE reflex: skeleton at ${Math.round(dist)} blocks — seeking cover.`);
            await seekCover(bot, threat).catch(() => {
                const away = fleePoint(bot, threat, 14);
                try { bot.pathfinder.setGoal(new goals.GoalXZ(away.x, away.z)); } catch { /* ignore */ }
            });
        } else {
            // Generic melee hostile (zombie/spider/drowned): the behavior absorbed from
            // reflex.js. Armed and healthy we hold ground; otherwise we break away.
            const wornArmor = bot.inventory.slots.slice(5, 9).filter(Boolean).length;
            const armed = !!invItem(bot, i => i.name.endsWith('_sword'));
            if (armed && dist < 3.5 && (bot.health > 12 || (wornArmor >= 2 && bot.health > 8)) && bot.pvp && !bot.pvp.target) {
                console.log(`🗡️ FLEE reflex: cornered by ${threat.name} — fighting back.`);
                await equipBestWeapon(bot).then(() => bot.pvp.attack(threat)).catch(() => {});
                return;
            }
            console.warn(`🏃 FLEE reflex: ${threat.name} at ${Math.round(dist)} blocks — breaking away.`);
            const away = fleePoint(bot, threat, 14);
            try { bot.pathfinder.setGoal(new goals.GoalXZ(away.x, away.z)); } catch { /* ignore */ }
        }
    }, 750);
```

Add the two helpers at module scope:
```js
// Place a solid block on the line-of-sight to the creeper to eat the blast.
async function placeBlastWall(bot, creeper) {
    const block = invItem(bot, i => isPlaceable(i.name));
    if (!block) return;
    const dir = creeper.position.minus(bot.entity.position);
    dir.y = 0;
    if (dir.norm() < 0.1) return;
    const step = dir.normalize();
    const target = bot.entity.position.offset(step.x, 0, step.z).floored();
    const ref = bot.blockAt(target.offset(0, -1, 0));
    if (!ref) return;
    try {
        await bot.equip(block, 'hand');
        await bot.placeBlock(ref, { x: 0, y: 1, z: 0 });
    } catch { /* placement can fail on uneven ground — the back-run still applies */ }
}

// Move to the nearest solid block that breaks line-of-sight to the shooter.
async function seekCover(bot, shooter) {
    const cover = bot.findBlock({
        matching: b => b && b.boundingBox === 'block',
        maxDistance: 16,
        count: 40,
        useExtraInfo: block => {
            // A cover block is useful only if it sits between us and the shooter.
            const toShooter = shooter.position.minus(block.position);
            const toSelf = bot.entity.position.minus(block.position);
            return toShooter.dot(toSelf) < 0; // opposite sides -> block is in the middle
        }
    });
    if (!cover) throw new Error('no cover found');
    await bot.pathfinder.goto(new goals.GoalNear(cover.position.x, cover.position.y, cover.position.z, 1));
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/brainstem.test.mjs`
Expected: PASS (flee pure tests + all prior).

- [ ] **Step 5: Syntax check**

Run: `node --check lib/brainstem.js`
Expected: clean.

- [ ] **Step 6: Snapshot**

Copy `lib/brainstem.js` + `test/brainstem.test.mjs` into `sdd/task9-base/`. Run `node --test test/*.mjs` (green). Record "Task 9 complete."

---

### Task 10: Wire the Brainstem into bot.js and de-duplicate reflex.js

**Files:**
- Modify: `LORE-Agent/bot.js` (import + start brainstem)
- Modify: `LORE-Agent/lib/reflex.js` (remove the generic flee that now overlaps; keep auto-eat + low-health intent steering)

**Interfaces:**
- Consumes: `startBrainstem` (Tasks 6–9).
- Produces: a running brainstem started at spawn alongside the existing reflexes, with no double-fleeing (reflex.js no longer runs its own 8-block generic flee for creepers/skeletons).

- [ ] **Step 1: Add a guard test that reflex.js no longer owns the specified reflexes**

Add to `LORE-Agent/test/rename.test.mjs` (it already reads files) a structural check, or create `LORE-Agent/test/brainstem-wiring.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import { fileURLToPath } from 'url';
import path from 'path';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = f => fs.readFile(path.join(here, '..', f), 'utf-8');

test('bot.js starts the brainstem', async () => {
    const bot = await read('bot.js');
    assert.ok(bot.includes('startBrainstem'), 'bot must start the brainstem reflex layer');
});

test('reflex.js delegates threat proximity to the brainstem, with no duplicate flee loop', async () => {
    const reflex = await read('lib/reflex.js');
    // The old generic flee loop MOVED into the brainstem (it is not deleted — zombies are
    // 45% of deaths). reflex.js must no longer run its own competing 750ms flee interval.
    assert.ok(!/Reflex: fleeing/.test(reflex), 'the old flee loop must no longer live here');
    assert.ok(reflex.includes('tryEat'), 'auto-eat reflex must remain');
    assert.ok(reflex.includes('SELF-PRESERVATION'), 'low-health intent steering must remain');
});

test('zombie coverage survives the move into the brainstem', async () => {
    const brainstem = await read('lib/brainstem.js');
    assert.ok(brainstem.includes('MELEE_RANGE'), 'generic melee hostiles must still be handled');
    assert.ok(/equipBestWeapon/.test(brainstem), 'cornered fight-back must be preserved');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/brainstem-wiring.test.mjs`
Expected: FAIL — `startBrainstem` not yet referenced in bot.js; reflex.js still has the generic flee.

- [ ] **Step 3: Wire bot.js**

In `LORE-Agent/bot.js`, add the import (with the other lib imports, ~line 25):
```js
import { startBrainstem } from './lib/brainstem.js';
```

In the `// --- COGNITIVE ENGINE + REFLEXES + COMPANIONSHIP ---` section (~line 134), start the brainstem right after `startReflexes(bot, mind);`:
```js
const mind = startPlanner(bot, { state, skills });
startReflexes(bot, mind);
startBrainstem(bot, mind);
startDrives(bot, mind);
initChat(bot);
```

- [ ] **Step 4: Trim reflex.js**

In `LORE-Agent/lib/reflex.js`, remove the first `setInterval(..., 750)` block (lines ~14-38, the "Flee hostiles inside melee-threat range" loop). Its behavior is **not deleted** — Task 9 absorbed it into the brainstem as the `'melee'` class (including the cornered fight-back and the armor-buys-courage health thresholds), so removing it here leaves exactly one flee loop under one arbiter instead of two competing ones.

**Keep in reflex.js**: the auto-eat interval (line ~41) and the low-health self-preservation interval (lines ~46-67). These steer the mind's *intent* rather than driving the body directly, so they do not fight the brainstem.

**Note the one deliberate behavior loss:** the old loop had a `shelterState.until` check that suppressed fleeing while sealed in a bunker. Preserve it by adding this guard at the top of the brainstem's flee tick (in `lib/brainstem.js`, requires importing `shelterState` from `./actions.js`):
```js
        if (Date.now() < shelterState.until) return; // sealed in a bunker — nothing can reach us
```

Then prune imports: `nearestHostile` stays (the low-health block still uses it). Grep each of `fleePoint`, `equipBestWeapon`, `shelterState`, `isPlaceable`, `invItem`, `EDIBLE`, `goals` in the trimmed file and delete only the ones with zero remaining references:
```
grep -nE "fleePoint|equipBestWeapon|shelterState|isPlaceable|invItem|EDIBLE|goals" lib/reflex.js
```

- [ ] **Step 5: Run tests + syntax + boot check**

Run: `node --test test/*.mjs`
Expected: PASS (all).
Run: `node --check bot.js && node --check lib/reflex.js`
Expected: clean.

- [ ] **Step 6: Snapshot**

Copy `bot.js`, `lib/reflex.js`, `test/brainstem-wiring.test.mjs` into `sdd/task10-base/`. Record "Task 10 complete."

---

## Phase E — Reboot & Clean-Slate World Run

### Task 11: The world reset script (archive → clear → reseed)

**Files:**
- Create: `LORE-Agent/scripts/reset-world.mjs`
- Create: `LORE-Agent/test/reset-world.test.mjs`

**Interfaces:**
- Consumes: nothing (standalone script; the pure planning is exported for tests).
- Produces:
  - `planReset(memDir, skillsDir) -> { archiveTargets:string[], reseed:{...} }` (pure; lists what would move and what fresh files to write)
  - a CLI entry that requires `--confirm`, archives live memory/skills into `memory/_archive_<timestamp>/`, clears the live indexes, and writes fresh Day-0 templates.

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/reset-world.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { planReset, performReset } from '../scripts/reset-world.mjs';

async function seed() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-reset-'));
    const memDir = path.join(root, 'memory');
    const skillsDir = path.join(root, 'skills');
    await fs.mkdir(memDir, { recursive: true });
    await fs.mkdir(skillsDir, { recursive: true });
    await fs.writeFile(path.join(memDir, 'journal_1.md'), 'old lore');
    await fs.writeFile(path.join(memDir, '.embeddings.json'), '{"journal_1.md":[0.1]}');
    await fs.writeFile(path.join(memDir, '.stats.json'), '{"home":{"x":1}}');
    await fs.writeFile(path.join(memDir, 'ledger-5.jsonl'), '{"action":"x"}\n');
    await fs.writeFile(path.join(skillsDir, 'night_moat.js'), 'export default () => {};');
    return { root, memDir, skillsDir };
}

test('planReset lists live indexes to archive and the fresh templates to write', async () => {
    const { memDir, skillsDir } = await seed();
    const plan = await planReset(memDir, skillsDir);
    assert.ok(plan.archiveTargets.some(f => f.endsWith('journal_1.md')));
    assert.ok(plan.archiveTargets.some(f => f.endsWith('.embeddings.json')));
    assert.ok(plan.archiveTargets.some(f => f.endsWith('night_moat.js')));
    assert.equal(plan.reseed['.stats.json'].home, null);
    assert.equal(plan.reseed['.telemetry-matrix.json'].day, 0);
});

test('planReset never archives an existing archive or the Historical Memory folder', async () => {
    const { memDir, skillsDir } = await seed();
    await fs.mkdir(path.join(memDir, '_archive_earlier'), { recursive: true });
    await fs.mkdir(path.join(memDir, 'Historical Memory'), { recursive: true });
    const plan = await planReset(memDir, skillsDir);
    assert.ok(!plan.archiveTargets.some(f => f.includes('_archive_earlier')), 'must not re-archive an archive');
    assert.ok(!plan.archiveTargets.some(f => f.includes('Historical Memory')), 'must not touch Historical Memory');
});

test('performReset moves live state into a timestamped archive and reseeds Day 0', async () => {
    const { memDir, skillsDir } = await seed();
    await performReset(memDir, skillsDir);

    // Live journal/ledger/embeddings are gone from the top level.
    const live = await fs.readdir(memDir);
    assert.ok(!live.includes('journal_1.md'));
    assert.ok(!live.includes('.embeddings.json'));
    assert.ok(!live.includes('ledger-5.jsonl'));

    // An archive folder exists and contains the old files.
    const archive = live.find(f => f.startsWith('_archive_'));
    assert.ok(archive, 'archive folder created');
    const archived = await fs.readdir(path.join(memDir, archive));
    assert.ok(archived.includes('journal_1.md'));

    // Fresh templates written: empty stats, empty embeddings, Day-0 telemetry matrix.
    const stats = JSON.parse(await fs.readFile(path.join(memDir, '.stats.json'), 'utf-8'));
    assert.equal(stats.home, null);
    const matrix = JSON.parse(await fs.readFile(path.join(memDir, '.telemetry-matrix.json'), 'utf-8'));
    assert.equal(matrix.day, 0);
    assert.deepEqual(matrix.actual_inventory, {});
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/reset-world.test.mjs`
Expected: FAIL with "Cannot find module '../scripts/reset-world.mjs'".

- [ ] **Step 3: Write the reset script**

Create `LORE-Agent/scripts/reset-world.mjs`:

```js
// Clean-slate world reset. ARCHIVES live memory + skills into memory/_archive_<ts>/,
// clears the live long-term indexes, and reseeds blank Day-0 templates. Reversible by
// design — nothing is hard-deleted. Run: node scripts/reset-world.mjs --confirm

import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

// Live-state file patterns to archive out of the top level. The "Historical Memory"
// subfolder and any existing _archive_* are left alone (already archives).
const ARCHIVE_PREFIXES = ['journal_', 'failure_', 'breakthrough_', 'experiment_', 'ledger-'];
const ARCHIVE_EXACT = ['.embeddings.json', '.habits.json', '.ledger-summary.json',
    '.stats.json', '.lab.json', '.telemetry-matrix.json'];

const FRESH_STATS = { firstSeenDay: null, lastDeathDay: null, lastDeath: null, home: null };
const FRESH_MATRIX = { day: 0, last_known_gps: [0, 0, 0], actual_inventory: {}, active_objective: 'survive' };

function isArchivable(name) {
    if (name.startsWith('_archive_') || name === 'Historical Memory') return false;
    return ARCHIVE_EXACT.includes(name) || ARCHIVE_PREFIXES.some(p => name.startsWith(p));
}

export async function planReset(memDir, skillsDir) {
    const memFiles = await fs.readdir(memDir).catch(() => []);
    const skillFiles = await fs.readdir(skillsDir).catch(() => []);
    const archiveTargets = [
        ...memFiles.filter(isArchivable).map(f => path.join(memDir, f)),
        ...skillFiles.filter(f => f.endsWith('.js')).map(f => path.join(skillsDir, f))
    ];
    return {
        archiveTargets,
        reseed: {
            '.stats.json': FRESH_STATS,
            '.telemetry-matrix.json': FRESH_MATRIX,
            '.habits.json': {},
            '.ledger-summary.json': {},
            '.lab.json': { phase: 'idle' }
        }
    };
}

export async function performReset(memDir, skillsDir) {
    const plan = await planReset(memDir, skillsDir);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const archiveDir = path.join(memDir, `_archive_${stamp}`);
    const skillsArchive = path.join(archiveDir, 'skills');
    await fs.mkdir(skillsArchive, { recursive: true });

    for (const src of plan.archiveTargets) {
        const inSkills = src.startsWith(skillsDir);
        const dest = path.join(inSkills ? skillsArchive : archiveDir, path.basename(src));
        await fs.rename(src, dest).catch(async () => {
            // rename across devices can fail — fall back to copy+unlink.
            await fs.copyFile(src, dest); await fs.rm(src);
        });
    }

    for (const [name, contents] of Object.entries(plan.reseed)) {
        await fs.writeFile(path.join(memDir, name), JSON.stringify(contents, null, 2));
    }
    // A blank Day-0 Chronicle so the first journal read has a home.
    await fs.writeFile(path.join(memDir, `journal_${Date.now()}_day0.md`),
        '## 📓 Journal — day 0\nA new world. I remember nothing. Everything is ahead of me.\n');
    return archiveDir;
}

// CLI guard: destructive-looking, so require an explicit --confirm.
const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    if (!process.argv.includes('--confirm')) {
        console.error('Refusing to reset without --confirm. Usage: node scripts/reset-world.mjs --confirm');
        process.exit(1);
    }
    const memDir = path.join(process.cwd(), 'memory');
    const skillsDir = path.join(process.cwd(), 'skills');
    performReset(memDir, skillsDir)
        .then(dir => console.log(`✅ World reset complete. Prior state archived to ${dir}`))
        .catch(err => { console.error('Reset failed:', err.message); process.exit(1); });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/reset-world.test.mjs`
Expected: PASS (2/2).

- [ ] **Step 5: Verify the CLI guard refuses without --confirm**

Run: `node scripts/reset-world.mjs`
Expected: prints "Refusing to reset without --confirm" and exits non-zero. **Do NOT** run it with `--confirm` here — that wipes live memory. The actual clean-slate wipe is a deliberate operator action performed once, right before the fresh-world launch (see Task 12 handoff).

- [ ] **Step 6: Snapshot**

Copy `scripts/reset-world.mjs` + `test/reset-world.test.mjs` into `sdd/task11-base/`. Run `node --test test/*.mjs` (green). Record "Task 11 complete."

---

### Task 12: Env-driven server config for the new world instance

**Files:**
- Modify: `LORE-Agent/bot.js:34-38` (connection config)
- Modify: `LORE-Agent/test/rename.test.mjs` (or a new `test/config.test.mjs`)

**Interfaces:**
- Consumes: nothing.
- Produces: `bot` connects to `process.env.LORE_HOST || '127.0.0.1'`, `Number(process.env.LORE_PORT) || 55555`, username `process.env.LORE_NAME || 'LOR'` — so the new server endpoint is supplied at launch without a hardcoded guess.

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/config.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import { fileURLToPath } from 'url';
import path from 'path';

const here = path.dirname(fileURLToPath(import.meta.url));

test('bot connection is env-driven with safe defaults', async () => {
    const bot = await fs.readFile(path.join(here, '..', 'bot.js'), 'utf-8');
    assert.ok(bot.includes('LORE_HOST'), 'host must come from LORE_HOST');
    assert.ok(bot.includes('LORE_PORT'), 'port must come from LORE_PORT');
    assert.ok(/LORE_NAME[^\n]*'LOR'/.test(bot), "username default must be 'LOR'");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/config.test.mjs`
Expected: FAIL — bot.js still hardcodes host/port/username.

- [ ] **Step 3: Make the connection env-driven**

In `LORE-Agent/bot.js`, replace the `createBot` config (lines 34-38):
```js
// Server endpoint for the fresh world run — supplied at launch, not hardcoded, so a
// new server instance needs only new env vars. Defaults keep the local dev flow working.
const bot = mineflayer.createBot({
    host: process.env.LORE_HOST || '127.0.0.1',
    port: Number(process.env.LORE_PORT) || 55555,
    username: process.env.LORE_NAME || 'LOR'
});
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/config.test.mjs`
Expected: PASS.
Run: `node --test test/*.mjs`
Expected: PASS (all suites).

- [ ] **Step 5: Syntax + import sanity check**

Run: `node --check bot.js`
Expected: clean.

- [ ] **Step 6: Snapshot + record clean-slate launch runbook**

Copy `bot.js`, `test/config.test.mjs` into `sdd/task12-base/`. Record "Task 12 complete." Append this runbook to the SDD progress ledger (operator performs it once, deliberately, at fresh-world launch):
```
CLEAN-SLATE LAUNCH:
1. Stop the running agent (close the "LOR Agent" window).
2. cd LORE-Agent && node scripts/reset-world.mjs --confirm   # archives + reseeds Day 0
3. Set the new endpoint:  set LORE_HOST=<host> & set LORE_PORT=<port>   (Windows: setx to persist)
4. Launch:  ..\start.bat   (or run-agent.bat inside LORE-Agent)
5. First spawn stamps Day-1 telemetry into a fresh journal via the matrix bootstrap.
```

---

### Task 13: Fix the `ms ≤ 1` no-op actions at the root (§4D's actual cause)

**Files:**
- Modify: `LORE-Agent/lib/planner.js` (body loop: record and react to no-op executions)
- Modify: `LORE-Agent/lib/actions.js` (`mine_tunnel` / `recover_items` precondition reporting)
- Create: `LORE-Agent/test/noop-guard.test.mjs`

**Interfaces:**
- Consumes: `lastOutcome` shape `{ action, note }` from the body loop (`lib/planner.js:113`).
- Produces: `isNoOp(ms, productive) -> boolean` and a body-loop rule that converts a silent instant-return into an explicit `lastOutcome` note the mind can actually see, plus a back-off `sleep` so an instantly-failing action cannot spin.

**Why this is separate from the arbiter (Task 6):** the arbiter throttles *state switching*. It cannot help an action that is switched *to* correctly and then returns in 0ms doing nothing — `mine_tunnel` did exactly this **60 times out of 61 (98%)**, and `recover_items` 12/17 (71%). The body loop currently records these as `achieved nothing this round`, which reads to the mind as "I tried and it didn't work" rather than "this action bailed instantly on a precondition." Fixing the feedback is what stops the loop; §4D's cooldown alone would leave a 98% no-op action in the rotation.

- [ ] **Step 1: Write the failing test**

Create `LORE-Agent/test/noop-guard.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isNoOp, noOpNote } from '../lib/planner.js';

test('isNoOp flags instant unproductive returns only', () => {
    assert.equal(isNoOp(0, false), true);
    assert.equal(isNoOp(1, false), true);
    assert.equal(isNoOp(1, true), false);      // instant but productive: a cached success
    assert.equal(isNoOp(30000, false), false); // slow and unproductive: a real failure, not a no-op
});

test('noOpNote tells the mind the action bailed on a precondition, not that it failed', () => {
    const note = noOpNote('mine_tunnel');
    assert.match(note, /mine_tunnel/);
    assert.match(note, /precondition|immediately|did not run/i);
    // It must NOT read as a normal "tried and achieved nothing" outcome.
    assert.ok(!/achieved nothing this round/.test(note));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/noop-guard.test.mjs`
Expected: FAIL — `isNoOp` / `noOpNote` are not exported from `lib/planner.js`.

- [ ] **Step 3: Implement the guard**

Add near the top of `LORE-Agent/lib/planner.js` (beside `parsePlan`, which is already exported for tests):

```js
// An action that returns in ~0ms did not execute — it bailed on an unmet precondition.
// 22% of last session's ledger records were ms<=1 (mine_tunnel 98%, recover_items 71%),
// and the body loop reported them as ordinary failures, so the mind kept re-picking them.
export function isNoOp(ms, productive) {
    return ms <= 1 && !productive;
}

export function noOpNote(action) {
    return `${action} returned immediately without running — a precondition was not met `
        + `(missing tool, no target in range, or nothing to act on). Picking it again now will `
        + `do nothing; choose a different action or satisfy the precondition first.`;
}
```

In the body loop, insert the no-op branch **before** the generic outcome branches (immediately after `const homeNow = getHome();` at ~line 173, ahead of `if (failNote)`):

```js
            const elapsedMs = Date.now() - startedAt;
            if (isNoOp(elapsedMs, productive)) {
                lastOutcome = { action: act, note: noOpNote(act) };
                console.log(`🦾 ${act} returned in ${elapsedMs}ms without running — precondition unmet.`);
                // Back off so an instantly-bailing action cannot spin the loop at full speed.
                await sleep(1500);
                futileStreak++;
            } else if (failNote) {
```
…and change the existing `if (failNote) {` line into the `} else if (failNote) {` shown above, leaving the remaining `else if` chain intact.

Reuse `elapsedMs` in the ledger record just below so the timing is measured once:
```js
            ledger.record({
                action: ledgerName,
                ms: elapsedMs,
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/noop-guard.test.mjs`
Expected: PASS (2/2).
Run: `node --test test/*.mjs`
Expected: PASS (all).

- [ ] **Step 5: Diagnose the `mine_tunnel` precondition (the 98% case)**

The guard makes the no-op *visible*; this step finds *why* it fires. Read `executeAction`'s `mine_tunnel` branch in `lib/actions.js` (~line 764) and identify the early-return that fires before any digging — the likely candidate is a missing-pickaxe or already-sealed check that returns silently.

Run the repo's own data to confirm the diagnosis rather than guessing:
```
cd LORE-Agent && node -e "
const fs=require('fs');
const lines=fs.readFileSync('memory/ledger-34.jsonl','utf8').split('\n').filter(Boolean).map(JSON.parse);
const mt=lines.filter(e=>e.action==='mine_tunnel');
console.log('mine_tunnel records:', mt.length);
console.log('ms<=1:', mt.filter(e=>e.ms<=1).length);
console.log('sample:', JSON.stringify(mt.slice(0,3),null,1));
"
```
Fix the identified early-return so it either (a) does the work, or (b) throws a descriptive `Error` — which the existing `failNote` path already surfaces to the mind properly. **Do not** leave a silent `return`.

- [ ] **Step 6: Snapshot**

Copy `lib/planner.js`, `lib/actions.js`, `test/noop-guard.test.mjs` into `sdd/task13-base/`. Run `node --test test/*.mjs` (green). Record "Task 13 complete" plus the `mine_tunnel` root cause found in Step 5.

---

## Self-Review

**1. Spec coverage** (mission brief → task):
- §1 Rename Project→LORE, Agent→LOR, update all references → **Task 1** (code) + Tasks 3/5/9/11 use `LOR` in new strings.
- §2 Dual-Core Mind (Cerebral/Brainstem split) → already present in planner.js MIND/BODY; **Tasks 6–10** formalize the deterministic Brainstem as its own module; Cerebral free-will preserved (persona untouched except name).
- §3 Chronicle (creative journal) → existing `writeDawnJournal`, retained; Telemetry Matrix JSON block + firewall → **Task 2**; wired at dawn + spawn → **Task 3**; Token Cache Flushing (≥85% over 2 days) → **Tasks 4–5**.
- §4A Unstick reflex → **Task 8**; §4B Gasp reflex (highest priority) → **Task 7**; §4C Flee reflex (creeper 5–7 + block, skeleton 15 + cover) → **Task 9**; §4D State-thrashing prevention (500ms + 10-tick) → **Task 6** arbiter *and* **Task 13** (the arbiter throttles switching; Task 13 fixes the `ms:0/ms:1` no-op executions §4D names, which a cooldown cannot address).
- §5.1 Clear memory stores → **Task 11** (archive+clear); §5.2 fresh Day-0 ledger/journal → **Task 11** reseed; §5.3 bootstrap server config + first telemetry populates Day-1 JSON → **Task 12** + Task 3 spawn bootstrap.

**2. Placeholder scan:** every code step contains complete, runnable code; every test step shows the assertions; no "TBD"/"handle edge cases"/"similar to Task N". ✓

**3. Type consistency:** matrix shape `{day, last_known_gps, actual_inventory, active_objective}` is identical in `telemetry-matrix.js`, `stagnation.js`, `reset-world.mjs`, and all tests. `createArbiter().request/current`, `createStuckDetector().sample/reset`, `needsGasp`, `reverseVector`, `classifyThreat`, `startBrainstem(bot, mind)` are used with the same signatures across Tasks 6–10. `readLatestMatrix`/`appendMatrix`/`buildMatrix` signatures match between Task 2 (definition) and Tasks 3/11 (consumers). ✓

**Known design decisions the reviewer should confirm (not defects):**
- Directory names (`LORE-Agent/`, `memory/`, `skills/`) intentionally kept; only in-file identity strings renamed (rationale in File Structure).
- `GEMMA_MODEL` env var intentionally kept (names the LLM, not the agent).
- Memory reset archives rather than hard-deletes (reversible; honors the wipe intent without destroying run history).
- The existing `lib/actions.js` `stuckRecovery` (pathfinder-timeout-driven) coexists with the brainstem's proactive 500ms unstick — they operate at different layers (per-action-goto vs continuous displacement) and both are guarded by the arbiter through the mind's intent, so they do not fight. If integration testing shows redundant recovery, consolidate in a follow-up.

**Three deviations from a literal reading of the brief — each forced by measured data, each needs a yes/no from the operator:**
1. **Task 9 keeps a generic zombie/melee flee** that §4C does not mention. Zombies are 45% of deaths; implementing §4C literally (creeper + skeleton only) would have *deleted* coverage for the largest killer. The specified creeper/skeleton rules are implemented exactly as written, on top.
2. **Task 7 gates §4B's "force positive vertical velocity" on actually being submerged, and caps it at 8s.** §4B says hold jump "until oxygen resets to max"; taken literally that recreates the `kicked for floating too long` disconnect that ended the last session. The cap and the Y-progress check are safety additions the spec does not ask for.
3. **Task 13 exists at all.** §4D attributes `ms: 0 / ms: 1` ledger thrashing to state switching and prescribes a cooldown. The ledger shows the dominant cause is actions bailing instantly on unmet preconditions (`mine_tunnel` 98% no-op) — a cooldown cannot fix that, so Task 13 addresses the root cause the cooldown would have masked.

**Not addressed by this plan (flagged, not silently dropped):** llama deaths (4, 11%) come from `hunt_food` attacking a neutral mob that retaliates; fall damage (1) and `Can't keep up` server lag (2.2s / 44-tick stalls, which will make 100ms reflex ticks fire late) have no reflex in the brief. Recommend a follow-up plan rather than scope-creeping this one.

---

## Execution Handoff

Plan complete. Choose an execution approach:

1. **Subagent-Driven (recommended)** — a fresh subagent per task with two-stage review between tasks; fastest iteration and cleanest context isolation.
2. **Inline Execution** — execute the tasks in this session with batch checkpoints for review.
