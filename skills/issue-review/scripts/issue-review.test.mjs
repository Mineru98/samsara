import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./issue-review.mjs', import.meta.url));

function fixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'issue-review-'));
  const inputs = mkdtempSync(path.join(os.tmpdir(), 'issue-review-input-'));
  t.after(() => [dir, inputs].forEach((d) => rmSync(d, { recursive: true, force: true })));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const commit = (file, content, message) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), content);
    git('add', '-A', '-f');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  commit('a.js', '1\n', 'base');
  git('checkout', '-q', '-b', 'feat/7-x');
  const head = commit('a.js', '2\n', 'impl');
  const run = (args, { env = {}, cwd = dir } = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  const record = (list, target = head) => run(['record', '--issue', '7', '--target', target, '--input', findings(list), '--base', 'main']);
  const preview = path.join(inputs, 'preview.json');
  writeFileSync(preview, JSON.stringify({ merge_base: git('rev-parse', 'main'), to: head, reviewable_count: 1, reviewable_files: [{ path: 'a.js', status: 'modified', insertions: 1, deletions: 1 }] }));
  const findings = (list) => {
    const file = path.join(inputs, 'findings.json');
    writeFileSync(file, JSON.stringify({ coverage: { total_files: 1, reviewed_files: 1, skipped_files: [] }, findings: list }));
    return file;
  };
  const reserve = (file, target = head) => {
    const body = readFileSync(file, 'utf8');
    rmSync(file);
    const request = { issue: 7, runId: 'run-1', targetSha: target, host: 'agy', workspaceId: 'test', workspacePath: dir,
      resultPath: file, input: { targetSha: target, preview: JSON.parse(readFileSync(preview, 'utf8')) } };
    const requestFile = path.join(inputs, 'request.json');
    writeFileSync(requestFile, JSON.stringify(request));
    const runner = fileURLToPath(new URL('./run-review.mjs', import.meta.url));
    const call = (...args) => JSON.parse(execFileSync(process.execPath, [runner, ...args], { cwd: dir, encoding: 'utf8' }));
    const start = call(requestFile);
    assert.equal(start.state, 'fallback', JSON.stringify(start));
    writeFileSync(file, body);
    const finished = call('finish-fallback', requestFile, start.token, '--agent-exited');
    assert.equal(finished.state, 'completed', JSON.stringify(finished));
    return start.token;
  };
  return { dir, inputs, git, commit, run, record, head, preview, reserve };
}

test('record 뒤 check 는 통과하고 blocking 개수를 알린다', (t) => {
  const f = fixture(t);
  const record = f.record([
    { path: 'a.js', content: 'null 역참조', severity: 'high', start_line: 1, end_line: 1 },
    { path: 'a.js', content: '이름', severity: 'low' },
  ]);
  assert.equal(record.status, 0, record.stderr);
  const saved = JSON.parse(readFileSync(path.join(f.dir, '.issue/7/evidence/review.json'), 'utf8'));
  assert.equal(saved.reviewedSha, f.head);
  assert.equal(saved.mode, 'delegate');
  const check = f.run(['check', '--issue', '7']);
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /STATUS=reviewed/);
  assert.match(check.stdout, /BLOCKING=1/);
});

test('실행별 결과를 검증해 기존 review.json 으로 확정하고 check 한다', (t) => {
  const f = fixture(t);
  const file = path.join(f.inputs, 'result.json');
  writeFileSync(file, JSON.stringify({
    runId: 'run-1', targetSha: f.head,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['a.js'], skipped_files: [] },
    findings: [{ path: 'a.js', content: '문제', severity: 'high', start_line: 1, end_line: 1, category: 'bug' }],
  }));
  const token = f.reserve(file);
  const result = f.run(['record', '--issue', '7', '--target', f.head, '--input', file, '--run-id', 'run-1', '--preview', f.preview, '--token', token, '--base', 'main']);
  assert.equal(result.status, 0, result.stderr);
  const saved = JSON.parse(readFileSync(path.join(f.dir, '.issue/7/evidence/review.json'), 'utf8'));
  assert.equal(saved.schemaVersion, 1);
  assert.equal(saved.reviewedSha, f.head);
  assert.equal(saved.findings[0].content, '문제');
  assert.equal(Object.hasOwn(saved, 'runId'), false);
  const check = f.run(['check', '--issue', '7']);
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /BLOCKING=1/);
});

test('실행별 record 는 유효하지 않은 finding 위치와 분류를 거부하고 기존 리뷰를 보존한다', (t) => {
  const f = fixture(t);
  assert.equal(f.record([{ path: 'a.js', content: 'legacy', severity: 'low' }]).status, 0);
  const saved = path.join(f.dir, '.issue/7/evidence/review.json');
  const before = readFileSync(saved, 'utf8');
  const file = path.join(f.inputs, 'result.json');
  const good = { path: 'a.js', content: 'problem', severity: 'high', start_line: 1, end_line: 1, category: 'bug' };
  const body = { runId: 'run-1', targetSha: f.head,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['a.js'], skipped_files: [] }, findings: [good] };
  writeFileSync(file, JSON.stringify(body));
  const token = f.reserve(file);
  const run = () => f.run(['record', '--issue', '7', '--target', f.head, '--input', file,
    '--run-id', 'run-1', '--preview', f.preview, '--token', token, '--base', 'main']);
  for (const change of [
    { start_line: undefined }, { end_line: undefined }, { category: undefined },
    { start_line: 0 }, { start_line: -1 }, { start_line: 1.5 }, { start_line: '1' },
    { start_line: Number.MAX_SAFE_INTEGER + 1 }, { end_line: 0 }, { end_line: 1.5 },
    { start_line: 3, end_line: 2 }, { category: '' }, { category: 'BUG' }, { category: 'unknown' },
  ]) {
    writeFileSync(file, JSON.stringify({ ...body, findings: [{ ...good, ...change }] }));
    const out = run();
    assert.equal(out.status, 2, `${JSON.stringify(change)}: ${out.stderr}`);
    assert.equal(readFileSync(saved, 'utf8'), before);
  }
  writeFileSync(file, JSON.stringify(body));
  assert.equal(run().status, 0);
  assert.deepEqual(JSON.parse(readFileSync(saved, 'utf8')).findings, [good]);
  assert.equal(f.run(['check', '--issue', '7']).status, 0);
});

test('실행별 record 오류 계약은 finding 입력과 Git 장애를 구분하고 기존 리뷰를 보존한다', async (t) => {
  const f = fixture(t);
  assert.equal(f.record([{ path: 'a.js', content: 'legacy', severity: 'low' }]).status, 0);
  const saved = path.join(f.dir, '.issue/7/evidence/review.json');
  const before = readFileSync(saved, 'utf8');
  const file = path.join(f.inputs, 'result.json');
  const good = { path: 'a.js', content: 'problem', severity: 'high', start_line: 1, end_line: 1, category: 'bug' };
  const body = { runId: 'run-1', targetSha: f.head,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['a.js'], skipped_files: [] }, findings: [good] };
  writeFileSync(file, JSON.stringify(body));
  const token = f.reserve(file);
  const run = (env) => f.run(['record', '--issue', '7', '--target', f.head, '--input', file,
    '--run-id', 'run-1', '--preview', f.preview, '--token', token, '--base', 'main'], { env });
  await t.test('invalid finding: exit 2', () => {
    for (const [change, reason] of [
      [{ path: 'missing.js' }, 'missing_file'], [{ end_line: 2 }, 'line_out_of_range'], [{ start_line: 2, end_line: 2 }, 'line_out_of_range'],
    ]) {
      writeFileSync(file, JSON.stringify({ ...body, findings: [{ ...good, ...change }] }));
      const out = run();
      assert.deepEqual([out.status, out.stdout.trim()], [2, `REVIEW_RECORD_ERROR=${reason}`], out.stderr);
      assert.equal(readFileSync(saved, 'utf8'), before);
    }
  });
  writeFileSync(file, JSON.stringify(body));
  for (const [reason, fault] of [['git_lookup_failed', 'exit 1'], ['git_timeout', 'exec sleep 30']]) {
    await t.test(`${reason}: exit 3`, () => {
      writeFileSync(path.join(f.inputs, 'git'), `#!/bin/sh\ncase " $* " in *' cat-file '*) ${fault};; esac\nPATH="$ORIGINAL_PATH" exec git "$@"\n`, { mode: 0o755 });
      const out = run({ PATH: [f.inputs, process.env.PATH].join(path.delimiter), ORIGINAL_PATH: process.env.PATH });
      assert.deepEqual([out.status, out.stdout.trim()], [3, `REVIEW_RECORD_ERROR=${reason}`], out.stderr);
      assert.equal(readFileSync(saved, 'utf8'), before);
    });
  }
  assert.equal(run().status, 0, 'valid current file location');
  assert.deepEqual(JSON.parse(readFileSync(saved, 'utf8')).findings, [good]);
});

test('실행별 record 는 삭제된 파일의 지적을 merge-base 위치로 검증한다', (t) => {
  const f = fixture(t);
  f.git('checkout', '-q', 'main');
  f.commit('gone.js', '1\n2\n3\n', 'add gone');
  f.git('checkout', '-q', 'feat/7-x');
  f.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-edit', 'main');
  const mergeBase = f.git('rev-parse', 'main');
  f.git('rm', '-q', 'gone.js');
  f.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'delete gone');
  const head = f.git('rev-parse', 'HEAD');
  writeFileSync(f.preview, JSON.stringify({ merge_base: mergeBase, to: head, reviewable_count: 1,
    reviewable_files: [{ path: 'gone.js', status: 'deleted', insertions: 0, deletions: 3 }] }));
  const saved = path.join(f.dir, '.issue/7/evidence/review.json');
  const file = path.join(f.inputs, 'result.json');
  const good = { path: 'gone.js', content: 'removed guard', severity: 'medium', start_line: 2, end_line: 3, category: 'bug' };
  const body = { runId: 'run-1', targetSha: head,
    coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['gone.js'], skipped_files: [] }, findings: [good] };
  writeFileSync(file, JSON.stringify(body));
  const token = f.reserve(file, head);
  const run = () => f.run(['record', '--issue', '7', '--target', head, '--input', file,
    '--run-id', 'run-1', '--preview', f.preview, '--token', token, '--base', 'main']);
  writeFileSync(file, JSON.stringify({ ...body, findings: [{ ...good, end_line: 4 }] }));
  const out = run();
  assert.equal(out.status, 2, out.stderr);
  assert.equal(existsSync(saved), false);
  writeFileSync(file, JSON.stringify(body));
  const ok = run();
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(readFileSync(saved, 'utf8')).findings, [good]);
  assert.equal(f.run(['check', '--issue', '7']).status, 0);
});

test('실행별 record 는 디렉터리로 바뀐 파일의 지적을 merge-base 위치로 검증한다', (t) => {
  const f = fixture(t);
  f.git('checkout', '-q', 'main');
  f.commit('lib.js', '1\n2\n3\n', 'add lib');
  f.git('checkout', '-q', 'feat/7-x');
  f.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-edit', 'main');
  const mergeBase = f.git('rev-parse', 'main');
  f.git('rm', '-q', 'lib.js');
  const head = f.commit('lib.js/index.js', '1\n', 'split lib');
  writeFileSync(f.preview, JSON.stringify({ merge_base: mergeBase, to: head, reviewable_count: 2, reviewable_files: [
    { path: 'lib.js', status: 'deleted', insertions: 0, deletions: 3 },
    { path: 'lib.js/index.js', status: 'added', insertions: 1, deletions: 0 }] }));
  const saved = path.join(f.dir, '.issue/7/evidence/review.json');
  const file = path.join(f.inputs, 'result.json');
  const good = { path: 'lib.js', content: 'removed guard', severity: 'medium', start_line: 2, end_line: 3, category: 'bug' };
  const body = { runId: 'run-1', targetSha: head,
    coverage: { total_files: 2, reviewed_files: 2, reviewed_paths: ['lib.js', 'lib.js/index.js'], skipped_files: [] }, findings: [good] };
  writeFileSync(file, JSON.stringify(body));
  const token = f.reserve(file, head);
  const run = () => f.run(['record', '--issue', '7', '--target', head, '--input', file,
    '--run-id', 'run-1', '--preview', f.preview, '--token', token, '--base', 'main']);
  writeFileSync(file, JSON.stringify({ ...body, findings: [{ ...good, end_line: 4 }] }));
  const out = run();
  assert.equal(out.status, 2, out.stderr);
  assert.equal(existsSync(saved), false);
  writeFileSync(file, JSON.stringify(body));
  const ok = run();
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(readFileSync(saved, 'utf8')).findings, [good]);
});

test('다른 실행이나 대상, 없거나 손상된 결과는 기존 기록을 덮어쓰지 않는다', (t) => {
  const f = fixture(t);
  assert.equal(f.record([]).status, 0);
  const saved = path.join(f.dir, '.issue/7/evidence/review.json');
  const before = readFileSync(saved, 'utf8');
  const file = path.join(f.inputs, 'result.json');
  const good = { runId: 'run-1', targetSha: f.head, coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['a.js'], skipped_files: [] }, findings: [] };
  const run = () => f.run(['record', '--issue', '7', '--target', f.head, '--input', file, '--run-id', 'run-1', '--preview', f.preview, '--base', 'main']);
  const cases = [
    undefined, '{broken', 'null',
    JSON.stringify({ ...good, runId: 'other-run' }),
    JSON.stringify({ ...good, targetSha: 'other-sha' }),
    JSON.stringify({ ...good, findings: undefined }),
    JSON.stringify({ ...good, coverage: { total_files: 1, reviewed_files: 1 } }),
    JSON.stringify({ ...good, coverage: { total_files: 2, reviewed_files: 1, reviewed_paths: ['a.js'], skipped_files: [] } }),
    JSON.stringify({ ...good, findings: [{ path: 'a.js', severity: 'high' }] }),
    JSON.stringify({ ...good, findings: [{ path: {}, content: '문제', severity: 'high' }] }),
    JSON.stringify({ ...good, coverage: { total_files: 1, reviewed_files: 0, reviewed_paths: [], skipped_files: [{ path: 'a.js', reason: ' ' }] } }),
  ];
  for (const body of cases) {
    if (body !== undefined) writeFileSync(file, body);
    const result = run();
    assert.equal(result.status, 2, `${body}: ${result.stderr}`);
    assert.equal(readFileSync(saved, 'utf8'), before);
  }
  writeFileSync(file, JSON.stringify(good));
  assert.equal(f.run(['record', '--issue', '7', '--target', f.head, '--input', file, '--run-id', ' ', '--preview', f.preview, '--base', 'main']).status, 2);
});

test('실행별 record 는 부모 preview 와 커버리지를 대조한다', (t) => {
  const f = fixture(t);
  assert.equal(f.record([]).status, 0);
  const saved = path.join(f.dir, '.issue/7/evidence/review.json');
  const before = readFileSync(saved, 'utf8');
  const resultFile = path.join(f.inputs, 'result.json');
  const input = { runId: 'run-1', targetSha: f.head, coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['a.js'], skipped_files: [] }, findings: [] };
  let token;
  const run = (previewArgs = ['--preview', f.preview]) => f.run(['record', '--issue', '7', '--target', f.head, '--input', resultFile, '--run-id', 'run-1', ...previewArgs, ...(token ? ['--token', token] : []), '--base', 'main']);
  const result = (coverage) => writeFileSync(resultFile, JSON.stringify({ ...input, coverage }));
  const preview = (body) => writeFileSync(f.preview, typeof body === 'string' ? body : JSON.stringify({ merge_base: f.git('rev-parse', 'main'), to: f.head, ...body }));
  result(input.coverage);
  const reject = (args, message) => {
    const out = run(args);
    assert.equal(out.status, 2, out.stderr);
    assert.match(out.stderr, message);
    assert.equal(readFileSync(saved, 'utf8'), before);
  };
  reject([], /--preview/);
  reject(['--preview', path.join(f.inputs, 'missing.json')], /--preview/);
  for (const body of ['{broken', 'null', {}, { reviewable_count: 1, reviewable_files: [] },
    { reviewable_count: -1, reviewable_files: [] }, { reviewable_count: 1, reviewable_files: [{ path: '' }] },
    { reviewable_count: 2, reviewable_files: [{ path: 'a.js' }, { path: 'a.js' }] }]) {
    preview(body);
    reject(undefined, /--preview/);
  }
  preview({ schema_version: '1', reviewable_count: 1, reviewable_files: [{ path: 'a.js', status: 'modified', insertions: 1, deletions: 1 }] });
  result({ total_files: 0, reviewed_files: 0, reviewed_paths: [], skipped_files: [] });
  reject(undefined, /reviewable_count/);
  result({ total_files: 1, reviewed_files: 0, reviewed_paths: [], skipped_files: [{ path: 'other.js', reason: '제외' }] });
  reject(undefined, /skipped_files/);
  preview({ reviewable_count: 2, reviewable_files: [{ path: 'a.js' }, { path: 'b.js' }] });
  result({ total_files: 2, reviewed_files: 0, reviewed_paths: [], skipped_files: [{ path: 'a.js', reason: '제외' }, { path: 'a.js', reason: '제외' }] });
  reject(undefined, /skipped_files/);
  result({ total_files: 2, reviewed_files: 1, reviewed_paths: ['a.js'], skipped_files: [{ path: 'b.js', reason: '제외' }] });
  token = f.reserve(resultFile);
  assert.equal(run().status, 0);
  assert.deepEqual(JSON.parse(readFileSync(saved, 'utf8')).coverage, { total_files: 2, reviewed_files: 1, skipped_files: [{ path: 'b.js', reason: '제외' }] });
  const reviewed = readFileSync(saved, 'utf8');
  preview({ reviewable_count: 0, reviewable_files: [] });
  result({ total_files: 0, reviewed_files: 0, reviewed_paths: [], skipped_files: [] });
  const zero = run();
  assert.equal(zero.status, 2, zero.stderr);
  assert.match(zero.stderr, /skip/);
  assert.equal(readFileSync(saved, 'utf8'), reviewed);

  const emptyIssue = f.run(['record', '--issue', '8', '--target', f.head, '--input', resultFile, '--run-id', 'run-1', '--preview', f.preview, '--base', 'main']);
  assert.equal(emptyIssue.status, 2, emptyIssue.stderr);
  assert.equal(f.run(['check', '--issue', '8', '--base', 'main']).status, 3);

  const legacy = f.run(['record', '--issue', '7', '--target', f.head, '--input', resultFile, '--base', 'main']);
  assert.equal(legacy.status, 2, legacy.stderr);
  assert.equal(readFileSync(saved, 'utf8'), reviewed);
  const skipped = f.run(['skip', '--issue', '7', '--reason', '리뷰 대상 파일 0개', '--base', 'main']);
  assert.equal(skipped.status, 0, skipped.stderr);
  const check = f.run(['check', '--issue', '7', '--base', 'main']);
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /REVIEW_STATE=skipped-with-reason/);
});

test('실행별 경로는 preview 를 중복이나 누락 없이 분할해야 하며 실패 시 기존 기록을 보존한다', (t) => {
  const f = fixture(t);
  assert.equal(f.record([]).status, 0);
  const saved = path.join(f.dir, '.issue/7/evidence/review.json');
  const before = readFileSync(saved, 'utf8');
  writeFileSync(f.preview, JSON.stringify({ merge_base: f.git('rev-parse', 'main'), to: f.head, reviewable_count: 2, reviewable_files: [{ path: 'a.js' }, { path: 'b.js' }] }));
  const file = path.join(f.inputs, 'result.json');
  const run = (coverage, reserve = false) => {
    writeFileSync(file, JSON.stringify({ runId: 'run-1', targetSha: f.head, coverage, findings: [] }));
    const token = reserve ? f.reserve(file) : null;
    return f.run(['record', '--issue', '7', '--target', f.head, '--input', file, '--run-id', 'run-1', '--preview', f.preview, ...(token ? ['--token', token] : []), '--base', 'main']);
  };
  const cases = [
    { total_files: 2, reviewed_files: 2, skipped_files: [] },
    { total_files: 2, reviewed_files: 2, reviewed_paths: ['a.js'], skipped_files: [] },
    { total_files: 2, reviewed_files: 2, reviewed_paths: ['a.js', 'a.js'], skipped_files: [] },
    { total_files: 2, reviewed_files: 2, reviewed_paths: ['a.js', 'other.js'], skipped_files: [] },
    { total_files: 2, reviewed_files: 2, reviewed_paths: ['a.js', ' '], skipped_files: [] },
    { total_files: 2, reviewed_files: 1, reviewed_paths: ['a.js'], skipped_files: [{ path: 'a.js', reason: '제외' }] },
    { total_files: 2, reviewed_files: 1, reviewed_paths: ['a.js'], skipped_files: [{ path: 'other.js', reason: '제외' }] },
    { total_files: 2, reviewed_files: 0, reviewed_paths: [], skipped_files: [{ path: 'b.js', reason: '제외' }, { path: 'b.js', reason: '제외' }] },
  ];
  for (const coverage of cases) {
    const out = run(coverage);
    assert.equal(out.status, 2, `${JSON.stringify(coverage)}: ${out.stderr}`);
    assert.equal(readFileSync(saved, 'utf8'), before);
  }
  const good = run({ total_files: 2, reviewed_files: 2, reviewed_paths: ['b.js', 'a.js'], skipped_files: [] }, true);
  assert.equal(good.status, 0, good.stderr);
  assert.deepEqual(JSON.parse(readFileSync(saved, 'utf8')).coverage, { total_files: 2, reviewed_files: 2, skipped_files: [] });
  assert.equal(f.run(['check', '--issue', '7', '--base', 'main']).status, 0);
});

test('부분 diff preview 의 merge_base 가 기록 범위와 다르면 기존 리뷰를 보존한다', (t) => {
  const f = fixture(t);
  const base = f.git('rev-parse', 'main');
  const head = f.commit('b.js', '1\n', 'next');
  assert.equal(f.record([], head).status, 0);
  const saved = path.join(f.dir, '.issue/7/evidence/review.json');
  const before = readFileSync(saved, 'utf8');
  const file = path.join(f.inputs, 'result.json');
  writeFileSync(file, JSON.stringify({ runId: 'run-1', targetSha: head, coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['b.js'], skipped_files: [] }, findings: [] }));
  let token;
  const run = () => f.run(['record', '--issue', '7', '--target', head, '--input', file, '--run-id', 'run-1', '--preview', f.preview, ...(token ? ['--token', token] : []), '--base', 'main']);
  for (const merge_base of [f.head, undefined, null, base.slice(0, 8)]) {
    writeFileSync(f.preview, JSON.stringify({ merge_base, to: head, reviewable_count: 1, reviewable_files: [{ path: 'b.js' }] }));
    const out = run();
    assert.equal(out.status, 2, out.stderr);
    assert.match(out.stderr, /merge_base/);
    assert.equal(readFileSync(saved, 'utf8'), before);
  }
  writeFileSync(f.preview, JSON.stringify({ merge_base: base, to: head, reviewable_count: 2, reviewable_files: [{ path: 'a.js' }, { path: 'b.js' }] }));
  writeFileSync(file, JSON.stringify({ runId: 'run-1', targetSha: head, coverage: { total_files: 2, reviewed_files: 2, reviewed_paths: ['a.js', 'b.js'], skipped_files: [] }, findings: [] }));
  token = f.reserve(file, head);
  const correct = run();
  assert.equal(correct.status, 0, correct.stderr);
  assert.equal(JSON.parse(readFileSync(saved, 'utf8')).mergeBase, base);
});

test('실행별 record 는 다른 커밋 또는 잘못된 to 의 preview 로 기존 리뷰를 덮지 않는다', (t) => {
  const f = fixture(t);
  assert.equal(f.record([]).status, 0);
  const saved = path.join(f.dir, '.issue/7/evidence/review.json');
  const before = readFileSync(saved, 'utf8');
  const oldPreview = JSON.parse(readFileSync(f.preview, 'utf8'));
  const head = f.commit('a.js', '3\n', 'next');
  const file = path.join(f.inputs, 'result.json');
  writeFileSync(file, JSON.stringify({ runId: 'run-1', targetSha: head, coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['a.js'], skipped_files: [] }, findings: [] }));
  let token;
  const run = () => f.run(['record', '--issue', '7', '--target', head, '--input', file, '--run-id', 'run-1', '--preview', f.preview, ...(token ? ['--token', token] : []), '--base', 'main']);
  for (const to of [f.head, undefined, head.slice(0, 8), null]) {
    writeFileSync(f.preview, JSON.stringify({ ...oldPreview, to }));
    const out = run();
    assert.equal(out.status, 2, out.stderr);
    assert.equal(readFileSync(saved, 'utf8'), before);
  }
  writeFileSync(f.preview, JSON.stringify({ ...oldPreview, to: head }));
  token = f.reserve(file, head);
  assert.equal(run().status, 0);
  assert.equal(JSON.parse(readFileSync(saved, 'utf8')).reviewedSha, head);
});

test('skip 의 target 뒤 코드 커밋은 기존 리뷰를 덮지 않으며 증거 커밋은 허용한다', (t) => {
  const f = fixture(t);
  assert.equal(f.record([]).status, 0);
  const saved = path.join(f.dir, '.issue/7/evidence/review.json');
  const before = readFileSync(saved, 'utf8');
  writeFileSync(f.preview, JSON.stringify({ to: f.head, reviewable_count: 0, reviewable_files: [] }));
  const target = JSON.parse(readFileSync(f.preview, 'utf8')).to;
  const skip = (sha) => f.run(['skip', '--issue', '7', '--reason', '리뷰 대상 파일 0개', '--target', sha, '--base', 'main']);
  assert.equal(skip('not-a-commit').status, 2);
  assert.equal(readFileSync(saved, 'utf8'), before);
  f.commit('.issue/7/evidence/comment.md', 'report\n', 'evidence');
  assert.equal(skip(target).status, 0);
  assert.equal(JSON.parse(readFileSync(saved, 'utf8')).reviewedSha, target);
  writeFileSync(saved, before);
  f.commit('a.js', '3\n', 'late');
  const out = skip(target);
  assert.equal(out.status, 4, out.stderr);
  assert.equal(readFileSync(saved, 'utf8'), before);
  assert.equal(f.run(['check', '--issue', '7', '--base', 'main']).status, 4);
});

test('실행별 결과의 대상 이후 코드 커밋이 있으면 기록하지 않는다', (t) => {
  const f = fixture(t);
  const file = path.join(f.inputs, 'result.json');
  writeFileSync(file, JSON.stringify({ runId: 'run-1', targetSha: f.head, coverage: { total_files: 1, reviewed_files: 1, reviewed_paths: ['a.js'], skipped_files: [] }, findings: [] }));
  f.commit('a.js', '3\n', 'late');
  const result = f.run(['record', '--issue', '7', '--target', f.head, '--input', file, '--run-id', 'run-1', '--preview', f.preview, '--base', 'main']);
  assert.equal(result.status, 4);
  assert.equal(f.run(['check', '--issue', '7']).status, 3);
});

test('증거 커밋(.issue 만 변경)은 리뷰를 낡게 만들지 않는다', (t) => {
  const f = fixture(t);
  assert.equal(f.record([]).status, 0);
  f.commit('.issue/7/evidence/comment.md', 'report\n', 'docs: evidence');
  assert.equal(f.run(['check', '--issue', '7']).status, 0);
});

test('하위 디렉터리에서 실행해도 그 밖의 코드 커밋을 잡는다', (t) => {
  const f = fixture(t);
  assert.equal(f.record([]).status, 0);
  f.commit('sub/b.js', '1\n', 'sub');
  assert.equal(f.record([], f.head).status, 4);
  f.commit('a.js', '3\n', 'root fix');
  assert.equal(f.run(['check', '--issue', '7'], { cwd: path.join(f.dir, 'sub') }).status, 4);
});

test('target 뒤에 커밋이 끼면 record 가 exit 4 로 거부한다', (t) => {
  const f = fixture(t);
  f.commit('a.js', '3\n', 'late');
  const record = f.record([], f.head);
  assert.equal(record.status, 4);
  assert.match(record.stderr, /다시 리뷰/);
});

test('커밋되지 않은 코드 변경이 있으면 check 가 exit 4 다', (t) => {
  const f = fixture(t);
  assert.equal(f.record([]).status, 0);
  writeFileSync(path.join(f.dir, 'a.js'), '9\n');
  const check = f.run(['check', '--issue', '7']);
  assert.equal(check.status, 4);
  assert.match(check.stdout, /UNCOMMITTED=1/);
});

test('형식이 맞지 않는 review.json 은 check 가 exit 3 이다', (t) => {
  const f = fixture(t);
  mkdirSync(path.join(f.dir, '.issue/7/evidence'), { recursive: true });
  for (const body of ['null', '{"status":"garbage","reviewedSha":"x"}']) {
    writeFileSync(path.join(f.dir, '.issue/7/evidence/review.json'), body);
    assert.equal(f.run(['check', '--issue', '7']).status, 3, body);
  }
});

test('리뷰 뒤 코드 커밋이 쌓이면 check 가 exit 4 로 막는다', (t) => {
  const f = fixture(t);
  assert.equal(f.record([]).status, 0);
  f.commit('a.js', '3\n', 'fix');
  const check = f.run(['check', '--issue', '7']);
  assert.equal(check.status, 4);
  assert.match(check.stdout, /STATUS=stale/);
  assert.match(check.stdout, /HISTORY=appended/);
  assert.doesNotMatch(check.stdout, /REVALIDATE=/);
});

test('리뷰 뒤 amend·rebase 는 history rewrite 로 알리고 재검증 대상을 낸다', (t) => {
  const f = fixture(t);
  assert.equal(f.record([]).status, 0);
  writeFileSync(path.join(f.dir, 'a.js'), '2 amended\n');
  f.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-a', '--amend', '-m', 'impl (amended)');
  const amended = f.run(['check', '--issue', '7']);
  assert.equal(amended.status, 4);
  assert.match(amended.stdout, /HISTORY=rewritten/);
  assert.match(amended.stdout, /REVALIDATE=review,evidence,pr-head,merge-approval,ci/);
  assert.match(amended.stderr, /history rewrite/);

  f.git('checkout', '-q', 'main');
  f.commit('b.js', '1\n', 'main moved');
  f.git('checkout', '-q', 'feat/7-x');
  f.git('reset', '-q', '--hard', f.head);
  f.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'rebase', '-q', 'main');
  const rebased = f.run(['check', '--issue', '7']);
  assert.equal(rebased.status, 4);
  assert.match(rebased.stdout, /HISTORY=rewritten/);
});

test('리뷰 결과가 없으면 check 가 exit 3 이다', (t) => {
  const f = fixture(t);
  const check = f.run(['check', '--issue', '7']);
  assert.equal(check.status, 3);
  assert.match(check.stdout, /STATUS=missing/);
});

test('ocr 이 없으면 target 이 OCR=0 을 내고 skip 기록은 check 를 통과한다', (t) => {
  const f = fixture(t);
  const bin = path.join(f.inputs, 'bin');
  mkdirSync(bin);
  symlinkSync(execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), path.join(bin, 'git'));
  const target = f.run(['target', '--base', 'main'], { env: { PATH: bin } });
  assert.equal(target.status, 0, target.stderr);
  assert.match(target.stdout, /OCR=0/);
  assert.match(target.stdout, new RegExp(`REVIEW_TARGET=${f.head}`));
  assert.equal(f.run(['skip', '--issue', '7', '--reason', 'ocr 미설치', '--base', 'main']).status, 0);
  const check = f.run(['check', '--issue', '7']);
  assert.equal(check.status, 0);
  assert.match(check.stdout, /STATUS=skipped/);
  assert.match(check.stdout, /SKIP_REASON=ocr 미설치/);
});

test('커버리지 합이 맞지 않는 입력은 record 가 거부한다', (t) => {
  const f = fixture(t);
  const file = path.join(f.inputs, 'bad.json');
  writeFileSync(file, JSON.stringify({ coverage: { total_files: 3, reviewed_files: 1, skipped_files: [] }, findings: [] }));
  const record = f.run(['record', '--issue', '7', '--target', f.head, '--input', file, '--base', 'main']);
  assert.equal(record.status, 2);
  assert.match(record.stderr, /커버리지/);
});

/* #213: 리뷰 상태 구분과 변경 유형별 무효화(설계 17.3·17.4). */

const line = (stdout, key) => stdout.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1];

test('T18 리뷰 뒤 코드 커밋은 stale 이고 무효화된 검증을 알린다', (t) => {
  const f = fixture(t);
  assert.equal(f.record([]).status, 0);
  f.commit('a.js', '3\n', 'more');
  const check = f.run(['check', '--issue', '7']);
  assert.equal(check.status, 4);
  assert.equal(line(check.stdout, 'REVIEW_STATE'), 'stale');
  assert.equal(line(check.stdout, 'CHANGES'), 'code');
  assert.equal(line(check.stdout, 'INVALIDATES'), 'review,evidence,pr-head,merge-approval,ci');
});

test('T44 T45 증거 전용 커밋 뒤 리뷰는 유효하고 HEAD 와 리뷰 대상이 다른 것이 정상으로 보고된다', (t) => {
  const f = fixture(t);
  assert.equal(f.record([]).status, 0);
  const head = f.commit('.issue/7/evidence/comment.md', 'report\n', 'docs: evidence');
  const check = f.run(['check', '--issue', '7']);
  assert.equal(check.status, 0, check.stderr);
  assert.equal(line(check.stdout, 'REVIEW_STATE'), 'reviewed');
  assert.equal(line(check.stdout, 'REVIEWED_SHA'), f.head);
  assert.equal(line(check.stdout, 'HEAD_SHA'), head);
  assert.equal(line(check.stdout, 'CHANGES'), 'evidence');
  assert.equal(line(check.stdout, 'INVALIDATES'), 'evidence,pr-head,merge-approval');
});

test('T68 skip 기록은 통과시키되 skipped-with-reason 으로 구분한다', (t) => {
  const f = fixture(t);
  assert.equal(f.run(['skip', '--issue', '7', '--reason', 'ocr 미설치', '--base', 'main']).status, 0);
  const check = f.run(['check', '--issue', '7']);
  assert.equal(check.status, 0, check.stderr);
  assert.equal(line(check.stdout, 'REVIEW_STATE'), 'skipped-with-reason');
  assert.equal(line(check.stdout, 'STATUS'), 'skipped');
  assert.equal(line(check.stdout, 'SKIP_REASON'), 'ocr 미설치');
});

test('critical·high 지적이 남은 리뷰는 failed 로 구분하되 기존처럼 막지 않는다', (t) => {
  const f = fixture(t);
  assert.equal(f.record([{ path: 'a.js', content: 'x', severity: 'critical' }]).status, 0);
  const check = f.run(['check', '--issue', '7']);
  assert.equal(check.status, 0, check.stderr);
  assert.equal(line(check.stdout, 'REVIEW_STATE'), 'failed');
  assert.equal(line(check.stdout, 'STATUS'), 'reviewed');
});

test('없는 review.json 은 missing, 읽을 수 없는 review.json 은 unknown 이다', (t) => {
  const f = fixture(t);
  const missing = f.run(['check', '--issue', '7']);
  assert.equal(missing.status, 3);
  assert.equal(line(missing.stdout, 'REVIEW_STATE'), 'missing');
  mkdirSync(path.join(f.dir, '.issue/7/evidence'), { recursive: true });
  writeFileSync(path.join(f.dir, '.issue/7/evidence/review.json'), '{broken');
  const unknown = f.run(['check', '--issue', '7']);
  assert.equal(unknown.status, 3);
  assert.equal(line(unknown.stdout, 'REVIEW_STATE'), 'unknown');
});

test('기존 버전이 쓴 review.json 을 그대로 읽는다', (t) => {
  const f = fixture(t);
  mkdirSync(path.join(f.dir, '.issue/7/evidence'), { recursive: true });
  writeFileSync(path.join(f.dir, '.issue/7/evidence/review.json'), `${JSON.stringify({
    schemaVersion: 1, issue: 7, mode: 'delegate', status: 'reviewed', base: 'main',
    mergeBase: f.git('merge-base', 'main', 'HEAD'), reviewedSha: f.head,
    coverage: { total_files: 1, reviewed_files: 1, skipped_files: [] },
    findings: [{ path: 'a.js', content: '이름', severity: 'low' }],
  }, null, 2)}\n`);
  const check = f.run(['check', '--issue', '7']);
  assert.equal(check.status, 0, check.stderr);
  assert.equal(line(check.stdout, 'REVIEW_STATE'), 'reviewed');
  assert.equal(line(check.stdout, 'FINDINGS'), 'critical:0,high:0,medium:0,low:1');
});

test('base 를 충돌 없이 합친 merge 커밋은 리뷰를 무효화하지 않고, 손으로 해소한 merge 커밋은 무효화한다', (t) => {
  const f = fixture(t);
  assert.equal(f.record([]).status, 0);
  f.git('checkout', '-q', 'main');
  f.commit('b.js', 'b\n', 'base moves');
  f.git('checkout', '-q', 'feat/7-x');
  f.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-edit', 'main');
  const clean = f.run(['check', '--issue', '7', '--base', 'main']);
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.equal(line(clean.stdout, 'CHANGES'), 'base');
  assert.equal(line(clean.stdout, 'INVALIDATES'), 'merge-preflight');

  f.git('checkout', '-q', 'main');
  f.commit('a.js', 'main side\n', 'base edits a');
  f.git('checkout', '-q', 'feat/7-x');
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-edit', 'main'], { cwd: f.dir });
  f.commit('a.js', 'both sides\n', 'resolve');
  const resolved = f.run(['check', '--issue', '7', '--base', 'main']);
  assert.equal(resolved.status, 4, resolved.stdout);
  assert.equal(line(resolved.stdout, 'REVIEW_STATE'), 'stale');
  assert.equal(line(resolved.stdout, 'CHANGES'), 'base,conflict-resolution');
});

test('저장소 설정 파일이 손상돼도 check 는 exit 0·3·4 계약을 지킨다', (t) => {
  const f = fixture(t);
  assert.equal(f.record([]).status, 0);
  writeFileSync(path.join(f.dir, '.issue/settings.json'), '{broken');
  const check = f.run(['check', '--issue', '7']);
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.equal(line(check.stdout, 'REVIEW_STATE'), 'reviewed');
});

test('base 를 합칠 때 증거(.issue)에서만 난 충돌을 해소한 merge 커밋은 base 변경이다', (t) => {
  const f = fixture(t);
  assert.equal(f.record([]).status, 0);
  f.commit('.issue/7/evidence/comment.md', 'branch report\n', 'docs: evidence');
  f.git('checkout', '-q', 'main');
  f.commit('.issue/7/evidence/comment.md', 'mirrored report\n', 'docs: mirror');
  f.commit('b.js', 'b\n', 'base moves');
  f.git('checkout', '-q', 'feat/7-x');
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-edit', 'main'], { cwd: f.dir });
  f.commit('.issue/7/evidence/comment.md', 'branch report\n', 'merge main');
  const check = f.run(['check', '--issue', '7', '--base', 'main']);
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.equal(line(check.stdout, 'CHANGES'), 'evidence,base');
});
