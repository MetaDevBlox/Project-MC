// Real-runtime smoke test for LORE's structured, multi-step planner contract.
// This talks to the configured local Ollama model; it does not start Minecraft.

import { chat } from '../lib/llm.js';
import { PLAN_SCHEMA } from '../lib/planner.js';

const raw = await chat({
    system: 'You are LORE. Make a grounded Minecraft survival plan with a revisable three-step horizon.',
    user: 'Safe daylight, no home, one pickaxe, dusk later. Choose freely. Return only the required schema.',
    maxTokens: 220,
    format: PLAN_SCHEMA
});

const plan = JSON.parse(raw);
const missing = PLAN_SCHEMA.required.filter(key => !(key in plan));
if (missing.length) throw new Error(`Planner response omitted: ${missing.join(', ')}`);
if (!PLAN_SCHEMA.properties.action.enum.includes(plan.action)) {
    throw new Error(`Planner returned unknown action: ${plan.action}`);
}

console.log(JSON.stringify({
    action: plan.action,
    goal: plan.goal,
    next_step: plan.next_step,
    after_that: plan.after_that
}, null, 2));
