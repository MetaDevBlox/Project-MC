import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const dashboard = await fs.readFile(new URL('../lib/dashboard.js', import.meta.url), 'utf8');
const bot = await fs.readFile(new URL('../bot.js', import.meta.url), 'utf8');

test('the HUD shows persistent blocks mined instead of skills and wins', () => {
    assert.match(dashboard, />Blocks mined</);
    assert.match(dashboard, /id="blocks-mined"/);
    assert.match(dashboard, /blocksMined:\s*getBlocksMined\(\)/);
    assert.doesNotMatch(dashboard, />Skills \/ Wins</);
});

test('the exact Mineflayer completed-dig event feeds the persistent counter', () => {
    assert.match(bot, /bot\.on\('diggingCompleted'/);
    assert.match(bot, /recordBlockMined\(\)/);
});
