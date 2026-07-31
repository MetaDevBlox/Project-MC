import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { homeCompletionState } from '../lib/actions.js';

// A shell with walls, a roof and a door is a HOME the moment it encloses — that is
// what the agent sleeps in. Being FINISHED is a further claim: proper material and its
// fixtures. Conflating the two is why a completed shell never became a home: setHome
// required a chest to already be inside it.
test('an enclosed shell is a home even before it is finished', () => {
    const state = homeCompletionState({ usable: true, missingFixtures: ['chest'], provisional: true });
    assert.equal(state.isHome, true, 'it has walls and a roof — it is somewhere to live');
    assert.equal(state.finished, false);
});

test('a house of dirt is never finished, however well furnished', () => {
    const state = homeCompletionState({ usable: true, missingFixtures: [], provisional: true });
    assert.equal(state.isHome, true);
    assert.equal(state.finished, false, 'dirt is a roof tonight, not a finished house');
    assert.ok(state.outstanding.some(o => /dirt|material|upgrade/i.test(o)),
        'and it must say WHY it is unfinished');
});

test('a house of proper material still needs its fixtures', () => {
    const state = homeCompletionState({ usable: true, missingFixtures: ['bed'], provisional: false });
    assert.equal(state.finished, false);
    assert.ok(state.outstanding.some(o => /bed/.test(o)));
});

test('proper material plus every fixture is a finished house', () => {
    const state = homeCompletionState({ usable: true, missingFixtures: [], provisional: false });
    assert.equal(state.isHome, true);
    assert.equal(state.finished, true);
    assert.deepEqual(state.outstanding, []);
});

test('an unenclosed shell is not a home at all', () => {
    const state = homeCompletionState({ usable: false, missingFixtures: [], provisional: false });
    assert.equal(state.isHome, false);
    assert.equal(state.finished, false);
});

test('outstanding work is reported in the order it should be done', () => {
    const state = homeCompletionState({
        usable: true, missingFixtures: ['bed', 'furnace'], provisional: true
    });
    assert.match(state.outstanding[0], /material|dirt|upgrade/i,
        'walls before furniture — a fixture in a dirt house gets rebuilt around');
});

test('called with nothing it claims nothing', () => {
    const state = homeCompletionState();
    assert.equal(state.isHome, false);
    assert.equal(state.finished, false);
});

// THE WIRING THAT WAS THE BUG. setHome sat behind homeReady, which demands a crafting
// table, a furnace AND a chest already inside the building. So a structurally complete
// cabin was never adopted, and the agent kept digging bunkers beside its own house.
const actions = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');

test('home is established on enclosure, not on furnishing', () => {
    assert.match(actions, /const establishingHome = !getHome\(\) && report\.usable;/,
        'walls and a roof make a home; a chest is furniture');
});

// completeSite() wipes the site's material. Reading provisional after it would call
// every finished house proper, silently cancelling every upgrade job.
test('the material is read before the site that holds it is cleared', () => {
    const fn = actions.slice(actions.indexOf('async function finalizeVerifiedBuilding'));
    const body = fn.slice(0, fn.indexOf('\n}'));
    assert.ok(body.indexOf('siteState().provisional') < body.indexOf('completeSite('),
        'capture the fact before clearing the record that holds it');
});
