#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data');
const SPLITS = ['train', 'validation', 'eval'];
const VALID_ACTIONS = new Set([
  'gather_wood', 'mine_stone', 'mine_iron', 'mine_tunnel', 'craft_tools',
  'smelt_iron', 'build_shelter', 'fortify_camp', 'build_house',
  'deposit_items', 'return_home', 'recover_items', 'collect_items',
  'sleep_in_bed', 'fight', 'hunt_food', 'explore', 'flee', 'idle',
  'use_skill', 'write_skill', 'design_blueprint', 'build_blueprint'
]);
const PLAN_KEYS = ['state_assessment', 'lesson_applied', 'tactic', 'narration', 'goal', 'action', 'args'];

const errors = [];

function fail(message) {
  errors.push(message);
}

function sha(text) {
  return createHash('sha256').update(text).digest('hex');
}

async function readJsonl(filename) {
  const text = await readFile(path.join(DATA_DIR, filename), 'utf8');
  const rows = text.trimEnd().split(/\r?\n/).map((line, index) => {
    try {
      return JSON.parse(line);
    } catch (error) {
      fail(`${filename}:${index + 1} is not valid JSON: ${error.message}`);
      return null;
    }
  }).filter(Boolean);
  return { text, rows };
}

function checkMessages(messages, expectedRoles, label) {
  if (!Array.isArray(messages) || messages.length !== expectedRoles.length) {
    fail(`${label}: expected ${expectedRoles.length} conversational messages`);
    return;
  }
  messages.forEach((message, index) => {
    if (message?.role !== expectedRoles[index] || typeof message?.content !== 'string' || !message.content.trim()) {
      fail(`${label}: invalid message ${index}; expected role ${expectedRoles[index]}`);
    }
  });
}

function parseJsonContent(content, label) {
  try {
    return JSON.parse(content);
  } catch (error) {
    fail(`${label}: assistant content is not strict JSON: ${error.message}`);
    return null;
  }
}

function checkExactKeys(object, keys, label) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) {
    fail(`${label}: expected a JSON object`);
    return;
  }
  const actual = Object.keys(object);
  if (actual.length !== keys.length || keys.some((key) => !actual.includes(key))) {
    fail(`${label}: expected exactly keys ${keys.join(', ')}, got ${actual.join(', ')}`);
  }
}

function sentenceCount(text) {
  return (String(text ?? '').match(/[.!?](?=\s|$)/g) ?? []).length;
}

function checkPlanContent(content, label, expectedAction) {
  const parsed = parseJsonContent(content, label);
  if (!parsed) return;
  checkExactKeys(parsed, PLAN_KEYS, label);
  if (!VALID_ACTIONS.has(parsed.action)) fail(`${label}: invalid action ${parsed.action}`);
  if (expectedAction && parsed.action !== expectedAction) fail(`${label}: expected action ${expectedAction}, got ${parsed.action}`);
  if (!parsed.args || typeof parsed.args !== 'object' || Array.isArray(parsed.args)) fail(`${label}: args must be an object`);
  for (const key of ['state_assessment', 'lesson_applied', 'tactic', 'narration', 'goal']) {
    if (typeof parsed[key] !== 'string' || !parsed[key].trim()) fail(`${label}: ${key} must be a non-empty string`);
  }
  const sentences = sentenceCount(parsed.narration ?? '');
  if (sentences < 2 || sentences > 3) fail(`${label}: narration must contain 2-3 sentences, got ${sentences}`);
  if (/<\/?thought>|\[ACTION\]|\[JOURNAL\]/i.test(content)) fail(`${label}: legacy hidden-thought/action markers found`);
}

function checkSftRow(row, split, line) {
  const label = `lore_sft_${split}.jsonl:${line}`;
  if (typeof row.id !== 'string' || !row.id.startsWith(`sft-${split}-`)) fail(`${label}: invalid id`);
  if (!['plan', 'chat', 'journal', 'verdict'].includes(row.task)) fail(`${label}: invalid task ${row.task}`);
  checkMessages(row.prompt, ['system', 'user'], `${label}.prompt`);
  checkMessages(row.completion, ['assistant'], `${label}.completion`);
  if (row.meta?.split !== split) fail(`${label}: meta split mismatch`);
  const content = row.completion?.[0]?.content ?? '';
  const promptText = row.prompt?.[1]?.content ?? '';
  if (!promptText.includes(`### TASK: ${row.task === 'verdict' ? 'TACTIC VERDICT' : row.task.toUpperCase()}`)) {
    fail(`${label}: prompt task marker does not match ${row.task}`);
  }

  if (row.task === 'plan') checkPlanContent(content, label, row.meta?.expected_action);
  if (row.task === 'chat') {
    if (content.length > 200) fail(`${label}: chat is ${content.length} characters, over 200`);
    if (/\r|\n|```|^\s*[{[]/.test(content)) fail(`${label}: chat must be one plain line`);
  }
  if (row.task === 'journal') {
    const count = sentenceCount(content);
    if (count < 4 || count > 7) fail(`${label}: journal must contain 4-7 sentences, got ${count}`);
    if (/^\s*(day|journal|#)|```|[{}]/i.test(content)) fail(`${label}: journal contains a heading, JSON, or code fence`);
  }
  if (row.task === 'verdict') {
    const parsed = parseJsonContent(content, label);
    checkExactKeys(parsed, ['verdict', 'reason'], label);
    if (parsed && !['adopt', 'reject'].includes(parsed.verdict)) fail(`${label}: invalid verdict ${parsed.verdict}`);
    if (parsed && parsed.verdict !== row.meta?.expected_verdict) fail(`${label}: verdict metadata mismatch`);
  }
}

function checkDpoRow(row, split, line) {
  const label = `lore_dpo_${split}.jsonl:${line}`;
  if (typeof row.id !== 'string' || !row.id.startsWith(`dpo-${split}-`)) fail(`${label}: invalid id`);
  checkMessages(row.prompt, ['system', 'user'], `${label}.prompt`);
  checkMessages(row.chosen, ['assistant'], `${label}.chosen`);
  checkMessages(row.rejected, ['assistant'], `${label}.rejected`);
  checkPlanContent(row.chosen?.[0]?.content ?? '', `${label}.chosen`, row.meta?.expected_action);
  checkPlanContent(row.rejected?.[0]?.content ?? '', `${label}.rejected`, row.meta?.rejected_action);
  if (row.chosen?.[0]?.content === row.rejected?.[0]?.content) fail(`${label}: chosen and rejected are identical`);
  if (row.meta?.expected_action === row.meta?.rejected_action) fail(`${label}: rejected action is not different`);
}

function counts(rows, accessor) {
  const output = {};
  for (const row of rows) {
    const key = accessor(row);
    output[key] = (output[key] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(output).sort(([a], [b]) => a.localeCompare(b)));
}

async function main() {
  const manifest = JSON.parse(await readFile(path.join(DATA_DIR, 'manifest.json'), 'utf8'));
  const seenIds = new Set();
  const promptsBySplit = {};
  const report = { sft: {}, dpo: {}, leakage: 'not checked' };

  for (const split of SPLITS) {
    const filename = `lore_sft_${split}.jsonl`;
    const { text, rows } = await readJsonl(filename);
    if (rows.length !== manifest.splits[split].sft_rows) fail(`${filename}: manifest row count mismatch`);
    if (sha(text) !== manifest.splits[split].sft_sha256) fail(`${filename}: manifest SHA-256 mismatch`);
    rows.forEach((row, index) => {
      checkSftRow(row, split, index + 1);
      if (seenIds.has(row.id)) fail(`${filename}:${index + 1}: duplicate id ${row.id}`);
      seenIds.add(row.id);
    });
    promptsBySplit[split] = new Set(rows.map((row) => sha(JSON.stringify(row.prompt))));
    const planRows = rows.filter((row) => row.task === 'plan');
    const actions = counts(planRows, (row) => row.meta.expected_action);
    for (const action of VALID_ACTIONS) {
      if (!actions[action]) fail(`${filename}: no planning examples for action ${action}`);
    }
    report.sft[split] = {
      rows: rows.length,
      tasks: counts(rows, (row) => row.task),
      plan_actions: actions,
      max_completion_chars: Math.max(...rows.map((row) => row.completion[0].content.length))
    };
  }

  for (let a = 0; a < SPLITS.length; a += 1) {
    for (let b = a + 1; b < SPLITS.length; b += 1) {
      const left = SPLITS[a];
      const right = SPLITS[b];
      const overlap = [...promptsBySplit[left]].filter((hash) => promptsBySplit[right].has(hash));
      if (overlap.length) fail(`prompt leakage: ${overlap.length} exact prompts overlap between ${left} and ${right}`);
    }
  }
  report.leakage = 'no exact SFT prompt overlap across splits';

  for (const split of ['train', 'validation']) {
    const filename = `lore_dpo_${split}.jsonl`;
    const { text, rows } = await readJsonl(filename);
    if (rows.length !== manifest.splits[split].dpo_rows) fail(`${filename}: manifest row count mismatch`);
    if (sha(text) !== manifest.splits[split].dpo_sha256) fail(`${filename}: manifest SHA-256 mismatch`);
    rows.forEach((row, index) => {
      checkDpoRow(row, split, index + 1);
      if (seenIds.has(row.id)) fail(`${filename}:${index + 1}: duplicate id ${row.id}`);
      seenIds.add(row.id);
    });
    report.dpo[split] = { rows: rows.length, actions: counts(rows, (row) => row.meta.expected_action) };
  }

  if (errors.length) {
    console.error(`Dataset validation failed with ${errors.length} error(s):`);
    errors.slice(0, 100).forEach((error) => console.error(`- ${error}`));
    if (errors.length > 100) console.error(`- ...and ${errors.length - 100} more`);
    process.exitCode = 1;
    return;
  }

  console.log('Dataset validation passed.');
  console.log(JSON.stringify(report, null, 2));
}

await main();
