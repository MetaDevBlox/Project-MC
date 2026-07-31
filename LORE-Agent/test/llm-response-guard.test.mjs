import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

// Ollama can answer HTTP 200 with a body that carries no message — e.g. a
// `done_reason: "load"` response while the model is still being pulled into VRAM,
// or a JSON error object. `data.message.content` then throws a raw TypeError,
// which is NOT the typed LLMUnavailableError every call site branches on. The
// planner's backoff keys on err.name, so a TypeError silently skips the backoff.
let server;
let llm;
let reply = {};

before(async () => {
    server = http.createServer((req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(typeof reply === 'string' ? reply : JSON.stringify(reply));
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    process.env.OLLAMA_HOST = `http://127.0.0.1:${server.address().port}`;
    llm = await import('../lib/llm.js');
});

after(async () => {
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
});

test('a 200 with no message surfaces as the typed error, not a TypeError', async () => {
    reply = { done_reason: 'load', done: true };
    await assert.rejects(llm.chat({ user: 'plan' }), (err) => {
        assert.equal(err.name, 'LLMUnavailableError',
            `got ${err.name} — callers and the planner backoff both key on the typed error`);
        assert.equal(err.token, 'LLM_EMPTY_RESPONSE');
        return true;
    });
});

test('a 200 with a message but null content is also rejected', async () => {
    reply = { message: { role: 'assistant', content: null } };
    await assert.rejects(llm.chat({ user: 'plan' }), (err) => {
        assert.equal(err.name, 'LLMUnavailableError');
        return true;
    });
});

test('a 200 carrying an error object is rejected rather than parsed as a plan', async () => {
    reply = { error: 'model "lore-agent" not found' };
    await assert.rejects(llm.chat({ user: 'plan' }), (err) => {
        assert.equal(err.name, 'LLMUnavailableError');
        return true;
    });
});

test('a malformed (non-JSON) body is rejected as the typed error', async () => {
    reply = '<html>502 Bad Gateway</html>';
    await assert.rejects(llm.chat({ user: 'plan' }), (err) => {
        assert.equal(err.name, 'LLMUnavailableError',
            'a proxy returning HTML crashed res.json() with an untyped error');
        return true;
    });
});

test('a well-formed reply still returns its content unchanged', async () => {
    reply = { message: { role: 'assistant', content: '{"action":"explore"}' } };
    assert.equal(await llm.chat({ user: 'plan' }), '{"action":"explore"}');
});
