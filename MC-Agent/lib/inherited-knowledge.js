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
        id: 'finishing-and-returning-home',
        keywords: ['home', 'return', 'finish', 'unfinished', 'door', 'torch', 'chest',
            'base', 'far', 'trip', 'stash', 'settle'],
        actions: ['return_home', 'deposit_items', 'maintain_home', 'place_torches', 'build_blueprint'],
        text: 'A built shell is not a finished home. A home is finished when it has a '
            + 'DOOR I can close behind me, LIGHT inside and around it so nothing spawns '
            + 'at my doorstep, a CHEST so my things survive my death, and a BED so I can '
            + 'skip the night and reset where I respawn. Walls alone are just a box. '
            + 'It is worth walking a long way back to finish those, because each one '
            + 'permanently removes a whole category of risk, and because everything I '
            + 'carry is lost if something kills me out in the world. When I am far away '
            + 'and my pack is heavy with things the house needs — torches, doors, wool, '
            + 'surplus ore — that is the moment a trip home pays for itself twice: I '
            + 'finish the house AND I stop carrying what I cannot use. A good rhythm is '
            + 'to go out, gather until the pack is heavy, come back, stash and improve, '
            + 'then go out again further and better equipped. Wandering ever outward '
            + 'without returning means everything gathered stays at risk and the base '
            + 'never grows. My status line tells me what my home still needs and how far '
            + 'away it is even when I cannot see it — that is worth acting on.'
    },
    {
        id: 'storage-and-carrying',
        keywords: ['chest', 'storage', 'store', 'deposit', 'inventory', 'full', 'carry',
            'bank', 'sort', 'organise', 'organize', 'surplus', 'drop'],
        actions: ['deposit_items', 'return_home', 'craft_tools', 'build_blueprint'],
        text: 'I carry 36 slots and no more. A full inventory silently stops EVERYTHING '
            + 'that picks things up — mining, foraging, hunting, and grabbing ore in '
            + 'passing all keep running while nothing can enter the bag, so a full bag is '
            + 'not a small problem, it is the end of gathering until I make room. '
            + 'Experienced players solve this with several chests near home, each holding '
            + 'one kind of thing: a chest for cobblestone and stone, one for logs and '
            + 'planks, one for ores and valuables like iron, gold, diamond, redstone and '
            + 'obsidian, one for food. Sorting that way means I can find something later '
            + 'instead of digging through a jumble. Crafted from eight planks; two chests '
            + 'placed side by side become one double chest. What I keep on me is the '
            + 'working set: my pickaxe, axe, shovel and sword, some torches, blocks to '
            + 'build with, and ALWAYS food — never bank all my food and never drop a tool. '
            + 'Bulk and rarities belong in the boxes. If I am far from any chest and truly '
            + 'full, I can drop something genuinely cheap — a sapling, seeds, spare dirt or '
            + 'gravel — but that is a last resort, and it is better to plan a trip home '
            + 'before it comes to that. Chests also survive my death, which my pockets do not.'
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
        text: 'Logs become planks; planks enable sticks, tables, chests, and wooden tools. '
            + 'Pickaxe tiers gate mining: wooden tools reach stone, stone reaches iron, iron '
            + 'reaches diamond, and diamond equipment can be upgraded with netherite. Each '
            + 'material has a tool that is several times faster than bare hands: PICKAXE for '
            + 'stone, ore, and cobblestone; AXE for logs, planks, and other wooden blocks; '
            + 'SHOVEL for dirt, grass, sand, gravel, clay, and snow; SHEARS for leaves and wool. '
            + 'Speed is not the only reason. Stone and ore broken WITHOUT a pickaxe in hand drop '
            + 'nothing whatsoever — the block is destroyed and the material is lost — so mining '
            + 'rock barehanded is not slow progress, it is no progress. Wood and dirt do drop '
            + 'barehanded, just far more slowly. Carrying the right tool is not enough; it has to '
            + 'be the one actually held when the block breaks. Tools also wear out with use.'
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
