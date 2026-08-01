import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

// LIVE, 2026-08-01, day 32. build_shelter failed 29 times. The per-cell diagnostics
// added earlier show WHY, and it is not the walls:
//
//   27x  creeper_blast_threat      <- a creeper loitering within 8 blocks
//    8x  defensible_exit
//    2x  solid_roof
//
//   last attempt: floorVerified true, roofVerified true, wallsVerified true,
//                 creeperThreat false, missing ["defensible_exit"]
//
// So the cocoon was physically BUILT and then declared a failed construction because
// a creeper was standing nearby. That is not a fact about the structure, and the
// agent cannot fix it by building better — a creeper leaves when it leaves.
//
// The consequence chain cost a life: three "failures" tripped the spine's
// DIRECTIVE_FAILURE_LIMIT, which fell back to holding "the safest available dry
// cavity" — a bare hole. Not being in verified cover, nothing suppressed the flee
// reflex, and a zombie killed it at 1 block. It lost 26 cobblestone, 43 dirt, a
// furnace, 9 raw copper and a white bed it had just crafted.
//
// Same defect class as the terraform dead zone fixed hours earlier: a threat
// PROXIMITY condition folded into a STRUCTURAL verdict.

test('a completed enclosure is completed even with a creeper outside', async () => {
    const { shelterEnclosureComplete } = await import('../lib/actions.js');

    assert.equal(shelterEnclosureComplete({
        missing: ['creeper_blast_threat'],
        floorVerified: true, roofVerified: true, wallsVerified: true, entranceSecured: true
    }), true, 'the walls do not become less real because something is standing near them');

    assert.equal(shelterEnclosureComplete({
        missing: ['hostile_line_of_sight'],
        floorVerified: true, roofVerified: true, wallsVerified: true, entranceSecured: true
    }), true);
});

test('a genuinely unfinished enclosure is still a failure', async () => {
    const { shelterEnclosureComplete } = await import('../lib/actions.js');

    for (const gap of ['solid_roof', 'enclosure_1_0', 'solid_floor', 'defensible_exit',
        'breathable_interior', 'water_intrusion']) {
        assert.equal(shelterEnclosureComplete({
            missing: [gap],
            floorVerified: gap !== 'solid_floor',
            roofVerified: gap !== 'solid_roof',
            wallsVerified: !gap.startsWith('enclosure'),
            entranceSecured: gap !== 'defensible_exit'
        }), false, `${gap} is a real hole in the structure`);
    }
});

test('building succeeds on structure; being safe still needs the threat clear (wiring)', async () => {
    const src = await fs.readFile(new URL('../lib/actions.js', import.meta.url), 'utf8');

    // sealCurrentPocket reports construction success structurally...
    const seal = src.slice(src.indexOf('export async function sealCurrentPocket'),
        src.indexOf('export async function sealCurrentPocket') + 5400);
    assert.match(seal, /shelterEnclosureComplete\(/,
        'a built cocoon must not be reported as a failed build because of a nearby mob');

    // ...while isProtectedShelter keeps asking the full question.
    const prot = src.slice(src.indexOf('export function isProtectedShelter'),
        src.indexOf('export function isProtectedShelter') + 700);
    assert.match(prot, /report\.valid/,
        'am-I-safe-now must still account for creepers and line of sight');
});
