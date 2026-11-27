const CAPABILITY_MAP = Object.freeze({
    gather_wood: ['wood', 'log', 'tree', 'plank'],
    mine_stone: ['stone', 'cobble', 'mine', 'rock'],
    mine_iron: ['iron', 'ore', 'coal', 'mine'],
    mine_tunnel: ['tunnel', 'mine', 'underground', 'ore', 'resource'],
    craft_tools: ['craft', 'tool', 'pickaxe', 'axe', 'sword', 'furnace', 'table'],
    smelt_iron: ['smelt', 'iron', 'ingot', 'furnace'],
    process_materials: ['process', 'cook', 'smelt', 'glass', 'stone', 'furnace', 'food'],
    build_shelter: ['shelter', 'cover', 'bunker', 'cocoon', 'safe', 'night'],
    fortify_camp: ['fortify', 'camp', 'wall', 'defense'],
    build_house: ['house', 'home', 'cabin', 'build', 'construction'],
    build_blueprint: ['blueprint', 'structure', 'architecture', 'building'],
    design_blueprint: ['design', 'blueprint', 'architecture', 'layout', 'building'],
    secure_home: ['secure', 'door', 'home', 'entrance'],
    maintain_home: ['maintain', 'repair', 'home', 'mushroom', 'vegetation', 'crater'],
    upgrade_home: ['upgrade', 'replace', 'home', 'floor', 'wall', 'roof'],
    return_home: ['return', 'home', 'shelter', 'inside'],
    adopt_home: ['adopt', 'home', 'offer'],
    deposit_items: ['deposit', 'store', 'chest', 'inventory'],
    recover_items: ['recover', 'death', 'items', 'corpse'],
    collect_items: ['collect', 'pickup', 'items', 'drop'],
    sleep_in_bed: ['sleep', 'bed', 'night', 'respawn'],
    fight: ['fight', 'combat', 'hostile', 'attack'],
    flee: ['flee', 'escape', 'threat', 'danger', 'cover'],
    hunt_food: ['hunt', 'food', 'animal', 'meat', 'sheep', 'cow', 'pig', 'chicken'],
    forage: ['forage', 'food', 'berry', 'berries', 'crop'],
    explore: ['explore', 'travel', 'search', 'scout', 'find'],
    idle: ['idle', 'wait', 'hold', 'stay', 'reason'],
    use_skill: ['skill', 'learned', 'reuse', 'capability'],
    write_skill: ['skill', 'author', 'write', 'code', 'capability']
});

function textOf(proposal) {
    return [
        proposal.objective, proposal.expectedOutcome, proposal.tactic,
        proposal.nextStep, proposal.afterThat, JSON.stringify(proposal.args ?? {})
    ].filter(Boolean).join(' ').toLowerCase();
}

export function validateActionObjective(proposal = {}, {
    builtInActions = []
} = {}) {
    const action = String(proposal.action ?? '');
    const capabilities = CAPABILITY_MAP[action];
    if (!capabilities) {
        return { action, objective: proposal.objective ?? '', compatible: false,
            reason: 'no_capability_contract' };
    }
    const text = textOf(proposal);
    if (action === 'write_skill') {
        const name = String(proposal.args?.name ?? '').toLowerCase();
        if (builtInActions.includes(name)) {
            return { action, objective: proposal.objective ?? '', compatible: false,
                reason: `builtin_action_already_exists:${name}` };
        }
    }
    const compatible = capabilities.some(word => text.includes(word));
    return {
        action,
        objective: proposal.objective ?? '',
        compatible,
        reason: compatible ? 'supported_capability'
            : `objective_does_not_match:${capabilities.join('|')}`
    };
}

export { CAPABILITY_MAP };
