import '../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { MIN_SAMPLES, median, p95, verdict } from './benchmark-worktree.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'benchmark-worktree.mjs');
/**
 * wt·git-wt 만 숨긴 PATH. 이 둘이 든 폴더는 빼고, 그 자리에 나머지 항목을 심볼릭 링크로 둔 임시 폴더를 넣는다.
 * wt 가 git·gh 와 같은 폴더(/usr/bin, /opt/homebrew/bin)에 있어도 git·gh 는 그대로 찾는다(#437).
 */
function pathWithoutWt() {
  const hidden = ['wt', 'git-wt'];
  let shadowRoot = null;
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map((dir) => {
    if (!hidden.some((name) => existsSync(path.join(dir, name)))) return dir;
    if (!shadowRoot) {
      shadowRoot = mkdtempSync(path.join(tmpdir(), 'path-without-wt-'));
      process.on('exit', () => rmSync(shadowRoot, { recursive: true, force: true }));
    }
    const shadow = mkdtempSync(path.join(shadowRoot, 'dir-'));
    for (const name of readdirSync(dir)) {
      if (!hidden.includes(name)) symlinkSync(path.join(dir, name), path.join(shadow, name));
    }
    return shadow;
  });
  return dirs.join(path.delimiter);
}

const PATH_WITHOUT_WT = pathWithoutWt();

test('wt 가 없는 환경에서 끝까지 돌고, worktrunk 항목은 not-run 이며 29.5 조건과 median·p95·실패율을 남긴다', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'result.json');
  const calls = path.join(dir, 'herdr-calls');
  writeFileSync(calls, '');
  writeFileSync(path.join(dir, 'herdr'), `#!/bin/sh
printf '%s\\n' "$1 $2" >> "$BENCH_HERDR_CALLS"
case "$1 $2" in
  'status --json') printf '%s\\n' '{"server":{"running":true}}';;
  *) printf '%s\\n' '{}';;
esac
`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${dir}${path.delimiter}${PATH_WITHOUT_WT}`, BENCH_HERDR_CALLS: calls };
  delete env.NODE_TEST_CONTEXT;
  delete env.SAMSARA_TEST_WT;
  const r = spawnSync(process.execPath, [SCRIPT, '--samples', '2', '--width', '3', '--files', '40', '--deps-files', '5', '--deps-kb', '4', '--out', out], {
    env, encoding: 'utf8', timeout: 240_000,
  });
  assert.equal(r.status, 0, r.stderr);
  const result = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(readFileSync(calls, 'utf8'), '', '벤치마크 fixture는 Herdr를 호출하지 않는다');

  const c = result.conditions;
  for (const key of ['repository', 'workloadCommitSha', 'samsaraCommitSha', 'hardware', 'operatingSystem', 'filesystem', 'gitVersion', 'cacheCondition', 'workload']) {
    assert.ok(c[key], `조건 ${key}`);
  }
  assert.equal(c.worktrunk.status, 'not-run');
  assert.equal(c.concurrentAgentCount, 3);
  assert.equal(c.sampleCount, 2);

  const expected = ['create', 'discover-1', 'remove', 'raw-add', 'parallel-create', 'parallel-create-process', 'discover-4', 'parallel-remove',
    'env-setup-cold', 'env-setup-warm', 'preflight-clean', 'preflight-conflict', 'recovery'];
  assert.deepEqual(Object.keys(result.metrics).sort(), [...expected].sort());
  for (const metric of expected) {
    const { native, worktrunk } = result.metrics[metric];
    assert.equal(worktrunk.status, 'not-run', metric);
    if (metric === 'recovery' && process.platform !== 'linux') {
      assert.equal(native.status, 'not-run');
      assert.match(native.reason, /ADR-007/);
      assert.equal(result.verdicts[metric].verdict, 'not-run');
      continue;
    }
    assert.equal(native.failureRate, 0, `${metric}: ${native.failures.join(' | ')}`);
    assert.ok(native.medianMs > 0 && native.p95Ms >= native.medianMs, metric);
    assert.equal(result.verdicts[metric].verdict, 'not-run', metric);
  }
  assert.equal(result.metrics['parallel-create'].native.attempts, 2, '라운드마다 병렬 생성 하나');
  assert.equal(result.metrics['parallel-create-process'].native.attempts, 6, '라운드마다 서로 다른 이슈 3개');
  assert.ok(result.cacheStorage.native.allocated > 0, '복사한 cache 의 저장 공간');

  assert.match(r.stdout, /\| Worktrunk Version \| not-run/);
  assert.match(r.stdout, /\| 성공\/시도 \| 실패율 \| median \| p95 \|/);
});

test('파일시스템 조회 실패와 stat 의 / 출력은 결과에 unknown 으로 남는다', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bench-fs-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, body] of [['findmnt', 'exit 1'], ['stat', 'printf "/\\n"']]) {
    const file = path.join(dir, name);
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
  }
  const out = path.join(dir, 'result.json');
  const env = { ...process.env, PATH: `${dir}${path.delimiter}${PATH_WITHOUT_WT}` };
  delete env.SAMSARA_TEST_WT;
  const r = spawnSync(process.execPath, [SCRIPT, '--samples', '1', '--width', '1', '--files', '1', '--file-kb', '1', '--deps-files', '1', '--deps-kb', '1', '--out', out], {
    env, encoding: 'utf8', timeout: 240_000,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).conditions.filesystem, 'unknown');
});

test('판정은 시도가 모자라면 내지 않고, 실패율을 먼저 보고, p95 가 상대 median 보다 작을 때만 빠르다고 본다', () => {
  const m = (medianMs, p95Ms, { attempts = MIN_SAMPLES, failed = 0 } = {}) => ({
    status: 'measured', attempts, n: attempts - failed, failureRate: failed / attempts, medianMs, p95Ms,
  });
  assert.deepEqual(verdict(m(100, 110, { attempts: MIN_SAMPLES - 1 }), m(50, 55)), { verdict: 'insufficient-samples', ratio: null });
  assert.equal(verdict(m(100, 110), m(50, 55, { failed: 1 })).verdict, 'native-fewer-failures', '실패 한 번도 성공 표본 부족보다 먼저 보인다');
  assert.equal(verdict(m(100, 110, { failed: MIN_SAMPLES }), m(50, 55)).verdict, 'worktrunk-fewer-failures');
  assert.equal(verdict(m(100, 110, { failed: 1 }), m(50, 55, { failed: 1 })).verdict, 'insufficient-samples', '실패율이 같아도 성공 표본이 모자라면 시간을 비교하지 않는다');
  assert.deepEqual(verdict(m(100, 110), { status: 'not-run' }), { verdict: 'not-run', ratio: null });
  assert.equal(verdict(m(100, 110), m(150, 160)).verdict, 'native-faster');
  assert.equal(verdict(m(100, 110), m(150, 160)).ratio, 1.5);
  assert.equal(verdict(m(100, 110), m(60, 90)).verdict, 'worktrunk-faster');
  assert.equal(verdict(m(100, 130), m(120, 140)).verdict, 'no-clear-difference');
});

test('median 과 nearest-rank p95', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(p95(Array.from({ length: 20 }, (_, i) => i + 1)), 19);
  assert.equal(p95([5]), 5);
  assert.equal(median([]), null);
});
