import { test } from 'node:test';
import assert from 'node:assert/strict';

import { formatTrackRecord, migrateHabitSignatures } from '../lib/habits.js';

const SIG = 'night|exposed|clear|pick|materials_ready|fed|homeless';

// The per-situation outcome data already existed in .habits.json and was consumed
// ONLY by the silent habit layer — the LLM never saw it. So the deliberative layer
// had no idea that hunt_food had failed 30 times in this exact situation while
// build_shelter had succeeded every time. This surfaces the evidence and lets the
// agent draw its own conclusion; it is information, not instruction.

test('no data yet returns nothing — day one must not carry an empty block', () => {
    assert.equal(formatTrackRecord(SIG, {}), null);
});

test('an unknown situation returns nothing', () => {
    const data = ({ [SIG]: { mine_stone: { tries: 3, wins: 3 } } });
    assert.equal(formatTrackRecord('day|sheltered|clear|pick|materials_ready|fed|home', data), null);
});

test('reports wins over tries and a percentage for each tried action', () => {
    const data = ({
        [SIG]: {
            hunt_food: { tries: 30, wins: 3 },
            build_shelter: { tries: 4, wins: 4 }
        }
    });
    const out = formatTrackRecord(SIG, data);
    assert.match(out, /hunt_food/);
    assert.match(out, /3\/30/, 'must show the raw counts, not just a rate');
    assert.match(out, /10%/);
    assert.match(out, /build_shelter/);
    assert.match(out, /4\/4/);
    assert.match(out, /100%/);
});

test('best-performing actions are listed first so the useful signal leads', () => {
    const data = ({
        [SIG]: {
            hunt_food: { tries: 30, wins: 3 },
            build_shelter: { tries: 4, wins: 4 },
            mine_stone: { tries: 10, wins: 5 }
        }
    });
    const lines = formatTrackRecord(SIG, data).split('\n').filter(l => /\d+\/\d+/.test(l));
    const order = lines.map(l => l.match(/([a-z_]+):/)[1]);
    assert.deepEqual(order.slice(0, 2), ['build_shelter', 'mine_stone'],
        `expected best-first ordering, got ${order.join(', ')}`);
});

// Deaths are the strongest signal available and must be visible, not buried.
test('deaths in this situation are called out explicitly', () => {
    const data = ({ [SIG]: { hunt_food: { tries: 12, wins: 2, deaths: 3 } } });
    const out = formatTrackRecord(SIG, data);
    assert.match(out, /3 death/i, 'a fatal action must say so plainly');
});

test('an action with no deaths does not mention deaths', () => {
    const data = ({ [SIG]: { mine_stone: { tries: 5, wins: 4 } } });
    assert.ok(!/death/i.test(formatTrackRecord(SIG, data)));
});

// This block goes into EVERY planning prompt against a 4096-token window, so it
// must stay lean — the whole session has been fighting for context budget.
test('the block stays token-lean even with many actions tried', () => {
    const many = {};
    for (let i = 0; i < 20; i++) many[`action_${i}`] = { tries: 10, wins: i };
    const data = ({ [SIG]: many });
    const out = formatTrackRecord(SIG, data);
    assert.ok(out.length < 400, `track record block is ${out.length} chars — too expensive per prompt`);
    const rows = out.split('\n').filter(l => /\d+\/\d+/.test(l));
    assert.ok(rows.length <= 6, `${rows.length} rows is too many for every prompt`);
});

test('actions never tried here are not listed as 0%', () => {
    const data = ({ [SIG]: { mine_stone: { tries: 5, wins: 4 } } });
    const out = formatTrackRecord(SIG, data);
    assert.ok(!/hunt_food/.test(out), 'untried actions must not appear as failures');
});

test('legacy rich/poor signatures migrate without preserving the false ecological label', () => {
    const migrated = migrateHabitSignatures({
        'day|exposed|clear|pick|poor|fed|homeless': { mine_stone: { tries: 2, wins: 1 } }
    });
    assert.ok(migrated['day|exposed|clear|pick|materials_low|fed|homeless']);
    assert.ok(!Object.keys(migrated).some(key => /\|(rich|poor)\|/.test(key)));
});
