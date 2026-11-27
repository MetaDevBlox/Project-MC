import { test } from 'node:test';
import assert from 'node:assert/strict';

import { homeStatusLine } from '../lib/architecture.js';

// THE HOUSE IT COULD NOT SEE. Live, day 36: the agent was 300 blocks away hollowing
// out a cave, carrying 16 torches and 2 birch doors, while its own cabin stood with no
// chest, no torch and its door already hung. It was not ignoring the job — its status
// line said "BUILD_STATUS no site yet — ready to build", because the BUILD was
// genuinely finished and the site record cleared. Missing fixtures are only observable
// within about 20 blocks, so from a cave far away an unfinished home is invisible.
//
// This line makes the outstanding work legible from anywhere. It states the facts and
// the distance; whether to walk back, and when, stays the agent's decision.

test('an unfinished home names what it still owes and how far away it is', () => {
    const line = homeStatusLine({
        home: { x: 33, y: 79, z: 4 },
        outstanding: ['chest', 'torch'],
        position: { x: 286, z: 102 }
    });
    assert.match(line, /HOME/);
    assert.match(line, /chest/);
    assert.match(line, /torch/);
    assert.match(line, /2\d\d blocks away/, 'distance is the whole decision — 33,4 to 286,102 is ~271');
});

test('a finished home says so plainly instead of nagging', () => {
    const line = homeStatusLine({
        home: { x: 33, y: 79, z: 4 },
        outstanding: [],
        position: { x: 40, z: 10 }
    });
    assert.match(line, /finished|complete/i);
    assert.doesNotMatch(line, /needs/i);
});

test('standing at home does not report a distance to travel', () => {
    const line = homeStatusLine({
        home: { x: 33, y: 79, z: 4 },
        outstanding: ['chest'],
        position: { x: 34, z: 5 }
    });
    assert.match(line, /chest/);
    assert.doesNotMatch(line, /blocks away/, 'it is standing in the doorway; distance is noise');
});

test('with no home at all there is nothing to report', () => {
    assert.equal(homeStatusLine({ home: null, outstanding: [], position: { x: 0, z: 0 } }), null);
});

// An all-clear that was never checked is a fabrication, and it would remove the only
// reason to go and look. Fixtures are observable within ~20 blocks and nowhere else.
test('a house never inspected is reported as unverified, not as finished', () => {
    const line = homeStatusLine({
        home: { x: 33, y: 79, z: 4 },
        outstanding: null,
        position: { x: 286, z: 102 }
    });
    assert.match(line, /unverified/);
    assert.doesNotMatch(line, /finished/,
        'it has never been close enough to know that');
    assert.match(line, /2\d\d blocks away/);
});
