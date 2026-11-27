import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
const actions = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
const brainstem = await fs.readFile(new URL('../lib/brainstem.js', import.meta.url), 'utf8');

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

test('return_home navigates from the saved blueprint before requiring a loaded door', () => {
    const entry = actions.slice(actions.indexOf('async function plannedHomeEntry'),
        actions.indexOf('async function plannedHomeEntry') + 8000);
    assert.match(entry, /if \(!plan\)/,
        'an unloaded home must still use its saved geometric doorway plan');
    assert.match(entry, /approach home doorway/,
        'the body must travel to the home before inspecting its door');
    assert.match(entry, /saved home doorway was not present after approach/,
        'physical door verification must happen after the approach');
});

test('home entry has a bounded physical fallback when pathfinder cannot cross an open door', () => {
    assert.match(actions, /door opened; handing movement to bounded home crossing/,
        'an open doorway must hand movement to the bounded physical crossing');
    assert.match(actions, /maintain_home: cannot inspect or repair the home from outside/,
        'landscaping must never run before interior occupancy is physically verified');
});

test('home entry aims beyond the door block and records fixture verification on success', () => {
    const entry = actions.slice(actions.indexOf('async function plannedHomeEntry'),
        actions.indexOf('async function plannedHomeEntry') + 3300);
    assert.match(entry, /plan\.interior\.plus\(inward\)/,
        'the crossing target must clear the door cell before room verification');
    const action = actions.slice(actions.indexOf("case 'return_home'"),
        actions.indexOf("case 'upgrade_home'"));
    assert.match(action, /inspectHomeMaintenance\(bot\)/,
        'a successful return must persist fixture evidence before yielding the body');
});

test('the manual home crossing releases pathfinder controls before walking', () => {
    assert.match(actions, /pathfinder\?\.stop\?\.\(\)/,
        'a timed-out raw goal must be released before direct crossing controls');
    assert.match(actions, /setControlState\?\.\('forward', true\)/,
        'the bounded crossing must take direct forward control after pathfinding stops');
});

test('the home approach allows a two-block apron tolerance', () => {
    const entry = actions.slice(actions.indexOf('async function plannedHomeEntry'),
        actions.indexOf('async function plannedHomeEntry') + 4300);
    assert.match(entry, /GoalNear\(plan\.exterior\.x, plan\.exterior\.y, plan\.exterior\.z, 2\)/,
        'the apron goal must not force an exact collision-sensitive block');
});

test('an interrupted approach can continue when the body is already at the door', () => {
    const entry = actions.slice(actions.indexOf('async function plannedHomeEntry'),
        actions.indexOf('async function plannedHomeEntry') + 4700);
    assert.match(entry, /continuing with physical door verification/,
        'unstick must not discard a reachable entrance');
    assert.match(entry, /distanceTo\(plan\.door\) <= 4\.5/,
        'the continuation must remain bounded by interaction range');
});

test('door crossing releases only the unstick reverse before manual movement', () => {
    assert.match(actions, /brainstem:unstick[\s\S]{0,450}release unstick reverse for bounded home entry/,
        'the fallback must not fight the unstick reverse or interrupt higher reflexes');
});

test('return-home navigation is not pulled sideways by generic unstick', () => {
    assert.match(brainstem, /action === 'return_home'[\s\S]{0,220}stuck\.reset\(\)/,
        'the doorway-specific recovery must own the return route');
});

test('home maintenance does not persist a clean result from the exterior wall', () => {
    const inspect = actions.slice(actions.indexOf('export async function inspectHomeMaintenance'),
        actions.indexOf('async function maintainEstablishedHome'));
    assert.match(inspect, /isPhysicallyInsideHome\(bot\)/,
        'fixture verification must be gated by physical room occupancy');
    assert.match(inspect, /home shell is nearby but the interior has not been physically entered/,
        'the unverified state must remain explainable to the planner');
});

test('emergency shelter cannot write blocks inside the permanent-home envelope', () => {
    const shelter = actions.slice(actions.indexOf("case 'build_shelter':"),
        actions.indexOf("case 'fight':"));
    assert.match(shelter, /permanentHome/,
        'the fallback must identify the registered permanent home');
    assert.match(shelter, /protected envelope/,
        'the fallback must refuse rather than alter the cabin');
});

test('successful home verification repairs bounded interior obstructions first', () => {
    assert.match(actions, /repairHomeInteriorObstructions/,
        'the entry path must have a physical repair hook for accidental interior blocks');
    const action = actions.slice(actions.indexOf("case 'return_home':"),
        actions.indexOf("case 'upgrade_home':"));
    assert.match(action, /repairHomeInteriorObstructions\(bot\)/,
        'the milestone must not be recorded before the room is made navigable');
});
