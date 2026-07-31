import { test } from 'node:test';
import assert from 'node:assert/strict';

import { homeSecurityDecision } from '../lib/actions.js';

test('an unloaded home preserves the last physically verified door state', () => {
    assert.equal(homeSecurityDecision({
        persisted: true, observable: false, doorObserved: false
    }), true);
});

test('a nearby physical observation can confirm or invalidate the door state', () => {
    assert.equal(homeSecurityDecision({
        persisted: false, observable: true, doorObserved: true
    }), true);
    assert.equal(homeSecurityDecision({
        persisted: true, observable: true, doorObserved: false
    }), false);
});
