import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { describeAffordances, formatAffordances, affordanceStateFromBot } from '../lib/affordances.js';
import { createOutcomeLog } from '../lib/recent-outcomes.js';
import { survivalDirective } from '../lib/drives.js';

const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
const actions = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');

test('the prompt offers live affordances instead of a static action list', () => {
    assert.match(planner, /formatAffordances\(describeAffordances\(affordanceState\)\)/,
        'the action list must be generated from live preconditions');
    assert.doesNotMatch(planner, /mine_stone \(needs pickaxe\)/,
        'the old static "needs pickaxe" prose implied a list that never changed');
});

test('the prompt carries a rolling window, not a single last result', () => {
    assert.match(planner, /outcomeLog\.format\(\)/,
        'recent attempts must reach the mind');
    assert.match(planner, /outcomeLog\.record\(/,
        'the body must feed its outcomes into that window');
});

test('the survival spine is handed the failure history it cannot itself remember', () => {
    assert.match(planner, /failureStreaks: outcomeLog\.streaks\(\)/);
});

test('body-authored skills reuse body control instead of waiting on themselves', () => {
    assert.match(actions, /writeSkill\([\s\S]*?\{ bodyAlreadyOwns: true \}/);
    assert.match(actions, /write_skill: survival is not stabilized/);
});

test('every variable the affordance snapshot reads is declared before it', () => {
    const snapshotAt = planner.indexOf('const affordanceState =');
    assert.ok(snapshotAt > 0, 'the snapshot must exist');
    for (const declaration of [
        'const skills = await listSkills',
        'const buildSite = siteState',
        'const home = getHome();',
        'const blockCount',
        'const nearbyDrop'
    ]) {
        const at = planner.indexOf(declaration, planner.indexOf('async function mindLoop'));
        assert.ok(at > 0 && at < snapshotAt,
            `${declaration} must be declared before the affordance snapshot reads it`);
    }
});

// End-to-end over the real modules: the exact live state that produced ten
// consecutive smelt_iron choices must now render as blocked, with its reasons, and
// must stop the spine from re-issuing an exhausted directive.
test('the live failing state now produces a grounded, loop-aware prompt', () => {
    const bot = {
        inventory: { items: () => [{ name: 'wooden_pickaxe', count: 1 }] },
        findBlock: () => null
    };
    const affordances = formatAffordances(describeAffordances(
        affordanceStateFromBot(bot, { placeableBlocks: 2, houseBlocks: 24 })));
    assert.doesNotMatch(affordances.split('\n')[0], /smelt_iron/, 'smelt_iron must not read as available');
    assert.match(affordances, /smelt_iron — needs raw iron \(have 0\)/);

    const log = createOutcomeLog();
    for (let i = 0; i < 4; i++) {
        log.record({ action: 'smelt_iron', note: 'raw iron, fuel, and a usable furnace are required', productive: false });
    }
    assert.match(log.format(), /4 times in a row/);

    const directive = survivalDirective({
        hasHome: false, placeableBlocks: 2, food: 20, hasEdible: true,
        duskSoon: true, hasPickaxe: true, failureStreaks: log.streaks()
    });
    assert.equal(directive.action, 'build_shelter', 'an unrelated streak must not divert the spine');
});
