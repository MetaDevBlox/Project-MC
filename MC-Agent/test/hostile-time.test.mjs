import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isNight, isHostileTime } from '../lib/telemetry.js';

const botAt = (timeOfDay, age = 48000) => ({ time: { timeOfDay, age } });

test('sleep window and hostile-safety window differ at late dawn', () => {
    assert.equal(isNight(botAt(23717)), false);
    assert.equal(isHostileTime(botAt(23717)), true,
        'the captured dawn zombie death must remain inside the safety window');
});

test('post-sunrise clearance holds briefly after the clock wraps', () => {
    assert.equal(isHostileTime(botAt(500)), true);
    assert.equal(isHostileTime(botAt(1000)), false);
});

test('a brand-new world does not invent a preceding-night threat at tick zero', () => {
    assert.equal(isHostileTime(botAt(0, 0)), false);
});
