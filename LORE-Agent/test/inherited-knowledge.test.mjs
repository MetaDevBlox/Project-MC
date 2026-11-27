import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import {
    KNOWLEDGE_VERSION, KNOWLEDGE_TOPICS,
    retrieveInheritedKnowledge, formatInheritedKnowledge
} from '../lib/inherited-knowledge.js';
import {
    catalogStats, retrieveCatalogKnowledge, formatCatalogKnowledge
} from '../lib/game-catalog.js';

test('inherited knowledge covers the major Minecraft possibility domains', () => {
    const ids = new Set(KNOWLEDGE_TOPICS.map(topic => topic.id));
    for (const expected of [
        'survival', 'shelter-and-settlement', 'materials-and-tools',
        'crafting-and-smelting', 'food-and-farming', 'combat-and-defense',
        'exploration-and-navigation', 'villagers-and-trade',
        'enchanting-and-experience', 'redstone-and-automation',
        'nether-and-brewing', 'end-progression', 'construction-and-aesthetics',
        'social-world', 'experimentation'
    ]) assert.ok(ids.has(expected), `missing inherited domain: ${expected}`);
    assert.equal(KNOWLEDGE_VERSION, 'minecraft-java-1.20.1');
});

test('retrieval selects relevant priors without injecting the whole encyclopedia', () => {
    const topics = retrieveInheritedKnowledge('I want a wheat farm near water for permanent food', { limit: 3 });
    assert.equal(topics[0].id, 'food-and-farming');
    assert.ok(topics.length <= 3);
    assert.ok(!topics.some(topic => topic.id === 'end-progression'));
});

test('capability boundaries distinguish embodied actions from known possibilities', () => {
    // Limit raised from 4 as the knowledge base grew: "house" now also matches the
    // home-finishing and storage topics, which legitimately outrank redstone for this
    // query. What is under test is the LABELLING of embodied vs possible, not ranking.
    const text = formatInheritedKnowledge('redstone house shelter', {
        availableActions: ['design_blueprint', 'build_blueprint', 'deposit_items'],
        limit: 6
    });
    assert.match(text, /minecraft-java-1\.20\.1/);
    assert.match(text, /shelter-and-settlement; EMBODIED NOW/);
    assert.match(text, /redstone-and-automation; KNOWN POSSIBILITY; no verified primitive yet/);
    assert.match(text, /not personal memory/i);
    assert.match(text, /never fabricated success/i);
});

test('the exact 1.20.1 catalog exposes broad registry coverage without entering memory', () => {
    const stats = catalogStats();
    assert.equal(stats.version, '1.20.1');
    assert.ok(stats.items > 1200);
    assert.ok(stats.blocks > 1000);
    assert.ok(stats.recipes > 2000);
    assert.ok(stats.entities > 100);
    assert.ok(stats.biomes > 60);
});

test('catalog retrieval can answer an exact recipe and remains bounded', () => {
    const rows = retrieveCatalogKnowledge('I need to craft an iron pickaxe', { limit: 2 });
    assert.equal(rows[0].name, 'iron_pickaxe');
    assert.match(rows[0].text, /3 Iron Ingot/);
    assert.match(rows[0].text, /2 Stick/);
    assert.ok(rows.length <= 2);
    const rendered = formatCatalogKnowledge('creeper danger', { limit: 1 });
    assert.match(rendered, /entity:creeper/);
    assert.match(rendered, /inherited reference data/i);
});

test('planner and chat receive inherited knowledge separately from lived memory (wiring)', async () => {
    const planner = await fs.readFile(new URL('../lib/planner.js', import.meta.url), 'utf8');
    const persona = await fs.readFile(new URL('../lib/persona.js', import.meta.url), 'utf8');
    const chat = await fs.readFile(new URL('../lib/chat.js', import.meta.url), 'utf8');
    assert.match(planner, /formatInheritedKnowledge/);
    assert.match(planner, /buildPersona\(\{ \.\.\.memoryVault, inheritedKnowledge \}\)/);
    assert.match(persona, /inheritedKnowledge/);
    assert.match(persona, /not infallible laws/);
    assert.match(chat, /formatInheritedKnowledge/);
});
