import { test } from 'node:test';
import assert from 'node:assert/strict';

import { acquireBotControl, releaseBotControl, markBodyBusy, isValidating } from '../lib/skills.js';

const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));

// The production race: isValidating() is checked ONCE at the top of each body
// iteration, then executeAction runs for up to 60s. A flag raised mid-action does
// not stop the body — both drivers then issue pathfinder goals, and
// mineflayer-pathfinder rejects whichever goto was in flight with GoalChanged.
test('acquireBotControl waits for an in-flight body action to finish', async () => {
    const order = [];
    markBodyBusy(true); // body is mid-executeAction, as it would be for a 60s corpse run

    const validation = acquireBotControl(5000).then(() => { order.push('validation-acquired'); });

    await tick(50);
    // The lease must NOT have been granted while the body is still executing.
    assert.deepEqual(order, [], 'validation took control while the body was still acting');

    order.push('body-finished');
    markBodyBusy(false);

    await validation;
    releaseBotControl();
    assert.deepEqual(order, ['body-finished', 'validation-acquired']);
});

// The flag must go up IMMEDIATELY on acquire, not after the wait — otherwise the
// body starts a fresh action during the handover window and we are racing again.
test('acquireBotControl blocks new body actions immediately, before the body yields', async () => {
    markBodyBusy(true);
    assert.equal(isValidating(), false);

    const validation = acquireBotControl(5000);
    await tick(10);
    assert.equal(isValidating(), true, 'body could still start a new action during handover');

    markBodyBusy(false);
    await validation;
    releaseBotControl();
    assert.equal(isValidating(), false);
});

// A wedged body must not hang the dawn Lab forever, and a failed acquire must
// not leave the validation flag stuck on — that would park the body permanently.
test('acquireBotControl times out and clears the flag if the body never yields', async () => {
    markBodyBusy(true);
    await assert.rejects(acquireBotControl(100), /did not yield/);
    assert.equal(isValidating(), false, 'a failed acquire left the body parked forever');
    markBodyBusy(false);
});

test('releaseBotControl lets the body run again', async () => {
    markBodyBusy(false);
    await acquireBotControl(1000);
    assert.equal(isValidating(), true);
    releaseBotControl();
    assert.equal(isValidating(), false);
});

test('body-owned write_skill validation never waits for its own busy flag', async () => {
    markBodyBusy(true);
    const started = Date.now();
    await acquireBotControl(100, { bodyAlreadyOwns: true });
    assert.ok(Date.now() - started < 50,
        'a body-owned validation lease circularly waited for the body action to finish');
    assert.equal(isValidating(), true);
    releaseBotControl();
    markBodyBusy(false);
});
