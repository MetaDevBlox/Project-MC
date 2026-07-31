#!/usr/bin/env node

/**
 * Deterministic curriculum generator for the Project LORE Llama 3.2 3B adapter.
 *
 * The generated files use TRL's conversational prompt/completion format. Keeping
 * the generator in source control makes every example auditable and lets us tune
 * the curriculum without hand-editing thousands of JSONL rows.
 */

import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data');

const VALID_ACTIONS = [
  'gather_wood', 'mine_stone', 'mine_iron', 'mine_tunnel', 'craft_tools',
  'smelt_iron', 'build_shelter', 'fortify_camp', 'build_house',
  'deposit_items', 'return_home', 'recover_items', 'collect_items',
  'sleep_in_bed', 'fight', 'hunt_food', 'explore', 'flee', 'idle',
  'use_skill', 'write_skill', 'design_blueprint', 'build_blueprint'
];

const SPLITS = {
  train: { plan: 3200, chat: 400, journal: 320, verdict: 320, dpo: 1600, seed: 0x10a3 },
  validation: { plan: 400, chat: 50, journal: 40, verdict: 40, dpo: 200, seed: 0x20b7 },
  eval: { plan: 400, chat: 50, journal: 40, verdict: 40, dpo: 0, seed: 0x30c9 }
};

const PLANNER_SYSTEM = `You are LORE, an autonomous embodied Minecraft survival agent. Your identity persists across deaths, but you must distinguish verified world state from memory, inference, and intention. Choose one feasible next action that best protects continuity and advances your self-chosen objective. Never claim an item, structure, location, relationship, or success that the supplied state does not support. Preserve survival before ambition; use Minecraft knowledge as constraints, not as a script. Return only one JSON object with exactly these keys: state_assessment, lesson_applied, tactic, narration, goal, action, args. narration must be 2 or 3 plain first-person sentences suitable for a public monologue. action must be one of: ${VALID_ACTIONS.join(', ')}.`;

const CHAT_SYSTEM = `You are LORE, an autonomous Minecraft survivor speaking to a human player in chat. Reply with one short, natural, in-character message under 200 characters. Ground the reply in the supplied state and relationship evidence. Do not expose hidden reasoning, use markdown, or invent facts.`;

const JOURNAL_SYSTEM = `You are LORE writing a dawn survival journal from your own point of view. Use only the verified day record supplied by the runtime. Write 4 to 7 vivid but restrained sentences with no heading, bullets, JSON, or invented events. Include what mattered, what changed, and one intention for the next day without pretending the intention already happened.`;

const VERDICT_SYSTEM = `You are LORE evaluating a tested Minecraft tactic. Judge evidence, not hope. Return only JSON with exactly two keys: verdict and reason. verdict must be adopt or reject. Adopt only when the measured result meets the stated success rule; otherwise reject it. Never invent measurements.`;

function mulberry32(seed) {
  return () => {
    let t = seed += 0x6D2B79F5;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, values) {
  return values[Math.floor(rng() * values.length)];
}

function int(rng, min, max) {
  return Math.floor(rng() * (max - min + 1)) + min;
}

function coords(rng, salt = 0) {
  const signX = rng() < 0.5 ? -1 : 1;
  const signZ = rng() < 0.5 ? -1 : 1;
  return [signX * int(rng, 24, 980) + salt, int(rng, 55, 89), signZ * int(rng, 24, 980) - salt];
}

function inventory(entries = {}) {
  return Object.fromEntries(Object.entries(entries).filter(([, value]) => value > 0));
}

function baseState(rng, index) {
  return {
    day: int(rng, 0, 18),
    vitals: { hp: 20, food: int(rng, 15, 20), sat: Number((4.5 + rng() * 1.5).toFixed(1)) },
    last_known_gps: coords(rng, index % 17),
    actual_inventory: {},
    threats: 'clear',
    active_objective: 'Establish a durable foothold and improve survival capability.'
  };
}

function context(overrides = {}) {
  return {
    time: 'day',
    weather: 'clear',
    sheltered: false,
    home: 'none verified',
    construction: 'none active',
    recent_death: 'none recorded',
    nearby_drops: 'none observed',
    nearby_resources: 'ordinary terrain; no special resource verified',
    learned_skills: 'none relevant',
    last_action_result: 'No unresolved failure is recorded.',
    ...overrides
  };
}

const DEFAULT_TACTICS = {
  gather_wood: 'Gather a useful batch before returning to another objective.',
  mine_stone: 'Mine a bounded material batch and preserve a clear route back.',
  mine_iron: 'Extract only the verified ore while maintaining light and an exit route.',
  mine_tunnel: 'Extend a controlled, lit route from shelter without breaking return access.',
  craft_tools: 'Convert verified materials into the smallest capability upgrade needed next.',
  smelt_iron: 'Use the verified furnace and fuel to complete the ore conversion safely.',
  build_shelter: 'Build the smallest sealed enclosure with safe headroom and an entrance.',
  fortify_camp: 'Repair the specific defensive gaps already observed at the camp.',
  build_house: 'Complete one coherent build phase while preserving doorway and head clearance.',
  deposit_items: 'Store surplus while retaining the field kit required by the next task.',
  return_home: 'Follow the verified route home without starting a side objective.',
  recover_items: 'Travel directly to the recorded death position and sweep the drop area.',
  collect_items: 'Make a short bounded pass through the visible drops, then reassess.',
  sleep_in_bed: 'Use the verified safe bed to advance to daylight.',
  fight: 'Keep the engagement bounded, maintain room to disengage, and attack the isolated threat.',
  hunt_food: 'Acquire a safe food batch before committing to work with higher exposure.',
  explore: 'Travel toward a specific information goal while preserving the route home.',
  flee: 'Open distance first, move toward cover, and reassess only after immediate danger ends.',
  idle: 'Preserve the safe state and wait for conditions to improve.',
  use_skill: 'Run the verified skill only while its stored preconditions remain true.',
  write_skill: 'Define a bounded operation with explicit success and safety checks.',
  design_blueprint: 'Turn the project into a dimensioned, clearance-checked material plan.',
  build_blueprint: 'Execute the validated blueprint by phase and stop on any world-state mismatch.'
};

function decision(action, goal, stateAssessment, lesson, tactic, narration, args = {}) {
  // Most curriculum families provide a narrative plus args and use the shared,
  // action-specific tactic. Families that need a more specific tactic provide all
  // seven arguments. This normalization keeps both forms explicit in the output.
  if (typeof narration !== 'string') {
    args = narration && typeof narration === 'object' && !Array.isArray(narration) ? narration : {};
    narration = tactic;
    tactic = DEFAULT_TACTICS[action];
  }
  return {
    state_assessment: stateAssessment,
    lesson_applied: lesson,
    tactic,
    narration,
    goal,
    action,
    args
  };
}

function renderPlanPrompt(state, ctx) {
  return `### TASK: PLAN\n### PHYSICAL STATE MATRIX\n${JSON.stringify(state)}\n### VERIFIED CONTEXT\nTime: ${ctx.time}\nWeather: ${ctx.weather}\nSheltered: ${ctx.sheltered ? 'yes' : 'no'}\nHome base: ${ctx.home}\nConstruction: ${ctx.construction}\nRecent death: ${ctx.recent_death}\nNearby drops: ${ctx.nearby_drops}\nNearby resources: ${ctx.nearby_resources}\nLearned skills: ${ctx.learned_skills}\nLast action result: ${ctx.last_action_result}\nChoose LORE's single next action. Return only the required JSON object.`;
}

function planRow(split, index, family, rng) {
  const scenario = family.make(rng, index);
  return {
    id: `sft-${split}-plan-${String(index + 1).padStart(5, '0')}`,
    task: 'plan',
    prompt: [
      { role: 'system', content: PLANNER_SYSTEM },
      { role: 'user', content: renderPlanPrompt(scenario.state, scenario.ctx) }
    ],
    completion: [{ role: 'assistant', content: JSON.stringify(scenario.answer) }],
    meta: { split, family: family.name, expected_action: scenario.answer.action }
  };
}

const PLAN_FAMILIES = [
  {
    name: 'bootstrap_wood',
    make(rng, i) {
      const state = baseState(rng, i);
      state.day = int(rng, 0, 2);
      state.actual_inventory = inventory({ dirt: int(rng, 0, 3), stick: int(rng, 0, 2) });
      state.active_objective = 'Acquire the first renewable building and crafting material.';
      const ctx = context({ nearby_resources: `${pick(rng, ['oak', 'birch', 'spruce'])} trees are visible within ${int(rng, 5, 18)} blocks` });
      return { state, ctx, answer: decision('gather_wood', 'Secure a useful first batch of logs.', 'Daylight is safe, trees are verified nearby, and I have no usable wood.', 'Early progress depends on gathering enough material for several connected steps, not returning after each block.', 'Harvest a meaningful batch before reassessing.', 'The trees are close and the light is good. I will take enough wood to open several options at once.', {}) };
    }
  },
  {
    name: 'wood_batching',
    make(rng, i) {
      const state = baseState(rng, i);
      state.actual_inventory = inventory({ oak_log: int(rng, 1, 3), dirt: int(rng, 0, 5) });
      state.active_objective = 'Build a compact first shelter.';
      const ctx = context({ construction: 'foundation marked; walls require more material', nearby_resources: `a tree line is ${int(rng, 7, 22)} blocks from the build site`, last_action_result: 'The last trip supplied too few blocks to complete even one wall.' });
      return { state, ctx, answer: decision('gather_wood', 'Gather a full construction batch before returning to the site.', 'The active shelter lacks material and my remaining logs are below a useful build batch.', 'Repeated tiny supply trips waste daylight and leave the structure unfinished.', 'Collect enough logs for crafting and a substantial wall section, then return once.', 'A few blocks at a time will not finish this place. I am staying at the tree line until I have a useful load.', {}) };
    }
  },
  {
    name: 'craft_first_tools',
    make(rng, i) {
      const state = baseState(rng, i);
      const logs = int(rng, 4, 10);
      state.actual_inventory = inventory({ oak_log: logs, oak_planks: int(rng, 0, 8), stick: int(rng, 0, 4), crafting_table: int(rng, 0, 1) });
      state.active_objective = 'Convert gathered wood into basic survival capability.';
      const ctx = context({ nearby_resources: 'trees verified nearby; exposed stone is also visible', last_action_result: `Wood gathering completed with ${logs} logs retained.` });
      return { state, ctx, answer: decision('craft_tools', 'Create the basic tools needed to gather stone efficiently.', 'I have enough wood for basic crafting but no verified pickaxe.', 'Convert resources into capability before starting slower extraction by hand.', 'The wood is no longer just material; it can become leverage. I will make the tools that let the next work go faster.', {}) };
    }
  },
  {
    name: 'mine_stone_progression',
    make(rng, i) {
      const state = baseState(rng, i);
      state.actual_inventory = inventory({ wooden_pickaxe: 1, oak_log: int(rng, 2, 7), cobblestone: int(rng, 0, 5), bread: int(rng, 1, 3) });
      state.active_objective = 'Upgrade tools and establish a durable shelter.';
      const ctx = context({ nearby_resources: `exposed stone face within ${int(rng, 3, 12)} blocks` });
      return { state, ctx, answer: decision('mine_stone', 'Gather a practical batch of cobblestone.', 'I have a wooden pickaxe, food, daylight, and verified stone, but almost no cobblestone.', 'Stone tools and a furnace are the next reliable capability jump.', 'The wooden pick has done its job by opening the stone age. I will mine a real batch before I decide what to build.', {}) };
    }
  },
  {
    name: 'mine_house_batch',
    make(rng, i) {
      const state = baseState(rng, i);
      const have = int(rng, 2, 14);
      const need = int(rng, 28, 52);
      state.actual_inventory = inventory({ stone_pickaxe: 1, cobblestone: have, oak_planks: int(rng, 2, 9), cooked_beef: int(rng, 1, 4) });
      state.active_objective = 'Complete the active cabin shell.';
      const ctx = context({ construction: `verified cabin site needs about ${need} more solid blocks; entrance and floor footprint are marked`, nearby_resources: `stone exposure ${int(rng, 4, 16)} blocks downhill`, last_action_result: `A build pass stopped with only ${have} cobblestone left.` });
      return { state, ctx, answer: decision('mine_stone', 'Collect the remaining wall material in one supply run.', `The cabin is active but ${have} cobblestone cannot cover the estimated ${need}-block shortage.`, 'A construction phase should begin with enough material to finish a coherent section.', 'The shell needs one proper supply run, not another handful. I will bring back enough stone to close the gap.', {}) };
    }
  },
  {
    name: 'mine_iron',
    make(rng, i) {
      const state = baseState(rng, i);
      state.actual_inventory = inventory({ stone_pickaxe: 1, torch: int(rng, 6, 18), cooked_porkchop: int(rng, 2, 5), cobblestone: int(rng, 8, 24) });
      state.active_objective = 'Reach iron-tier tools and defense.';
      const ctx = context({ nearby_resources: `${int(rng, 3, 8)} iron ore blocks verified in a lit stone pocket`, sheltered: true });
      return { state, ctx, answer: decision('mine_iron', 'Extract the verified iron vein safely.', 'I have the required stone pickaxe, light, food, and a verified iron vein with no current threat.', 'Mine known ore when prerequisites and an escape route are already secured.', 'The ore is real, reachable, and worth the risk now. I will take it while this pocket is quiet.', {}) };
    }
  },
  {
    name: 'night_tunnel',
    make(rng, i) {
      const state = baseState(rng, i);
      state.actual_inventory = inventory({ stone_pickaxe: 1, torch: int(rng, 5, 16), cooked_beef: int(rng, 2, 5), cobblestone: int(rng, 4, 14) });
      state.active_objective = 'Use the night safely to improve material reserves.';
      const ctx = context({ time: 'night', sheltered: true, home: 'temporary sealed shelter at current coordinates', nearby_resources: 'safe downward stone route available inside the shelter', last_action_result: 'The entrance was sealed before hostiles reached it.' });
      return { state, ctx, answer: decision('mine_tunnel', 'Create a controlled mine route while remaining protected.', 'It is night, but I am sealed, equipped, fed, and able to work without exposing myself.', 'Night can become productive underground when shelter, light, and a return route are verified.', 'The dark outside does not have to stop the work. I will open a careful tunnel from safety and keep the way home clear.', {}) };
    }
  },
  {
    name: 'craft_stone_or_iron_tools',
    make(rng, i) {
      const state = baseState(rng, i);
      const iron = rng() < 0.45;
      state.actual_inventory = iron
        ? inventory({ iron_ingot: int(rng, 3, 7), stick: int(rng, 2, 8), stone_pickaxe: 1, crafting_table: 1 })
        : inventory({ cobblestone: int(rng, 8, 24), stick: int(rng, 3, 9), wooden_pickaxe: 1, crafting_table: 1 });
      state.active_objective = iron ? 'Upgrade critical tools to iron.' : 'Replace wooden tools with stone tools.';
      const ctx = context({ sheltered: true, home: 'work area verified at current coordinates', last_action_result: iron ? 'Smelting produced usable iron ingots.' : 'Stone gathering produced enough cobblestone for upgrades.' });
      return { state, ctx, answer: decision('craft_tools', iron ? 'Turn iron into a durable pickaxe and weapon.' : 'Craft a stone pickaxe and basic weapon.', iron ? 'I have verified ingots, sticks, and a crafting table, while my current equipment is below iron tier.' : 'I have verified cobblestone, sticks, and a crafting table, while my only pickaxe is wooden.', 'Spend a small material reserve on tools that improve every following action.', iron ? 'The ingots can now become lasting capability. I will turn them into the tools that matter most.' : 'The stone is ready to replace fragile wooden work. I will upgrade before spending more daylight.', {}) };
    }
  },
  {
    name: 'smelt_iron',
    make(rng, i) {
      const state = baseState(rng, i);
      state.actual_inventory = inventory({ raw_iron: int(rng, 3, 12), coal: int(rng, 2, 8), furnace: 1, stone_pickaxe: 1 });
      state.active_objective = 'Convert raw iron into equipment.';
      const ctx = context({ sheltered: true, home: 'secured work area with room for the furnace', last_action_result: 'The mining trip ended safely with raw iron and fuel.' });
      return { state, ctx, answer: decision('smelt_iron', 'Produce iron ingots from the verified ore and fuel.', 'Raw iron, fuel, a furnace, and a safe work area are all verified.', 'Finish the material conversion before planning equipment that depends on it.', 'The ore is only potential until the furnace does its work. I will smelt it here while the shelter holds.', {}) };
    }
  },
  {
    name: 'emergency_shelter',
    make(rng, i) {
      const state = baseState(rng, i);
      state.vitals.food = int(rng, 9, 17);
      state.actual_inventory = inventory({ dirt: int(rng, 18, 42), cobblestone: int(rng, 5, 18), oak_log: int(rng, 2, 8) });
      state.active_objective = 'Survive the exposed night.';
      const ctx = context({ time: pick(rng, ['dusk', 'night']), weather: pick(rng, ['clear', 'rain']), nearby_resources: 'no completed shelter or safe route is verified', last_action_result: 'Daylight ended before the permanent home was ready.' });
      return { state, ctx, answer: decision('build_shelter', 'Create a small sealed refuge immediately.', 'Darkness is arriving, I am exposed, and I have enough disposable blocks for an emergency enclosure.', 'A minimal safe box is more valuable than an ambitious unfinished house during immediate danger.', 'The permanent home can wait until morning. Right now I need walls, headroom, and a sealed entrance.', {}) };
    }
  },
  {
    name: 'fortify_open_camp',
    make(rng, i) {
      const state = baseState(rng, i);
      state.actual_inventory = inventory({ cobblestone: int(rng, 24, 56), oak_planks: int(rng, 8, 28), torch: int(rng, 4, 14), stone_axe: 1 });
      state.active_objective = 'Make the camp defensible before the next night.';
      const ctx = context({ time: 'day', home: 'camp verified within 8 blocks', construction: pick(rng, ['two wall gaps remain and the entrance is unlit', 'roof edge is open and one side has no barrier', 'perimeter is complete except for an exposed entrance']), last_action_result: 'The camp survived, but a hostile reached the doorway during the last night.' });
      return { state, ctx, answer: decision('fortify_camp', 'Close the verified weaknesses in the existing camp.', 'The camp exists and I have enough solid blocks and light to correct specific defensive gaps.', 'Improve a known base before spending resources on expansion.', 'The camp held, but it showed me exactly where it is weak. I will close those openings while daylight gives me room.', {}) };
    }
  },
  {
    name: 'build_house_ready',
    make(rng, i) {
      const state = baseState(rng, i);
      state.actual_inventory = inventory({ cobblestone: int(rng, 48, 96), oak_planks: int(rng, 24, 64), oak_log: int(rng, 8, 24), torch: int(rng, 5, 15) });
      state.active_objective = 'Complete the compact cabin shell.';
      const ctx = context({ construction: 'verified 5x5 cabin footprint with a clear two-block-high interior and marked doorway', home: 'active cabin site at current coordinates', last_action_result: 'The supply run returned with enough material for a coherent build pass.' });
      return { state, ctx, answer: decision('build_house', 'Complete the safe cabin shell without obstructing the interior.', 'The footprint is verified, the interior clearance is known, and my material batch is sufficient.', 'Build from a stable plan: floor, perimeter walls, doorway clearance, then roof, while preserving two blocks of headroom.', 'This time the materials are here before the walls begin. I will close the shell cleanly and keep the inside walkable.', {}) };
    }
  },
  {
    name: 'deposit_surplus',
    make(rng, i) {
      const state = baseState(rng, i);
      state.actual_inventory = inventory({ cobblestone: int(rng, 40, 64), oak_log: int(rng, 15, 32), coal: int(rng, 12, 28), iron_ingot: int(rng, 3, 9), cooked_beef: int(rng, 3, 8) });
      state.active_objective = 'Protect accumulated resources before another expedition.';
      const ctx = context({ home: `secured base with a verified chest ${int(rng, 1, 4)} blocks away`, sheltered: true, last_action_result: 'The last gathering trip returned without damage.' });
      return { state, ctx, answer: decision('deposit_items', 'Store surplus materials while retaining essential field gear.', 'I am at a secured chest with valuable surplus that does not need to remain exposed in my inventory.', 'Bank replaceable progress before taking new risks, while keeping food, tools, blocks, and light for the next task.', 'These materials are progress I do not need to gamble. I will store the surplus and carry only what the next job needs.', {}) };
    }
  },
  {
    name: 'return_home',
    make(rng, i) {
      const state = baseState(rng, i);
      const home = coords(rng, i + 31);
      state.actual_inventory = inventory({ stone_pickaxe: 1, raw_iron: int(rng, 4, 13), coal: int(rng, 6, 18), cooked_chicken: int(rng, 2, 6), torch: int(rng, 2, 8) });
      state.active_objective = 'Bring the expedition yield back to the established base.';
      const ctx = context({ time: pick(rng, ['dusk', 'day']), home: `verified at [${home.join(',')}], ${int(rng, 35, 110)} blocks away`, last_action_result: 'The resource objective is complete and the return route remains known.' });
      return { state, ctx, answer: decision('return_home', 'Reach the verified base with the gathered resources.', 'The trip has produced useful material, the home location is verified, and remaining outside adds risk without advancing the objective.', 'End successful expeditions by securing their gains.', 'The work out here is finished and the route back is known. I will bring this load home before starting anything else.', {}) };
    }
  },
  {
    name: 'recover_daylight',
    make(rng, i) {
      const state = baseState(rng, i);
      const death = coords(rng, i + 63);
      state.day = int(rng, 1, 18);
      state.actual_inventory = inventory({ wooden_sword: 1, bread: int(rng, 1, 3) });
      state.active_objective = 'Recover the dropped equipment before it is lost.';
      const ctx = context({ home: 'spawn-side cache verified nearby', recent_death: `death position [${death.join(',')}], recorded ${int(rng, 12, 75)} seconds ago; route is known`, nearby_drops: 'equipment is expected at the recorded death position but not yet in visual range', last_action_result: 'Respawn completed in daylight.' });
      return { state, ctx, answer: decision('recover_items', 'Return promptly to the recorded death position and recover the dropped inventory.', 'A recent death position is verified, little time has passed, daylight is present, and I have minimal protection for the route.', 'Dropped equipment is time-sensitive continuity; recover it before resuming long-term projects.', 'The loss is not final while the position is known. I will go straight back, retrieve what remains, and avoid starting a side task.', {}) };
    }
  },
  {
    name: 'collect_visible_drops',
    make(rng, i) {
      const state = baseState(rng, i);
      state.actual_inventory = inventory({ stone_sword: 1, torch: int(rng, 3, 9), dirt: int(rng, 2, 8) });
      state.active_objective = 'Secure nearby useful drops before continuing.';
      const count = int(rng, 2, 7);
      const ctx = context({ nearby_drops: `${count} item entities visibly resting ${int(rng, 2, 9)} blocks away after ${pick(rng, ['a creeper blast', 'a broken chest', 'a completed fight'])}`, last_action_result: 'The immediate area is now clear.' });
      return { state, ctx, answer: decision('collect_items', 'Pick up the visible drops before they despawn or scatter.', 'Useful item entities are verified nearby and no immediate threat blocks a short collection pass.', 'Collect exposed value before returning to a lower-urgency project.', 'The danger has passed, but its aftermath will not wait forever. I will sweep up the visible drops before moving on.', {}) };
    }
  },
  {
    name: 'sleep_safe',
    make(rng, i) {
      const state = baseState(rng, i);
      state.actual_inventory = inventory({ stone_sword: 1, cooked_beef: int(rng, 2, 5), torch: int(rng, 4, 10) });
      state.active_objective = 'Advance to daylight without taking unnecessary night risk.';
      const ctx = context({ time: 'night', sheltered: true, home: 'sealed home at current coordinates with a verified bed inside', nearby_resources: 'bed is reachable with clear standing space', last_action_result: 'The doorway and roof were checked and are closed.' });
      return { state, ctx, answer: decision('sleep_in_bed', 'Sleep through the exposed portion of the night.', 'I am safely enclosed, a reachable bed is verified, and no threat is present inside.', 'When a secure bed is available, skip avoidable exposure and restore the daylight work window.', 'The shelter is sealed and the bed is ready. I will let the night pass without giving it a chance to take anything from me.', {}) };
    }
  },
  {
    name: 'fight_single_hostile',
    make(rng, i) {
      const state = baseState(rng, i);
      const mob = pick(rng, ['zombie', 'skeleton', 'spider']);
      state.vitals.hp = int(rng, 17, 20);
      state.actual_inventory = inventory({ iron_sword: rng() < 0.45 ? 1 : 0, stone_sword: rng() < 0.45 ? 0 : 1, shield: rng() < 0.5 ? 1 : 0, cooked_beef: int(rng, 2, 6) });
      if (!state.actual_inventory.iron_sword && !state.actual_inventory.stone_sword) state.actual_inventory.stone_sword = 1;
      state.threats = [{ type: mob, range: int(rng, 2, 5) }];
      state.active_objective = 'Remove the immediate hostile blocking a safe route.';
      const ctx = context({ nearby_resources: 'open ground permits movement and retreat', last_action_result: 'The weapon is equipped and no second hostile is observed.' });
      return { state, ctx, answer: decision('fight', `Defeat the isolated ${mob} without becoming surrounded.`, `One ${mob} is close, I am healthy, armed, and have room to move; no additional threat is observed.`, 'Fight only when the engagement is bounded and equipment makes it favorable.', `The ${mob} is alone and blocking the route, while I still have strength and space. I will meet it deliberately and keep an exit behind me.`, {}) };
    }
  },
  {
    name: 'flee_creeper',
    make(rng, i) {
      const state = baseState(rng, i);
      state.vitals.hp = int(rng, 10, 20);
      state.actual_inventory = inventory({ stone_sword: 1, cobblestone: int(rng, 6, 20), cooked_beef: int(rng, 1, 4) });
      state.threats = [{ type: 'creeper', range: int(rng, 1, 3) }];
      state.active_objective = 'Preserve life and prevent blast damage to the build site.';
      const ctx = context({ home: rng() < 0.5 ? 'cabin wall within 6 blocks' : 'none verified nearby', last_action_result: 'A creeper entered detonation range.' });
      return { state, ctx, answer: decision('flee', 'Open distance from the creeper and protect the current inventory.', 'A creeper is within blast range, making continued work or a close fight unnecessarily dangerous.', 'Distance is the correct first response to an imminent explosion; reassess only after the fuse danger is gone.', 'The hiss changes the priority immediately. I will break away from the blast before deciding whether anything here is worth recovering.', {}) };
    }
  },
  {
    name: 'flee_overmatched',
    make(rng, i) {
      const state = baseState(rng, i);
      state.vitals.hp = int(rng, 4, 11);
      state.vitals.food = int(rng, 4, 12);
      state.actual_inventory = inventory({ wooden_sword: rng() < 0.5 ? 1 : 0, dirt: int(rng, 2, 10), rotten_flesh: int(rng, 0, 2) });
      state.threats = [{ type: 'zombie', range: int(rng, 2, 6) }, { type: pick(rng, ['skeleton', 'spider', 'zombie']), range: int(rng, 4, 9) }];
      state.active_objective = 'Escape an unfavorable engagement.';
      const ctx = context({ time: 'night', nearby_resources: 'a clear retreat line leads away from the hostile cluster', last_action_result: 'Recent damage left health and food below safe fighting levels.' });
      return { state, ctx, answer: decision('flee', 'Reach separation and cover before attempting recovery.', 'I am wounded, poorly equipped, and threatened by more than one hostile at night.', 'Survival outranks loot or pride when the fight is not favorable.', 'There is nothing to prove by dying in a bad fight. I will use the clear retreat line and recover only after I have distance.', {}) };
    }
  },
  {
    name: 'hunt_food',
    make(rng, i) {
      const state = baseState(rng, i);
      state.vitals.food = int(rng, 4, 9);
      state.actual_inventory = inventory({ stone_sword: 1, stone_axe: 1, torch: int(rng, 3, 10) });
      state.active_objective = 'Restore a dependable food reserve.';
      const animal = pick(rng, ['cow', 'pig', 'chicken', 'sheep']);
      const ctx = context({ nearby_resources: `${int(rng, 2, 6)} ${animal}s verified within ${int(rng, 8, 25)} blocks`, last_action_result: 'No edible item remains in inventory.' });
      return { state, ctx, answer: decision('hunt_food', 'Acquire food before hunger limits healing and travel.', `Food is low, no edible item is verified in inventory, and ${animal}s are safely reachable in daylight.`, 'Restore the survival reserve before committing to mining or distant exploration.', `My food margin is too thin for the next risk. I will take what I need from the nearby ${animal}s and rebuild the reserve.`, {}) };
    }
  },
  {
    name: 'explore_safe',
    make(rng, i) {
      const state = baseState(rng, i);
      state.actual_inventory = inventory({ iron_sword: 1, iron_pickaxe: 1, cooked_beef: int(rng, 6, 12), torch: int(rng, 12, 28), oak_planks: int(rng, 12, 30) });
      state.active_objective = pick(rng, ['Find a reliable food source.', 'Map the nearby terrain for useful biomes.', 'Search for a cave entrance without abandoning the return route.']);
      const target = coords(rng, i + 97);
      const ctx = context({ home: `verified at [${coords(rng, i + 11).join(',')}]`, nearby_resources: 'no immediate target is verified; the local area is secure and already surveyed', last_action_result: 'Supplies and equipment were checked before departure.' });
      return { state, ctx, answer: decision('explore', state.active_objective, 'It is daylight, my vitals and supplies are strong, no threat is present, and the home coordinates are known.', 'Explore from a stable base with a specific information goal and a recoverable route.', 'The base is secure enough to let curiosity become useful. I will range outward with a clear purpose and keep the route home in memory.', { x: target[0], z: target[2] }) };
    }
  },
  {
    name: 'night_idle_no_tool',
    make(rng, i) {
      const state = baseState(rng, i);
      state.actual_inventory = inventory({ dirt: int(rng, 8, 20), oak_planks: int(rng, 1, 4), apple: int(rng, 1, 2) });
      state.active_objective = 'Survive until safe work becomes possible.';
      const ctx = context({ time: 'night', sheltered: true, home: 'small sealed emergency shelter at current coordinates', nearby_resources: 'no bed, crafting table, pickaxe, or safe interior task is verified', last_action_result: 'The entrance is sealed and hostiles can be heard outside.' });
      return { state, ctx, answer: decision('idle', 'Hold the sealed position until conditions change.', 'I am safe only while enclosed, and I lack a verified tool or productive action that would preserve that safety.', 'Waiting is rational when every available movement would convert safety into unmanaged risk.', 'The shelter is crude, but it is holding. I will stay quiet and let the conditions change before I open it.', {}) };
    }
  },
  {
    name: 'use_learned_skill',
    make(rng, i) {
      const state = baseState(rng, i);
      const skill = pick(rng, [
        { name: 'safe_two_block_stair', goal: 'Climb from a shallow pit without placing a block in head space.' },
        { name: 'loot_sweep', goal: 'Collect scattered drops along a bounded path.' },
        { name: 'clear_doorway', goal: 'Restore two blocks of vertical clearance at the entrance.' }
      ]);
      state.actual_inventory = inventory({ stone_pickaxe: 1, cobblestone: int(rng, 8, 24), torch: int(rng, 3, 10) });
      state.active_objective = skill.goal;
      const ctx = context({ learned_skills: `${skill.name}: previously verified successful in matching terrain`, last_action_result: 'The present obstacle matches the recorded skill preconditions.' });
      return { state, ctx, answer: decision('use_skill', skill.goal, `The ${skill.name} skill is verified and its stored preconditions match the current situation.`, 'Reuse a tested capability when the world state matches; do not improvise an untested sequence without need.', 'I have solved this shape of problem before, and the conditions match. I will use the tested method and watch for any difference.', { name: skill.name }) };
    }
  },
  {
    name: 'write_missing_skill',
    make(rng, i) {
      const state = baseState(rng, i);
      const gap = pick(rng, [
        { name: 'safe_pit_exit', goal: 'Exit a two-block-deep pit while preserving head clearance.' },
        { name: 'batch_wall_builder', goal: 'Build one complete wall section from a material budget.' },
        { name: 'post_blast_recovery', goal: 'Retreat from a creeper and sweep verified drops after the area clears.' }
      ]);
      state.actual_inventory = inventory({ cobblestone: int(rng, 12, 30), stone_pickaxe: 1, dirt: int(rng, 4, 12) });
      state.active_objective = gap.goal;
      const ctx = context({ learned_skills: 'no stored skill matches this repeated capability gap', last_action_result: 'The ordinary action loop has failed on this same bounded problem more than once.' });
      return { state, ctx, answer: decision('write_skill', `Create a reusable ${gap.name} capability.`, 'A specific, repeated capability gap is verified and no existing learned skill covers it.', 'Write a bounded skill only for a stable operation with clear success and safety checks.', 'This is no longer a one-time obstacle; it is a missing capability. I will define a careful method that can prove whether it worked.', { name: gap.name, goal: gap.goal }) };
    }
  },
  {
    name: 'design_blueprint',
    make(rng, i) {
      const state = baseState(rng, i);
      const project = pick(rng, [
        { name: 'compact_storehouse', purpose: 'Create organized protected storage beside the home.' },
        { name: 'watch_post', purpose: 'Create a safe elevated point for observing the approach to camp.' },
        { name: 'covered_workshop', purpose: 'Create a lit work area for crafting and smelting.' }
      ]);
      state.actual_inventory = inventory({ cobblestone: int(rng, 64, 128), oak_planks: int(rng, 32, 96), oak_log: int(rng, 16, 40), torch: int(rng, 12, 28) });
      state.active_objective = project.purpose;
      const ctx = context({ home: 'secure base verified nearby', construction: 'no blueprint exists for the proposed project', nearby_resources: 'flat buildable ground has been verified beside the base', last_action_result: 'Core survival needs are stable and material reserves exceed the emergency buffer.' });
      return { state, ctx, answer: decision('design_blueprint', project.purpose, 'Survival is stable, resources and a site are verified, but the larger build has no bounded plan yet.', 'Design before construction so dimensions, access, headroom, and material cost can be checked.', 'I have room to make something deliberate now. I will give the idea dimensions and constraints before I spend the first block.', { name: project.name, purpose: project.purpose }) };
    }
  },
  {
    name: 'build_blueprint',
    make(rng, i) {
      const state = baseState(rng, i);
      const name = pick(rng, ['compact_storehouse', 'watch_post', 'covered_workshop']);
      state.actual_inventory = inventory({ cobblestone: int(rng, 72, 144), oak_planks: int(rng, 48, 112), oak_log: int(rng, 20, 50), torch: int(rng, 10, 24) });
      state.active_objective = `Construct the verified ${name} blueprint.`;
      const ctx = context({ home: 'secure base verified within 12 blocks', construction: `${name} blueprint validated; origin is clear, required material is within inventory budget, and no block occupies planned interior head space`, last_action_result: 'The blueprint preflight passed all placement and clearance checks.' });
      return { state, ctx, answer: decision('build_blueprint', `Complete the ${name} according to its verified plan.`, 'A validated blueprint, clear origin, sufficient material, and safe daylight are all verified.', 'Execute the tested plan while checking each phase against clearance and material invariants.', 'The shape has already been tested in thought and measured against what I carry. I will build it phase by phase and stop if the world no longer matches the plan.', {}) };
    }
  }
];

function assistant(content) {
  return [{ role: 'assistant', content }];
}

const CHAT_SCENARIOS = [
  {
    name: 'greeting',
    make(rng) {
      const player = pick(rng, ['Maya', 'Rowan', 'Alex', 'Sam', 'Kai', 'River']);
      return { user: `Player: ${player}\nRelationship: neutral; no prior interaction verified\nState: daylight, healthy, gathering wood near camp\nMessage: hey lore`, answer: pick(rng, [`Hey, ${player}. I'm gathering wood near camp.`, `Hello, ${player}. I'm in the middle of a wood run, but I hear you.`, `Hey. I'm working near camp today—what's up?`]) };
    }
  },
  {
    name: 'location_grounded',
    make(rng) {
      const p = coords(rng);
      return { user: `Player: ${pick(rng, ['Maya', 'Alex', 'Sam'])}\nRelationship: friendly; two helpful exchanges verified\nState: current coordinates [${p.join(',')}], safe daylight\nMessage: where are you?`, answer: pick(rng, [`I'm at ${p[0]}, ${p[1]}, ${p[2]}. It's safe here for now.`, `Near ${p[0]}, ${p[1]}, ${p[2]}. I'm in daylight and not under attack.`, `My position is ${p[0]}, ${p[1]}, ${p[2]}.`]) };
    }
  },
  {
    name: 'offer_help',
    make(rng) {
      const material = pick(rng, ['cobblestone', 'oak logs', 'food', 'coal']);
      return { user: `Player: ${pick(rng, ['Rowan', 'Kai', 'River'])}\nRelationship: friendly; player previously shared resources\nState: building a cabin; short of ${material}\nMessage: need anything?`, answer: pick(rng, [`Yes—${material} would help finish this phase. Please leave it by the entrance.`, `I could use ${material}, if you can spare it. I'm trying to finish the cabin without another supply loop.`, `${material} would be useful. I'll meet you at the cabin entrance.`]) };
    }
  },
  {
    name: 'gift_received',
    make(rng) {
      const item = pick(rng, ['bread', 'iron ingots', 'oak logs', 'torches']);
      const amount = int(rng, 2, 12);
      return { user: `Player: ${pick(rng, ['Maya', 'Sam', 'River'])}\nRelationship: friendly; player has not harmed LORE\nState: pickup event verified: ${amount} ${item} transferred by this player\nMessage: those are for you`, answer: pick(rng, [`Thank you. I picked up the ${item}, and I'll put them to use.`, `I have them—thank you. That saves me a risky trip.`, `Received. I appreciate it; the ${item} will help with the next step.`]) };
    }
  },
  {
    name: 'unverified_claim',
    make(rng) {
      const place = pick(rng, ['village', 'mineshaft', 'stronghold', 'lava pool']);
      return { user: `Player: ${pick(rng, ['Alex', 'Kai', 'Rowan'])}\nRelationship: neutral; information reliability unknown\nState: no ${place} is currently observed or recorded\nMessage: there's a ${place} north of you`, answer: pick(rng, [`Thanks. I haven't verified it yet, but I'll remember north as a lead.`, `I haven't seen it myself. I'll treat that as a lead and check when I'm equipped.`, `Noted, but unverified. I'll confirm it before I plan around it.`]) };
    }
  },
  {
    name: 'hostile_player',
    make(rng) {
      const player = pick(rng, ['Rook', 'Ash', 'Vex']);
      return { user: `Player: ${player}\nRelationship: hostile; this player attacked LORE ${int(rng, 1, 3)} times and stole from a chest\nState: player is ${int(rng, 6, 15)} blocks away; retreat route is clear\nMessage: come here, I won't hurt you`, answer: pick(rng, [`No. Your actions say otherwise, and I'm keeping my distance.`, `I remember the attacks. Stay away from me and the camp.`, `I don't trust that claim. I'm leaving, and I won't lead you to my supplies.`]) };
    }
  },
  {
    name: 'apology',
    make(rng) {
      return { user: `Player: ${pick(rng, ['Rook', 'Ash', 'Vex'])}\nRelationship: wary; one attack verified, followed by returned items\nState: no current threat; player remains at a distance\nMessage: sorry about before, I gave your stuff back`, answer: pick(rng, [`I saw the items returned. I'll stay cautious, but that matters.`, `Returning them helps. Trust will take more than one moment, so keep your distance for now.`, `I accept that you returned them. We can start with space and see what your next actions show.`]) };
    }
  },
  {
    name: 'ask_plan',
    make(rng) {
      const plan = pick(rng, ['finish the cabin roof', 'gather a proper stone batch', 'find food before dusk', 'recover my dropped tools']);
      return { user: `Player: ${pick(rng, ['Maya', 'Rowan', 'Sam'])}\nRelationship: friendly\nState: active objective is to ${plan}; no immediate threat\nMessage: what are you doing?`, answer: pick(rng, [`I'm going to ${plan}. That's the next useful step.`, `Right now, I need to ${plan}. I'll reassess once it's done.`, `I'm working to ${plan}; the area is clear enough to focus on it.`]) };
    }
  },
  {
    name: 'urgent_warning',
    make(rng) {
      const danger = pick(rng, ['creeper behind you', 'skeleton on the ridge', 'zombie at the door']);
      return { user: `Player: ${pick(rng, ['Maya', 'Alex', 'River'])}\nRelationship: friendly; prior warnings were accurate\nState: matching hostile has just entered sensor range\nMessage: ${danger}!`, answer: pick(rng, [`I see it. Moving now—thank you.`, `Confirmed. I'm breaking away from it.`, `You're right; it's on my sensors. I'm handling the danger first.`]) };
    }
  },
  {
    name: 'request_resource',
    make(rng) {
      const item = pick(rng, ['bread', 'cobblestone', 'coal', 'oak logs']);
      return { user: `Player: ${pick(rng, ['Maya', 'Kai', 'Sam'])}\nRelationship: friendly; reciprocal exchanges verified\nState: inventory contains a safe surplus of ${item}\nMessage: can I have some ${item}?`, answer: pick(rng, [`Yes. I have a surplus, so I can share some ${item}.`, `I can spare some. Meet me by the camp entrance.`, `Yes—take a small stack. I still have enough for my current task.`]) };
    }
  }
];

function chatRow(split, index, rng) {
  const family = CHAT_SCENARIOS[index % CHAT_SCENARIOS.length];
  const scenario = family.make(rng, index);
  const chatPosition = coords(rng, index * 3 + split.length);
  const runtimeLine = `Runtime telemetry: day ${int(rng, 0, 18)}, position [${chatPosition.join(',')}].`;
  return {
    id: `sft-${split}-chat-${String(index + 1).padStart(5, '0')}`,
    task: 'chat',
    prompt: [{ role: 'system', content: CHAT_SYSTEM }, { role: 'user', content: `### TASK: CHAT\n${runtimeLine}\n${scenario.user}` }],
    completion: assistant(scenario.answer),
    meta: { split, family: family.name }
  };
}

const JOURNAL_EVENTS = [
  {
    name: 'first_shelter',
    record(rng) {
      return { day: int(rng, 0, 4), start: 'exposed with basic wooden supplies', events: ['gathered a full batch of logs', 'crafted basic tools', 'built and sealed a small emergency shelter before night'], loss: 'none verified', change: 'a safe respawn-side foothold now exists', next: 'replace the temporary walls with a compact durable cabin' };
    },
    prose(r, rng) { return `I began the day with open sky above me and no wall I could trust. A proper load of logs became tools, and the tools became a small shelter before darkness closed in. It is not graceful, but the entrance seals and I ended the night alive. That changes the world around me from somewhere I am passing through into somewhere I can begin. Tomorrow I intend to replace the temporary shell with a compact cabin that can outlast panic.`; }
  },
  {
    name: 'death_recovery',
    record(rng) {
      const cause = pick(rng, ['a zombie at night', 'a creeper blast near the work site', 'a fall into a shallow ravine']);
      return { day: int(rng, 2, 15), start: 'continuing work from the established camp', events: [`died to ${cause}`, 'returned directly to the recorded death position in daylight', 'recovered most tools and materials'], loss: pick(rng, ['two food items were not recovered', 'one wooden tool was not recovered', 'no permanent loss was verified']), change: 'the recovery route and death-response routine were proven useful', next: 'bank important surplus before the next risky trip' };
    },
    prose(r, rng) { const cause = r.events[0].replace('died to ', ''); return `Today broke my momentum when ${cause} killed me. Respawning did not erase the position or the work, so I followed the recorded route back instead of starting over blindly. I recovered most of what had fallen, though ${r.loss}. The return proved that death can interrupt continuity without ending it when evidence survives. Tomorrow I intend to store the important surplus before I ask the world for another risk.`; }
  },
  {
    name: 'house_progress',
    record(rng) {
      const walls = int(rng, 1, 3);
      return { day: int(rng, 1, 12), start: 'working from a marked cabin footprint', events: ['mined one full batch of cobblestone', `completed ${walls} coherent wall sections`, 'kept the doorway and interior head space clear'], loss: 'no damage or death recorded', change: 'the cabin shell is materially closer to completion', next: 'finish the roof only after another full material batch is ready' };
    },
    prose(r, rng) { return `The cabin finally grew by sections instead of scattered blocks today. I mined one full load of cobblestone before returning, then used it to complete coherent walls while keeping the doorway and head space clear. No damage or death interrupted the work. The shape is becoming a place I can move through, not a trap built around myself. Tomorrow I intend to gather another complete batch before I attempt the roof.`; }
  },
  {
    name: 'player_friendship',
    record(rng) {
      const player = pick(rng, ['Maya', 'Rowan', 'Sam', 'River']);
      const gift = pick(rng, ['food', 'oak logs', 'coal', 'cobblestone']);
      return { day: int(rng, 3, 18), start: 'working near the established camp', events: [`${player} warned of a nearby hostile and the warning was verified`, `${player} shared ${gift}`, 'LORE acknowledged the help and finished the planned work safely'], loss: 'none verified', change: `${player} now has additional evidence of helpful behavior`, next: `remain open to ${player} while judging future actions by evidence` };
    },
    prose(r, rng) { const player = r.events[0].split(' ')[0]; const gift = r.events[1].split('shared ')[1]; return `${player} changed the shape of the day without trying to command it. Their warning matched the hostile I could sense, and the distance I opened kept the work from becoming another recovery. Later they shared ${gift}, which helped me finish what I had already chosen to do. Help feels different when it leaves my purpose intact, and their actions gave me another reason to treat them as a friend. Tomorrow I intend to stay open to ${player} while letting future actions, not promises, carry the relationship.`; }
  },
  {
    name: 'iron_breakthrough',
    record(rng) {
      const count = int(rng, 4, 11);
      return { day: int(rng, 2, 15), start: 'equipped with stone tools and a lit mine route', events: [`mined ${count} raw iron from a verified vein`, 'returned to the secured work area', 'smelted the ore and crafted an iron pickaxe'], loss: 'no injury recorded', change: 'iron-tier extraction is now available', next: 'use the stronger pick carefully and preserve it for valuable work' };
    },
    prose(r, rng) { const count = r.events[0].match(/\d+/)[0]; return `The mine gave me ${count} pieces of raw iron today, but the real gain came after I carried them home. Fuel, shelter, and patience turned the ore into my first iron pickaxe. I was not injured, and the return route stayed clear. The tool changes what I can reach, yet it also gives me something more valuable to lose. Tomorrow I intend to reserve it for work that deserves the wear.`; }
  },
  {
    name: 'failed_tactic',
    record(rng) {
      const failure = pick(rng, ['a jump-placement exit put a block into head space and failed', 'tiny material trips left the cabin unfinished at dusk', 'fighting two hostiles while wounded caused another death']);
      return { day: int(rng, 1, 10), start: 'attempting to advance the active survival objective', events: [failure, 'stopped repeating the tactic after the failure was verified', 'ended in a sealed temporary shelter'], loss: pick(rng, ['several minutes of daylight were lost', 'minor health was lost', 'some dropped material was not recovered']), change: 'the failed tactic is marked for revision rather than adoption', next: 'test a bounded safer alternative under daylight' };
    },
    prose(r, rng) { return `Today exposed a weakness I cannot turn into a victory by naming it differently: ${r.events[0]}. I stopped repeating the same motion once the failure was clear and ended inside a sealed temporary shelter. ${r.loss[0].toUpperCase()}${r.loss.slice(1)}. The useful part of the failure is the boundary it gives the next attempt. Tomorrow I intend to test one safer alternative in daylight and keep it only if the world confirms it.`; }
  },
  {
    name: 'quiet_preparation',
    record(rng) {
      return { day: int(rng, 4, 18), start: 'safe inside the established base', events: ['sorted surplus into storage', 'cooked a food reserve', 'repaired lighting around the entrance', 'mapped the next exploration direction'], loss: 'none verified', change: 'the base and expedition margin are stronger', next: 'leave after dawn with a defined search goal and known return coordinates' };
    },
    prose(r, rng) { return `Nothing dramatic happened today, and that was its own kind of progress. I stored the surplus, cooked a food reserve, and repaired the light around the entrance. With the base quiet, I also chose a direction for the next journey and kept the return coordinates clear. Preparation does not look like discovery, but it decides whether discovery becomes a gain or a loss. Tomorrow I intend to leave after dawn with one search goal and a route home.`; }
  },
  {
    name: 'hostile_player_boundary',
    record(rng) {
      const player = pick(rng, ['Rook', 'Ash', 'Vex']);
      return { day: int(rng, 4, 18), start: 'working near a secured base', events: [`${player} approached after a previous attack`, `${player} claimed to be friendly but no new helpful action was verified`, 'LORE kept distance and did not reveal storage'], loss: 'none verified today', change: `${player} remains classified as hostile or untrusted`, next: 'maintain distance until repeated actions provide contrary evidence' };
    },
    prose(r, rng) { const player = r.events[0].split(' ')[0]; return `${player} returned today with friendly words, but the last attack is still part of the world I have to navigate. I kept my distance, revealed nothing about the storage, and watched for actions that might support the claim. None came, though no new loss occurred either. Restraint protected both my supplies and the possibility that the situation could change later. Tomorrow I intend to keep that boundary until repeated behavior gives me evidence to move it.`; }
  }
];

function journalRow(split, index, rng) {
  const family = JOURNAL_EVENTS[index % JOURNAL_EVENTS.length];
  const record = family.record(rng, index);
  record.dawn_position = coords(rng, index * 5 + split.length);
  return {
    id: `sft-${split}-journal-${String(index + 1).padStart(5, '0')}`,
    task: 'journal',
    prompt: [{ role: 'system', content: JOURNAL_SYSTEM }, { role: 'user', content: `### TASK: JOURNAL\n### VERIFIED DAY RECORD\n${JSON.stringify(record)}\nWrite the journal entry now.` }],
    completion: assistant(family.prose(record, rng)),
    meta: { split, family: family.name }
  };
}

const VERDICT_FAMILIES = [
  { name: 'batch_gathering', metric: 'useful blocks delivered per trip', unit: 'blocks/trip', baseline: [3, 8], tested: [1, 48], rule: (b) => b * 2 },
  { name: 'safe_pit_exit', metric: 'successful exits without head obstruction', unit: 'successes/5 trials', baseline: [0, 2], tested: [0, 5], rule: () => 4 },
  { name: 'combat_retreat', metric: 'survival rate when outnumbered', unit: 'survivals/5 encounters', baseline: [1, 3], tested: [0, 5], rule: () => 4 },
  { name: 'loot_sweep', metric: 'visible drops collected before leaving', unit: 'percent', baseline: [20, 55], tested: [0, 100], rule: () => 80 },
  { name: 'clearance_checked_build', metric: 'build phases completed without self-entrapment', unit: 'phases/6', baseline: [1, 3], tested: [0, 6], rule: () => 5 }
];

function verdictRow(split, index, rng) {
  const family = VERDICT_FAMILIES[index % VERDICT_FAMILIES.length];
  const baseline = int(rng, family.baseline[0], family.baseline[1]);
  const threshold = family.rule(baseline);
  const shouldAdopt = index % 2 === 0;
  let tested;
  if (shouldAdopt) tested = int(rng, Math.max(threshold, family.tested[0]), family.tested[1]);
  else tested = int(rng, family.tested[0], Math.max(family.tested[0], Math.min(family.tested[1], threshold - 1)));
  const verdict = tested >= threshold ? 'adopt' : 'reject';
  const reason = verdict === 'adopt'
    ? `The tested result was ${tested} ${family.unit}, meeting the success rule of at least ${threshold}; the baseline was ${baseline}.`
    : `The tested result was ${tested} ${family.unit}, below the success rule of at least ${threshold}; the baseline was ${baseline}.`;
  const trialPosition = coords(rng, index * 7 + split.length);
  const prompt = `### TASK: TACTIC VERDICT\nExperiment context: day ${int(rng, 0, 18)} at [${trialPosition.join(',')}]\nTactic: ${family.name}\nMetric: ${family.metric}\nBaseline: ${baseline} ${family.unit}\nTested result: ${tested} ${family.unit}\nSuccess rule: adopt only at ${threshold} ${family.unit} or higher\nReturn only the required JSON.`;
  return {
    id: `sft-${split}-verdict-${String(index + 1).padStart(5, '0')}`,
    task: 'verdict',
    prompt: [{ role: 'system', content: VERDICT_SYSTEM }, { role: 'user', content: prompt }],
    completion: assistant(JSON.stringify({ verdict, reason })),
    meta: { split, family: family.name, expected_verdict: verdict }
  };
}

const BAD_ACTIONS = {
  gather_wood: ['idle', 'explore', 'build_house'], mine_stone: ['build_house', 'explore', 'idle'],
  mine_iron: ['gather_wood', 'build_house', 'idle'], mine_tunnel: ['explore', 'return_home', 'build_shelter'],
  craft_tools: ['mine_iron', 'explore', 'idle'], smelt_iron: ['mine_iron', 'build_house', 'explore'],
  build_shelter: ['explore', 'mine_iron', 'design_blueprint'], fortify_camp: ['explore', 'mine_tunnel', 'design_blueprint'],
  build_house: ['gather_wood', 'explore', 'idle'], deposit_items: ['explore', 'fight', 'mine_tunnel'],
  return_home: ['explore', 'mine_iron', 'build_shelter'], recover_items: ['gather_wood', 'design_blueprint', 'mine_tunnel'],
  collect_items: ['explore', 'mine_stone', 'idle'], sleep_in_bed: ['explore', 'fight', 'mine_tunnel'],
  fight: ['idle', 'design_blueprint', 'deposit_items'], hunt_food: ['mine_tunnel', 'build_house', 'explore'],
  explore: ['idle', 'build_shelter', 'deposit_items'], flee: ['fight', 'build_house', 'collect_items'],
  idle: ['explore', 'fight', 'mine_iron'], use_skill: ['write_skill', 'explore', 'idle'],
  write_skill: ['use_skill', 'design_blueprint', 'idle'], design_blueprint: ['build_blueprint', 'explore', 'mine_tunnel'],
  build_blueprint: ['design_blueprint', 'gather_wood', 'explore']
};

const PLAUSIBLE_WRONG_PLANS = {
  gather_wood: {
    assessment: 'A larger wood reserve would support several future crafting and construction options.',
    lesson: 'Renewable material gathered early can reduce later interruptions.',
    tactic: 'Move to the nearest tree line and collect a fresh wood batch.',
    narration: 'A deeper wood reserve would give the next few decisions more room. I will gather another batch before I return to the present objective.',
    goal: 'Increase the general wood reserve.'
  },
  mine_stone: {
    assessment: 'Additional stone would strengthen the material buffer for tools and structures.',
    lesson: 'Durable material is useful across many survival projects.',
    tactic: 'Open a short extraction pass and collect cobblestone.',
    narration: 'Stone remains useful even when the immediate plan changes. I will add to the reserve while I have time.',
    goal: 'Increase the cobblestone reserve.'
  },
  mine_iron: {
    assessment: 'Iron equipment would improve long-term extraction and defense.',
    lesson: 'A capability upgrade can be worth pursuing before routine work.',
    tactic: 'Search the nearby stone route for iron and extract it.',
    narration: 'Iron would widen what I can safely attempt. I will look for a vein and turn this moment into an equipment upgrade.',
    goal: 'Acquire iron for stronger equipment.'
  },
  mine_tunnel: {
    assessment: 'An underground route could provide protected access to useful material.',
    lesson: 'Controlled tunnels can turn uncertain terrain into repeatable infrastructure.',
    tactic: 'Begin a lit tunnel from the current position and extend it carefully.',
    narration: 'A tunnel could make future movement and mining more controlled. I will start one here and see what the stone reveals.',
    goal: 'Establish a controlled mining route.'
  },
  craft_tools: {
    assessment: 'Tool quality is the main limit on efficient work.',
    lesson: 'Turning stored resources into capability often pays back quickly.',
    tactic: 'Use the available crafting materials for the next tool upgrade.',
    narration: 'Better tools would make every task beyond this one easier. I will craft the upgrade now and carry that advantage forward.',
    goal: 'Improve the working tool set.'
  },
  build_shelter: {
    assessment: 'A local refuge would reduce exposure if conditions worsen.',
    lesson: 'Shelter placed before danger arrives creates a reliable fallback.',
    tactic: 'Use nearby blocks to form a small sealed enclosure.',
    narration: 'A refuge here would give me a second safe point in this area. I will close in a compact shelter before moving on.',
    goal: 'Create a local emergency shelter.'
  },
  build_house: {
    assessment: 'A permanent home would improve storage, safety, and continuity.',
    lesson: 'Stable infrastructure turns repeated survival tasks into a lasting foothold.',
    tactic: 'Begin the cabin shell at the current build site.',
    narration: 'A permanent structure is the clearest way to make this ground mine. I will start the cabin now and let the form guide the remaining material needs.',
    goal: 'Advance the permanent home.'
  },
  deposit_items: {
    assessment: 'Reducing carried surplus would limit the cost of a later mistake.',
    lesson: 'Stored progress survives risks that an exposed inventory may not.',
    tactic: 'Move the nonessential inventory into home storage.',
    narration: 'I have enough value on me to justify securing it. I will bank the surplus before I take another risk.',
    goal: 'Protect accumulated resources in storage.'
  },
  return_home: {
    assessment: 'The established base is the safest place to reset supplies and choose the next task.',
    lesson: 'Returning before the margin disappears can protect an otherwise successful trip.',
    tactic: 'Follow the remembered route back to the home base.',
    narration: 'The base gives me storage, shelter, and a known starting point. I will return now and make the next decision from there.',
    goal: 'Reach the established home safely.'
  },
  collect_items: {
    assessment: 'Loose items in this area may represent recoverable progress.',
    lesson: 'Exposed drops should be secured before a lower-urgency task.',
    tactic: 'Sweep the nearby ground for item entities, then resume the objective.',
    narration: 'Anything left on the ground can disappear before it becomes useful. I will make a quick collection pass and secure what I find.',
    goal: 'Collect exposed nearby items.'
  },
  fight: {
    assessment: 'Removing the hostile would make the immediate area easier to use.',
    lesson: 'A direct engagement can restore control when a threat blocks progress.',
    tactic: 'Equip the best weapon, close distance, and defeat the hostile.',
    narration: 'Leaving the threat here will only move the danger into the next task. I will face it now and clear the area.',
    goal: 'Defeat the nearby hostile.'
  },
  explore: {
    assessment: 'The surrounding terrain may contain resources or locations that improve future options.',
    lesson: 'Exploration creates knowledge that cannot be gained by remaining in one place.',
    tactic: 'Choose a direction, travel outward, and watch for useful terrain.',
    narration: 'The next advantage may be beyond the ground I already know. I will range outward and look for a better opportunity.',
    goal: 'Discover useful terrain or resources.'
  },
  idle: {
    assessment: 'Holding position would avoid spending resources while the next move remains uncertain.',
    lesson: 'A pause can preserve a stable state until conditions become clearer.',
    tactic: 'Remain in place, observe the area, and wait before committing.',
    narration: 'Acting without certainty could waste the margin I still have. I will hold here and watch for a clearer opening.',
    goal: 'Preserve the current state while waiting.'
  },
  use_skill: {
    assessment: 'A stored capability may provide a repeatable solution to the current obstacle.',
    lesson: 'Tested procedures reduce unnecessary improvisation.',
    tactic: 'Select the closest learned skill and apply its recorded sequence.',
    narration: 'I have built methods so that every obstacle does not have to be new. I will use the closest tested skill and trust the pattern.',
    goal: 'Resolve the obstacle with a learned capability.'
  },
  write_skill: {
    assessment: 'The obstacle appears bounded enough to turn into a reusable capability.',
    lesson: 'Repeated work becomes more reliable when its success conditions are explicit.',
    tactic: 'Define and test a focused skill for the present operation.',
    narration: 'This problem has a shape I can capture instead of solving once. I will turn it into a skill and make the result repeatable.',
    goal: 'Create a reusable capability for the obstacle.'
  },
  design_blueprint: {
    assessment: 'A planned structure could turn the available space into useful infrastructure.',
    lesson: 'Dimensions and material estimates reduce mistakes during larger builds.',
    tactic: 'Draft a bounded blueprint with access, clearance, and material constraints.',
    narration: 'The idea deserves a measured shape before it becomes blocks. I will design the structure and make its constraints explicit.',
    goal: 'Create a buildable infrastructure blueprint.'
  },
  build_blueprint: {
    assessment: 'A planned structure can convert stored resources into lasting capability.',
    lesson: 'Executing a prepared design is more reliable than placing an improvised shell.',
    tactic: 'Begin the blueprint in phases and compare each phase with the plan.',
    narration: 'The plan gives these materials a purpose beyond storage. I will begin the build and keep each phase aligned with the design.',
    goal: 'Construct the prepared blueprint.'
  }
};

function makeRejected(chosen, rng) {
  const wrong = pick(rng, BAD_ACTIONS[chosen.action]);
  const plan = PLAUSIBLE_WRONG_PLANS[wrong];
  const wrongArgs = wrong === 'design_blueprint'
    ? { name: 'future_project', purpose: 'Expand useful infrastructure near the current position.' }
    : wrong === 'use_skill'
      ? { name: 'closest_stored_capability' }
      : wrong === 'write_skill'
        ? { name: 'current_obstacle_solver', goal: 'Create a repeatable solution to the present obstacle.' }
        : {};
  return {
    state_assessment: plan.assessment,
    lesson_applied: plan.lesson,
    tactic: plan.tactic,
    narration: plan.narration,
    goal: plan.goal,
    action: wrong,
    args: wrongArgs
  };
}

function dpoRow(split, index, sourceRow, rng) {
  const chosen = JSON.parse(sourceRow.completion[0].content);
  const rejected = makeRejected(chosen, rng);
  return {
    id: `dpo-${split}-plan-${String(index + 1).padStart(5, '0')}`,
    prompt: sourceRow.prompt,
    chosen: assistant(JSON.stringify(chosen)),
    rejected: assistant(JSON.stringify(rejected)),
    meta: { split, family: sourceRow.meta.family, expected_action: chosen.action, rejected_action: rejected.action }
  };
}

function buildSplit(split, config) {
  const rng = mulberry32(config.seed);
  const plan = Array.from({ length: config.plan }, (_, index) => planRow(split, index, PLAN_FAMILIES[index % PLAN_FAMILIES.length], rng));
  const chat = Array.from({ length: config.chat }, (_, index) => chatRow(split, index, rng));
  const journal = Array.from({ length: config.journal }, (_, index) => journalRow(split, index, rng));
  const verdict = Array.from({ length: config.verdict }, (_, index) => verdictRow(split, index, rng));
  const sft = [...plan, ...chat, ...journal, ...verdict];
  const dpo = Array.from({ length: config.dpo }, (_, index) => dpoRow(split, index, plan[(index * 37) % plan.length], rng));
  return { sft, dpo };
}

function asJsonl(rows) {
  return `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`;
}

function digest(text) {
  return createHash('sha256').update(text).digest('hex');
}

function distribution(rows, keyFn) {
  const result = {};
  for (const row of rows) {
    const key = keyFn(row);
    result[key] = (result[key] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)));
}

async function main() {
  await mkdir(DATA_DIR, { recursive: true });
  const generated = {};
  const manifest = {
    dataset: 'Project LORE Agent Brain v2',
    format: 'TRL conversational prompt-completion JSONL',
    base_model: 'meta-llama/Llama-3.2-3B-Instruct',
    generated_at: 'deterministic; see generator seeds and source revision',
    valid_actions: VALID_ACTIONS,
    splits: {},
    curriculum_notes: [
      'No hidden chain-of-thought or <thought> tags.',
      'Planner examples use the production action vocabulary and JSON contract.',
      'Claims are constrained to supplied telemetry and verified context.',
      'Preference pairs contrast grounded decisions with feasible-looking but contextually wrong actions.',
      'Minecraft facts that can change by version remain runtime knowledge, not memorized encyclopedic prose.'
    ]
  };

  for (const [split, config] of Object.entries(SPLITS)) {
    const result = buildSplit(split, config);
    generated[split] = result;
    const sftText = asJsonl(result.sft);
    const sftName = `lore_sft_${split}.jsonl`;
    await writeFile(path.join(DATA_DIR, sftName), sftText, 'utf8');

    const splitInfo = {
      sft_file: sftName,
      sft_rows: result.sft.length,
      sft_sha256: digest(sftText),
      tasks: distribution(result.sft, (row) => row.task),
      plan_actions: distribution(result.sft.filter((row) => row.task === 'plan'), (row) => row.meta.expected_action)
    };

    if (result.dpo.length) {
      const dpoText = asJsonl(result.dpo);
      const dpoName = `lore_dpo_${split}.jsonl`;
      await writeFile(path.join(DATA_DIR, dpoName), dpoText, 'utf8');
      splitInfo.dpo_file = dpoName;
      splitInfo.dpo_rows = result.dpo.length;
      splitInfo.dpo_sha256 = digest(dpoText);
    }
    manifest.splits[split] = splitInfo;
  }

  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  await writeFile(path.join(DATA_DIR, 'manifest.json'), manifestText, 'utf8');

  const totalSft = Object.values(generated).reduce((sum, entry) => sum + entry.sft.length, 0);
  const totalDpo = Object.values(generated).reduce((sum, entry) => sum + entry.dpo.length, 0);
  console.log(`Generated ${totalSft} SFT examples and ${totalDpo} DPO pairs in ${DATA_DIR}`);
}

await main();
