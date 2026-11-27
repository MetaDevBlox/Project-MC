import { test } from 'node:test';
import assert from 'node:assert/strict';

import { homeMaintenanceWork } from '../lib/actions.js';

// THE ORPHANED FIXTURES. Live: the cabin was verified, the door installed and the
// home registered — with torch and chest still missing. They were never installed,
// because nothing owned them:
//
//   build_house   -> "a verified home already exists. Use upgrade_home..."  (refuses)
//   maintain_home -> only clears interior vegetation and fills apron holes
//
// Worse, establishedHomeContext verified the structure WITHOUT requiredFixtures, so
// a missing torch could not even be seen, and inspectHomeMaintenance reported
// needed:false — so the spine never scheduled maintenance to notice. A home could be
// "finished" and permanently unfurnished, with no routine responsible for the gap.

test('a home still missing fixtures needs maintenance', () => {
    const work = homeMaintenanceWork({
        vegetation: 0, groundHoles: 0, missingFixtures: ['torch', 'chest']
    });
    assert.equal(work.needed, true, 'an unlit, chestless home is not finished');
    // Sorted: the listing order follows REQUIRED_HOME_FIXTURES, which is not the
    // invariant here — WHICH fixtures are owed is.
    assert.deepEqual([...work.fixtures].sort(), ['chest', 'torch']);
});

test('landscaping alone still counts as work', () => {
    assert.equal(homeMaintenanceWork({ vegetation: 2, groundHoles: 0 }).needed, true);
    assert.equal(homeMaintenanceWork({ vegetation: 0, groundHoles: 3 }).needed, true);
});

test('a missing blueprint shell cell is structural maintenance', () => {
    const work = homeMaintenanceWork({ missingStructure: 1 });
    assert.equal(work.structural, true);
    assert.equal(work.needed, true);
});

test('a tidy, fully furnished home needs nothing', () => {
    const work = homeMaintenanceWork({
        vegetation: 0, groundHoles: 0, missingFixtures: []
    });
    assert.equal(work.needed, false);
    assert.deepEqual(work.fixtures, []);
});

// Only real home fixtures count — an unrelated absence must not keep maintenance
// permanently "needed", which would be its own never-ending loop.
test('unknown missing items do not manufacture endless maintenance', () => {
    const work = homeMaintenanceWork({
        vegetation: 0, groundHoles: 0, missingFixtures: ['jukebox', 'anvil']
    });
    assert.equal(work.needed, false);
    assert.deepEqual(work.fixtures, []);
});
