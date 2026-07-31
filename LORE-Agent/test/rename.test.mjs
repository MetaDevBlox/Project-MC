import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import { fileURLToPath } from 'url';
import path from 'path';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = f => fs.readFile(path.join(here, '..', f), 'utf-8');

test('persona introduces the agent as LORE, not META', async () => {
    const persona = await read('lib/persona.js');
    assert.ok(persona.includes('You are LORE'), 'persona must call the agent LORE');
    assert.ok(!/\bYou are META\b/.test(persona), 'persona must not call the agent META');
});

test('bot logs in as LORE', async () => {
    const bot = await read('bot.js');
    // Tolerant of Task 12, which rewrites this line to `process.env.LORE_NAME || 'LORE'`.
    // Asserting the literal `username: 'LORE'` here would turn green now and red at Task 12.
    assert.ok(/username:[^\n]*'LORE'/.test(bot), "bot username must default to 'LORE'");
    assert.ok(!/'META'/.test(bot), "bot must not reference the old agent name");
});

test('chat replies in-character as LORE', async () => {
    const chat = await read('lib/chat.js');
    assert.ok(chat.includes('Reply as LORE'), 'chat must instruct replies as LORE');
    assert.ok(!chat.includes('Reply as META'), 'chat must not instruct replies as META');
});

test('llm transport targets the lore-agent fine-tune, not the retired gemma model', async () => {
    // The LLM was migrated 2026-07-17 from gemma4:e4b to the user's custom fine-tune
    // "lore-agent" (Llama 3.2 3B) and llm.js was rewritten to talk to Ollama's REST API
    // directly. This guards that migration in both directions: the current model must be
    // present, and the retired gemma model must not linger in the transport.
    const llm = await read('lib/llm.js');
    assert.ok(llm.includes('lore-agent'), 'the agent must speak to the custom lore-agent fine-tune');
    assert.ok(!llm.includes('gemma4'), 'the retired gemma4 model must not remain in the transport');
});

test('no case-sensitive Gemma agent-nickname references in lib/', async () => {
    const libDir = path.join(here, '..', 'lib');
    const files = await fs.readdir(libDir);
    const jsFiles = files.filter(f => f.endsWith('.js'));

    for (const file of jsFiles) {
        const content = await fs.readFile(path.join(libDir, file), 'utf-8');
        assert.ok(
            !/\bGemma\b/.test(content),
            `lib/${file} contains the case-sensitive token "Gemma" — agent nickname must be "LORE" not "Gemma"`
        );
    }
});
