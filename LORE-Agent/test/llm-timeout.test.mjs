import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

// A server that accepts the connection and then never responds — exactly how a
// GPU stall or a mid-request model reload looks to the client. Node's fetch has
// no body timeout and a 300s headers timeout, so without an explicit abort this
// parks the module's single serial queue for five minutes.
let server;
let llm;

before(async () => {
    server = http.createServer(() => { /* deliberately never respond */ });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();

    // llm.js reads config at module load, so set env before the first import.
    process.env.OLLAMA_HOST = `http://127.0.0.1:${port}`;
    process.env.LORE_LLM_TIMEOUT_MS = '400';
    llm = await import('../lib/llm.js');
});

after(async () => {
    // Drop the aborted sockets FIRST — close() alone waits on them and stalls teardown.
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
});

test('a hung Ollama rejects as a typed timeout instead of hanging the queue', async () => {
    const startedAt = Date.now();
    await assert.rejects(
        llm.chat({ user: 'plan my next action' }),
        (err) => {
            assert.equal(err.name, 'LLMUnavailableError',
                'a timeout must surface as the typed error every call site already handles');
            assert.equal(err.token, 'LLM_TIMEOUT',
                'callers need a stable token to branch on, not a message match');
            return true;
        }
    );
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed < 3000, `abort did not fire — took ${elapsed}ms (undici would allow 300000ms)`);
});

// Head-of-line blocking is the real damage: every subsystem shares one serial
// queue, so a stalled request must release it for the next caller.
test('a timed-out request releases the serial queue for the next caller', async () => {
    const startedAt = Date.now();
    await assert.rejects(llm.chat({ user: 'second call' }), /timeout|timed out/i);
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed < 3000, `queue stayed wedged behind the previous request — ${elapsed}ms`);
});
