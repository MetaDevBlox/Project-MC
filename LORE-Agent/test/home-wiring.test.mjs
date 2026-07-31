import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');

// Everything built in this feature reaches the agent through exactly these four wires.
// Each one has failed silently before: a fact computed correctly and never passed on
// looks identical to a fact that was never computed.
test('the spine is told when the shell is nearly done', () => {
    assert.match(planner, /shellNearlyDone:/,
        'otherwise dusk still abandons a house six blocks from finished');
});

test('nearly-done is measured against the batch size, not a magic number', () => {
    assert.match(planner, /shellNearlyDone[\s\S]{0,220}CONSTRUCTION_BATCH_BLOCKS/);
});

test('the action list is told whether the home is still dirt', () => {
    assert.match(planner, /homeIsProvisional:/);
    assert.match(planner, /hasProperMaterial:/);
});

// THE POINT OF THE WHOLE FEATURE. If the prompt does not say the house is unfinished,
// the agent has no reason to ever finish it — and a dirt box becomes permanent by
// silence rather than by choice.
test('the prompt says plainly that a dirt home is unfinished', () => {
    const homeLine = planner.slice(planner.indexOf('Home Base: '), planner.indexOf('${constructionLine}'));
    assert.match(homeLine, /isProvisionalHome\(home\)/);
    assert.match(homeLine, /DIRT/);
    assert.match(homeLine, /upgrade_home/);
});

test('the home line still tells it when it is standing inside its own house', () => {
    const homeLine = planner.slice(planner.indexOf('Home Base: '), planner.indexOf('${constructionLine}'));
    assert.match(homeLine, /YOU ARE HOME RIGHT NOW/,
        'the older fix against pointless return_home must survive this one');
});
