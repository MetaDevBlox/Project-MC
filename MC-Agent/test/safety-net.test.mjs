import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const run = promisify(execFile);

// Must be a child process: the whole point is what the PROCESS does when a
// rejection escapes. Node 26 defaults to --unhandled-rejections=throw, so an
// unguarded agent dies at 3am with no operator watching.
async function runScript(source) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-safety-'));
    const file = path.join(dir, 'probe.mjs');
    await fs.writeFile(file, source);
    try {
        const { stdout, stderr } = await run(process.execPath, [file], { timeout: 15000 });
        return { code: 0, stdout, stderr };
    } catch (err) {
        return { code: err.code ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
}

const netUrl = () => JSON.stringify(
    new URL('../lib/safety-net.js', import.meta.url).href
);

// Baseline: prove the hazard is real in this exact Node build before proving the fix.
test('without the net an unhandled rejection kills the process', async () => {
    const result = await runScript(`
        Promise.reject(new Error('stray rejection'));
        setTimeout(() => console.log('SURVIVED'), 100);
    `);
    assert.notEqual(result.code, 0, 'expected Node to terminate on an unhandled rejection');
    assert.ok(!result.stdout.includes('SURVIVED'), 'process should not have reached the timeout');
});

test('installSafetyNet contains an unhandled rejection and keeps the agent alive', async () => {
    const result = await runScript(`
        const { installSafetyNet } = await import(${netUrl()});
        installSafetyNet();
        Promise.reject(new Error('stray rejection'));
        setTimeout(() => console.log('SURVIVED'), 100);
    `);
    assert.equal(result.code, 0, `agent died despite the safety net: ${result.stderr ?? ''}`);
    assert.ok(result.stdout.includes('SURVIVED'), 'agent did not keep running after the rejection');
});

test('installSafetyNet contains a synchronous uncaught exception too', async () => {
    const result = await runScript(`
        const { installSafetyNet } = await import(${netUrl()});
        installSafetyNet();
        setTimeout(() => { throw new Error('stray throw'); }, 10);
        setTimeout(() => console.log('SURVIVED'), 200);
    `);
    assert.equal(result.code, 0, `agent died on an uncaught exception: ${result.stderr ?? ''}`);
    assert.ok(result.stdout.includes('SURVIVED'));
});

// A transient socket break (server rebooting/generating the world) is a known,
// recoverable event — one calm line, not a nine-line stack with a siren. It must
// still be contained AND still name its error code.
test('transient network errors are contained with a calm one-liner, not a stack', async () => {
    const result = await runScript(`
        const { installSafetyNet } = await import(${netUrl()});
        installSafetyNet();
        const err = new Error('write ECONNRESET');
        err.code = 'ECONNRESET';
        err.syscall = 'write';
        setTimeout(() => { throw err; }, 10);
        setTimeout(() => console.log('SURVIVED'), 200);
    `);
    assert.equal(result.code, 0, `agent died on a transient socket error: ${result.stderr ?? ''}`);
    assert.ok(result.stdout.includes('SURVIVED'));
    const out = result.stdout + (result.stderr ?? '');
    assert.match(out, /ECONNRESET/, 'the code is still named for the operator');
    assert.ok(!/UNCAUGHT EXCEPTION/.test(out), 'a routine reset is not announced as a crash');
    assert.ok(!/at .*stream_base_commons/.test(out), 'no stack spam for a known transient');
});

// Containment must never mean silence — an operator reading morning logs has to
// see what happened, or the net just hides bugs.
test('contained failures are reported, not swallowed', async () => {
    const result = await runScript(`
        const { installSafetyNet } = await import(${netUrl()});
        installSafetyNet();
        Promise.reject(new Error('distinctive-marker-9f3a'));
        setTimeout(() => console.log('SURVIVED'), 100);
    `);
    assert.match(result.stdout + (result.stderr ?? ''), /distinctive-marker-9f3a/,
        'the contained rejection was never surfaced to the operator');
});
