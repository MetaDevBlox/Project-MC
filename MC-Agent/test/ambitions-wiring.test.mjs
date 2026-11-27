import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

// Wiring: the Ledger of Ambitions and the Atlas must actually reach the mind
// (prompt blocks + dawn hook), the boot path, the HUD, and the reset script —
// a module nothing calls is a feature that does not exist.

async function src(rel) {
    return fs.readFile(new URL(rel, import.meta.url), 'utf-8');
}

test('planner: both blocks feed the prompt, dawn reviews the project, k trimmed to 2', async () => {
    const planner = await src('../lib/planner.js');
    assert.match(planner, /formatProjectPrompt\(bot,\s*dayNumber\)/, 'project block built each cycle');
    assert.match(planner, /formatPlacesPrompt\(/, 'places block built each cycle');
    assert.match(planner, /dawnProjectReview\(bot,\s*dayNumber\)\.catch/, 'dawn hook fire-and-forget with catch');
    assert.match(planner, /retrieveRelevant\(situation,\s*\{[\s\S]*?k:\s*2,[\s\S]*?includeJournals:\s*false[\s\S]*?\}\)/,
        'motor recall is trimmed to k:2 and excludes literary journals');
    assert.match(planner, /explore \(args \{"place":"p7"\}/, 'the actions doc teaches tag-based travel');
});

test('bot boot: projects and places init, scanner starts on spawn', async () => {
    const bot = await src('../bot.js');
    assert.match(bot, /initProjects\(\)/);
    assert.match(bot, /initPlaces\(\)/);
    assert.match(bot, /startPlacesScanner\(bot\)/);
});

test('reset script archives and reseeds the new state files', async () => {
    const reset = await src('../scripts/reset-world.mjs');
    assert.match(reset, /'\.projects\.json'/);
    assert.match(reset, /'\.places\.json'/);
});

test('HUD serves the project card and places count', async () => {
    const dash = await src('../lib/dashboard.js');
    assert.match(dash, /project:/, '/status carries the active project');
    assert.match(dash, /placesCount/, '/status carries the atlas size');
});
