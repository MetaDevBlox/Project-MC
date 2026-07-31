import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

import { buildMatrix, validateMatrix, appendMatrix, readLatestMatrix } from '../lib/telemetry-matrix.js';

function fakeBot({ pos = { x: 10.7, y: 64.2, z: -5.9 }, items = [], age = 48000,
    health = 20, food = 20, sat = 0, hostiles = [] } = {}) {
    // Real mineflayer positions are Vec3s — the module only calls distanceTo, so the
    // mock provides exactly that surface.
    const position = {
        ...pos,
        distanceTo: other => Math.hypot(pos.x - other.x, pos.y - other.y, pos.z - other.z)
    };
    const self = { id: 1, type: 'player', name: 'LORE', position };
    const entities = { 1: self };
    hostiles.forEach((e, i) => { entities[i + 2] = e; });
    return {
        entity: self,
        health, food, foodSaturation: sat,
        time: { age },
        inventory: { items: () => items },
        entities
    };
}

// Schema-complete matrix literal for validateMatrix fixtures: each test overrides ONE
// field so the named defect is the only defect under test.
function validM(overrides = {}) {
    return {
        day: 1, last_known_gps: [0, 0, 0],
        vitals: { hp: 20, food: 18, sat: 4.5 }, threats: 'clear',
        actual_inventory: { log: 3 }, active_objective: 'x',
        ...overrides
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

test('buildMatrix floors hp/food, rounds saturation to 1 decimal, and defaults safely', () => {
    const m = buildMatrix(fakeBot({ health: 17.6, food: 19.9, sat: 3.746 }), 'survive');
    assert.deepEqual(m.vitals, { hp: 17, food: 19, sat: 3.7 });
    assert.ok(validateMatrix(m), 'buildMatrix output must satisfy its own schema gate');

    // A bot mid-spawn may not have health/food/foodSaturation populated yet.
    const bare = {
        entity: fakeBot().entity, time: { age: 0 },
        inventory: { items: () => [] }, entities: {}
    };
    assert.deepEqual(buildMatrix(bare, 'survive').vitals, { hp: 20, food: 20, sat: 0 });
});

test('buildMatrix reports hostiles inside 16 blocks with 1-decimal range, skipping self/passives/far mobs', () => {
    const at = (x, y, z) => ({ x, y, z });
    const bot = fakeBot({
        hostiles: [
            { id: 2, type: 'hostile', name: 'zombie', position: at(11.7, 64.2, -4.9) },   // √2 ≈ 1.4 blocks
            { id: 3, type: 'mob', name: 'skeleton', position: at(13.7, 64.2, -1.9) },     // 3-4-5 → 5 blocks
            { id: 4, type: 'animal', name: 'cow', position: at(12.7, 64.2, -5.9) },       // passive: excluded
            { id: 5, type: 'hostile', name: 'creeper', position: at(40, 64.2, -5.9) },    // ~29 blocks: excluded
            { id: 6, type: 'hostile', name: 'phantom' }                                    // no position yet: excluded
        ]
    });
    const m = buildMatrix(bot, 'survive');
    assert.deepEqual(m.threats, [
        { type: 'zombie', range: 1.4 },
        { type: 'skeleton', range: 5 }
    ]);
    const v = validateMatrix(m);
    assert.ok(v, 'threat-bearing matrix must pass the gate');
    assert.deepEqual(v.threats, m.threats, 'threats must survive normalization');
});

test('buildMatrix threats is the exact string "clear" when no hostile is in range', () => {
    const m = buildMatrix(fakeBot(), 'survive');
    assert.equal(m.threats, 'clear');
    assert.equal(validateMatrix(m).threats, 'clear');
});

test('validateMatrix rejects malformed shapes', () => {
    assert.equal(validateMatrix(null), null);
    assert.equal(validateMatrix(validM({ day: 1.5 })), null);
    assert.equal(validateMatrix(validM({ last_known_gps: [0, 0] })), null);
    assert.equal(validateMatrix(validM({ actual_inventory: { log: -1 } })), null);
    assert.ok(validateMatrix(validM()));
});

test('validateMatrix rejects missing or malformed vitals/threats — legacy pre-vitals blocks are untrusted', () => {
    const legacy = validM(); delete legacy.vitals; delete legacy.threats;
    assert.equal(validateMatrix(legacy), null, 'pre-upgrade shape without vitals');
    assert.equal(validateMatrix(validM({ vitals: null })), null, 'vitals: null');
    assert.equal(validateMatrix(validM({ vitals: [20, 20, 0] })), null, 'vitals as array');
    assert.equal(validateMatrix(validM({ vitals: { hp: 19.5, food: 20, sat: 0 } })), null, 'float hp');
    assert.equal(validateMatrix(validM({ vitals: { hp: 20 } })), null, 'missing food');
    assert.equal(validateMatrix(validM({ vitals: { hp: 20, food: 20, sat: NaN } })), null, 'sat: NaN');
    assert.equal(validateMatrix(validM({ threats: undefined })), null, 'missing threats');
    assert.equal(validateMatrix(validM({ threats: 'CLEAR' })), null, 'wrong-case sentinel');
    assert.equal(validateMatrix(validM({ threats: [{ type: 'zombie' }] })), null, 'threat missing range');
    assert.equal(validateMatrix(validM({ threats: [{ type: 'zombie', range: Infinity }] })), null, 'non-finite range');
    assert.equal(validateMatrix(validM({ threats: [{ type: 42, range: 3 }] })), null, 'non-string threat type');
});

test('appendMatrix writes the standalone file and a fenced block; readLatestMatrix reads only JSON', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-matrix-'));
    const journal = path.join(dir, 'journal_1.md');
    await fs.writeFile(journal, '# Chronicle\nToday I felt hopeful and wandered the coast.\n');
    const bot = fakeBot({
        items: [{ name: 'dirt', count: 4 }], health: 13.2, sat: 2.55,
        hostiles: [{ id: 2, type: 'hostile', name: 'zombie', position: { x: 11.7, y: 64.2, z: -4.9 } }]
    });
    await appendMatrix(journal, dir, buildMatrix(bot, 'explore'));

    const journalText = await fs.readFile(journal, 'utf-8');
    assert.ok(journalText.includes('```json'), 'JSON block appended to Chronicle');
    assert.ok(journalText.includes('hopeful'), 'prose preserved');

    const back = await readLatestMatrix(dir);
    assert.deepEqual(back.actual_inventory, { dirt: 4 });
    assert.equal(back.active_objective, 'explore');
    // Sensory fields must round-trip the firewalled write→read cycle intact.
    assert.deepEqual(back.vitals, { hp: 13, food: 20, sat: 2.5 });
    assert.deepEqual(back.threats, [{ type: 'zombie', range: 1.4 }]);
});

test('readLatestMatrix ignores prose and falls back to the newest journal JSON block when the standalone file is missing', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-matrix2-'));
    const journal = path.join(dir, 'journal_5.md');
    const m = validM({ day: 5, last_known_gps: [1, 2, 3], actual_inventory: { stone: 9 }, active_objective: 'mine' });
    // Fix 1 requires the block to carry appendMatrix's own marker to be trusted by the
    // fallback scan — an unmarked block, however well-formed, is now correctly ignored
    // (see the "forged prose block" tests below), so this fixture must include it.
    await fs.writeFile(journal, '# Chronicle\nprose prose prose\n\n'
        + '<!-- TELEMETRY MATRIX (deterministic; the execution wrapper reads only this) -->\n'
        + '```json\n' + JSON.stringify(m) + '\n```\n');
    const back = await readLatestMatrix(dir);
    assert.deepEqual(back.last_known_gps, [1, 2, 3]);
    assert.equal(back.active_objective, 'mine');
});

test('readLatestMatrix ignores an unmarked (forged/hallucinated) json block and returns the real marked block instead (Fix 1)', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-matrix-forged-'));
    const journal = path.join(dir, 'journal_1.md');
    // Simulates the LLM re-reading its own past journal and echoing/hallucinating a
    // schema-valid example block in prose, with no marker in front of it.
    const forged = validM({ day: 99, last_known_gps: [999, 999, 999], actual_inventory: { diamond: 999 }, active_objective: 'FORGED-BY-PROSE' });
    await fs.writeFile(journal,
        '# Chronicle\nI imagine my status might one day look like this:\n\n'
        + '```json\n' + JSON.stringify(forged) + '\n```\n\nAnyway, back to the story.\n');

    const real = buildMatrix(fakeBot({ items: [{ name: 'iron_ingot', count: 2 }] }), 'real objective');
    await appendMatrix(journal, dir, real);
    // Force the fallback path: remove the standalone mirror so readLatestMatrix must scan the journal.
    await fs.unlink(path.join(dir, '.telemetry-matrix.json'));

    const back = await readLatestMatrix(dir);
    assert.ok(back, 'the real marked block must be found');
    assert.equal(back.active_objective, 'real objective');
    assert.deepEqual(back.actual_inventory, { iron_ingot: 2 });
    assert.notEqual(back.active_objective, forged.active_objective);
});

test("readLatestMatrix returns null when a journal's only json block is unmarked prose (Fix 1)", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-matrix-forged-only-'));
    const journal = path.join(dir, 'journal_1.md');
    const forged = validM({ day: 3, last_known_gps: [1, 1, 1], actual_inventory: { stick: 4 }, active_objective: 'hallucinated' });
    await fs.writeFile(journal,
        '# Chronicle\nHere is an example block I once imagined:\n\n```json\n' + JSON.stringify(forged) + '\n```\n');
    // No mirror was ever written in this fresh temp dir, so readLatestMatrix must fall
    // back to the journal scan — which must reject the unmarked block and find nothing.
    const back = await readLatestMatrix(dir);
    assert.equal(back, null);
});

test('readLatestMatrix sorts journal files numerically, not lexicographically (Fix 2)', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-matrix-numeric-'));
    // Plain prose journals, no json block at all — must never be mistaken for the newest.
    for (let n = 2; n <= 8; n++) {
        await fs.writeFile(path.join(dir, `journal_${n}.md`), `# Chronicle\nday ${n} prose, nothing else.\n`);
    }
    // journal_9.md carries a competing, older, VALID marked block. A naive string
    // '.sort()' places "journal_9.md" after "journal_10.md" (since '9' > '1'), so it
    // would be wrongly treated as the newest file — exactly the bug Fix 2 closes.
    const nine = path.join(dir, 'journal_9.md');
    await fs.writeFile(nine, '# Chronicle\nday 9 prose.\n');
    await appendMatrix(nine, dir, validM({ day: 9, last_known_gps: [9, 9, 9], actual_inventory: { stone: 9 }, active_objective: 'day nine objective' }));
    // journal_10.md is the genuinely newest file.
    const ten = path.join(dir, 'journal_10.md');
    await fs.writeFile(ten, '# Chronicle\nday 10 prose.\n');
    await appendMatrix(ten, dir, validM({ day: 10, last_known_gps: [10, 10, 10], actual_inventory: { diamond: 1 }, active_objective: 'day ten objective' }));

    await fs.unlink(path.join(dir, '.telemetry-matrix.json')); // force the fallback path

    const back = await readLatestMatrix(dir);
    assert.equal(back.day, 10, 'journal_10 must be treated as newer than journal_9');
    assert.equal(back.active_objective, 'day ten objective');
});

test('validateMatrix enforces the 200-char active_objective cap on read too (Fix 3)', () => {
    const v = validateMatrix(validM({ active_objective: 'x'.repeat(500) }));
    assert.ok(v);
    assert.equal(v.active_objective.length, 200);
    assert.equal(v.active_objective, 'x'.repeat(200));
});

test('validateMatrix rejects hostile and non-finite inputs (NaN, Infinity, wrong types, float counts)', () => {
    assert.equal(validateMatrix(validM({ day: NaN })), null, 'day: NaN');
    assert.equal(validateMatrix(validM({ day: Infinity })), null, 'day: Infinity');
    assert.equal(validateMatrix(validM({ last_known_gps: [0, NaN, 0] })), null, 'gps with NaN');
    assert.equal(validateMatrix(validM({ last_known_gps: [0, Infinity, 0] })), null, 'gps with Infinity');
    assert.equal(validateMatrix(validM({ actual_inventory: [1, 2, 3] })), null, 'inventory as array');
    assert.equal(validateMatrix(validM({ actual_inventory: null })), null, 'inventory: null');
    assert.equal(validateMatrix(validM({ active_objective: 42 })), null, 'active_objective non-string');
    assert.equal(validateMatrix(validM({ actual_inventory: { log: 1.5 } })), null, 'inventory float count');
});

test('dawn round-trip: prose journal file receives an appended matrix that reads back', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-dawn-'));
    const journalName = `journal_${Date.now()}.md`;
    const journalPath = path.join(dir, journalName);
    await fs.writeFile(journalPath, '## Journal — day 3\nI finally have a roof over my head.\n');
    const bot = fakeBot({ items: [{ name: 'iron_ingot', count: 2 }], age: 72000, health: 18.9, food: 16.1, sat: 1.23 });
    await appendMatrix(journalPath, dir, buildMatrix(bot, 'forge iron gear'));
    const back = await readLatestMatrix(dir);
    assert.equal(back.day, 3);
    assert.deepEqual(back.actual_inventory, { iron_ingot: 2 });
    assert.equal(back.active_objective, 'forge iron gear');
    assert.deepEqual(back.vitals, { hp: 18, food: 16, sat: 1.2 });
    assert.equal(back.threats, 'clear');
});
