import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { installBlockMinedCounter, getBlocksMined } from '../lib/stats.js';

const dashboard = await fs.readFile(new URL('../lib/dashboard.js', import.meta.url), 'utf8');
const bot = await fs.readFile(new URL('../bot.js', import.meta.url), 'utf8');

// Mirrors node_modules/mineflayer/lib/plugins/digging.js, which drops EVERY
// diggingCompleted listener from inside its own 'death' handler.
function mineflayerLikeBot() {
    const fake = new EventEmitter();
    fake.on('death', () => fake.removeAllListeners('diggingCompleted'));
    return fake;
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('the HUD shows persistent blocks mined instead of skills and wins', () => {
    assert.match(dashboard, />Blocks mined</);
    assert.match(dashboard, /id="blocks-mined"/);
    assert.match(dashboard, /blocksMined:\s*getBlocksMined\(\)/);
    assert.doesNotMatch(dashboard, />Skills \/ Wins</);
});

test('the exact Mineflayer completed-dig event feeds the persistent counter', () => {
    assert.match(bot, /installBlockMinedCounter\(bot\)/);
});

test('completed digs keep counting after the death that clears Mineflayer listeners', async () => {
    const fake = mineflayerLikeBot();
    const before = getBlocksMined();
    installBlockMinedCounter(fake);

    fake.emit('diggingCompleted', {});
    await tick();
    assert.equal(getBlocksMined(), before + 1, 'the first dig must be counted');

    fake.emit('death');
    fake.emit('spawn');
    fake.emit('diggingCompleted', {});
    await tick();
    assert.equal(getBlocksMined(), before + 2,
        'a dig after respawn must still be counted — the listener has to be re-armed');
});

test('re-arming the completed-dig counter never double-counts a single dig', async () => {
    const fake = mineflayerLikeBot();
    const before = getBlocksMined();
    installBlockMinedCounter(fake);

    // Respawns, chunk reloads and reconnects all re-emit spawn without a death
    // in between, so re-arming must be idempotent.
    fake.emit('spawn');
    fake.emit('spawn');
    fake.emit('spawn');
    fake.emit('diggingCompleted', {});
    await tick();

    assert.equal(getBlocksMined(), before + 1, 'one dig is one block, however often spawn fired');
    assert.equal(fake.listenerCount('diggingCompleted'), 1, 'exactly one listener may be attached');
});
