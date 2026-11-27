import test from 'node:test';
import assert from 'node:assert/strict';
import vec3Pkg from 'vec3';
const { Vec3 } = vec3Pkg;

import {
    executeAction, openShelterDoorway, isSealedIn, shelterState, SHELTER_EXIT_DAYLIGHT_START
} from '../lib/actions.js';

// THE DOORWAY TREADMILL. Live habit table: build_shelter 27 tries / 27 wins, firing
// with no LLM, while the cabin sat at 0/80 and cobblestone went 12 -> 0.
//
// Every SHELTER_ATTEMPT placed the SAME four cells and then immediately reported "the
// enclosure here is already complete". assessShelterExit named the exit direction as
// +X, and two of those four cells are exactly the +X doorway. So:
//   gather_wood -> "Opening the enclosure so gather_wood can leave" (breaks the door)
//   agent walks out to x=44
//   build_shelter habit fires -> walks 10 blocks BACK -> re-places the door
//   scores a "win" -> habit fires harder -> gather_wood opens it again ...
// build_shelter treated a deliberately-opened door as damage, with no memory that the
// door was opened on purpose. 13 runs per 100 actions, 25 blocks eaten, and the
// construction stock could never reach the 24-block palette the cabin needs.
function cocoonBot({ timeOfDay = SHELTER_EXIT_DAYLIGHT_START } = {}) {
    const position = new Vec3(0.5, 64, 0.5);
    const broken = new Set();
    const key = (x, y, z) => `${x},${y},${z}`;
    const interior = new Set([key(0, 64, 0), key(0, 65, 0)]);

    const make = (x, y, z) => {
        const k = key(x, y, z);
        // The cocoon shell: floor, roof and the four sides around a 1x2 interior.
        const shell = !interior.has(k)
            && Math.abs(x) <= 1 && Math.abs(z) <= 1 && y >= 63 && y <= 66;
        const ground = y < 64;
        const solid = !broken.has(k) && (shell || ground);
        return solid
            ? {
                name: 'dirt', boundingBox: 'block', position: new Vec3(x, y, z),
                shapes: [[0, 0, 0, 1, 1, 1]], diggable: true
            }
            : { name: 'air', boundingBox: 'empty', position: new Vec3(x, y, z), shapes: [] };
    };

    const bot = {
        entity: { position, yaw: 0, height: 1.62 },
        game: { minY: -64, height: 384 },
        health: 20, food: 20, entities: {},
        time: { timeOfDay },
        inventory: {
            items: () => [
                { name: 'dirt', count: 40, type: 9 },
                { name: 'cobblestone', count: 24, type: 10 },
                { name: 'stone_pickaxe', count: 1, type: 5 }
            ],
            slots: []
        },
        registry: { blocksByName: {} },
        placedCells: [],
        blockAt: pos => make(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)),
        findBlocks: () => [],
        findBlock: () => null,
        canDigBlock: () => true,
        canSeeBlock: () => true,
        world: { raycast: () => null },
        equip: () => Promise.resolve(),
        dig(block) {
            broken.add(key(block.position.x, block.position.y, block.position.z));
            return Promise.resolve();
        },
        placeBlock(reference, face) {
            const target = reference.position.offset(face.x, face.y, face.z);
            broken.delete(key(target.x, target.y, target.z));
            bot.placedCells.push(`${target.x},${target.y},${target.z}`);
            return Promise.resolve();
        },
        setControlState: () => {},
        look: () => Promise.resolve(),
        on: () => {}, removeListener: () => {},
        pathfinder: {
            movements: { canDig: false, liquidCost: 80, allow1by1towers: false, allowParkour: false },
            goto: () => Promise.resolve(),
            setGoal: () => {}
        }
    };
    return bot;
}

function resetShelterState() {
    shelterState.site = null;
    shelterState.kind = null;
    shelterState.failures = 0;
    shelterState.lastVerification = null;
    shelterState.announced = null;
    shelterState.doorwayOpenedForTravel = false;
}

test('a doorway opened so the body could travel is not re-sealed behind it', async () => {
    resetShelterState();
    const bot = cocoonBot();
    shelterState.site = { x: 0, y: 64, z: 0 };
    shelterState.kind = 'surface_cocoon';

    assert.ok(isSealedIn(bot), 'precondition: the cocoon starts sealed');
    assert.ok(await openShelterDoorway(bot), 'precondition: the doorway opens for travel');
    assert.ok(!isSealedIn(bot), 'precondition: the body can now leave');

    bot.placedCells.length = 0;
    await executeAction(bot, 'build_shelter', {}, {});

    assert.equal(bot.placedCells.length, 0,
        'the door was opened deliberately and it is still safe to be out — re-sealing it '
        + `is the treadmill that ate 25 blocks per 100 actions (placed: ${JSON.stringify(bot.placedCells)})`);
});

// The flag must never outlive the safe window: when the light goes, the shelter is a
// shelter again and closing it is exactly the right move.
test('once the safe exit window closes the doorway is sealed again', async () => {
    resetShelterState();
    const bot = cocoonBot();
    shelterState.site = { x: 0, y: 64, z: 0 };
    shelterState.kind = 'surface_cocoon';

    await openShelterDoorway(bot);
    bot.time.timeOfDay = 13000;          // past SHELTER_EXIT_DAYLIGHT_END — dusk
    bot.placedCells.length = 0;
    await executeAction(bot, 'build_shelter', {}, {});

    assert.ok(bot.placedCells.length > 0,
        'a night-time body must still be able to close its own door');
});
