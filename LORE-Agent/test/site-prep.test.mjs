import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    scoreSite, bestSiteCandidate, terraformPlan, SITE_WORK_LIMIT
} from '../lib/site-prep.js';
import { surveyBuildColumn } from '../lib/architecture.js';

// LIVE, 2026-07-24. The agent poured cobblestone flooring AROUND A TREE, failed, and
// relocated — abandoning the blocks. The old site test was:
//
//     if (ground === total && clear / volume >= 0.9) return anchor;
//
// For a 5x5x3 cabin the volume is 75 cells, so a tree trunk (~3 cells) is 96% clear
// and PASSES, while `ground === total` demands all 25 floor cells already be solid.
// Backwards from how a person plays: too fussy about finding pre-flat ground, too lax
// about what is standing on it. A human picks decent ground and FLATTENS it.

test('a perfectly flat, empty pad scores best', () => {
    const flat = scoreSite({ fill: 0, cut: 0, obstructions: 0, distance: 0 });
    const rough = scoreSite({ fill: 4, cut: 3, obstructions: 1, distance: 0 });
    assert.ok(flat < rough, 'lower is better — flat ground needs no earthworks');
    assert.equal(flat, 0);
});

// A trunk in the footprint is the specific thing that produced the live failure.
test('an obstruction costs more than the hole it stands beside', () => {
    const hole = scoreSite({ fill: 1 });
    const tree = scoreSite({ obstructions: 1 });
    assert.ok(tree > hole, 'a tree must not read as nearly-clear ground');
});

test('every kind of work makes a site worse', () => {
    const base = scoreSite({});
    for (const worse of [{ fill: 1 }, { cut: 1 }, { obstructions: 1 }, { distance: 10 }]) {
        assert.ok(scoreSite(worse) > base, `${JSON.stringify(worse)} should cost something`);
    }
});

// Being close is worth something, but not worth building on a cliff edge.
test('a little extra distance is preferred over a lot of digging', () => {
    const near = scoreSite({ fill: 12, cut: 8, distance: 0 });
    const far = scoreSite({ fill: 0, cut: 0, distance: 12 });
    assert.ok(far < near, 'walking is cheaper than shifting twenty blocks of earth');
});

test('higher ground is mildly preferred at equal work', () => {
    const high = scoreSite({ elevation: 80 });
    const low = scoreSite({ elevation: 64 });
    assert.ok(high < low, 'high ground drains, sees further, and floods less');
});

// --- choosing among candidates --------------------------------------------------

test('the best candidate wins, not the first one that passes', () => {
    const best = bestSiteCandidate([
        { anchor: 'A', fill: 6, cut: 4, obstructions: 2, distance: 0 },   // first, but rough
        { anchor: 'B', fill: 0, cut: 1, obstructions: 0, distance: 6 },   // further, far better
        { anchor: 'C', fill: 9, cut: 9, obstructions: 3, distance: 2 }
    ]);
    assert.equal(best.anchor, 'B',
        'taking the first passable spot is what put a cabin around a tree');
});

// Some ground is simply not worth it — a cliff face or a lake bed.
test('a site needing absurd earthworks is refused outright', () => {
    const best = bestSiteCandidate([
        { anchor: 'cliff', fill: SITE_WORK_LIMIT + 20, cut: SITE_WORK_LIMIT + 20, obstructions: 0, distance: 0 }
    ]);
    assert.equal(best, null, 'better to walk on than to move a hillside');
});

test('an empty candidate list yields nothing rather than a crash', () => {
    assert.equal(bestSiteCandidate([]), null);
    assert.equal(bestSiteCandidate(null), null);
});

// --- the earthworks themselves ---------------------------------------------------

// Ground survey per column: the Y of the highest solid block, and anything solid
// standing above the intended floor.
test('holes below the pad are filled and humps above it are cut', () => {
    const plan = terraformPlan({
        targetY: 64,
        columns: [
            { x: 0, z: 0, groundY: 64 },              // already right
            { x: 1, z: 0, groundY: 62 },              // two blocks low -> fill 2
            { x: 2, z: 0, groundY: 66 }               // two blocks high -> cut 2
        ]
    });
    assert.deepEqual(plan.fill.map(p => `${p.x},${p.y},${p.z}`), ['1,63,0', '1,64,0']);
    assert.deepEqual(plan.cut.map(p => `${p.x},${p.y},${p.z}`), ['2,66,0', '2,65,0']);
    assert.equal(plan.work, 4);
});

test('obstructions standing on the pad are cleared from the reachable base upward', () => {
    const plan = terraformPlan({
        targetY: 64,
        columns: [{ x: 0, z: 0, groundY: 64, obstruction: { from: 65, to: 68 } }]
    });
    assert.deepEqual(plan.clear.map(p => p.y), [65, 66, 67, 68],
        'pathfinder must not be asked to reach a canopy before the trunk base');
});

test('a tree above the floor is an obstruction, never mistaken for ground', () => {
    const anchor = {
        x: 0, y: 65, z: 0,
        offset(dx, dy, dz) { return { x: this.x + dx, y: this.y + dy, z: this.z + dz }; }
    };
    const bot = {
        blockAt(pos) {
            if (pos.y === 64) return { name: 'grass_block', boundingBox: 'block' };
            if (pos.y >= 65 && pos.y <= 67) return { name: 'oak_log', boundingBox: 'block' };
            return { name: 'air', boundingBox: 'empty' };
        }
    };
    const column = surveyBuildColumn(bot, anchor, 0, 0, 4);
    assert.equal(column.groundY, 64,
        'the support below the foundation remains ground even with a trunk overhead');
    assert.deepEqual(column.obstruction, { from: 65, to: 67 });
});

test('a pad already flat and clear needs no work at all', () => {
    const plan = terraformPlan({
        targetY: 64,
        columns: [{ x: 0, z: 0, groundY: 64 }, { x: 1, z: 0, groundY: 64 }]
    });
    assert.deepEqual(plan.fill, []);
    assert.deepEqual(plan.cut, []);
    assert.deepEqual(plan.clear, []);
    assert.equal(plan.work, 0);
});

test('a malformed survey produces an empty plan, not a crash', () => {
    const plan = terraformPlan({ targetY: 64, columns: null });
    assert.equal(plan.work, 0);
    assert.deepEqual(plan.fill, []);
});

// --- wiring -----------------------------------------------------------------------
import fs from 'node:fs/promises';

const architecture = await fs.readFile(new URL('../lib/architecture.js', import.meta.url), 'utf8');
const actions = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');

// The old rule and its 90%-clear tolerance are the defect. They must be gone, not
// merely supplemented.
test('site selection no longer takes the first spot that scrapes past a tolerance', () => {
    assert.doesNotMatch(architecture, /clear \/ volume >= 0\.9/,
        'a trunk is 4% of a 75-cell volume — that tolerance is what let it build around a tree');
    assert.match(architecture, /bestSiteCandidate\(/,
        'candidates must be scored and compared, not accepted first-past-the-post');
});

test('trees and plants are recognised as things to clear, not to build around', () => {
    assert.match(architecture, /_log\$\|_leaves\$/,
        'the obstruction test must actually name trunks and leaves');
});

// A pad is levelled BEFORE walls go up, or the flooring goes down around whatever is
// standing there — which is exactly what happened live.
test('the ground is prepared before any wall block is placed', () => {
    const build = actions.slice(actions.indexOf('async function buildHouse'),
        actions.indexOf('async function furnishAndVerifyHome'));
    const prep = build.indexOf('prepareBuildSite');
    const build_blueprint = build.indexOf("'build_blueprint'");
    assert.ok(prep > -1, 'buildHouse must prepare the site');
    assert.ok(prep < build_blueprint, 'levelling comes before building, not after');
});

test('direct blueprint construction cannot bypass site preparation', () => {
    const primitive = actions.slice(actions.indexOf("case 'build_blueprint'"),
        actions.indexOf("case 'idle'"));
    const prep = primitive.indexOf('prepareBuildSite');
    const placement = primitive.indexOf('while (idx < cells.length');
    assert.ok(prep > -1, 'build_blueprint itself must own the preparation contract');
    assert.ok(prep < placement, 'direct blueprint choices must level before placing');
});

test('a zero-placement pass is reported as no progress, not completion', () => {
    assert.match(actions, /placedThisPass === 0[\s\S]*noProgressActionStep/,
        'false completion is what sent the planner back to material collection');
});

test('terraforming is bounded so it can be interrupted safely', () => {
    assert.match(actions, /TERRAFORM_BATCH/);
});
