import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateCurrentTrial } from '../lib/trial-evaluator.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const agentDir = path.resolve(here, '..');
const serverDir = path.resolve(here, '..', '..', 'minecraft-server');
const result = await evaluateCurrentTrial(agentDir, serverDir);

console.log(`First-night trial: ${result.pass ? 'PASS' : 'NOT YET PASSED'}`);
for (const [name, check] of Object.entries(result.checks)) {
    console.log(`${check.pass ? 'PASS' : 'FAIL'}  ${name}: ${JSON.stringify(check.value)} (${check.requirement})`);
}
const reliability = result.decisionReliability;
console.log(`${reliability.phase1TargetMet ? 'PASS' : 'INFO'}  decisionReliability: `
    + `${reliability.unresolved}/${reliability.total} unresolved, `
    + `${reliability.rate == null ? 'no measured decisions' : `${(reliability.rate * 100).toFixed(1)}%`} `
    + `(${reliability.requirement})`);
process.exitCode = result.pass ? 0 : 2;
