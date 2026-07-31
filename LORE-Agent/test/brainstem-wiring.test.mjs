import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import { fileURLToPath } from 'url';
import path from 'path';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = f => fs.readFile(path.join(here, '..', f), 'utf-8');

test('bot.js starts the brainstem', async () => {
    const bot = await read('bot.js');
    assert.ok(bot.includes('startBrainstem'), 'bot must start the brainstem reflex layer');
    assert.match(bot, /allow1by1towers\s*=\s*false/,
        'surface pathing must not jump-place a tower underneath the agent');
    assert.match(bot, /movements\.canDig\s*=\s*false/,
        'generic navigation must never improvise an excavation route');
});

test('reflex.js delegates threat proximity to the brainstem, with no duplicate flee loop', async () => {
    const reflex = await read('lib/reflex.js');
    // The old generic flee loop MOVED into the brainstem (it is not deleted — zombies are
    // 45% of deaths). reflex.js must no longer run its own competing 750ms flee interval.
    assert.ok(!/Reflex: fleeing/.test(reflex), 'the old flee loop must no longer live here');
    assert.ok(reflex.includes('eatForRecovery'),
        'auto-eat reflex must remain and continue through enough portions to restore regeneration');
    assert.ok(reflex.includes('SELF-PRESERVATION'), 'low-health intent steering must remain');
});

test('zombie coverage survives the move into the brainstem', async () => {
    const brainstem = await read('lib/brainstem.js');
    assert.ok(brainstem.includes('MELEE_RANGE'), 'generic melee hostiles must still be handled');
    assert.ok(/equipBestWeapon/.test(brainstem), 'cornered fight-back must be preserved');
});
