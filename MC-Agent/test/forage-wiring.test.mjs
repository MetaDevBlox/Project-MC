import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { survivalDirective } from '../lib/drives.js';
import { VALID_ACTIONS } from '../lib/actions.js';
import { actionAffordance } from '../lib/affordances.js';

const starving = extra => survivalDirective({
    food: 3, hasEdible: false, health: 20,
    hasHome: false, placeableBlocks: 0, hasPickaxe: true,
    ...extra
});

test('forage is an action the agent may choose', () => {
    assert.ok(VALID_ACTIONS.includes('forage'));
});

test('the affordance is offered only when ripe food is actually growing nearby', () => {
    assert.equal(actionAffordance({ forageNearby: true }, 'forage').ready, true);
    assert.equal(actionAffordance({ forageNearby: false }, 'forage').ready, false);
    assert.match(actionAffordance({ forageNearby: false }, 'forage').blockedBy, /ripe|grow|food/i);
});

// THE FIX FOR THE STARVATION SPIRAL. Food that stands still beats food that runs
// away, and unlike hunting it works when no animal exists at all — which is exactly
// the case that killed the agent: 59 hunt_food attempts, "no prey within 48 blocks"
// every time, 0 food obtained, dead at food 0.
test('a starving agent picks the food growing beside it', () => {
    const d = starving({ forageNearby: true });
    assert.equal(d.action, 'forage');
});

test('with nothing growing it still falls back to hunting', () => {
    assert.equal(starving({ forageNearby: false }).action, 'hunt_food');
});

// Relocating to "a fresh food sector" while ripe berries are within reach is the
// 51-failed-explores loop wearing a different label.
test('foraging outranks relocating after failed hunts', () => {
    const d = starving({ forageNearby: true, huntCoolingDown: true, underground: false });
    assert.equal(d.action, 'forage',
        'walk to the berries you can see, not to a sector you are guessing about');
});

test('an agent that already has food is not sent foraging by the spine', () => {
    const d = survivalDirective({
        food: 19, hasEdible: true, health: 20, forageNearby: true,
        hasHome: true, homeSecure: true, placeableBlocks: 0
    });
    assert.notEqual(d?.action, 'forage');
});

// Acute danger still outranks lunch.
test('a hostile emergency still outranks foraging', () => {
    const d = starving({ forageNearby: true, health: 3, night: true, sheltered: false });
    assert.notEqual(d.action, 'forage');
});

const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');

test('the planner actually computes and passes forageNearby', () => {
    assert.match(planner, /forageNearby/,
        'a fact the spine never receives is a fact the agent never has');
    assert.match(planner, /ripeForageBlocks|isForageable|FORAGE_SOURCES/,
        'and it must be measured from the real world, not assumed');
});

// THE OSCILLATION GUARD. The planner and the executor must apply the SAME
// reachability filter. When the planner ignored the blacklist it kept announcing
// "food within reach" for vines the body had already failed to route to, so the spine
// commanded forage, forage walked back down toward them, hunt_food climbed out for the
// surface, and the agent ping-ponged between the two forever.
test('the planner excludes unreachable targets exactly as the executor does', () => {
    const scan = planner.slice(planner.indexOf('const forageNearby'), planner.indexOf('const recentDeath'));
    assert.match(scan, /exclude:\s*isBlacklisted/,
        'a target proven unroutable must not be reported as food within reach');
});
