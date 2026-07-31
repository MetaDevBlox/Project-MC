// Exact, versioned Minecraft facts from minecraft-data. This complements the
// small strategic knowledge map in inherited-knowledge.js: the map explains
// why possibilities matter, while this catalog answers concrete questions
// about named items, blocks, recipes, mobs, biomes, and enchantments.

import minecraftData from 'minecraft-data';

export const GAME_VERSION = '1.20.1';
const data = minecraftData(GAME_VERSION);
const foodNames = new Set(data.foodsArray.map(food => food.name));

const STOP = new Set([
    'the', 'and', 'with', 'from', 'that', 'this', 'have', 'into', 'current',
    'goal', 'action', 'none', 'choose', 'purpose', 'minecraft'
]);

function words(value) {
    return String(value ?? '').toLowerCase().replace(/_/g, ' ')
        .match(/[a-z0-9]+/g)?.filter(word => word.length > 2 && !STOP.has(word)) ?? [];
}

function normalName(value) { return words(value).join(' '); }

function itemName(id) {
    return data.items[id]?.displayName ?? data.items[id]?.name ?? `item#${id}`;
}

function aggregateIngredientIds(ids) {
    const counts = new Map();
    for (const id of ids.filter(id => id != null)) {
        const name = itemName(id);
        counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts].map(([name, count]) => `${count} ${name}`).join(' + ');
}

function preferredRecipe(item) {
    const recipes = data.recipes[item.id] ?? [];
    // Shaped recipes are normally the base construction recipe. Shapeless
    // entries often represent recolouring or conversion variants.
    return recipes.find(recipe => recipe.inShape) ?? recipes[0] ?? null;
}

function describeRecipe(item) {
    const recipe = preferredRecipe(item);
    if (!recipe) return null;
    const ids = recipe.inShape ? recipe.inShape.flat() : recipe.ingredients ?? [];
    const ingredients = aggregateIngredientIds(ids);
    if (!ingredients) return null;
    const workspace = recipe.inShape && (recipe.inShape.length > 2
        || Math.max(...recipe.inShape.map(row => row.length)) > 2)
        ? 'crafting table' : 'crafting grid';
    return `${ingredients} -> ${recipe.result.count} ${item.displayName} (${workspace})`;
}

const COLLECTIONS = [
    ['item', data.itemsArray],
    ['block', data.blocksArray],
    ['entity', data.entitiesArray],
    ['biome', data.biomesArray],
    ['enchantment', data.enchantmentsArray]
];

function scoreEntry(queryText, queryWords, entry) {
    const name = normalName(entry.name);
    const display = normalName(entry.displayName);
    const entryWords = new Set(words(`${entry.name} ${entry.displayName}`));
    let score = 0;
    if (name && queryText.includes(name)) score += 12 + name.split(' ').length;
    if (display && display !== name && queryText.includes(display)) score += 12 + display.split(' ').length;
    for (const word of queryWords) if (entryWords.has(word)) score++;
    return score;
}

function describe(entry, kind) {
    if (kind === 'item') {
        const recipe = describeRecipe(entry);
        return recipe ? `${entry.displayName}: recipe ${recipe}.` : `${entry.displayName}: registered item.`;
    }
    if (kind === 'block') {
        const tools = Object.keys(entry.harvestTools ?? {}).map(id => itemName(Number(id)));
        const drops = (entry.drops ?? []).map(itemName);
        const harvest = tools.length ? ` harvest tools: ${tools.join(', ')}` : '';
        const drop = drops.length ? ` drops: ${drops.join(', ')}` : '';
        return `${entry.displayName}: ${entry.diggable ? 'diggable' : 'not normally diggable'}; hardness ${entry.hardness ?? 'unknown'};${harvest};${drop}.`;
    }
    if (kind === 'entity') {
        return `${entry.displayName}: ${entry.type ?? 'unknown'} entity in ${entry.category ?? 'an uncategorized group'}; body ${entry.width}x${entry.height} blocks.`;
    }
    if (kind === 'biome') {
        return `${entry.displayName}: ${entry.dimension ?? 'unknown dimension'} biome; temperature ${entry.temperature}; precipitation ${entry.has_precipitation ? 'possible' : 'absent'}.`;
    }
    return `${entry.displayName}: enchantment up to level ${entry.maxLevel}${entry.treasureOnly ? '; treasure-only' : ''}${entry.tradeable ? '; villager-tradeable' : ''}.`;
}

export function catalogStats() {
    return {
        version: GAME_VERSION,
        items: data.itemsArray.length,
        blocks: data.blocksArray.length,
        recipes: Object.values(data.recipes).reduce((sum, recipes) => sum + recipes.length, 0),
        entities: data.entitiesArray.length,
        biomes: data.biomesArray.length,
        enchantments: data.enchantmentsArray.length
    };
}

export function isCatalogFood(name) { return foodNames.has(String(name ?? '')); }

export function retrieveCatalogKnowledge(query, { limit = 3 } = {}) {
    const queryText = normalName(query);
    const queryWords = words(query);
    if (!queryWords.length) return [];
    const seen = new Set();
    const rows = [];
    for (const [kind, entries] of COLLECTIONS) {
        for (const entry of entries) {
            const key = normalName(entry.name);
            if (!key || seen.has(key)) continue; // an item shadows its block twin
            const score = scoreEntry(queryText, queryWords, entry);
            if (score <= 0) continue;
            rows.push({ kind, entry, score });
            seen.add(key);
        }
    }
    return rows
        .sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name))
        .slice(0, Math.max(0, limit))
        .map(({ kind, entry }) => ({ kind, name: entry.name, text: describe(entry, kind) }));
}

export function formatCatalogKnowledge(query, { limit = 3 } = {}) {
    const rows = retrieveCatalogKnowledge(query, { limit });
    if (!rows.length) return '';
    return `\n### EXACT GAME CATALOG (Java ${GAME_VERSION})\n`
        + 'Registry facts are inherited reference data, not evidence of lived discovery or executable ability.\n'
        + rows.map(row => `- [${row.kind}:${row.name}] ${row.text}`).join('\n');
}
