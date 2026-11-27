import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

// LIVE, permanent-day world. The dominant loop in the console:
//
//   Wood is a surface resource — climbing to dry ground before searching.
//   Retracing my own trail out — 1 hops back to open sky.
//   Walked out on my own trail — no digging needed.
//   Open sky reached, but this is not a stable surface
//     (insufficient_connected_ground); continuing recovery.
//   Spine: [explore] — surface recovery is in progress
//   explore keeps accomplishing nothing here — stopping to rethink.
//   ...repeating indefinitely
//
// The body climbed out. It was standing on dry ground under open sky — which is
// what surface recovery is FOR. It was rejected because the patch it stood on had
// fewer than six connected walkable cells, so recovery never completed, re-opened
// on the next surface action, and the spine forced explore forever.
//
// Two different questions were sharing one predicate:
//   "am I out of the hole?"          -> dry ground, open sky. Recovery is done.
//   "is this a good place to work?"  -> six connected cells, sky, a way back.
// The second is a site-quality standard. It must not hold a surfaced body hostage.

test('surfacing completes on dry open ground, stable or not (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    const at = src.indexOf('Open sky reached');
    assert.ok(at > 0, 'the retrace branch must still exist');
    // Precisely: the dry-ground escape must sit BEFORE the "continuing recovery"
    // log and must close the episode, otherwise a surfaced body stays in recovery.
    const branch = src.slice(at - 900, at + 200);
    const dryCheck = branch.indexOf('if (isDrySurfacePosition(bot))');
    const giveUp = branch.indexOf('continuing recovery');
    assert.ok(dryCheck > 0, 'surfacing must be tested on dry open ground');
    assert.ok(dryCheck < giveUp,
        'the dry-ground exit has to come before giving up and re-demanding the climb');
    assert.match(branch.slice(dryCheck, giveUp), /endSurfaceRecovery\('reached_dry_open_ground'\)/,
        'and it must close the episode with its own honest reason');
});

test('a genuinely good patch is still recorded as the stable surface', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');
    const at = src.indexOf('Open sky reached');
    const branch = src.slice(at - 1200, at + 700);
    assert.match(branch, /setLastStableSurface\(/,
        'the stability standard still earns the remembered-surface record');
});

test('the site-quality thresholds are untouched', async () => {
    const { STABLE_SURFACE_MIN_CONNECTED, STABLE_SURFACE_MIN_SKY_COLUMNS } =
        await import('../lib/perception.js');
    assert.equal(STABLE_SURFACE_MIN_CONNECTED, 6,
        'a single open-sky ledge is still not a settlement site');
    assert.equal(STABLE_SURFACE_MIN_SKY_COLUMNS, 3);
});
