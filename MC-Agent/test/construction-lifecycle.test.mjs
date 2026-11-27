import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Vec3 } from 'vec3';

import {
    abandonSite, initArchitecture, lockSite, siteState, updateSite
} from '../lib/architecture.js';
import { zeroProgressSiteInvalidReason } from '../lib/actions.js';
import {
    initSurvivalControl, beginSiteEstablishment, recordSiteReturnAttempt,
    SITE_RETURN_ATTEMPT_LIMIT
} from '../lib/survival-control.js';

const botAt = position => ({
    entity: { position },
    inventory: { items: () => [] },
    game: { minY: -64, height: 384 },
    blockAt(pos) {
        return {
            name: pos.y <= 63 ? 'stone' : 'air',
            boundingBox: pos.y <= 63 ? 'block' : 'empty',
            position: pos,
            shapes: pos.y <= 63 ? [[0, 0, 0, 1, 1, 1]] : []
        };
    }
});

test('a zero-progress proposal is surveyed, abandonable, and archived with its reason', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-construction-lifecycle-'));
    await initArchitecture(dir);
    lockSite({
        blueprint: 'starter_cabin',
        anchor: { x: 200, y: 64, z: 0 },
        total: 80,
        day: 1,
        material: 'cobblestone'
    });
    assert.equal(siteState().lifecycle, 'surveyed');

    // Distance used to abandon the plan outright, and that rule alone destroyed
    // three cabins in one live run at 0/80 — the body had merely been carried off
    // by a night hold or a death. Being far from a site is a fact about the body.
    await initSurvivalControl(dir);
    beginSiteEstablishment({ x: 200, y: 64, z: 0 }, 'starter_cabin');
    assert.equal(zeroProgressSiteInvalidReason(botAt(new Vec3(0, 64, 0))), null,
        'a distant site is a site to walk back to');

    for (let attempt = 0; attempt < SITE_RETURN_ATTEMPT_LIMIT; attempt++) {
        recordSiteReturnAttempt({ reached: false, reason: 'no_route' });
    }
    assert.match(zeroProgressSiteInvalidReason(botAt(new Vec3(0, 64, 0))), /could not be reached/i,
        'a site the body repeatedly fails to reach is genuinely unreachable');

    abandonSite('unreachable zero-progress proposal');
    const abandoned = siteState();
    assert.equal(abandoned.blueprint, null);
    assert.equal(abandoned.abandoned.at(-1).lifecycle, 'abandoned');
    assert.match(abandoned.abandoned.at(-1).reason, /unreachable/i);
});

test('the first verified block commits the cabin and prevents automatic stale-site abandonment', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lore-construction-commit-'));
    await initArchitecture(dir);
    lockSite({
        blueprint: 'starter_cabin',
        anchor: { x: 200, y: 64, z: 0 },
        total: 80,
        day: 1,
        material: 'dirt'
    });
    updateSite({ placed: 1, cursor: 1 });
    const active = siteState();
    assert.equal(active.lifecycle, 'in_progress');
    assert.equal(zeroProgressSiteInvalidReason(botAt(new Vec3(0, 64, 0)), active), null,
        'a physically started structure must be resumed or repaired, not silently re-sited');
});
