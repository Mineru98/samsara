#!/usr/bin/env node
// agents/*.toml 이 원본이고 스킬별 사본은 단독 설치용 배포물이다.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROLES = {
  'issue-create': ['neji-verifier'],
  'issue-start': ['neji-verifier'],
  'issue-end': ['neji-verifier'],
  'issue-merge': ['neji-verifier', 'shikamaru-merge-analyst', 'itachi-merge-critic', 'yamato-merge-resolver'],
};
export const agentCopies = () => Object.entries(ROLES).flatMap(([skill, roles]) => roles.map((role) => ({
  source: `agents/${role}.toml`, copy: `skills/${skill}/agents/roles/${role}.toml`,
})));

export function checkAgents(root) {
  const copies = agentCopies();
  const problems = [];
  for (const { source, copy } of copies) {
    if (!existsSync(path.join(root, source))) problems.push(`missing source: ${source}`);
    else if (!existsSync(path.join(root, copy))) problems.push(`missing copy: ${copy}`);
    else if (!readFileSync(path.join(root, source)).equals(readFileSync(path.join(root, copy)))) problems.push(`agent drift: ${copy}`);
  }
  const listed = new Set(copies.map(({ copy }) => copy));
  for (const skill of readdirSync(path.join(root, 'skills'))) {
    const dir = path.join(root, 'skills', skill, 'agents', 'roles');
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir)) {
      const copy = `skills/${skill}/agents/roles/${file}`;
      if (!listed.has(copy)) problems.push(`unlisted copy: ${copy}`);
    }
  }
  return { ok: problems.length === 0, problems, copies: copies.length };
}

export function buildAgents(root) {
  const copies = agentCopies();
  for (const { source } of copies) if (!existsSync(path.join(root, source))) throw new Error(`missing source: ${source}`);
  for (const { source, copy } of copies) {
    mkdirSync(path.dirname(path.join(root, copy)), { recursive: true });
    copyFileSync(path.join(root, source), path.join(root, copy));
  }
  return copies.length;
}

function main(args) {
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  let check = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--check') check = true;
    else if (args[i] === '--root' && args[i + 1] && !args[i + 1].startsWith('-')) root = path.resolve(args[++i]);
    else throw new Error(`사용법: node scripts/build-skill-agents.mjs [--check] [--root <plugin-root>]`);
  }
  if (!check) return console.log(`skill agents written: ${buildAgents(root)} copies`);
  const result = checkAgents(root);
  if (!result.ok) {
    for (const problem of result.problems) console.error(problem);
    throw new Error('skill agents are stale — run: node scripts/build-skill-agents.mjs');
  }
  console.log(`skill agents: ${result.copies} copies match`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
