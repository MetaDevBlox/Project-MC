import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { retrieveInheritedKnowledge } from '../lib/inherited-knowledge.js';

const drives = await fs.readFile(new URL('../lib/drives.js', import.meta.url), 'utf8');
const actions = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');

// The live inventory reached 36/36 and every form of acquisition stopped at once while
// continuing to report success. Nothing in the agent had any notion of fullness, so
// there was no moment at which anything could notice or react.
//
// Being ABLE to pick things up is a floor. WHICH things to keep, bank or fetch stays
// the agent's choice — these tests pin the floor, not the preference.

test('a drive notices a full bag and acts before the mind has to', () => {
    assert.match(drives, /inventoryFull\(/,
        'nothing detected fullness at all — that was the whole bug');
    assert.match(drives, /deposit_items/,
        'noticing is useless unless something is done about it');
});

test('the full-bag drive keeps the same safety guards as the rest of the spine', () => {
    const tick = drives.slice(drives.indexOf('setInterval(() => {'));
    const guards = tick.slice(0, tick.indexOf('inventoryFull('));
    assert.match(guards, /nearestHostile\(/, 'never rummage with something hunting me');
    assert.match(guards, /bot\.health < 14/, 'never rummage while hurt');
});

// Without a chest the old code simply failed, which left the body permanently unable
// to gather. Shedding is the last resort that keeps it working.
test('with no chest in reach a full bag sheds rather than giving up', () => {
    const branch = actions.slice(
        actions.indexOf("case 'deposit_items': {"),
        actions.indexOf("case 'deposit_items': {") + 1500);
    assert.match(branch, /inventoryFull\(/);
    assert.match(branch, /shedWorthlessItems\(/,
        'a missing chest must not mean the agent can never pick anything up again');
});

test('shedding protects the working set', () => {
    const shed = actions.slice(actions.indexOf('async function shedWorthlessItems'));
    assert.match(shed.slice(0, 800), /shedOrder\(/,
        'dropping must go through the policy that protects tools, food and stock');
});

// The user asked for this explicitly: the agent should KNOW how a person organises
// storage, and still choose for itself what goes where.
test('the mind is told how storage actually works', () => {
    const knowledge = retrieveInheritedKnowledge('chest storage inventory full deposit')
        .map(entry => entry.text).join(' ');
    assert.match(knowledge, /36 slots/, 'it should know its own limit');
    assert.match(knowledge, /chest/i);
    assert.match(knowledge, /food/i, 'always keep food on the body');
    assert.match(knowledge, /never (bank all my food|drop a tool)/i,
        'the two things it must never put away');
});
