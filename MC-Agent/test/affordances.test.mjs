import { test } from 'node:test';
import assert from 'node:assert/strict';

import { describeAffordances, formatAffordances, actionAffordance } from '../lib/affordances.js';

const bare = {}; // a fresh spawn: nothing owned, nothing built, nothing nearby

function reasonFor(state, action) {
    return describeAffordances(state).find(a => a.action === action)?.blockedBy ?? null;
}

// THE headline live failure: smelt_iron was chosen 10 times in a row carrying zero
// raw iron, zero fuel and no furnace, because the action list was a static string
// that advertised it identically whether or not it could possibly run.
test('smelt_iron is blocked, and says exactly which dependencies are missing', () => {
    const affordance = actionAffordance(bare, 'smelt_iron');
    assert.equal(affordance.ready, false);
    assert.match(affordance.blockedBy, /raw iron/);
    assert.match(affordance.blockedBy, /fuel/);
    assert.match(affordance.blockedBy, /furnace/);
});

test('smelt_iron becomes ready once every dependency is actually held', () => {
    const affordance = actionAffordance(
        { rawIron: 3, fuel: 8, furnaceAvailable: true }, 'smelt_iron');
    assert.equal(affordance.ready, true);
    assert.equal(affordance.blockedBy, null);
});

test('a partially satisfied dependency names only what is still missing', () => {
    const reason = reasonFor({ rawIron: 3, fuel: 8 }, 'smelt_iron');
    assert.doesNotMatch(reason, /raw iron/);
    assert.doesNotMatch(reason, /fuel/);
    assert.match(reason, /furnace/);
});

test('mining requires the tool tier the game actually enforces', () => {
    assert.equal(actionAffordance({}, 'mine_stone').ready, false);
    assert.equal(actionAffordance({ hasPickaxe: true }, 'mine_stone').ready, true);
    // Iron needs stone-tier or better; a wooden pickaxe cannot harvest it.
    assert.equal(actionAffordance({ hasPickaxe: true }, 'mine_iron').ready, false);
    assert.equal(actionAffordance({ hasPickaxe: true, hasStonePickaxe: true }, 'mine_iron').ready, true);
});

test('actions with no dependencies are always ready', () => {
    for (const action of ['gather_wood', 'explore', 'flee', 'idle']) {
        assert.equal(actionAffordance(bare, action).ready, true, `${action} should be ready`);
    }
});

test('craft_tools is blocked when no recipe materials exist', () => {
    assert.equal(actionAffordance(bare, 'craft_tools').ready, false);
    assert.match(actionAffordance(bare, 'craft_tools').blockedBy, /logs|planks|cobblestone|iron/i);
    assert.equal(actionAffordance({ craftable: true }, 'craft_tools').ready, true);
});

test('home-dependent actions are blocked until a home exists', () => {
    assert.equal(actionAffordance(bare, 'return_home').ready, false);
    assert.equal(actionAffordance({ hasHome: true }, 'return_home').ready, true);
    assert.match(reasonFor(bare, 'secure_home'), /home/);
});

test('build_house reports the shortfall in blocks, not just "not enough"', () => {
    const reason = reasonFor({ placeableBlocks: 6, houseBlocks: 24 }, 'build_house');
    assert.match(reason, /6/);
    assert.match(reason, /24/);
});

test('deposit_items and sleep_in_bed depend on placed furniture being nearby', () => {
    assert.equal(actionAffordance(bare, 'deposit_items').ready, false);
    assert.equal(actionAffordance({ chestNearby: true }, 'deposit_items').ready, true);
    assert.equal(actionAffordance(bare, 'sleep_in_bed').ready, false);
    assert.equal(actionAffordance({ bedNearby: true }, 'sleep_in_bed').ready, true);
    assert.equal(actionAffordance({ bedCarried: true }, 'sleep_in_bed').ready, true);
});

test('build_house cannot accidentally start a second starter cabin', () => {
    const stocked = {
        hasHome: true, hasConstructionSite: false,
        underground: false, placeableBlocks: 64, houseBlocks: 24
    };
    assert.equal(actionAffordance(stocked, 'build_house').ready, false);
    assert.match(reasonFor(stocked, 'build_house'), /unfinished|upgrade|blueprint/i);
    assert.equal(actionAffordance({
        ...stocked, hasConstructionSite: true
    }, 'build_house').ready, true);
});

test('fight is blocked with no hostile in reach', () => {
    assert.equal(actionAffordance(bare, 'fight').ready, false);
    assert.equal(actionAffordance({ hostileInReach: true }, 'fight').ready, true);
});

test('an unknown action is reported blocked rather than silently ready', () => {
    const affordance = actionAffordance(bare, 'summon_dragon');
    assert.equal(affordance.ready, false);
    assert.match(affordance.blockedBy, /not an action/i);
});

test('the rendered block separates what can run now from what cannot', () => {
    const text = formatAffordances(describeAffordances({ hasPickaxe: true }));
    const readyLine = text.split('\n').find(line => /READY NOW/.test(line));
    assert.match(readyLine, /gather_wood/);
    assert.match(readyLine, /mine_stone/);
    assert.doesNotMatch(readyLine, /smelt_iron/);
});

test('every blocked action is rendered with its unmet dependency attached', () => {
    const text = formatAffordances(describeAffordances(bare));
    assert.match(text, /smelt_iron — needs/);
});

test('the rendered block stays token-lean enough for a 4096-context planner', () => {
    // Raised from 1200 to 1300 as physical preflight blockers became explicit. The
    // number is a guard against unbounded growth,
    // not a measured cliff — it is still a small fraction of a 4096 context. If a
    // future change needs another bump, ask whether the action list has stopped
    // being an action list.
    assert.ok(formatAffordances(describeAffordances(bare)).length < 1300,
        `affordance block is ${formatAffordances(describeAffordances(bare)).length} chars`);
});

import { affordanceStateFromBot } from '../lib/affordances.js';

function inventoryBot(items = [], blocks = []) {
    return {
        inventory: { items: () => items },
        findBlock: ({ matching }) => blocks.map(name => ({ name })).find(matching) ?? null
    };
}

test('the snapshot reads raw iron, fuel and furnace from the real inventory', () => {
    const state = affordanceStateFromBot(inventoryBot([
        { name: 'raw_iron', count: 3 }, { name: 'coal', count: 5 }, { name: 'furnace', count: 1 }
    ]), {});
    assert.equal(state.rawIron, 3);
    assert.equal(state.fuel, 5);
    assert.equal(state.furnaceAvailable, true);
    assert.equal(actionAffordance(state, 'smelt_iron').ready, true);
});

test('charcoal counts as fuel just as coal does', () => {
    assert.equal(affordanceStateFromBot(inventoryBot([{ name: 'charcoal', count: 4 }]), {}).fuel, 4);
});

test('a furnace placed in the world counts even when none is carried', () => {
    const state = affordanceStateFromBot(inventoryBot([], ['furnace']), {});
    assert.equal(state.furnaceAvailable, true);
});

test('pickaxe tiers are distinguished, so mine_iron is not offered with wood', () => {
    const wooden = affordanceStateFromBot(inventoryBot([{ name: 'wooden_pickaxe', count: 1 }]), {});
    assert.equal(wooden.hasPickaxe, true);
    assert.equal(wooden.hasStonePickaxe, false);
    const stone = affordanceStateFromBot(inventoryBot([{ name: 'stone_pickaxe', count: 1 }]), {});
    assert.equal(stone.hasStonePickaxe, true);
});

// The exact live state: a fresh agent with a wooden pickaxe and nothing else. The
// prompt must show smelt_iron as blocked with its three named dependencies.
test('the live failing state renders smelt_iron as blocked, with its reasons', () => {
    const state = affordanceStateFromBot(inventoryBot([{ name: 'wooden_pickaxe', count: 1 }]), {});
    const text = formatAffordances(describeAffordances(state));
    assert.match(text, /smelt_iron — needs raw iron \(have 0\), fuel \(have 0\), a placed or carried furnace/);
    assert.doesNotMatch(text.split('\n')[0], /smelt_iron/);
});

import { VALID_ACTIONS } from '../lib/actions.js';
import { KNOWN_ACTIONS } from '../lib/affordances.js';

// If these drift apart the prompt either advertises an action the executor will
// reject, or silently hides one the agent is allowed to take. Both are invisible
// failures — the model simply stops considering part of its own action space.
test('the affordance list and the executor agree on the action space exactly', () => {
    assert.deepEqual([...KNOWN_ACTIONS].sort(), [...VALID_ACTIONS].sort());
});

// THE LIVE CONTRADICTION. Buried at Y=37 with 375 cobblestone and a broken pickaxe,
// the SAME prompt said:
//     READY NOW: build_house, gather_wood, ...
//     Need: NO PERMANENT HOME — ...a house needs open sky, so surface first if you
//           are underground.
// Only hunt_food was gated on `underground`. So the model kept picking actions the
// affordance list swore were ready, each died at the surface-recovery gate, and it was
// never told the real blocker was being underground. This system exists precisely to
// stop that class of lie.
test('surface-dependent actions are blocked while the body is underground', () => {
    for (const action of ['gather_wood', 'build_house', 'fortify_camp', 'hunt_food']) {
        const affordance = actionAffordance({
            underground: true, placeableBlocks: 375, houseBlocks: 24
        }, action);
        assert.equal(affordance.ready, false, `${action} cannot run underground`);
        assert.match(affordance.blockedBy, /surface|underground/i,
            `${action} must name being underground as the blocker`);
    }
});

test('the same actions are ready once the body is on the surface', () => {
    for (const action of ['gather_wood', 'build_house', 'fortify_camp', 'hunt_food']) {
        assert.equal(actionAffordance({
            underground: false, placeableBlocks: 375, houseBlocks: 24
        }, action).ready, true, `${action} is fine above ground`);
    }
});

// Being buried must not blank the whole action list — the ways OUT stay available.
test('underground never blocks the actions that dig, build cover, or travel', () => {
    for (const action of ['mine_stone', 'mine_tunnel', 'build_shelter', 'explore', 'idle']) {
        const affordance = actionAffordance({ underground: true, hasPickaxe: true }, action);
        assert.equal(affordance.ready, true, `${action} must remain available underground`);
    }
    assert.equal(actionAffordance({ underground: true, hasPickaxe: true, craftable: true }, 'craft_tools').ready, true);
});

test('the live buried state no longer advertises a house it cannot build', () => {
    const text = formatAffordances(describeAffordances({
        underground: true, placeableBlocks: 375, houseBlocks: 24, hasPickaxe: false
    }));
    const readyLine = text.split('\n')[0];
    assert.doesNotMatch(readyLine, /build_house/, 'a house needs open sky');
    assert.doesNotMatch(readyLine, /gather_wood/, 'trees are on the surface');
    assert.match(text, /build_house — needs[^\n]*surface/i);
});
