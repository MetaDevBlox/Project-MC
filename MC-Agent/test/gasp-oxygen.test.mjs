import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isDrowning, GASP_ENGAGE_O2 } from '../lib/brainstem.js';

// PROVEN BY LIVE DIAGNOSTIC — 189 of 189 air-loss ticks:
//   o2=15 ... o2=0  inWater=false  headWater=false  | +0:air +1:air +1.62:air +2:air
//
// Both submersion signals read false through complete 20 -> 0 drownings:
//   - bot.entity.isInWater (prismarine-physics bounding-box flag)
//   - the block at eye height (my first fix, which I wrongly declared correct)
//
// The client's world model simply does not agree that the agent is in water. The
// ONLY signal that tracked reality is bot.oxygenLevel, which the SERVER sends and
// which fell 20 -> 0 exactly as the agent drowned.
//
// So: stop asking where the agent is, and ask what is happening to it. Air only
// falls underwater; on dry land it refills. A falling meter IS drowning, and that
// also preserves the original anti-fly intent — a stale reading on land shows air
// RISING, which never triggers.

test('air falling means drowning', () => {
    assert.equal(isDrowning(15, 16), true);
    assert.equal(isDrowning(9, 10), true);
});

test('air pinned at zero is still drowning — it cannot fall further', () => {
    assert.equal(isDrowning(0, 0), true,
        'the agent takes drowning damage at 0 air; the reflex must not give up there');
});

test('air refilling means we surfaced — stand down', () => {
    assert.equal(isDrowning(5, 4), false, 'air rising = out of the water');
    assert.equal(isDrowning(19, 18), false);
});

test('full air is never drowning', () => {
    assert.equal(isDrowning(20, 20), false);
    assert.equal(isDrowning(20, 19), false);
});

// The anti-fly guard the original `submerged` requirement was protecting: a stale
// or spurious reading on dry land must never hold jump.
test('a stale reading on dry land does not trigger, because air there only rises', () => {
    // Recovering on land: 12 -> 13 -> 14 ... never triggers.
    for (const [now, prev] of [[12, 11], [13, 12], [14, 13], [19, 18]]) {
        assert.equal(isDrowning(now, prev), false, `o2 ${prev}->${now} wrongly read as drowning`);
    }
});

test('missing or non-numeric readings never trigger', () => {
    assert.equal(isDrowning(undefined, 20), false);
    assert.equal(isDrowning(15, undefined), false, 'no baseline yet — wait for the next sample');
    assert.equal(isDrowning(null, 10), false);
});

// The exact sequence from the live log that the old reflex slept through.
test('REGRESSION: the captured 15->0 drowning now triggers on every tick', () => {
    const captured = [15, 15, 14, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 0];
    let prev = 16;
    const triggered = captured.map(o2 => { const r = isDrowning(o2, prev); prev = o2; return r; });
    assert.ok(triggered.every(Boolean),
        `reflex still idle on ${triggered.filter(t => !t).length} of ${captured.length} drowning ticks`);
});

// REFINEMENT (2026-07-20): "any fall = drowning" over-fired badly. A head that dips
// to 19/20 next to a water block has ~19 seconds of air and is in NO danger, but the
// old rule seized the legs and surfaced anyway. A live Peaceful run showed an unbroken
// storm of "GASP reflex: oxygen 19/20 — surfacing" that force-interrupted EVERY action
// (the reflex bypasses the intent-dwell timer), so the agent completed nothing for a
// whole session. The distinguishing fact: a real drowning falls PAST the danger margin
// and keeps falling to 0; a transient near-surface dip never crosses it. The captured
// real drowning above starts at 15, so the margin sits at 15 — below the 19 storm.
test('GASP_ENGAGE_O2 sits above the real-drowning start (15) and below the 19/20 storm', () => {
    assert.ok(GASP_ENGAGE_O2 >= 15 && GASP_ENGAGE_O2 < 19, `margin ${GASP_ENGAGE_O2} must be in [15,19)`);
});

test('a transient near-surface dip does not trigger the reflex (the 19/20 storm is dead)', () => {
    assert.equal(isDrowning(19, 20), false, '19/20 is ~19 seconds of air — not an emergency');
    assert.equal(isDrowning(18, 19), false);
    assert.equal(isDrowning(17, 18), false);
    assert.equal(isDrowning(16, 17), false);
});

test('a genuinely-low, still-falling meter still triggers on every tick', () => {
    assert.equal(isDrowning(15, 16), true);
    assert.equal(isDrowning(8, 9), true);
    assert.equal(isDrowning(0, 0), true, 'pinned at the bottom, taking damage — must not give up');
});
