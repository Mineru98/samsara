import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createTracker } from './issue-tracker.mjs';

const NOT_FOUND = { errorMessages: ['Issue does not exist or you do not have permission to see it.'], errors: {} };
const SETTINGS = { provider: { type: 'jira', jira: { baseUrl: 'https://acme.example', projectKey: 'ACME', email: 'a@b.c' } } };

/** PATH 앞에 Jira REST 응답을 경로 prefix 로 돌려주는 가짜 curl 을 둔다. */
function fakeJira(t, routes) {
  const dir = mkdtempSync(path.join(tmpdir(), 'fake-jira-'));
  writeFileSync(path.join(dir, 'curl'), `#!/usr/bin/env node
const routes = ${JSON.stringify(routes)};
const p = process.argv.at(-1).replace(/^https?:\\/\\/[^/]+\\/rest\\/api\\/3/, '');
const [, status, body] = routes.find(([prefix]) => p.startsWith(prefix)) ?? [null, 500, { errorMessages: ['no route ' + p] }];
process.stdout.write(JSON.stringify(body) + '\\n' + status);
`);
  chmodSync(path.join(dir, 'curl'), 0o755);
  const saved = { PATH: process.env.PATH, JIRA_API_TOKEN: process.env.JIRA_API_TOKEN };
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
  process.env.JIRA_API_TOKEN = 'stub';
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return createTracker(dir, { settings: SETTINGS });
}

test('Jira 404 인 없는 키는 missing 이다', (t) => {
  const tracker = fakeJira(t, [['/issue/ACME-999', 404, NOT_FOUND], ['/project/ACME/securitylevel', 200, { levels: [] }]]);
  assert.deepEqual(tracker.issueLookup(999), { missing: true });
});

test('issue security level 이 보이는 프로젝트의 Jira 404 는 조회 실패다', (t) => {
  const tracker = fakeJira(t, [
    ['/issue/ACME-7', 404, NOT_FOUND],
    ['/project/ACME/securitylevel', 200, { levels: [{ id: '10000', name: 'Staff only' }] }],
  ]);
  const found = tracker.issueLookup(7);
  assert.equal(found.missing, undefined);
  assert.match(found.error, /ACME-7.*security level/);
});

test('프로젝트 권한을 확인하지 못한 Jira 404 는 조회 실패다', (t) => {
  const tracker = fakeJira(t, [
    ['/issue/ACME-7', 404, NOT_FOUND],
    ['/project/ACME/securitylevel', 404, { errorMessages: ["No project could be found with key 'ACME'."] }],
  ]);
  const found = tracker.issueLookup(7);
  assert.equal(found.missing, undefined);
  assert.match(found.error, /ACME-7.*security level 조회도 실패.*HTTP 404/);
});

test('Jira 에서 읽힌 이슈는 issue 로 돌려준다', (t) => {
  const tracker = fakeJira(t, [['/issue/ACME-3', 200, { key: 'ACME-3', fields: { summary: 's', status: { name: 'Done' } } }]]);
  assert.equal(tracker.issueLookup(3).issue.state, 'CLOSED');
});
