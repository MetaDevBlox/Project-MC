import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { crisisLine } from '../lib/planner.js';

// Observed live: the mind chose mine_tunnel at 1 HP / 0 food with goal
// "build_a_home". The habit layer was correctly disabled below 10 health, so this
// was a pure LLM decision — the 3B core needs the emergency stated bluntly, in one
// place, with the one move that fixes it. Still evidence and urgency, not a forced
// action: the reflex layer is what actually compels, this only informs.

test('healthy and fed: no crisis line at all', () => {
    assert.equal(crisisLine({ health: 20, food: 18, edibles: 3 }), '');
    assert.equal(crisisLine({ health: 15, food: 10, edibles: 0 }), '');
});

test('starving with nothing to eat: the line names hunt_food and the surface', () => {
    const line = crisisLine({ health: 1, food: 0, edibles: 0 });
    assert.match(line, /CRISIS/);
    assert.match(line, /hunt_food/);
    assert.match(line, /SURFACE/i);
    assert.match(line, /NO food|no edible/i);
});

test('food critically low but healthy: still a crisis — regen is already impossible', () => {
    const line = crisisLine({ health: 12, food: 3, edibles: 0 });
    assert.match(line, /CRISIS/);
    assert.match(line, /hunt_food/);
});

test('hurt but carrying food: the advice is to eat and hole up, not to hunt', () => {
    const line = crisisLine({ health: 8, food: 15, edibles: 2 });
    assert.match(line, /CRISIS/);
    assert.match(line, /eat/i);
    assert.ok(!/hunt_food/.test(line), 'an agent holding food must not be told to go hunting');
});

test('the crisis line is wired into the planning prompt (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf-8');
    assert.match(src, /crisisLine\(\{/, 'statePrompt must include the crisis assessment');
});
