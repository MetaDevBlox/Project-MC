// Shared live-status object surfaced by the HUD dashboard.

export const status = {
    lastPlan: null, // { action, tactic, nextStep, afterThat, lesson, narration, goal, at }
    currentGoal: null, // the agent's self-chosen ongoing goal
    startedAt: Date.now(),
    // Rolling feed of everything LORE says out loud (plan narration, chat replies,
    // death announcements) so a web viewer gets the running account the narration
    // field was designed to be — game chat was previously the only place it went.
    monologue: [], // { t, text }
    // 'first' | 'third'; third is an independent cinematic follower, orbitable at
    // (orbitYaw, orbitPitch, distance) without inheriting the agent's jump bob.
    camera: { mode: 'third', distance: 7, orbitYaw: 0, orbitPitch: 0.35 }
};

export const MONOLOGUE_LIMIT = 40;

export function pushMonologue(text) {
    const s = String(text ?? '').trim();
    if (!s) return;
    status.monologue.push({ t: Date.now(), text: s });
    while (status.monologue.length > MONOLOGUE_LIMIT) status.monologue.shift();
}
