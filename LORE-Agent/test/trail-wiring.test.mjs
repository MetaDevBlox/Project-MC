import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const boot = await fs.readFile(new URL('../bot.js', import.meta.url), 'utf8');
const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');

test('the trail is loaded at boot so a restart underground still knows the way out', () => {
    assert.match(boot, /await initTrail\(\)/,
        'without this, a supervisor restart recreates the exact trap this feature fixes');
});

test('a sampler records crumbs once the agent is in the world', () => {
    assert.match(boot, /recordCrumb\(bot\)/,
        'crumbs must be laid passively, with no hooks in any action');
    assert.match(boot, /setInterval/);
});

test('death clears the trail', () => {
    assert.match(boot, /clearTrail\(\)/,
        'respawn teleports the body somewhere unconnected — a stale trail leads nowhere');
});

test('the planner prompt tells the model it knows the way out', () => {
    assert.match(planner, /formatTrailPrompt\(/);
    assert.match(planner, /trailLine/);
});
