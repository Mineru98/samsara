import assert from 'node:assert/strict';
import test from 'node:test';
import { desiredIssues as deriveIssues, reconcileStatusOptions } from './issue-plan-project.mjs';

const desiredIssues = (issues, repo = 'github.com/fixture/example') => deriveIssues(issues, repo);

const issue = (number, predecessors, label = 'status:open', state = 'OPEN') => ({
  number, state, labels: [{ name: label }],
  body: `## 선행 이슈\n\n${predecessors.length ? predecessors.map(n => `- [#${n}](https://github.com/fixture/example/issues/${n}) 작업`).join('\n') : '없음'}\n\n## 후행 이슈\n\n없음\n`,
});

test('이슈 본문과 라벨에서 Status와 Wave를 재계산한다', () => {
  const issues = [issue(1, []), issue(2, [1]), issue(3, [2], 'status:review')];
  assert.deepEqual(desiredIssues(issues).map(({ number, status, wave }) => ({ number, status, wave })), [
    { number: 1, status: 'Ready', wave: 1 },
    { number: 2, status: 'Backlog', wave: 2 },
    { number: 3, status: 'In Review', wave: 3 },
  ]);
  issues[0].state = 'CLOSED';
  issues[1].body = issue(2, []).body;
  assert.deepEqual(desiredIssues(issues).map(({ number, status, wave }) => ({ number, status, wave })), [
    { number: 1, status: 'Done', wave: 1 },
    { number: 2, status: 'Ready', wave: 1 },
    { number: 3, status: 'In Review', wave: 2 },
  ]);
});

test('닫힌 이슈는 상태 라벨이 없어도 Done이다', () => {
  const closed = issue(1, [], 'status:open', 'CLOSED');
  closed.labels = [];
  assert.equal(desiredIssues([closed])[0].status, 'Done');
});

test('다른 저장소 링크를 같은 번호의 로컬 이슈로 취급하지 않는다', () => {
  const bad = issue(2, [1]);
  bad.body = bad.body.replace('github.com/fixture/example/issues/1', 'github.com/other/example/issues/1');
  assert.throws(() => desiredIssues([issue(1, []), bad], 'github.com/fixture/example'));
  assert.doesNotThrow(() => desiredIssues([issue(1, []), issue(2, [1])], 'github.com/fixture/example'));
});

test('누락, 중복 또는 순환된 관계와 불명확한 라벨은 중단한다', () => {
  assert.throws(() => desiredIssues([issue(1, [2])]));
  assert.throws(() => desiredIssues([issue(1, [2]), issue(2, [1])]));
  assert.throws(() => desiredIssues([issue(1, []), issue(1, [])]));
  const bad = issue(1, []); bad.labels.push({ name: 'status:review' });
  assert.throws(() => desiredIssues([bad]));
  assert.throws(() => desiredIssues([{ ...issue(1, []), body: '본문 누락' }]));
});

test('기본 Status 옵션 ID를 보존하고 누락된 옵션만 추가한다', () => {
  const current = [
    { id: 'todo', name: 'Todo', color: 'GRAY', description: '' },
    { id: 'doing', name: 'In Progress', color: 'YELLOW', description: '' },
    { id: 'done', name: 'Done', color: 'GREEN', description: '' },
  ];
  const result = reconcileStatusOptions(current);
  assert.deepEqual(result.map(({ name }) => name), ['Backlog', 'Ready', 'In Progress', 'In Review', 'Done']);
  assert.equal(result[0].id, 'todo');
  assert.equal(result[2].id, 'doing');
  assert.equal(result[4].id, 'done');
  assert.equal(result[1].id, undefined);
  assert.equal(result[3].id, undefined);
  assert.deepEqual(reconcileStatusOptions(result), result);
  const reordered = [result[4], result[1], result[3], result[0], result[2]];
  assert.deepEqual(reconcileStatusOptions(reordered), reordered);
});

test('알 수 없는 옵션, 중복 또는 Todo와 Backlog가 함께 있으면 중단한다', () => {
  const option = (id, name) => ({ id, name, color: 'GRAY', description: '' });
  assert.throws(() => reconcileStatusOptions([option('1', 'Blocked')]));
  assert.throws(() => reconcileStatusOptions([option('1', 'Todo'), option('2', 'Backlog')]));
  assert.throws(() => reconcileStatusOptions([option('1', 'Done'), option('2', 'Done')]));
  assert.throws(() => reconcileStatusOptions([option('1', 'Done'), option('1', 'Ready')]));
});
