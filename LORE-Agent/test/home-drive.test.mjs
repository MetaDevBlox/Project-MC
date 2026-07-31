import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { survivalDirective } from '../lib/drives.js';

const dusk = extra => survivalDirective({
    hasHome: false, hasConstructionSite: true,
    placeableBlocks: 30, food: 20, hasEdible: true,
    duskSoon: true, sheltered: false, hasPickaxe: true,
    ...extra
});

// LIVE: the agent stopped a nearly-finished house at dusk and dug a hole beside it.
// An enclosed house IS shelter — walking away from one that is six blocks from done
// to sleep in dirt is the single most visible symptom of the old rule.
test('a shell within one batch of done is finished at dusk instead of abandoned', () => {
    const directive = dusk({ shellNearlyDone: true });
    assert.equal(directive.action, 'build_house');
    assert.match(directive.reason, /finish|nearly|close/i);
});

test('a shell far from done still yields to night cover', () => {
    assert.equal(dusk({ shellNearlyDone: false }).action, 'build_shelter',
        'half a house is not shelter — the bunker is still correct');
});

test('a nearly-done shell with no blocks cannot be finished, so shelter wins', () => {
    assert.equal(dusk({ shellNearlyDone: true, placeableBlocks: 0 }).action, 'build_shelter');
});

// A prepared bunker sixty blocks away is a known-good roof RIGHT NOW. Finishing the
// shell is better only when there is no already-built cover to run to.
test('a finished bunker nearby still wins over finishing the shell', () => {
    const directive = dusk({ shellNearlyDone: true, temporaryShelterDistance: 20 });
    assert.equal(directive.action, 'build_shelter');
});

test('dusk cover outranks starting a starving food expedition', () => {
    const starving = dusk({ shellNearlyDone: true, food: 1, hasEdible: false });
    assert.equal(starving.action, 'build_house',
        'the nearly closed shell is the fastest safe cover; food travel resumes at dawn');
});

// FREE WILL: the spine may report that the house is unfinished. It must never take
// the decision to upgrade — that belongs to the agent.
test('a provisional home is never forced into an upgrade by the spine', async () => {
    const directive = survivalDirective({
        hasHome: true, homeSecure: true, homeProvisional: true,
        placeableBlocks: 64, food: 20, hasEdible: true
    });
    assert.notEqual(directive?.action, 'upgrade_home',
        'upgrading is the agent\'s call, like every choice above the survival floor');
    const drives = await fs.readFile(new URL('../lib/drives.js', import.meta.url), 'utf8');
    assert.doesNotMatch(drives, /action: 'upgrade_home'/,
        'the spine must not be able to issue this action at all');
});
