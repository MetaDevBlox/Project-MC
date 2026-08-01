// Inherited Minecraft knowledge: species-level priors LORE starts with, kept
// separate from autobiographical memory and from measured personal discoveries.
//
// This is deliberately retrieval-based. Injecting an encyclopedia every thought
// would crowd live telemetry and lived memories out of a 4096-token context.

import { formatCatalogKnowledge } from './game-catalog.js';

export const KNOWLEDGE_VERSION = 'minecraft-java-1.20.1';

export const KNOWLEDGE_TOPICS = Object.freeze([
    {
        id: 'survival',
        keywords: ['survive', 'health', 'hunger', 'food', 'night', 'death', 'respawn', 'oxygen', 'lava', 'fall'],
        actions: ['hunt_food', 'build_shelter', 'sleep_in_bed', 'flee'],
        text: 'Health, hunger, oxygen, fire, lava, falling, drowning, and hostile mobs can end a life. Food restores hunger; high hunger permits regeneration. Beds skip night and set spawn in the Overworld. Carried items drop on death and may despawn or be destroyed.'
    },
    {
        id: 'shelter-and-settlement',
        keywords: ['home', 'house', 'shelter', 'base', 'roof', 'wall', 'door', 'chest', 'bed', 'build'],
        actions: ['design_blueprint', 'build_blueprint', 'deposit_items'],
        text: 'A usable home needs a stable floor, enclosed walls, a roof, a clear two-block entrance, navigable interior, and storage/work space. Chests preserve stored resources through death. A crafting table, furnace, chest, and eventually a bed turn cover into a working settlement.'
    },
    {
        id: 'light-and-mob-spawning',
        keywords: ['light', 'dark', 'darkness', 'torch', 'lantern', 'spawn', 'mob', 'mine',
            'tunnel', 'cave', 'lit', 'safe', 'protect'],
        actions: ['place_torches', 'mine_tunnel', 'mine_stone', 'build_shelter'],
        text: 'Hostile mobs spawn only where BLOCK light is 0. A torch emits light level 14, '
            + 'falling by 1 per block, so it suppresses spawning about 13 blocks out and torches '
            + 'placed roughly 12 apart leave no dark cell between them. Lighting a mine, a shelter '
            + 'interior, and the ground around a base stops mobs appearing there at all — an unlit '
            + 'tunnel is somewhere they will keep appearing behind you. Torches are crafted from '
            + 'one coal or charcoal plus one stick and yield four; charcoal is renewable by smelting '
            + 'logs, so lighting need never depend on finding coal. Light prevents new spawns but '
            + 'does not remove mobs that already exist.'
    },
    {
        id: 'materials-and-tools',
        keywords: ['wood', 'stone', 'iron', 'diamond', 'netherite', 'tool', 'pickaxe', 'axe', 'shovel', 'ore', 'mine'],
        actions: ['gather_wood', 'craft_tools', 'mine_stone', 'mine_iron'],
        text: 'Logs become planks; planks enable sticks, tables, chests, and wooden tools. Pickaxe tiers gate mining: wooden tools reach stone, stone reaches iron, iron reaches diamond, and diamond equipment can be upgraded with netherite. Tools have durability and the correct tool greatly changes speed and drops.'
    },
    {
        id: 'crafting-and-smelting',
        keywords: ['craft', 'recipe', 'table', 'furnace', 'smelt', 'cook', 'fuel', 'ingot', 'glass'],
        actions: ['craft_tools', 'smelt_iron'],
        text: 'The 2x2 inventory grid handles simple recipes; a crafting table unlocks 3x3 recipes. Furnaces consume fuel to smelt ores, cook food, make charcoal, and transform materials. Blast furnaces process ores faster and smokers cook food faster.'
    },
    {
        id: 'food-and-farming',
        keywords: ['food', 'farm', 'crop', 'wheat', 'carrot', 'potato', 'animal', 'breed', 'fish', 'hunger'],
        actions: ['hunt_food'],
        text: 'Renewable food can come from crops, animals, fishing, villagers, and trees. Farmland is made with a hoe and is most reliable near water; light permits crop growth. Wheat, carrots, potatoes, beetroot, melons, pumpkins, sugar cane, berries, and animal breeding can support permanent food systems.'
    },
    {
        id: 'combat-and-defense',
        keywords: ['fight', 'combat', 'monster', 'zombie', 'skeleton', 'creeper', 'spider', 'armor', 'shield', 'bow'],
        actions: ['fight', 'flee', 'fortify_camp'],
        text: 'Swords, axes, bows, armor, shields, terrain, light, distance, and escape routes shape combat. Creepers require spacing; skeletons punish open approaches; shields stop many frontal attacks. Lighting and spawn-proofing prevent fights more reliably than winning them.'
    },
    {
        id: 'exploration-and-navigation',
        keywords: ['explore', 'map', 'compass', 'coordinate', 'biome', 'village', 'structure', 'ocean', 'travel'],
        actions: ['explore', 'return_home'],
        text: 'Coordinates, landmarks, maps, compasses, roads, boats, rails, Nether routes, and recorded places support navigation. Biomes and generated structures offer different resources: villages, temples, mineshafts, strongholds, monuments, ancient cities, mansions, shipwrecks, and ruined portals.'
    },
    {
        id: 'villagers-and-trade',
        keywords: ['villager', 'trade', 'emerald', 'village', 'profession', 'workstation', 'economy'],
        actions: [],
        text: 'Villagers take professions from workstations and trade resources for emeralds and useful goods. Repeated trade develops a villager’s offers. Farming, librarians, toolsmiths, armorers, and other professions can form a renewable economy, but LORE does not yet have a verified trading primitive.'
    },
    {
        id: 'enchanting-and-experience',
        keywords: ['enchant', 'experience', 'xp', 'bookshelf', 'anvil', 'mending', 'fortune', 'silk'],
        actions: [],
        text: 'Experience powers enchanting and anvil work. Bookshelves strengthen an enchanting table. Enchantments such as Protection, Efficiency, Fortune, Silk Touch, Unbreaking, and Mending specialize equipment, but LORE does not yet have verified enchanting or anvil primitives.'
    },
    {
        id: 'redstone-and-automation',
        keywords: ['redstone', 'automation', 'piston', 'hopper', 'lever', 'button', 'signal', 'sorter', 'machine'],
        actions: [],
        text: 'Redstone signals connect inputs, logic, and outputs. Dust, torches, repeaters, comparators, observers, pistons, dispensers, droppers, and hoppers can create doors, farms, transport, clocks, traps, and item sorting. LORE currently knows this is possible but lacks verified automation primitives.'
    },
    {
        id: 'nether-and-brewing',
        keywords: ['nether', 'portal', 'blaze', 'fortress', 'potion', 'brew', 'quartz', 'netherite'],
        actions: [],
        text: 'Obsidian portals connect the Overworld and Nether; one Nether horizontal block corresponds to eight in the Overworld. Fortresses provide blaze rods for brewing and progression. Brewing combines water bottles, blaze powder, nether wart, and effect ingredients. These capabilities are not yet embodied.'
    },
    {
        id: 'end-progression',
        keywords: ['end', 'dragon', 'stronghold', 'ender', 'eye', 'elytra', 'shulker'],
        actions: [],
        text: 'Eyes of Ender locate strongholds and activate End portals. Defeating the dragon opens access to End islands, cities, elytra, and shulker boxes. This is a long-horizon possibility, not an immediate instruction, and LORE lacks verified End-travel primitives.'
    },
    {
        id: 'construction-and-aesthetics',
        keywords: ['architecture', 'building', 'city', 'bridge', 'tower', 'road', 'decorate', 'design'],
        actions: ['design_blueprint', 'build_blueprint'],
        text: 'Construction can serve survival, transport, storage, industry, defense, community, and expression. Material palettes, shape, symmetry, asymmetry, terrain, lighting, paths, interiors, and repeated structures can grow a base into a settlement or city.'
    },
    {
        id: 'social-world',
        keywords: ['player', 'human', 'friend', 'help', 'promise', 'trade', 'community', 'social'],
        actions: [],
        text: 'Other players are independent actors, not tools or automatic authorities. Cooperation, gifts, trade, shared construction, warnings, negotiation, trust, refusal, and remembered commitments can create meaningful relationships.'
    },
    {
        id: 'experimentation',
        keywords: ['learn', 'experiment', 'unknown', 'curious', 'test', 'discover', 'skill'],
        actions: [],
        text: 'Inherited knowledge is a fallible prior, not a lived memory. Test uncertain mechanics against telemetry, preserve the evidence, revise false beliefs, and distinguish “possible in Minecraft” from “currently executable by this body.”'
    }
]);

const STOP = new Set(['the', 'and', 'with', 'from', 'that', 'this', 'your', 'have', 'into', 'none', 'minecraft']);

function tokens(text) {
    return new Set(String(text ?? '').toLowerCase().match(/[a-z0-9_]+/g)?.filter(t => t.length > 2 && !STOP.has(t)) ?? []);
}

export function retrieveInheritedKnowledge(query, { limit = 4 } = {}) {
    const wanted = tokens(query);
    return KNOWLEDGE_TOPICS
        .map((topic, index) => {
            const searchable = tokens(`${topic.id} ${topic.keywords.join(' ')} ${topic.text}`);
            let score = 0;
            for (const token of wanted) if (searchable.has(token)) score++;
            // Survival is the minimal shared prior when no topic has signal.
            if (topic.id === 'survival') score += 0.25;
            return { topic, score, index };
        })
        .filter(row => row.score > 0)
        .sort((a, b) => b.score - a.score || a.index - b.index)
        .slice(0, Math.max(1, limit))
        .map(row => row.topic);
}

export function formatInheritedKnowledge(query, { availableActions = [], limit = 4 } = {}) {
    const available = new Set(availableActions);
    const selected = retrieveInheritedKnowledge(query, { limit });
    const lines = selected.map(topic => {
        const embodied = topic.actions.length > 0 && topic.actions.every(action => available.has(action));
        const capability = embodied
            ? `EMBODIED NOW via ${topic.actions.join(', ')}`
            : topic.actions.length
                ? `PARTLY EMBODIED; verified actions: ${topic.actions.filter(a => available.has(a)).join(', ') || 'none'}`
                : 'KNOWN POSSIBILITY; no verified primitive yet';
        return `- [${topic.id}; ${capability}] ${topic.text}`;
    });
    return `### INHERITED KNOWLEDGE (${KNOWLEDGE_VERSION})
This is prior world knowledge, not personal memory and not proof that an ability is currently executable.
Only actions listed as available to the body may be selected directly. Possibilities without a primitive may inspire future projects or experiments, never fabricated success.
${lines.join('\n')}${formatCatalogKnowledge(query, { limit: 3 })}`;
}
