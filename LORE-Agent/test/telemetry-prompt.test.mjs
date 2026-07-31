import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import { fileURLToPath } from 'url';
import path from 'path';

import { formatTelemetryPrompt } from '../lib/persona.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = f => fs.readFile(path.join(here, '..', f), 'utf-8');

const FENCE = '```';

function sampleMatrix(overrides = {}) {
    return {
        day: 3,
        vitals: { hp: 17, food: 19, sat: 3.7 },
        last_known_gps: [11, 64, -6],
        actual_inventory: { oak_log: 5, cobblestone: 8 },
        threats: [{ type: 'zombie', range: 1.4 }],
        active_objective: 'build a home',
        ...overrides
    };
}

test('formatTelemetryPrompt renders the exact literal layout', () => {
    const expected = [
        '### PHYSICAL STATE MATRIX',
        'You must base your next decision strictly on the following live physical parameters. Do not hallucinate items, health, or positions not explicitly declared in this block.',
        '',
        FENCE + 'json',
        '{',
        '  "day": 3,',
        '  "vitals": {',
        '    "hp": 17,',
        '    "food": 19,',
        '    "sat": 3.7',
        '  },',
        '  "last_known_gps": [11, 64, -6],',
        '  "actual_inventory": {"oak_log":5,"cobblestone":8},',
        '  "threats": [{"type":"zombie","range":1.4}],',
        '  "active_objective": "build a home"',
        '}',
        FENCE
    ].join('\n');
    assert.equal(formatTelemetryPrompt(sampleMatrix()), expected);
    // Deterministic: identical input must render byte-identical output.
    assert.equal(formatTelemetryPrompt(sampleMatrix()), formatTelemetryPrompt(sampleMatrix()));
});

test('formatTelemetryPrompt renders the "clear" threat sentinel as a bare JSON string', () => {
    const out = formatTelemetryPrompt(sampleMatrix({ threats: 'clear' }));
    assert.ok(out.includes('  "threats": "clear",'), 'sentinel must render as the exact string literal');
});

test('formatTelemetryPrompt clamps active_objective to 200 chars at render time', () => {
    const out = formatTelemetryPrompt(sampleMatrix({ active_objective: 'x'.repeat(500) }));
    const parsed = JSON.parse(out.match(/```json\n([\s\S]*?)\n```/)[1]);
    assert.equal(parsed.active_objective, 'x'.repeat(200));
});

test('formatTelemetryPrompt always emits a parseable fenced JSON block, even with hostile strings', () => {
    // Quotes/newlines in an objective must be escaped, not allowed to break the fence
    // or the JSON the 3B core is told to trust.
    const nasty = 'say "hi"\nthen ```json inject';
    const out = formatTelemetryPrompt(sampleMatrix({ active_objective: nasty }));
    const block = out.match(/```json\n([\s\S]*?)\n```$/)[1];
    const parsed = JSON.parse(block);
    assert.equal(parsed.active_objective, nasty);
    assert.deepEqual(parsed.vitals, { hp: 17, food: 19, sat: 3.7 });
    assert.deepEqual(parsed.last_known_gps, [11, 64, -6]);
    assert.deepEqual(parsed.threats, [{ type: 'zombie', range: 1.4 }]);
});

test('planner appends the telemetry prompt to the system context before llm.chat (wiring)', async () => {
    const planner = await read('lib/planner.js');
    assert.ok(/import\s*{[^}]*formatTelemetryPrompt[^}]*}\s*from\s*'\.\/persona\.js'/.test(planner),
        'planner must import formatTelemetryPrompt from persona.js');
    assert.ok(/systemPrompt\s*\+=[\s\S]*formatTelemetryPrompt\(/.test(planner),
        'the live matrix block must be appended to the system prompt each cycle');
});

test('statePrompt no longer duplicates matrix state as prose (token dedup)', async () => {
    const planner = await read('lib/planner.js');
    // Examine ONLY the user-message template: the memory-retrieval `situation` string
    // earlier in the file legitimately keeps inventory/health prose for embeddings.
    const state = planner.slice(planner.indexOf('--- CURRENT STATE ---'), planner.indexOf('--- AVAILABLE ACTIONS ---'));
    assert.ok(state.length > 0, 'statePrompt template must exist');
    assert.ok(!state.includes('Coordinates:'), 'gps prose duplicates matrix last_known_gps');
    assert.ok(!/Health: \$\{bot\.health\}/.test(state), 'hp/food prose duplicates matrix vitals');
    assert.ok(!/Inventory: \$\{bot\.inventory/.test(state), 'inventory prose duplicates matrix actual_inventory');
    assert.ok(!state.includes('Nearby Hostiles:'), 'hostiles prose duplicates matrix threats');
    // Unique context the matrix does NOT carry must survive the dedup.
    assert.ok(state.includes('HUNGER WARNING'), 'healing-gate guidance is not in the matrix');
    assert.ok(state.includes('Time:'), 'timeOfDay/night flag is not in the matrix');
    assert.ok(state.includes('Currently Doing:'), 'body intent is not in the matrix');
    assert.ok(state.includes('Last Action Result:'), 'outcome feedback is not in the matrix');
    assert.ok(state.includes('Placeable Blocks Carried:'), 'placeability aggregate is not derivable by a 3B model');
    assert.ok(state.includes('Sheltered:'), 'seal state is not in the matrix');
    assert.ok(state.includes('Home Base:'), 'home info is not in the matrix');
    assert.ok(state.includes('Your Current Personal Goal:'), 'unset-goal nudge is masked by the matrix survive-default');
});
