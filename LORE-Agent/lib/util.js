import fs from 'node:fs/promises';

export function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// Durable JSON persistence for the agent's small state files (ledger summary,
// stats, habits).
//
// Two guarantees, both needed:
//  1. SERIALIZED per path. ledger.record() fires un-awaited from the body loop on
//     every action while recordDeath() fires from the death handler. Unserialized,
//     those writes complete out of order and a stale summary overwrites a newer
//     one — measured, not theoretical.
//  2. ATOMIC via temp-file + rename. rename() swaps the directory entry in one
//     step, so a concurrent reader sees the whole old file or the whole new one
//     and never a truncated one. Removes the write-in-place truncate window that
//     would otherwise land in initLedger's `catch { /* first run */ }` and reset
//     lifetime stats to {}.
const _writeQueues = new Map();

// Windows does not allow rename() onto a file another handle has open, and Node's
// fs.readFile does not open with FILE_SHARE_DELETE — so a concurrent reader makes
// the swap fail with EPERM/EACCES/EBUSY. Readers here are short (a JSON state
// file), so a brief retry clears it.
//
// On exhausted retries we THROW rather than degrading to an in-place write. An
// in-place write is torn-readable (measured: 3 bad reads in 1147 under contention),
// and these files are rewritten every few seconds — dropping one write is strictly
// better than publishing one a reader can catch half-written. Callers already treat
// persistence failures as non-fatal.
const RENAME_RETRIES = 5;
const RENAME_BACKOFF_MS = 20;
const RENAME_CONTENDED = new Set(['EPERM', 'EACCES', 'EBUSY']);

export function atomicWriteJSON(file, value) {
    const prev = _writeQueues.get(file) ?? Promise.resolve();
    const next = prev.then(async () => {
        const payload = JSON.stringify(value);
        // Unique temp name: concurrent processes must not share a scratch path.
        const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
        try {
            await fs.writeFile(tmp, payload);
            for (let attempt = 0; ; attempt++) {
                try {
                    await fs.rename(tmp, file);
                    return;
                } catch (err) {
                    if (!RENAME_CONTENDED.has(err.code) || attempt >= RENAME_RETRIES) throw err;
                    await new Promise(r => setTimeout(r, RENAME_BACKOFF_MS * (attempt + 1)));
                }
            }
        } finally {
            // Always clear scratch, on every exit path including the fallback.
            await fs.unlink(tmp).catch(() => {});
        }
    });
    // A failed write must not poison the chain for subsequent writers. The map is
    // keyed by path and this agent persists exactly three files, so it is bounded
    // by design — no eviction needed.
    _writeQueues.set(file, next.catch(() => {}));
    return next;
}

// Serializes access to a single shared physical resource. The held-item slot is
// the motivating case: bot.equip(x,'hand') is a write that three independent
// timers (tryEat, the body loop's block placement, equipBestWeapon) all perform,
// and an equip-then-use pair is only correct if nothing equips in between.
// A rejected section must release the lock like any other, or one failed equip
// would wedge the hand for the rest of the run.
// Exponential backoff for a failing dependency. Starts at zero so a healthy agent
// is never slowed; ramps only once something is actually broken, and clamps so it
// still retries at a sane floor. reset() on success, so one blip does not keep
// penalising an agent that already recovered.
export function createBackoff({ first = 5000, max = 60000 } = {}) {
    let delay = 0;
    return {
        next() {
            delay = delay ? Math.min(delay * 2, max) : first;
            return delay;
        },
        reset() { delay = 0; },
        current() { return delay; }
    };
}

// Memoize an expensive async build for a fixed window.
//
// Motivating case: rebuilding the persona system prompt per chat message meant a
// different system prompt every turn, which evicts Ollama's KV cache — the single
// biggest prompt-eval cost on local inference. Concurrent callers share one build
// so a burst of messages cannot trigger duplicate work, and a failed build is not
// cached so a transient vault read error cannot wedge conversation permanently.
export function createTTLCache(ttlMs, factory) {
    let value = null;
    let builtAt = 0;
    let inFlight = null;
    return {
        async get() {
            if (value !== null && Date.now() - builtAt < ttlMs) return value;
            if (inFlight) return inFlight;
            inFlight = (async () => {
                try {
                    const built = await factory();
                    value = built;
                    builtAt = Date.now();
                    return built;
                } finally {
                    inFlight = null;
                }
            })();
            return inFlight;
        },
        invalidate() { value = null; builtAt = 0; }
    };
}

export function createMutex() {
    let tail = Promise.resolve();
    return function withLock(fn) {
        const run = tail.then(fn, fn);
        tail = run.then(() => {}, () => {});
        return run;
    };
}

// Always clears its timer. Without the finally, a settled race still leaves the
// timer pending for its full duration — and the agent uses 60s ceilings (skill
// runs, corpse runs), so every call pinned a closure and held the event loop open
// long after the operation finished.
export function withTimeout(promise, ms, label = 'operation') {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
