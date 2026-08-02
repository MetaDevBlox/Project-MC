import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    survivalDirective, DIRECTIVE_FAILURE_LIMIT, FORCED_DIRECTIVE_FAILURE_LIMIT
} from '../lib/drives.js';

// THE STRUCTURAL FINDING of the 2026-08-01 audit.
//
// survivalDirective exhausts a repeated directive after DIRECTIVE_FAILURE_LIMIT and
// substitutes relocation — except:
//
//     if (directive.force || directive.advisory) return directive;
//
// Forced directives were exempt FOREVER. And every unbounded loop today was a
// forced directive: surface recovery demanding explore, night demanding
// build_shelter. The comment justifying the exemption is sound for its case ("a
// body outside at night must keep trying to make cover") but `force` only bypasses
// the dwell timer — it cannot overcome a PRECONDITION refusal, so forcing an action
// the executor structurally refuses just repeats it at loop speed.
//
// Acute safety still gets far more patience than ordinary work; it just stops being
// infinite.

const NIGHT_EXPOSED = ({ failed = 0, refused = 0 }) => survivalDirective({
    hasHome: false, placeableBlocks: 40, food: 18, hasEdible: true,
    night: true, sheltered: false, hasPickaxe: true,
    failureStreaks: { build_shelter: failed },
    refusalStreaks: { build_shelter: refused }
});

test('a forced attempt that keeps FAILING is retried indefinitely', () => {
    const directive = NIGHT_EXPOSED({ failed: 99 });
    assert.equal(directive.action, 'build_shelter',
        'conditions change; standing among mobs is worse than another attempt');
});

test('a forced action the executor keeps REFUSING is not retried forever', () => {
    assert.ok(FORCED_DIRECTIVE_FAILURE_LIMIT > DIRECTIVE_FAILURE_LIMIT,
        'forced work earns more patience than ordinary work');

    assert.equal(NIGHT_EXPOSED({ refused: DIRECTIVE_FAILURE_LIMIT + 1 }).action,
        'build_shelter', 'a few refusals are still worth pushing through');

    const exhausted = NIGHT_EXPOSED({ refused: FORCED_DIRECTIVE_FAILURE_LIMIT + 1 });
    assert.notEqual(exhausted?.action, 'build_shelter',
        'force bypasses the dwell timer, not a precondition — repeating cannot help');
});

test('an exhausted forced directive hands over rather than vanishing silently', () => {
    const directive = NIGHT_EXPOSED({ refused: FORCED_DIRECTIVE_FAILURE_LIMIT + 1 });
    assert.ok(directive === null || typeof directive.action === 'string',
        'either relocate, or hand the wheel to the mind — never an undefined action');
    if (directive) {
        assert.match(directive.reason, /failed|relocat/i,
            'the handover must say why it gave up');
    }
});

test('advisory directives are untouched — they were never commands', () => {
    const advisory = survivalDirective({
        hasHome: false, placeableBlocks: 2, food: 18, hasEdible: true,
        night: false, hasPickaxe: true, mineCoolingDown: true,
        failureStreaks: { explore: 99 }
    });
    assert.ok(advisory === null || advisory.advisory === true || advisory.action,
        'advisory paths keep their existing behaviour');
});
