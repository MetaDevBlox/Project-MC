# META Self-Sufficiency & Mastery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the META Minecraft agent readiness drives (gear/defense), a per-action outcome ledger, and a daily experiment engine (the Lab) that invents or rewrites one skill per in-game day and adopts only what measurably beats baseline.

**Architecture:** Three new ESM modules in `LORE-Agent/lib/` (`ledger.js`, `drives.js`, `lab.js`) wired into existing hooks: the planner body loop records outcomes, a 10s drives interval injects needs and safe auto-crafts, and the existing dawn hook runs the Lab. `skills.js` gains a guarded `rewriteSkill`. Spec: `docs/superpowers/specs/2026-07-16-meta-self-sufficiency-mastery-design.md`.

**Tech Stack:** Node.js ESM (`"type": "module"`), mineflayer 4.x, Ollama (gemma4:e4b) via `lib/llm.js` with structured outputs (`format` JSON schema), `node --test` + `assert/strict` for tests.

## Global Constraints

- **NOT a git repository** (user's choice — everything lives on their PC). Skip ALL commit steps; each task ends with a verification step instead.
- All paths below are relative to `c:\Users\Joshu\OneDrive\Desktop\Project MC\LORE-Agent\` unless prefixed otherwise.
- ESM only: `import`/`export`, no `require`.
- Unit tests MUST NOT call Ollama, connect to Minecraft, or touch the real `memory/` folder (use temp dirs).
- Run tests from the `LORE-Agent` directory: `npm test` (added in Task 1).
- LLM calls happen only in `lab.js` / `skills.js` code paths that already run on the serial queue; never add LLM calls to intervals or the body loop.
- Existing code style: 4-space indent, single quotes, semicolons, emoji-prefixed console logs.

---

### Task 1: Outcome Ledger module

**Files:**
- Create: `lib/ledger.js`
- Create: `test/ledger.test.mjs`
- Modify: `package.json` (add test script)

**Interfaces:**
- Consumes: nothing (standalone).
- Produces (used by Tasks 2 & 6):
  - `initLedger(baseDir = process.cwd()): Promise<void>`
  - `setDay(day: number): void`
  - `record(entry: {action, ms, yield, damage, moved, night, productive}): Promise<void>`
  - `recordDeath(): Promise<void>` — attributes to most recent recorded action
  - `getSummary(): object`
  - `statsFor(action: string): {tries, productiveRate, yieldPerMin, damagePerTry, deaths} | null`
  - `formatForPrompt(n = 3): string`
  - `countTrials(action: string, sinceDay: number): Promise<number>`

- [ ] **Step 1: Add the test script to package.json**

In `package.json`, change the `scripts` block to:

```json
  "scripts": {
    "start": "node bot.js",
    "test": "node --test test/"
  },
```

- [ ] **Step 2: Write the failing test**

Create `test/ledger.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

import * as ledger from '../lib/ledger.js';

async function freshLedger() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meta-ledger-'));
    await fs.mkdir(path.join(dir, 'memory'), { recursive: true });
    await ledger.initLedger(dir);
    return dir;
}

test('record aggregates into statsFor', async () => {
    await freshLedger();
    ledger.setDay(0);
    await ledger.record({ action: 'gather_wood', ms: 60000, yield: 6, damage: 0, moved: true, night: false, productive: true });
    await ledger.record({ action: 'gather_wood', ms: 60000, yield: 0, damage: 4, moved: false, night: true, productive: false });
    const s = ledger.statsFor('gather_wood');
    assert.equal(s.tries, 2);
    assert.equal(s.productiveRate, 0.5);
    assert.equal(s.yieldPerMin, 3); // 6 items over 2 minutes
    assert.equal(s.damagePerTry, 2);
    assert.equal(s.deaths, 0);
});

test('statsFor returns null for unknown action', async () => {
    await freshLedger();
    assert.equal(ledger.statsFor('never_ran'), null);
});

test('recordDeath attributes to the most recent action', async () => {
    await freshLedger();
    ledger.setDay(0);
    await ledger.record({ action: 'fight', ms: 5000, yield: 0, damage: 10, moved: false, night: true, productive: false });
    await ledger.recordDeath();
    assert.equal(ledger.statsFor('fight').deaths, 1);
});

test('countTrials counts records for an action since a day', async () => {
    await freshLedger();
    ledger.setDay(0);
    await ledger.record({ action: 'skill:night_moat', ms: 1000, yield: 0, damage: 0, moved: false, night: false, productive: true });
    ledger.setDay(1);
    await ledger.record({ action: 'skill:night_moat', ms: 1000, yield: 2, damage: 0, moved: false, night: false, productive: true });
    await ledger.record({ action: 'gather_wood', ms: 1000, yield: 2, damage: 0, moved: false, night: false, productive: true });
    assert.equal(await ledger.countTrials('skill:night_moat', 0), 2);
    assert.equal(await ledger.countTrials('skill:night_moat', 1), 1);
});

test('formatForPrompt lists worst performers with >=3 tries', async () => {
    await freshLedger();
    ledger.setDay(0);
    for (let i = 0; i < 3; i++) await ledger.record({ action: 'explore', ms: 30000, yield: 0, damage: 3, moved: true, night: false, productive: false });
    for (let i = 0; i < 3; i++) await ledger.record({ action: 'mine_stone', ms: 30000, yield: 8, damage: 0, moved: false, night: false, productive: true });
    const text = ledger.formatForPrompt(1);
    assert.ok(text.includes('explore'), `worst first: ${text}`);
    assert.ok(!text.includes('mine_stone'));
});

test('formatForPrompt with no data explains itself', async () => {
    await freshLedger();
    assert.equal(ledger.formatForPrompt(3), 'No actions with enough data yet.');
});
```

- [ ] **Step 3: Run tests to verify they fail**

Run (from `LORE-Agent/`): `npm test`
Expected: FAIL — `Cannot find module '../lib/ledger.js'`

- [ ] **Step 4: Write the implementation**

Create `lib/ledger.js`:

```js
// The Outcome Ledger: persistent per-action performance metrics. Pure code, no LLM.
// This is the baseline that makes "novel AND better" a measurable claim for the Lab.

import fs from 'fs/promises';
import path from 'path';

let memoryDir = path.join(process.cwd(), 'memory');
const summaryFile = () => path.join(memoryDir, '.ledger-summary.json');

let summary = {};      // action -> { tries, productive, totalMs, totalYield, totalDamage, deaths }
let lastAction = null; // most recent recorded action, for death attribution
let currentDay = 0;

export async function initLedger(baseDir = process.cwd()) {
    memoryDir = path.join(baseDir, 'memory');
    summary = {};
    lastAction = null;
    try { summary = JSON.parse(await fs.readFile(summaryFile(), 'utf-8')); } catch { /* first run */ }
}

export function setDay(day) { currentDay = day; }

function agg(action) {
    return summary[action] ?? (summary[action] = { tries: 0, productive: 0, totalMs: 0, totalYield: 0, totalDamage: 0, deaths: 0 });
}

async function persist() {
    try { await fs.writeFile(summaryFile(), JSON.stringify(summary)); } catch { /* telemetry, not truth */ }
}

export async function record(entry) {
    lastAction = entry.action;
    const a = agg(entry.action);
    a.tries++;
    if (entry.productive) a.productive++;
    a.totalMs += entry.ms;
    a.totalYield += entry.yield;
    a.totalDamage += entry.damage;
    const line = JSON.stringify({ t: Date.now(), day: currentDay, ...entry });
    try { await fs.appendFile(path.join(memoryDir, `ledger-${currentDay}.jsonl`), line + '\n'); } catch { /* best effort */ }
    await persist();
}

export async function recordDeath() {
    if (!lastAction) return;
    agg(lastAction).deaths++;
    await persist();
}

export function getSummary() { return summary; }

export function statsFor(action) {
    const a = summary[action];
    if (!a || a.tries === 0) return null;
    return {
        tries: a.tries,
        productiveRate: a.productive / a.tries,
        yieldPerMin: a.totalMs > 0 ? a.totalYield / (a.totalMs / 60000) : 0,
        damagePerTry: a.totalDamage / a.tries,
        deaths: a.deaths
    };
}

export function formatStats(s) {
    if (!s) return 'no data';
    return `${Math.round(s.productiveRate * 100)}% productive over ${s.tries} tries, `
        + `${s.yieldPerMin.toFixed(1)} items/min, ${s.damagePerTry.toFixed(1)} dmg/try, ${s.deaths} deaths`;
}

// Compact text of the n worst performers (min 3 tries) for Lab prompts.
export function formatForPrompt(n = 3) {
    const rows = Object.keys(summary)
        .map(action => ({ action, ...statsFor(action) }))
        .filter(r => r.tries >= 3)
        .sort((x, y) => (x.productiveRate - y.productiveRate) || (y.damagePerTry - x.damagePerTry))
        .slice(0, n);
    if (!rows.length) return 'No actions with enough data yet.';
    return rows.map(r => `${r.action}: ${formatStats(r)}`).join('\n');
}

// Trials for the Lab: how many ledger records exist for an action since a given day.
export async function countTrials(action, sinceDay) {
    let count = 0;
    for (let d = sinceDay; d <= currentDay; d++) {
        try {
            const text = await fs.readFile(path.join(memoryDir, `ledger-${d}.jsonl`), 'utf-8');
            for (const line of text.split('\n')) {
                if (!line.trim()) continue;
                try { if (JSON.parse(line).action === action) count++; } catch { /* skip bad line */ }
            }
        } catch { /* no file for that day */ }
    }
    return count;
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm test`
Expected: PASS — 6 tests, 0 failures.

---

### Task 2: Wire the ledger into the body loop and death handler

**Files:**
- Modify: `lib/planner.js` (body loop, ~lines 108–150 in current file)
- Modify: `bot.js` (imports ~line 21, startup ~line 25, death handler ~line 61)

**Interfaces:**
- Consumes: Task 1's `initLedger`, `setDay`, `record`, `recordDeath`.
- Produces: ledger entries with `action` = the action name, or `skill:<name>` for `use_skill` runs (Task 6 relies on this exact naming).

- [ ] **Step 1: Import the ledger in planner.js**

In `lib/planner.js`, after the line `import { situationSignature, getHabit, recordOutcome, HABITABLE } from './habits.js';` add:

```js
import * as ledger from './ledger.js';
```

- [ ] **Step 2: Capture pre-action health and start time in the body loop**

In `bodyLoop()`, find:

```js
            const invBefore = bot.inventory.items().reduce((n, i) => n + i.count, 0);
            const posBefore = bot.entity.position.clone();
```

Replace with:

```js
            const invBefore = bot.inventory.items().reduce((n, i) => n + i.count, 0);
            const posBefore = bot.entity.position.clone();
            const healthBefore = bot.health;
            const startedAt = Date.now();
            const argsUsed = intent.args; // snapshot like act/sig: a concurrent setIntent must not relabel this run
```

- [ ] **Step 3: Record the outcome after each action**

Still in `bodyLoop()`, find:

```js
            const grew = bot.inventory.items().reduce((n, i) => n + i.count, 0) > invBefore;
```

Replace with:

```js
            const invAfter = bot.inventory.items().reduce((n, i) => n + i.count, 0);
            const grew = invAfter > invBefore;
```

Then find the end of the `lastOutcome` if/else chain (the line `lastOutcome = { action: act, note: productive ? 'made progress' : 'achieved nothing this round' };` and its closing `}`), and insert immediately after that closing brace:

```js
            const ledgerName = act === 'use_skill' && argsUsed?.name ? `skill:${argsUsed.name}` : act;
            ledger.setDay(Math.floor((bot.time?.age ?? 0) / 24000));
            ledger.record({
                action: ledgerName,
                ms: Date.now() - startedAt,
                yield: invAfter - invBefore,
                damage: Math.max(0, healthBefore - bot.health),
                moved,
                night: isNight(bot),
                productive
            }).catch(() => {});
```

- [ ] **Step 4: Wire bot.js**

In `bot.js`, after `import { initStats, recordDeath, noteLastDeath } from './lib/stats.js';` add:

```js
import { initLedger, recordDeath as ledgerRecordDeath } from './lib/ledger.js';
```

After `await initHabits();` add:

```js
await initLedger();
```

In the `bot.on('death', ...)` handler, immediately after `recordDeath(bot); // resets the survival-streak day counter` add:

```js
    ledgerRecordDeath().catch(() => {});
```

- [ ] **Step 5: Verify**

Run: `npm test`
Expected: PASS (6 tests — Task 1's suite still green).

Run: `node --input-type=module -e "await import('./lib/planner.js'); console.log('planner OK')"`
Expected: `planner OK` (no import/syntax errors).

---

### Task 3: Gear crafting, armor equipping, braver cornered reflex

**Files:**
- Modify: `lib/actions.js` (helpers after `plankCount` ~line 41; `craftTools` before its final `if (!progressed)` line ~475; new `equipArmor` export after `tryEat`)
- Modify: `lib/reflex.js` (cornered-fight condition ~line 27)
- Modify: `bot.js` (spawn hook)
- Create: `test/equip.test.mjs`

**Interfaces:**
- Consumes: existing `invItem`, `invCount`, `plankCount`, `craftItem` in actions.js.
- Produces (Task 4 relies on these): `armorOwnedCount(bot): number` and `equipArmor(bot): Promise<void>` exported from `lib/actions.js`.

- [ ] **Step 1: Write the failing test**

Create `test/equip.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { equipArmor, armorOwnedCount } from '../lib/actions.js';

function mockBot(items, slots = []) {
    return {
        inventory: { items: () => items, slots },
        equip: async function (item, dest) { this._equipped.push([item.name, dest]); },
        _equipped: []
    };
}

test('equipArmor equips owned pieces to their slots and shield off-hand', async () => {
    const bot = mockBot([
        { name: 'iron_helmet' }, { name: 'leather_boots' }, { name: 'shield' }, { name: 'oak_log' }
    ]);
    await equipArmor(bot);
    assert.deepEqual(bot._equipped, [
        ['iron_helmet', 'head'],
        ['leather_boots', 'feet'],
        ['shield', 'off-hand']
    ]);
});

test('equipArmor is a no-op with nothing equippable', async () => {
    const bot = mockBot([{ name: 'dirt' }]);
    await equipArmor(bot);
    assert.deepEqual(bot._equipped, []);
});

test('armorOwnedCount counts pieces across the whole window including worn slots', () => {
    const bot = mockBot([], [null, { name: 'iron_chestplate' }, { name: 'stone_sword' }, { name: 'leather_helmet' }]);
    assert.equal(armorOwnedCount(bot), 2);
});

test('equipArmor never downgrades a worn piece', async () => {
    const slots = []; slots[8] = { name: 'iron_boots' };
    const bot = mockBot([{ name: 'leather_boots' }], slots);
    await equipArmor(bot);
    assert.deepEqual(bot._equipped, []);
});

test('equipArmor upgrades a worn piece when a better one is carried', async () => {
    const slots = []; slots[8] = { name: 'leather_boots' };
    const bot = mockBot([{ name: 'iron_boots' }], slots);
    await equipArmor(bot);
    assert.deepEqual(bot._equipped, [['iron_boots', 'feet']]);
});
```

- [ ] **Step 2: Run tests to verify the new ones fail**

Run: `npm test`
Expected: FAIL — `equipArmor` / `armorOwnedCount` not exported.

- [ ] **Step 3: Add helpers to actions.js**

In `lib/actions.js`, after the `plankCount` function (ends ~line 41), add:

```js
const ARMOR_SUFFIXES = ['_helmet', '_chestplate', '_leggings', '_boots'];

// Distinct armor piece types owned anywhere in the inventory window (worn or carried).
// Distinct-by-name is deliberate: two helmets do not make the bot better protected.
export function armorOwnedCount(bot) {
    const names = new Set();
    for (const s of bot.inventory.slots) {
        if (s && ARMOR_SUFFIXES.some(x => s.name.endsWith(x))) names.add(s.name);
    }
    for (const i of bot.inventory.items()) {
        if (ARMOR_SUFFIXES.some(x => i.name.endsWith(x))) names.add(i.name);
    }
    return names.size;
}

function ownsArmorSlot(bot, suffix) {
    return bot.inventory.slots.some(s => s && s.name.endsWith(suffix))
        || !!invItem(bot, i => i.name.endsWith(suffix));
}
```

- [ ] **Step 4: Add equipArmor to actions.js**

After the `tryEat` function's closing brace, add:

```js
// Wear the best of what we own: armor to its slots, shield to the off-hand.
// Quality-ranked so a picked-up inferior duplicate never replaces worn gear.
const ARMOR_RANK = ['leather', 'golden', 'chainmail', 'iron', 'diamond', 'netherite'];
function armorRank(name) {
    return ARMOR_RANK.findIndex(m => name.startsWith(m)); // -1 (unknown) ranks worst
}

export async function equipArmor(bot) {
    for (const [suffix, dest, slotIdx] of [['_helmet', 'head', 5], ['_chestplate', 'torso', 6], ['_leggings', 'legs', 7], ['_boots', 'feet', 8]]) {
        const candidates = bot.inventory.items().filter(i => i.name.endsWith(suffix));
        if (!candidates.length) continue;
        const best = candidates.reduce((a, b) => armorRank(b.name) > armorRank(a.name) ? b : a);
        const worn = bot.inventory.slots[slotIdx];
        if (worn && armorRank(worn.name) >= armorRank(best.name)) continue;
        try { await bot.equip(best, dest); } catch { /* slot occupied or item gone */ }
    }
    const shield = invItem(bot, i => i.name === 'shield');
    if (shield) { try { await bot.equip(shield, 'off-hand'); } catch { /* ignore */ } }
}
```

- [ ] **Step 5: Extend craftTools with defense gear**

In `craftTools` (`lib/actions.js`), find:

```js
    if (!progressed) console.log('🔨 Nothing craftable — need more logs, cobblestone, or iron.');
    return progressed;
```

Replace with:

```js
    // Defense gear: shield first (cheapest), then armor piece-by-piece as materials allow.
    if (!invItem(bot, i => i.name === 'shield') && invCount(bot, 'iron_ingot') >= 1 && plankCount(bot) >= 6) {
        if (await craftItem(bot, 'shield', 1, true)) progressed = true;
    }
    for (const [piece, ingots] of [['iron_helmet', 5], ['iron_chestplate', 8], ['iron_leggings', 7], ['iron_boots', 4]]) {
        const suffix = piece.slice(piece.indexOf('_'));
        if (!ownsArmorSlot(bot, suffix) && invCount(bot, 'iron_ingot') >= ingots) {
            if (await craftItem(bot, piece, 1, true)) progressed = true;
        }
    }
    for (const [piece, hides] of [['leather_helmet', 5], ['leather_chestplate', 8], ['leather_leggings', 7], ['leather_boots', 4]]) {
        const suffix = piece.slice(piece.indexOf('_'));
        if (!ownsArmorSlot(bot, suffix) && invCount(bot, 'leather') >= hides) {
            if (await craftItem(bot, piece, 1, true)) progressed = true;
        }
    }
    if (progressed) await equipArmor(bot).catch(() => {});
    if (!progressed) console.log('🔨 Nothing craftable — need more logs, cobblestone, or iron.');
    return progressed;
```

- [ ] **Step 6: Braver cornered reflex**

In `lib/reflex.js`, find:

```js
        if (threat.name !== 'creeper' && bot.health > 12 && dist < 3.5
            && invItem(bot, i => i.name.endsWith('_sword')) && bot.pvp && !bot.pvp.target) {
```

Replace with:

```js
        // Armor buys courage: fight back at lower health when 2+ pieces are worn.
        const wornArmor = bot.inventory.slots.slice(5, 9).filter(Boolean).length;
        if (threat.name !== 'creeper' && (bot.health > 12 || (wornArmor >= 2 && bot.health > 8)) && dist < 3.5
            && invItem(bot, i => i.name.endsWith('_sword')) && bot.pvp && !bot.pvp.target) {
```

- [ ] **Step 7: Equip armor on spawn**

In `bot.js`, add to the import from actions… there is none yet, so after `import { initLedger, recordDeath as ledgerRecordDeath } from './lib/ledger.js';` add:

```js
import { equipArmor } from './lib/actions.js';
```

After the existing `bot.on('spawn', () => { bot.pathfinder.setMovements(new Movements(bot)); });` add:

```js
bot.on('spawn', () => { equipArmor(bot).catch(() => {}); });
```

- [ ] **Step 8: Verify**

Run: `npm test`
Expected: PASS — all tests including the 3 new equip tests.

Run: `node --input-type=module -e "await import('./lib/actions.js'); await import('./lib/reflex.js'); console.log('OK')"`
Expected: `OK`

---

### Task 4: Readiness Drives

**Files:**
- Create: `lib/drives.js`
- Create: `test/drives.test.mjs`
- Modify: `lib/planner.js` (statePrompt + return value)
- Modify: `bot.js` (start drives)

**Interfaces:**
- Consumes: `EDIBLE`, `isPlaceable`, `invItem`, `invCount`, `armorOwnedCount` from actions.js; `nearestHostile` from telemetry.js; `getHome` from stats.js; `mind.setIntent(action, args, sig)` and `mind.getIntent(): string` from planner.
- Produces (Task 6 relies on these): `computeNeeds(bot): {needs: string[], green: boolean, closable: boolean}`, `topNeeds(): string[]`, `allGreen(): boolean`, `startDrives(bot, mind): void` from `lib/drives.js`.

- [ ] **Step 1: Write the failing test**

Create `test/drives.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { computeNeeds } from '../lib/drives.js';

function mockBot(items) {
    return {
        inventory: { items: () => items, slots: [] },
        findBlock: () => null,
        entity: { position: { distanceTo: () => 999 } },
        health: 20
    };
}

test('naked bot: all core standards unmet, not green', () => {
    const r = computeNeeds(mockBot([]));
    assert.equal(r.green, false);
    assert.ok(r.needs.some(n => n.includes('SWORD')));
    assert.ok(r.needs.some(n => n.includes('food')));
    assert.ok(r.needs.some(n => n.includes('blocks')));
});

test('sword+food+blocks: green even without armor/bed/shield', () => {
    const items = [
        { name: 'stone_sword', count: 1 },
        { name: 'bread', count: 8 },
        { name: 'cobblestone', count: 20 }
    ];
    const r = computeNeeds(mockBot(items));
    assert.equal(r.green, true);
    assert.ok(r.needs.length > 0); // armor, bed, shield still listed
});

test('weapon gap is closable with logs in hand', () => {
    const r = computeNeeds(mockBot([{ name: 'oak_log', count: 4 }]));
    assert.equal(r.closable, true);
});

test('food gap is never auto-closable (needs hunting)', () => {
    const items = [
        { name: 'stone_sword', count: 1 },
        { name: 'cobblestone', count: 20 }
    ];
    const r = computeNeeds(mockBot(items));
    assert.equal(r.green, false);        // food missing
    assert.equal(r.closable, false);     // nothing craftable closes it
});

test('shield gap closable with iron and planks', () => {
    const items = [
        { name: 'stone_sword', count: 1 }, { name: 'bread', count: 8 },
        { name: 'cobblestone', count: 20 }, { name: 'iron_ingot', count: 1 },
        { name: 'oak_planks', count: 6 },
        { name: 'iron_helmet', count: 1 }, { name: 'iron_chestplate', count: 1 },
        { name: 'white_bed', count: 1 }
    ];
    const r = computeNeeds(mockBot(items));
    assert.equal(r.green, true);
    assert.equal(r.closable, true);      // shield is the only gap and it's craftable
    assert.ok(r.needs.every(n => n.includes('shield')));
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: FAIL — `Cannot find module '../lib/drives.js'`

- [ ] **Step 3: Write the implementation**

Create `lib/drives.js`:

```js
// Readiness Drives: the agent's standing desire to be prepared. Code-only standards
// checked every 10s — gaps become "Need:" lines in the mind's prompt, and gaps that
// are closable by crafting alone trigger craft_tools directly when it's safe.
// Never overrides combat, flight, or emergencies.

import { nearestHostile } from './telemetry.js';
import { EDIBLE, isPlaceable, invItem, invCount, armorOwnedCount } from './actions.js';
import { getHome } from './stats.js';

const TICK_MS = 10000;
const AUTO_ACT_COOLDOWN_MS = 60000;
// Mirrors planner.js FALLBACK_OK plus idle: the only states drives may interrupt.
const INTERRUPTIBLE = new Set(['idle', 'gather_wood', 'mine_stone', 'mine_iron',
    'mine_tunnel', 'explore', 'hunt_food']);

function edibleCount(bot) {
    return bot.inventory.items().filter(i => EDIBLE.includes(i.name)).reduce((n, i) => n + i.count, 0);
}
function placeableCount(bot) {
    return bot.inventory.items().filter(i => isPlaceable(i.name)).reduce((n, i) => n + i.count, 0);
}
function woolCount(bot) {
    return bot.inventory.items().filter(i => i.name.endsWith('_wool')).reduce((n, i) => n + i.count, 0);
}
// Planks in hand plus planks craftable from held logs (1 log -> 4 planks).
function plankishCount(bot) {
    return bot.inventory.items().reduce((n, i) =>
        n + (i.name.endsWith('_planks') ? i.count : i.name.endsWith('_log') ? i.count * 4 : 0), 0);
}
function bedNearHome(bot) {
    const home = getHome();
    if (!home) return false;
    try {
        return !!bot.findBlock({ point: home, matching: b => b && b.name.endsWith('_bed'), maxDistance: 8 });
    } catch { return false; }
}

// Ordered by priority. met() = satisfied; canCloseNow() = closable by crafting alone
// with materials already held (craft_tools knows the recipes).
const STANDARDS = [
    {
        id: 'weapon',
        met: b => !!invItem(b, i => i.name.endsWith('_sword')),
        needLine: 'Need: NO SWORD — craft_tools makes one from wood or cobblestone.',
        canCloseNow: b => plankishCount(b) >= 4 || (invCount(b, 'cobblestone') >= 2 && plankishCount(b) >= 2)
    },
    {
        id: 'food',
        met: b => edibleCount(b) >= 8,
        needLine: 'Need: food stock low (under 8 portions) — hunt_food while it is safe.',
        canCloseNow: () => false
    },
    {
        id: 'blocks',
        met: b => placeableCount(b) >= 16,
        needLine: 'Need: building blocks low (under 16) — gather_wood or mine_stone.',
        canCloseNow: () => false
    },
    {
        id: 'armor',
        met: b => armorOwnedCount(b) >= 2,
        needLine: 'Need: armor — craft_tools forges iron or leather pieces when materials allow.',
        canCloseNow: b => invCount(b, 'iron_ingot') >= 4 || invCount(b, 'leather') >= 4
    },
    {
        id: 'bed',
        met: b => bedNearHome(b) || !!invItem(b, i => i.name.endsWith('_bed')),
        needLine: 'Need: a bed for home — wool from sheep (hunt_food) plus planks, then craft_tools.',
        canCloseNow: b => woolCount(b) >= 3 && plankishCount(b) >= 3
    },
    {
        id: 'shield',
        met: b => !!invItem(b, i => i.name === 'shield') || b.inventory.slots.some(s => s && s.name === 'shield'),
        needLine: 'Need: a shield — craft_tools (1 iron ingot + 6 planks).',
        canCloseNow: b => invCount(b, 'iron_ingot') >= 1 && plankishCount(b) >= 6
    }
];

const CORE = new Set(['weapon', 'food', 'blocks']);

let cached = { needs: [], green: false, closable: false };

// Pure evaluation of all standards — exported for tests.
export function computeNeeds(bot) {
    const unmet = STANDARDS.filter(s => { try { return !s.met(bot); } catch { return true; } });
    return {
        needs: unmet.map(s => s.needLine),
        green: !unmet.some(s => CORE.has(s.id)),
        closable: unmet.some(s => { try { return s.canCloseNow(bot); } catch { return false; } })
    };
}

export function topNeeds() { return cached.needs.slice(0, 3); }
export function allGreen() { return cached.green; }

export function startDrives(bot, mind) {
    let lastAutoAct = 0;
    // Evaluate immediately at spawn: the pre-tick default is empty needs, and the
    // first prompts must never claim readiness while a fresh (naked) spawn waits
    // out the first 10s tick.
    bot.on('spawn', () => {
        try { cached = computeNeeds(bot); } catch { /* world not ready yet */ }
    });
    setInterval(() => {
        if (!bot.entity) return;
        cached = computeNeeds(bot);
        // Safe auto-act: close a craftable gap without bothering the mind.
        if (!cached.closable) return;
        if (nearestHostile(bot, 16)) return;
        if (bot.health < 14) return;
        if (!INTERRUPTIBLE.has(mind.getIntent())) return;
        if (Date.now() - lastAutoAct < AUTO_ACT_COOLDOWN_MS) return;
        lastAutoAct = Date.now();
        console.log('🛡️ Drive: a readiness gap is closable right now — crafting.');
        mind.setIntent('craft_tools', {}, null);
    }, TICK_MS);
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test`
Expected: PASS — all suites including 5 drives tests.

- [ ] **Step 5: Expose getIntent from the planner and inject Readiness into the prompt**

In `lib/planner.js`:

(a) After the `import * as ledger from './ledger.js';` line add:

```js
import { topNeeds } from './drives.js';
```

(b) Find the return statement at the bottom of `startPlanner`:

```js
    return { setIntent };
```

Replace with:

```js
    return { setIntent, getIntent: () => intent.action };
```

(c) In the statePrompt template, find the line starting with `Placeable Blocks Carried:` and add immediately after it (new line in the template):

```
Readiness: ${topNeeds().length ? 'GAPS —\n' + topNeeds().join('\n') : 'all survival standards met — good time for ambitious work'}
```

- [ ] **Step 6: Start drives in bot.js**

In `bot.js`:

(a) After `import { equipArmor } from './lib/actions.js';` add:

```js
import { startDrives } from './lib/drives.js';
```

(b) After `startReflexes(bot, mind);` add:

```js
startDrives(bot, mind);
```

- [ ] **Step 7: Verify**

Run: `npm test`
Expected: PASS.

Run: `node --input-type=module -e "await import('./lib/planner.js'); await import('./lib/drives.js'); console.log('OK')"`
Expected: `OK`

---

### Task 5: Skill-source guard and guarded rewriteSkill

**Files:**
- Modify: `lib/skills.js`
- Create: `test/skillguard.test.mjs`

**Interfaces:**
- Consumes: existing `skillPath`, `extractCode`, `runSkill`, `API_DOCS`, `MAX_DEBUG_ATTEMPTS`, `SKILLS_DIR` in skills.js.
- Produces (Task 6 relies on these): `checkSkillSource(code): string | null`, `rewriteSkill(name, improvementGoal, ctx, statsText): Promise<boolean>`, `deleteSkill(name): Promise<void>`, `restoreLatestBackup(name): Promise<boolean>` exported from `lib/skills.js`.

- [ ] **Step 1: Write the failing test**

Create `test/skillguard.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { checkSkillSource } from '../lib/skills.js';

test('compliant skill code passes', () => {
    const code = `export default async function run(ctx) {
    const { bot, helpers } = ctx;
    const tree = helpers.findBlockByName('oak_log', 32);
    if (tree) await helpers.digAndCollect(tree.position);
}`;
    assert.equal(checkSkillSource(code), null);
});

test('each banned pattern is rejected', () => {
    for (const bad of [
        'const fs = require("fs");',
        'require ("fs");',
        'import fs from "fs";',
        'const m = await import("node:fs");',
        'process.exit(1);',
        'process["exit"](1);',
        'child_process.execSync("dir");',
        'fs.unlinkSync("x");',
        'fs["unlinkSync"]("x");'
    ]) {
        assert.notEqual(checkSkillSource(bad), null, `should reject: ${bad}`);
    }
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: FAIL — `checkSkillSource` is not exported.

- [ ] **Step 3: Implement checkSkillSource and apply it in writeSkill**

In `lib/skills.js`, after the `extractCode` function add:

```js
// Static guard: generated code may only use the ctx API — no module system,
// no process, no filesystem. Violations count as failed attempts.
const BANNED_PATTERNS = [
    [/\brequire\s*\(/, 'require()'],
    [/\bimport\b/, 'import'],             // static, dynamic import(), and import.meta
    [/\bprocess\s*[.\[]/, 'process.*'],   // dot or bracket access
    [/child_process/, 'child_process'],
    [/\bfs\s*[.\[]/, 'fs.*']              // dot or bracket access
];

export function checkSkillSource(code) {
    for (const [re, label] of BANNED_PATTERNS) {
        if (re.test(code)) return label;
    }
    return null;
}
```

In `writeSkill`, find:

```js
        const code = extractCode(raw);
        if (!code.includes('export default')) {
            lastCode = code;
            lastError = 'Code must be an ES module with "export default async function run(ctx)"';
            continue;
        }
```

Add immediately after that block:

```js
        const banned = checkSkillSource(code);
        if (banned) {
            lastCode = code;
            lastError = `Forbidden code (${banned}) — use ONLY the ctx API described in the instructions.`;
            continue;
        }
```

- [ ] **Step 4: Implement rewriteSkill, deleteSkill, restoreLatestBackup**

At the end of `lib/skills.js` add:

```js
export async function deleteSkill(name) {
    await fs.unlink(skillPath(name)).catch(() => {});
}

const BACKUP_DIR = path.join(SKILLS_DIR, '.backups');

export async function restoreLatestBackup(name) {
    const base = path.basename(skillPath(name), '.js');
    try {
        const files = (await fs.readdir(BACKUP_DIR)).filter(f => f.startsWith(`${base}-`)).sort();
        if (!files.length) return false;
        await fs.copyFile(path.join(BACKUP_DIR, files[files.length - 1]), skillPath(name));
        console.log(`🧠 Restored '${name}' from backup.`);
        return true;
    } catch { return false; }
}

// Rewrite ONE existing generated skill, informed by its measured performance.
// The current version is backed up first and restored if every attempt fails —
// a working skill can never be lost to a bad rewrite.
export async function rewriteSkill(name, improvementGoal, ctx, statsText) {
    const file = skillPath(name);
    let original;
    try { original = await fs.readFile(file, 'utf-8'); } catch {
        console.log(`🧠 Cannot rewrite '${name}' — no such skill.`);
        return false;
    }
    await fs.mkdir(BACKUP_DIR, { recursive: true });
    await fs.writeFile(path.join(BACKUP_DIR, `${path.basename(file, '.js')}-${Date.now()}.js`), original);

    let lastCode = original;
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_DEBUG_ATTEMPTS; attempt++) {
        const user = `Improve an existing Minecraft bot skill named "${name}".
Improvement goal: ${improvementGoal}
Measured performance of the current version: ${statsText || 'no data yet'}

CURRENT CODE:
${lastCode}
${lastError ? `\nYOUR LAST REWRITE FAILED WITH:\n${lastError}\n` : ''}
${API_DOCS}

Reply with ONLY a javascript code block containing the complete improved skill file.`;

        const raw = await llm.chat({
            system: 'You are an expert mineflayer bot programmer. You write small, robust, self-contained skill modules.',
            user,
            maxTokens: 700
        });
        const code = extractCode(raw);
        if (!code.includes('export default')) {
            lastCode = code;
            lastError = 'Code must be an ES module with "export default async function run(ctx)"';
            continue;
        }
        const banned = checkSkillSource(code);
        if (banned) {
            lastCode = code;
            lastError = `Forbidden code (${banned}) — use ONLY the ctx API described in the instructions.`;
            continue;
        }
        await fs.writeFile(file, code);
        try {
            await runSkill(name, ctx);
            console.log(`🧠 Skill '${name}' rewrite verified (attempt ${attempt}).`);
            return true;
        } catch (err) {
            lastCode = code;
            lastError = (err.stack || err.message || String(err)).split('\n').slice(0, 6).join('\n');
            console.log(`🧠 Rewrite of '${name}' attempt ${attempt} failed: ${err.message}`);
        }
    }
    await fs.writeFile(file, original);
    console.log(`🧠 Every rewrite of '${name}' failed — original restored.`);
    return false;
}
```

- [ ] **Step 5: Verify**

Run: `npm test`
Expected: PASS — all suites including the 2 skill-guard tests.

Run: `node --input-type=module -e "await import('./lib/skills.js'); console.log('OK')"`
Expected: `OK`

---

### Task 6: The Lab

**Files:**
- Create: `lib/lab.js`
- Create: `test/lab.test.mjs`
- Modify: `lib/planner.js` (dawn hook + experiment prompt line)
- Modify: `bot.js` (init)

**Interfaces:**
- Consumes: Task 1 `ledger.formatForPrompt/statsFor/countTrials/formatStats`; Task 4 `allGreen()`; Task 5 `rewriteSkill/deleteSkill/restoreLatestBackup/checkSkillSource`; existing `writeSkill`, `listSkills`, `logBreakthrough`, `isNight`, `isSealedIn`, `getLastDeath`, `buildSkillContext(bot)` (exported from actions.js), `llm.chat({format})`.
- Produces: `initLab(): Promise<void>`, `dawnReview(bot, ctx, today): Promise<void>`, `experimentPromptLine(bot): string | null`, `decideVerdict(stats, trials, llmVerdict): 'adopt'|'reject'` from `lib/lab.js`.

- [ ] **Step 1: Write the failing test**

Create `test/lab.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { decideVerdict, normalizeKind } from '../lib/lab.js';

const goodStats = { tries: 3, productiveRate: 0.66, yieldPerMin: 4, damagePerTry: 0.5, deaths: 0 };

test('adopt requires LLM approval AND floors met', () => {
    assert.equal(decideVerdict(goodStats, 3, 'adopt'), 'adopt');
    assert.equal(decideVerdict(goodStats, 3, 'reject'), 'reject');
});

test('never adopt with zero trials', () => {
    assert.equal(decideVerdict(goodStats, 0, 'adopt'), 'reject');
});

test('never adopt with no stats', () => {
    assert.equal(decideVerdict(null, 3, 'adopt'), 'reject');
});

test('never adopt an experiment that never worked once', () => {
    const neverWorked = { ...goodStats, productiveRate: 0 };
    assert.equal(decideVerdict(neverWorked, 3, 'adopt'), 'reject');
});

test('normalizeKind converts colliding skill_new to skill_rewrite', () => {
    assert.equal(normalizeKind('skill_new', 'night_moat', ['night_moat']), 'skill_rewrite');
});

test('normalizeKind converts phantom skill_rewrite to skill_new', () => {
    assert.equal(normalizeKind('skill_rewrite', 'never_written', ['night_moat']), 'skill_new');
});

test('normalizeKind passes valid kinds through unchanged', () => {
    assert.equal(normalizeKind('skill_new', 'fresh_idea', ['night_moat']), 'skill_new');
    assert.equal(normalizeKind('skill_rewrite', 'night_moat', ['night_moat']), 'skill_rewrite');
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: FAIL — `Cannot find module '../lib/lab.js'`

- [ ] **Step 3: Write the implementation**

Create `lib/lab.js`:

```js
// The Lab: one deliberate experiment per in-game day. At dawn it reads the ledger,
// proposes a hypothesis (a NEW skill, or a rewrite of ONE existing generated skill),
// tracks trials, and adopts only what measurably beats the baseline. Adopted
// experiments become breakthrough memories — the emergent-novelty record.

import fs from 'fs/promises';
import path from 'path';
import * as llm from './llm.js';
import * as ledger from './ledger.js';
import { listSkills, writeSkill, rewriteSkill, deleteSkill, restoreLatestBackup } from './skills.js';
import { logBreakthrough } from './memory.js';
import { allGreen } from './drives.js';
import { isNight } from './telemetry.js';
import { isSealedIn } from './actions.js';
import { getLastDeath } from './stats.js';

const LAB_FILE = path.join(process.cwd(), 'memory', '.lab.json');
const MAX_TRIALS = 3;
const MAX_AGE_DAYS = 2;

let lab = { phase: 'idle' };

export async function initLab() {
    try { lab = JSON.parse(await fs.readFile(LAB_FILE, 'utf-8')); } catch { lab = { phase: 'idle' }; }
}

async function save() {
    try { await fs.writeFile(LAB_FILE, JSON.stringify(lab)); } catch { /* best effort */ }
}

const HYPOTHESIS_SCHEMA = {
    type: 'object',
    properties: {
        hypothesis: { type: 'string' },
        kind: { type: 'string', enum: ['skill_new', 'skill_rewrite'] },
        name: { type: 'string' },
        goal: { type: 'string' },
        baselineAction: { type: 'string' }
    },
    required: ['hypothesis', 'kind', 'name', 'goal', 'baselineAction']
};

const VERDICT_SCHEMA = {
    type: 'object',
    properties: {
        verdict: { type: 'string', enum: ['adopt', 'reject'] },
        reason: { type: 'string' }
    },
    required: ['verdict', 'reason']
};

// Pure adopt/reject floors — exported for tests. The LLM may only adopt what
// actually ran and worked at least once; everything else is rejected regardless
// of its opinion.
export function decideVerdict(stats, trials, llmVerdict) {
    if (!stats || trials < 1 || stats.productiveRate <= 0) return 'reject';
    return llmVerdict === 'adopt' ? 'adopt' : 'reject';
}

// Pure kind normalization — exported for tests. A "rewrite" of a skill that doesn't
// exist is really a new skill; a "new" skill whose name already exists is really a
// rewrite (and MUST route through rewriteSkill's backup, or a failed generation
// would delete the existing working skill via writeSkill's cleanup unlink).
export function normalizeKind(kind, name, skills) {
    if (kind === 'skill_rewrite' && !skills.includes(name)) return 'skill_new';
    if (kind === 'skill_new' && skills.includes(name)) return 'skill_rewrite';
    return kind;
}

// The advertisement the mind sees — only when gear standards are green and it's safe.
export function experimentPromptLine(bot) {
    if (lab.phase !== 'active') return null;
    if (!allGreen()) return null;
    if (isNight(bot) && !isSealedIn(bot)) return null;
    return `Experiment in progress: use_skill ${lab.name} when conditions feel safe — `
        + `hypothesis: ${lab.hypothesis} (trial ${lab.trials ?? 0}/${MAX_TRIALS})`;
}

export async function dawnReview(bot, ctx, today) {
    try {
        if (lab.phase === 'active') await judge(today);
        else await propose(ctx, today);
    } catch (err) {
        console.log('🧪 Lab error — resetting to idle:', err.message);
        lab = { phase: 'idle' };
        await save();
    }
}

async function propose(ctx, today) {
    const skills = await listSkills();
    const lastDeath = getLastDeath();
    const user = `You are reviewing your own performance data to design ONE experiment for today.

--- WORST-PERFORMING ACTIONS (your ledger) ---
${ledger.formatForPrompt(3)}

--- YOUR EXISTING LEARNED SKILLS ---
${skills.length ? skills.join(', ') : 'none yet'}
${lastDeath ? `\n--- MOST RECENT DEATH ---\nAt X:${lastDeath.x} Y:${lastDeath.y} Z:${lastDeath.z}: ${lastDeath.cause || 'unknown'}` : ''}

Propose ONE experiment as JSON:
- kind "skill_new": invent a NEW tactic as a skill (snake_case name NOT in the skill list)
- kind "skill_rewrite": improve ONE existing skill from the list above (name must match exactly)
- hypothesis: one sentence — what you believe will improve, and why
- goal: one clear sentence describing exactly what the skill should do
- baselineAction: the exact ledger name of the action this should beat`;

    const raw = await llm.chat({
        system: 'You are an experimental survival strategist for an autonomous Minecraft agent.',
        user, maxTokens: 300, format: HYPOTHESIS_SCHEMA
    });
    let h;
    try { h = JSON.parse(raw); } catch {
        console.log('🧪 Unparseable hypothesis — skipping today.');
        return;
    }
    const kind = normalizeKind(h.kind, h.name, skills);
    console.log(`🧪 Experiment hypothesis (${kind} "${h.name}"): ${h.hypothesis}`);
    const ok = kind === 'skill_rewrite'
        ? await rewriteSkill(h.name, h.goal, ctx, ledger.formatStats(ledger.statsFor(`skill:${h.name}`)))
        : await writeSkill(h.name, h.goal, ctx);
    if (!ok) {
        console.log('🧪 Skill generation failed — experiment abandoned for today.');
        return;
    }
    lab = {
        phase: 'active', kind, name: h.name, hypothesis: h.hypothesis,
        baselineAction: h.baselineAction, baseline: ledger.statsFor(h.baselineAction),
        startedDay: today, trials: 0
    };
    await save();
    console.log(`🧪 Experiment ACTIVE: ${lab.name} vs baseline ${lab.baselineAction}.`);
}

async function judge(today) {
    const trials = await ledger.countTrials(`skill:${lab.name}`, lab.startedDay);
    lab.trials = trials;
    const age = today - lab.startedDay;
    if (trials < MAX_TRIALS && age < MAX_AGE_DAYS) {
        await save(); // still collecting data
        return;
    }
    const stats = ledger.statsFor(`skill:${lab.name}`);
    let llmVerdict = 'reject';
    let reason = 'experiment never ran productively';
    if (stats && trials >= 1 && stats.productiveRate > 0) {
        const raw = await llm.chat({
            system: 'You judge experiments with numbers, not hope.',
            user: `Experiment "${lab.name}" — hypothesis: ${lab.hypothesis}
Baseline (${lab.baselineAction}): ${ledger.formatStats(lab.baseline)}
Experiment results over ${trials} trial(s): ${ledger.formatStats(stats)}
Adopt only if the experiment measurably beats the baseline. Reply as JSON.`,
            maxTokens: 150, format: VERDICT_SCHEMA
        });
        try { ({ verdict: llmVerdict, reason } = JSON.parse(raw)); } catch {
            llmVerdict = 'reject'; reason = 'unparseable verdict';
        }
    }
    const final = decideVerdict(stats, trials, llmVerdict);
    if (final === 'adopt') {
        console.log(`🧪 EXPERIMENT ADOPTED: ${lab.name} — ${reason}`);
        await logBreakthrough(`experiment-${lab.name}`,
            `## 🏆 Breakthrough: experiment "${lab.name}" adopted\nHypothesis: ${lab.hypothesis}\n`
            + `Baseline (${lab.baselineAction}): ${ledger.formatStats(lab.baseline)}\n`
            + `Results: ${ledger.formatStats(stats)}\nVerdict: ${reason}`);
    } else {
        console.log(`🧪 Experiment rejected: ${lab.name} — ${reason}`);
        if (lab.kind === 'skill_rewrite') await restoreLatestBackup(lab.name);
        else await deleteSkill(lab.name);
    }
    await fs.writeFile(path.join(process.cwd(), 'memory', `experiment_${lab.name}.md`),
        `## 🧪 Experiment: ${lab.name} (${final})\nHypothesis: ${lab.hypothesis}\nTrials: ${trials}\n`
        + `Baseline (${lab.baselineAction}): ${ledger.formatStats(lab.baseline)}\n`
        + `Results: ${ledger.formatStats(stats)}\nWhy: ${reason}`).catch(() => {});
    lab = { phase: 'idle' };
    await save();
}
```

**Note:** `ledger.formatStats` must be exported from Task 1's `lib/ledger.js` (it is — see Task 1 Step 4).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test`
Expected: PASS — all suites including the 4 lab tests.

- [ ] **Step 5: Wire the Lab into planner.js**

In `lib/planner.js`:

(a) After `import { topNeeds } from './drives.js';` add:

```js
import { dawnReview, experimentPromptLine } from './lab.js';
```

(b) Extend the actions import — find:

```js
import { VALID_ACTIONS, executeAction, isSealedIn, isPlaceable, invItem, shelterState } from './actions.js';
```

Replace with:

```js
import { VALID_ACTIONS, executeAction, isSealedIn, isPlaceable, invItem, shelterState, buildSkillContext } from './actions.js';
```

(c) Find the dawn block:

```js
                if (dayNumber > lastJournalDay) {
                    lastJournalDay = dayNumber;
                    writeDawnJournal(bot, systemPrompt).catch(err => console.log('📓 Journal failed:', err.message));
                }
```

Replace with:

```js
                if (dayNumber > lastJournalDay) {
                    lastJournalDay = dayNumber;
                    writeDawnJournal(bot, systemPrompt).catch(err => console.log('📓 Journal failed:', err.message));
                    dawnReview(bot, buildSkillContext(bot), dayNumber).catch(err => console.log('🧪 Lab failed:', err.message));
                }
```

(d) Add the experiment line to the prompt. Before the `const statePrompt = \`` line, add:

```js
                const expLine = experimentPromptLine(bot);
```

Then in the statePrompt template, find the line containing `Your Current Personal Goal:` and append to the end of that template line (before `${deathNote}`):

change

```
Your Current Personal Goal: ${status.currentGoal || 'none chosen yet — pick one that excites you'}${deathNote}
```

to

```
Your Current Personal Goal: ${status.currentGoal || 'none chosen yet — pick one that excites you'}${expLine ? `\n${expLine}` : ''}${deathNote}
```

- [ ] **Step 6: Init the Lab in bot.js**

In `bot.js`:

(a) After `import { startDrives } from './lib/drives.js';` add:

```js
import { initLab } from './lib/lab.js';
```

(b) After `await initLedger();` add:

```js
await initLab();
```

- [ ] **Step 7: Verify**

Run: `npm test`
Expected: PASS — full suite.

Run: `node --input-type=module -e "await import('./lib/lab.js'); await import('./lib/planner.js'); console.log('OK')"`
Expected: `OK`

---

### Task 7: Full-system verification

**Files:**
- No new files. Verification only.

- [ ] **Step 1: Full unit suite**

Run (from `LORE-Agent/`): `npm test`
Expected: PASS — ledger (6), equip (3), drives (5), skill-guard (2), lab (4) = 20 tests, 0 failures.

- [ ] **Step 2: Whole-graph import smoke**

Run: `node --input-type=module -e "for (const m of ['ledger','drives','lab','planner','actions','skills','reflex']) await import('./lib/' + m + '.js'); console.log('ALL MODULES OK')"`
Expected: `ALL MODULES OK`

- [ ] **Step 3: Live session checklist (requires Minecraft server + Ollama running)**

Start the stack (`start.bat` or `npm start` in `LORE-Agent/`) and watch the agent console for:

1. `Readiness:` gaps appearing in behavior — early game, the mind's chat should reference needing a sword/food.
2. `🛡️ Drive: a readiness gap is closable right now — crafting.` — fires when the bot holds logs but no sword, is healthy, and no hostiles are near.
3. After crafting armor/shield: pieces get equipped (check the agent-cam at http://localhost:3007).
4. At the first dawn after ~1 in-game day: `🧪 Experiment hypothesis (...)` followed by either `🧪 Experiment ACTIVE: ...` or `🧪 Skill generation failed — experiment abandoned for today.` (both are healthy outcomes).
5. While an experiment is active and conditions are safe: the mind occasionally picks `use_skill <experiment>`.
6. At a later dawn: `🧪 EXPERIMENT ADOPTED:` or `🧪 Experiment rejected:` plus a `memory/experiment_*.md` file.
7. `memory/ledger-<day>.jsonl` files growing, and `memory/.ledger-summary.json` present.

If any observation fails, debug with the superpowers:systematic-debugging skill before proceeding.

---

## Self-review (completed at plan time)

- **Spec coverage:** Ledger (Task 1–2), Drives + craft/equip/reflex (Task 3–4), Lab + rewrite guardrails (Task 5–6), rollout order preserved (ledger → drives → lab), testing section (Tasks' steps + Task 7). Spec's "no git" reality: commits replaced by verification steps.
- **Known deviation from spec:** the spec said "export FALLBACK_OK from planner.js" for the drives interrupt check; the plan instead gives drives its own `INTERRUPTIBLE` set mirroring it, to avoid a planner↔drives import cycle. Same behavior, safer module graph.
- **Type consistency:** `ledger.formatStats` exported (Task 1) and consumed by lab (Task 6); `armorOwnedCount`/`equipArmor` exported (Task 3) and consumed by drives (Task 4); `mind.getIntent()` produced (Task 4 Step 5b) and consumed by drives; `skill:<name>` ledger naming produced (Task 2) and consumed by lab.
