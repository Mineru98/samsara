import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
