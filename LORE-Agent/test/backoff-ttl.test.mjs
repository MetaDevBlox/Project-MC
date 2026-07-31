import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createBackoff, createTTLCache } from '../lib/util.js';

// --- #9: LLM failure backoff -------------------------------------------------
// The mind loop caught LLM errors, logged, and fell straight through to a 2s
// sleep. A refused connection fails in ~1ms, so a down Ollama became a tight 2s
// retry loop: thousands of log lines an hour, and a reconnect stampede at the
// exact moment Ollama is loading a model back into a 4GB card.

test('backoff starts at zero so the healthy path is never delayed', () => {
    const b = createBackoff({ first: 5000, max: 60000 });
    assert.equal(b.current(), 0);
});

test('backoff grows exponentially and clamps at max', () => {
    const b = createBackoff({ first: 5000, max: 60000 });
    assert.equal(b.next(), 5000);
    assert.equal(b.next(), 10000);
    assert.equal(b.next(), 20000);
    assert.equal(b.next(), 40000);
    assert.equal(b.next(), 60000);
    assert.equal(b.next(), 60000, 'must clamp, not grow without bound');
});

test('a success resets the backoff so one blip does not penalise a recovered agent', () => {
    const b = createBackoff({ first: 5000, max: 60000 });
    b.next(); b.next();
    assert.equal(b.current(), 10000);
    b.reset();
    assert.equal(b.current(), 0);
    assert.equal(b.next(), 5000, 'after reset the ramp must restart from the first step');
});

// --- #7 / #13: TTL cache -----------------------------------------------------
// chat.js rebuilt the entire persona system prompt on EVERY message — a readdir
// plus up to six file reads, producing a different system prompt each turn. That
// invalidates Ollama's KV cache, and because chat and the planner alternate on one
// serial queue with different prompts, they continuously evict each other. The
// planner already caches its prompt for exactly this reason.

test('TTL cache calls the factory once inside the window', async () => {
    let calls = 0;
    const cache = createTTLCache(1000, async () => { calls++; return `built-${calls}`; });
    assert.equal(await cache.get(), 'built-1');
    assert.equal(await cache.get(), 'built-1');
    assert.equal(await cache.get(), 'built-1');
    assert.equal(calls, 1, 'factory ran per call — the KV cache would be evicted every time');
});

test('TTL cache rebuilds after the window expires', async () => {
    let calls = 0;
    const cache = createTTLCache(30, async () => { calls++; return `built-${calls}`; });
    assert.equal(await cache.get(), 'built-1');
    await new Promise(r => setTimeout(r, 50));
    assert.equal(await cache.get(), 'built-2');
    assert.equal(calls, 2);
});

// Concurrent chat messages must not each trigger their own expensive rebuild.
test('concurrent gets share one in-flight build', async () => {
    let calls = 0;
    const cache = createTTLCache(1000, async () => {
        calls++;
        await new Promise(r => setTimeout(r, 20));
        return 'built';
    });
    const all = await Promise.all([cache.get(), cache.get(), cache.get()]);
    assert.deepEqual(all, ['built', 'built', 'built']);
    assert.equal(calls, 1, 'a concurrent burst triggered duplicate rebuilds');
});

test('a failed build is not cached and does not wedge the cache', async () => {
    let calls = 0;
    const cache = createTTLCache(1000, async () => {
        calls++;
        if (calls === 1) throw new Error('vault unreadable');
        return 'recovered';
    });
    await assert.rejects(cache.get(), /vault unreadable/);
    assert.equal(await cache.get(), 'recovered', 'a transient failure poisoned the cache');
});

test('invalidate forces the next get to rebuild', async () => {
    let calls = 0;
    const cache = createTTLCache(10000, async () => `built-${++calls}`);
    assert.equal(await cache.get(), 'built-1');
    cache.invalidate();
    assert.equal(await cache.get(), 'built-2');
});
