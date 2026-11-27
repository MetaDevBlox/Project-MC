import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    createProgressMonitor, OSCILLATION_WINDOW, OSCILLATION_NET_RATIO
} from '../lib/progress-monitor.js';

// THE CLASS OF BUG THIS EXISTS FOR, from one day of live incidents:
//
//   explore -> explore, 186 consecutive, each "completed" and "productive":
//     (75.47,53.5) -> target (78,45) -> arrives (78.51,45.68)
//     (78.51,45.68) -> target (75,53) -> arrives (75.47,53.5)
//     ...twenty round trips, eight blocks each, net displacement zero.
//
// Every existing measure said this was working. The action completed, the outcome
// judge called it productive, the ledger recorded success, the habit learner was
// being taught that explore works here. The agent walked roughly 1.5km between two
// points nine blocks apart.
//
// Gross distance travelled with near-zero NET displacement is the signature, and it
// is action-agnostic — it catches ping-ponging between frontier cells, between food
// sectors, or any future variant, without knowing anything about why.

test('genuine travel is never flagged', () => {
    const monitor = createProgressMonitor();
    for (let step = 0; step < OSCILLATION_WINDOW + 4; step++) {
        const verdict = monitor.record('explore', { x: step * 8, z: 0 });
        assert.equal(verdict.oscillating, false, `flagged at step ${step} while walking a straight line`);
    }
});

test('the live ping-pong is caught', () => {
    const monitor = createProgressMonitor();
    const ends = [{ x: 75, z: 53 }, { x: 79, z: 46 }];
    let verdict = { oscillating: false };
    for (let step = 0; step < OSCILLATION_WINDOW + 2; step++) {
        verdict = monitor.record('explore', ends[step % 2]);
    }
    assert.equal(verdict.oscillating, true,
        'twenty round trips between two points is not exploration');
    assert.equal(verdict.action, 'explore');
    assert.ok(verdict.gross > verdict.net * OSCILLATION_NET_RATIO,
        'the signature is distance travelled without displacement');
});

test('standing still is not oscillation — that is a different fault', () => {
    const monitor = createProgressMonitor();
    let verdict;
    for (let step = 0; step < OSCILLATION_WINDOW + 2; step++) {
        verdict = monitor.record('idle', { x: 10, z: 10 });
    }
    assert.equal(verdict.oscillating, false,
        'a body that never moves is stalled, not ping-ponging; gross is zero too');
});

test('changing action resets the window', () => {
    const monitor = createProgressMonitor();
    const ends = [{ x: 0, z: 0 }, { x: 9, z: 0 }];
    for (let step = 0; step < OSCILLATION_WINDOW; step++) monitor.record('explore', ends[step % 2]);
    const afterSwitch = monitor.record('mine_stone', ends[0]);
    assert.equal(afterSwitch.oscillating, false, 'a different action is a fresh question');
});

test('clearing after intervention stops it firing on every subsequent record', () => {
    const monitor = createProgressMonitor();
    const ends = [{ x: 0, z: 0 }, { x: 9, z: 0 }];
    let verdict;
    for (let step = 0; step < OSCILLATION_WINDOW + 2; step++) {
        verdict = monitor.record('explore', ends[step % 2]);
    }
    assert.equal(verdict.oscillating, true);
    monitor.reset();
    assert.equal(monitor.record('explore', ends[0]).oscillating, false,
        'once acted on, the detector must not keep shouting about the same window');
});

test('it reports where the body has been pinned, so a caller can avoid it', () => {
    const monitor = createProgressMonitor();
    const ends = [{ x: 75, z: 53 }, { x: 79, z: 46 }];
    let verdict;
    for (let step = 0; step < OSCILLATION_WINDOW + 2; step++) {
        verdict = monitor.record('explore', ends[step % 2]);
    }
    assert.ok(Array.isArray(verdict.pinnedTo) && verdict.pinnedTo.length >= 2,
        'the caller needs the cells to exclude, not just the fact it is stuck');
});
