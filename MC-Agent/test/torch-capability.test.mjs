import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import { KNOWLEDGE_TOPICS, retrieveInheritedKnowledge } from '../lib/inherited-knowledge.js';
import { VALID_ACTIONS } from '../lib/actions.js';
import { KNOWN_ACTIONS, actionAffordance } from '../lib/affordances.js';

// The user's framing, and the right one: KNOWING that darkness spawns mobs and that
// a torch stops it is basic survival, like knowing food restores hunger. WHETHER to
// spend coal lighting a mine is LORE's own call. So the knowledge is inherited and
// the capability exists — but nothing forces a torch into the ground.

test('light and mob spawning is inherited knowledge, not a discovery', () => {
    const topic = KNOWLEDGE_TOPICS.find(t => t.id === 'light-and-mob-spawning');
    assert.ok(topic, 'the agent must start knowing why darkness is dangerous');
    assert.match(topic.text, /torch/i);
    assert.match(topic.text, /\b0\b|zero/,
        'the spawn threshold is light 0 in this version and the text must say so');
});

test('the knowledge surfaces when the agent is mining or thinking about the dark', () => {
    for (const query of ['mine tunnel dark', 'torch light spawn', 'mobs spawning in my mine']) {
        const found = retrieveInheritedKnowledge(query, { limit: 3 });
        assert.ok(/torch|light/i.test(found.map(t => t.text).join(' ')),
            `nothing about light came back for "${query}"`);
    }
});

test('placing torches is an action LORE can choose', () => {
    assert.ok(VALID_ACTIONS.includes('place_torches'),
        'knowledge without a capability is just a fact it can never act on');
    assert.ok(KNOWN_ACTIONS.includes('place_torches'),
        'it must appear in the affordance list the mind is shown');
});

test('the action is offered only when torches are actually held', () => {
    const without = actionAffordance({ torchesHeld: 0 }, 'place_torches');
    assert.equal(without.ready, false);
    assert.match(without.blockedBy, /torch/i);

    const with3 = actionAffordance({ torchesHeld: 3 }, 'place_torches');
    assert.equal(with3.ready, true, with3.blockedBy ?? '');
});

test('nothing forces a torch into the ground (free will)', async () => {
    const drives = await fs.readFile(new URL('../lib/drives.js', import.meta.url), 'utf8');
    assert.doesNotMatch(drives, /place_torches/,
        'the survival spine must not compel lighting — that is the agent\'s choice');
});

test('craft_tools can turn coal and sticks into torches', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    const craft = src.slice(src.indexOf('async function craftTools'),
        src.indexOf('async function craftTools') + 4000);
    assert.match(craft, /torch/,
        'an agent that cannot make a torch cannot choose to use one');
});
