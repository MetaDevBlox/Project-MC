import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import { fileURLToPath } from 'url';
import path from 'path';

const here = path.dirname(fileURLToPath(import.meta.url));

test('bot connection is env-driven with safe defaults', async () => {
    const bot = await fs.readFile(path.join(here, '..', 'bot.js'), 'utf-8');
    assert.ok(bot.includes('LORE_HOST'), 'host must come from LORE_HOST');
    assert.ok(bot.includes('LORE_PORT'), 'port must come from LORE_PORT');
    assert.ok(/LORE_NAME[^\n]*'LORE'/.test(bot), "username default must be 'LORE'");
});
