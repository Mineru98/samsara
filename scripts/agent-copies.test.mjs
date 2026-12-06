import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { agentCopies, buildAgents, checkAgents } from './build-skill-agents.mjs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 이슈 #214. Claude(`.md`)와 Codex(`.toml`) 에이전트 사본이 같은 지시와 출력 구조를 쓰는지 본다.
 * `.md` 의 "# 주술" 절은 Claude 쪽 연출이라 비교에서 뺀다.
 */
const AGENTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'agents');
const MERGE_AGENTS = ['shikamaru-merge-analyst', 'yamato-merge-resolver', 'itachi-merge-critic'];
const CLASSIFICATIONS = ['confirmed', 'potential', 'unknown', 'none-detected'];

test('스킬 역할 사본의 누락과 드리프트를 검사하고 원본에서 복구한다', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'skill-agents-'));
  try {
    mkdirSync(path.join(root, 'agents'));
    mkdirSync(path.join(root, 'skills'));
    for (const { source, copy } of agentCopies()) {
      cpSync(path.join(AGENTS, path.basename(source)), path.join(root, source));
      mkdirSync(path.dirname(path.join(root, copy)), { recursive: true });
    }
    assert.equal(checkAgents(root).ok, false);
    buildAgents(root);
    assert.equal(checkAgents(root).ok, true);
    const copy = agentCopies()[0].copy;
    writeFileSync(path.join(root, copy), 'drift');
    assert.ok(checkAgents(root).problems.includes(`agent drift: ${copy}`));
    buildAgents(root);
    assert.equal(checkAgents(root).ok, true);
    writeFileSync(path.join(root, 'skills/issue-start/agents/roles/extra.toml'), 'extra');
    assert.ok(checkAgents(root).problems.some((p) => p.startsWith('unlisted copy:')));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('빈 홈의 단독 스킬 설치에서 역할 지침과 모델을 찾는다', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'standalone-agents-'));
  try {
    const home = path.join(root, 'home');
    const skills = path.join(root, 'installed');
    mkdirSync(home);
    mkdirSync(skills);
    for (const skill of ['issue-create', 'issue-start', 'issue-end', 'issue-merge']) {
      cpSync(path.join(AGENTS, '..', 'skills', skill), path.join(skills, skill), { recursive: true });
    }
    const script = `const fs=require('node:fs'),path=require('node:path');
      const roles=${JSON.stringify(agentCopies())};
      for (const {copy} of roles) {
        const file=path.join(process.argv[1],copy.replace(/^skills\\//,''));
        const text=fs.readFileSync(file,'utf8');
        const model=text.match(/^model = "([^"]+)"$/m)?.[1];
        const effort=text.match(/^model_reasoning_effort = "([^"]+)"$/m)?.[1];
        if (!text.match(/^developer_instructions = """\\n[\\s\\S]+?"""/m)) throw Error(file);
        console.log(path.relative(process.argv[1],file)+' '+model+' '+effort);
      }`;
    const r = spawnSync(process.execPath, ['-e', script, skills], { env: { HOME: home }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    for (const { copy } of agentCopies()) {
      const rel = copy.replace(/^skills\//, '');
      const neji = rel.endsWith('neji-verifier.toml');
      const medium = rel.endsWith('shikamaru-merge-analyst.toml');
      assert.ok(r.stdout.includes(`${rel} ${neji ? 'gpt-6.1-terra' : 'gpt-6.2-sol'} ${medium ? 'medium' : 'high'}`));
    }
    console.log(r.stdout.trim());
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function copies(name) {
  const md = readFileSync(path.join(AGENTS, `${name}.md`), 'utf8');
  const toml = readFileSync(path.join(AGENTS, `${name}.toml`), 'utf8');
  return {
    md: {
      description: md.match(/^description: (.*)$/m)[1],
      body: md.replace(/^---\n[\s\S]*?\n---\n/, '').split(/\n# 주술/)[0].trim(),
    },
    toml: {
      description: JSON.parse(toml.match(/^description = (".*")$/m)[1]),
      body: toml.match(/^developer_instructions = """\n([\s\S]*?)"""/m)[1].trim(),
    },
  };
}

function outputJson(body) {
  const block = body.split('# 출력 형식')[1].match(/```json\n([\s\S]*?)```/)[1];
  return JSON.parse(block);
}

for (const name of [...MERGE_AGENTS, 'neji-verifier']) {
  test(`${name} 의 Claude·Codex 사본이 같은 지시를 쓴다`, () => {
    const { md, toml } = copies(name);
    assert.equal(toml.description, md.description);
    assert.equal(toml.body, md.body);
  });
}

/*
 * Antigravity(agy)는 플러그인 루트 `agents/*.md` 만 읽고(하위 폴더 X, 매니페스트로 경로를 못 바꾼다)
 * frontmatter `model` 은 inherit·pro·flash·flash_lite 만 받는다. 그 밖의 값이면 에이전트를 통째로 건너뛴다.
 * Claude Code 는 `.claude-plugin/plugin.json` 의 agents 가 가리키는 `agents/claude/*.md` 를 읽는다.
 * 두 사본은 `model:` 줄 하나만 다르다.
 */
const AGY_TIERS = new Set(['inherit', 'pro', 'flash', 'flash_lite']);
const frontmatter = (text) => text.match(/^---\n([\s\S]*?)\n---\n/)[1];

for (const name of [...MERGE_AGENTS, 'neji-verifier']) {
  test(`${name} 의 agy 사본은 Claude 사본에서 model 줄만 뺀 것이다`, () => {
    const claude = readFileSync(path.join(AGENTS, 'claude', `${name}.md`), 'utf8');
    const agy = readFileSync(path.join(AGENTS, `${name}.md`), 'utf8');
    assert.equal(agy, claude.replace(/^model: .*\n/m, ''));
    const model = frontmatter(agy).match(/^model:\s*(.*)$/m)?.[1].trim().toLowerCase();
    assert.ok(model === undefined || AGY_TIERS.has(model), `agy 가 받지 않는 model: ${model}`);
  });
}

test('Claude 매니페스트는 agents/claude 사본만 가리킨다', () => {
  const manifest = JSON.parse(readFileSync(path.join(AGENTS, '..', '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.deepEqual(manifest.agents, [...MERGE_AGENTS, 'neji-verifier'].sort().map((n) => `./agents/claude/${n}.md`));
});

test('shikamaru 출력이 설계 18.5 conflict report 필드를 싣는다', () => {
  const report = outputJson(copies('shikamaru-merge-analyst').toml.body).conflictReport;
  for (const field of [
    'issueIds', 'branches', 'expectedHeadShas', 'baseSha', 'changedFiles', 'overlappingFiles',
    'affectedSymbols', 'dependencyImpact', 'classification', 'recommendedMergeOrder', 'resolutionStatus',
  ]) assert.ok(field in report, field);
  const [item] = report.findings;
  for (const field of ['conflictType', 'classification', 'confidence', 'supportingEvidence', 'requiredTests']) {
    assert.ok(field in item, field);
  }
  assert.deepEqual(report.classification.split('|'), CLASSIFICATIONS);
});

test('merge 에이전트의 추정 위험은 preflight 보고와 같은 항목 모양을 쓴다', () => {
  const [shikamaru, yamato, itachi] = MERGE_AGENTS.map((name) => outputJson(copies(name).toml.body));
  const shape = Object.keys(shikamaru.conflictReport.findings[0]);
  assert.deepEqual(Object.keys(yamato.semanticRisks[0]), shape);
  assert.deepEqual(Object.keys(itachi.semanticRisks[0]), shape);
  assert.ok(!itachi.semanticRisks[0].classification.split('|').includes('confirmed'), '비평 에이전트의 추정은 확정이 될 수 없다');
});

function verdictTable(body) {
  const rows = body.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| ---'));
  const [head, ...cells] = rows.map((l) => l.slice(2, -2).split(' | '));
  return cells.map((c) => Object.fromEntries(head.map((h, i) => [h, c[i]])));
}

const RESULTS = ['통과', '실패', '못 돌림'];

for (const copy of ['md', 'toml']) {
  test(`neji 충돌 검증(${copy})은 merge 전에 이미 실패하던 검사를 confirmed 로 세지 않는다`, () => {
    const rows = verdictTable(copies('neji-verifier')[copy].body);
    const fits = (cell, value) => cell === value || cell === '무관';
    const verdictOf = (merged, before, branch) => {
      const hit = rows.filter((r) => fits(r['merge 결과'], merged) && fits(r['merge 전'], before) && fits(r['브랜치 단독'], branch));
      assert.equal(hit.length, 1, `${merged}/${before}/${branch} 에 맞는 행은 정확히 하나`);
      return hit[0];
    };

    for (const merged of RESULTS) for (const before of RESULTS) for (const branch of RESULTS) {
      const row = verdictOf(merged, before, branch);
      const mergeCaused = merged === '실패' && before === '통과' && branch === '통과';
      assert.equal(row.VERDICT === 'confirmed', mergeCaused, `${merged}/${before}/${branch} → ${row.VERDICT}`);
      if (merged === '통과') assert.equal(row.VERDICT, 'none-detected');
      if (merged !== '통과' && !mergeCaused) assert.equal(row.VERDICT, 'unknown');
    }
    assert.match(verdictOf('실패', '실패', '실패')['REASON 머리'], /^pre-existing/);
    const inherited = verdictOf('실패', '실패', '통과');
    assert.equal(inherited.VERDICT, 'unknown', 'base 가 이미 깨진 것을 물려받은 브랜치는 merge 충돌이 아니다');
    assert.match(inherited['REASON 머리'], /^pre-existing/);
    assert.match(verdictOf('실패', '통과', '실패')['REASON 머리'], /^branch-regression/);
  });
}

test('검사 실패의 confirmed 판정은 neji 표 한 곳을 따른다', () => {
  for (const name of ['shikamaru-merge-analyst', 'yamato-merge-resolver']) {
    assert.match(copies(name).toml.body, /neji 충돌 검증 표/, `${name} 가 판정을 다시 풀어 쓰지 않고 neji 표를 따른다`);
  }
});

for (const [role, claudeModel, codexModel, effort] of [
  ['neji-verifier', 'haiku', 'gpt-6.1-terra', 'high'],
  ['shikamaru-merge-analyst', 'sonnet', 'gpt-6.2-sol', 'medium'],
  ['itachi-merge-critic', 'opus', 'gpt-6.2-sol', 'high'],
  ['yamato-merge-resolver', 'opus', 'gpt-6.2-sol', 'high'],
]) {
  test(`${role} uses its assigned model and effort`, () => {
    const claude = frontmatter(readFileSync(path.join(AGENTS, 'claude', `${role}.md`), 'utf8'));
    const codex = readFileSync(path.join(AGENTS, `${role}.toml`), 'utf8');
    assert.ok(claude.split('\n').includes(`model: ${claudeModel}`));
    assert.ok(claude.split('\n').includes('effort: high'));
    assert.ok(codex.split('\n').includes(`model = "${codexModel}"`));
    assert.ok(codex.split('\n').includes(`model_reasoning_effort = "${effort}"`));
  });
}
