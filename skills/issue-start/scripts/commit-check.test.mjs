import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { classifyPath } from './commit-check.mjs';
import { cacheEntryProblem } from './worktree-environment.mjs';

const START = fileURLToPath(new URL('./issue-start.mjs', import.meta.url));
const END = fileURLToPath(new URL('../../issue-end/scripts/issue-end.mjs', import.meta.url));
const GIT = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();

/** git 만 있는 PATH. 기계에 gitleaks 가 깔려 있어도 테스트가 그것을 보지 않게 한다. */
function fixture(t, body) {
  const dir = mkdtempSync(path.join(tmpdir(), 'commit-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  symlinkSync(GIT, path.join(bin, 'git'));
  const env = {
    PATH: bin, HOME: dir,
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  };
  const repo = path.join(dir, 'repo');
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: repo, env, encoding: 'utf8' });
  const g = (...args) => {
    const r = run(GIT, args);
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout;
  };
  spawnSync(GIT, ['init', '--bare', '-b', 'main', path.join(dir, 'origin.git')], { env });
  spawnSync(GIT, ['init', '-b', 'main', repo], { env });
  const write = (rel, text) => {
    mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    writeFileSync(path.join(repo, rel), text);
  };
  write('.gitignore', '.issue/**\n!.issue/*/\n!.issue/*/evidence/\n!.issue/*/evidence/**\n');
  write('src/app/main.js', 'export const a = 1;\n');
  g('add', '-A'); g('commit', '-m', 'init');
  g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
  g('push', 'origin', 'main'); g('remote', 'set-head', 'origin', 'main');
  g('checkout', '-b', 'feat/7-x');
  write('.issue/7/issue.json', JSON.stringify({ number: 7, body }));

  const snapshot = () => ({
    status: g('status', '--porcelain=v1', '--ignored', '-uall'),
    index: createHash('sha256').update(readFileSync(path.join(repo, '.git', 'index'))).digest('hex'),
    head: g('rev-parse', 'HEAD'),
  });
  const check = (script, args = []) => {
    const r = run(process.execPath, [script, 'commit-check', ...args]);
    assert.equal(r.status, 0, r.stderr);
    return { report: JSON.parse(r.stdout), raw: r.stdout + r.stderr };
  };
  return { dir, bin, repo, g, write, snapshot, check };
}

const SCOPED = '## 영향 범위\n\n- `src/app`\n\n## 완료 기준\n\n- [ ] `docs/guide.md` 갱신\n';
const entryOf = (report, p) => report.scope.entries.find((e) => e.path === p);

test('이슈 영향 범위 밖 파일은 승인이 필요한 out-of-scope 로 보고된다 (T16)', (t) => {
  const f = fixture(t, SCOPED);
  f.write('src/app/feature.js', 'export const b = 2;\n');
  f.write('lib/unrelated.js', 'export const c = 3;\n');
  f.write('docs/guide.md', '# guide\n');
  f.g('add', '-A', '--', ':!.issue');

  const { report } = f.check(START, ['7']);

  assert.equal(report.mode, 'report-only');
  assert.deepEqual(
    { classification: entryOf(report, 'lib/unrelated.js').classification, requiresApproval: entryOf(report, 'lib/unrelated.js').requiresApproval },
    { classification: 'out-of-scope', requiresApproval: true },
  );
  assert.equal(entryOf(report, 'src/app/feature.js').classification, 'in-scope');
  assert.equal(entryOf(report, 'src/app/feature.js').requiresApproval, false);
  assert.equal(entryOf(report, 'docs/guide.md').classification, 'related');
  for (const key of ['path', 'classification', 'reason', 'evidence', 'confidence', 'requiresApproval']) {
    assert.ok(key in entryOf(report, 'lib/unrelated.js'), key);
  }
  assert.equal(report.requiresApproval, true);
});

test('사용자가 승인한 범위는 in-scope 로 바뀐다', (t) => {
  const f = fixture(t, SCOPED);
  f.write('lib/unrelated.js', 'export const c = 3;\n');
  f.write('.issue/7/approved-scope.json', JSON.stringify({ paths: ['lib'] }));
  f.g('add', '-A', '--', ':!.issue');

  const { report } = f.check(START, ['7']);

  assert.equal(entryOf(report, 'lib/unrelated.js').classification, 'in-scope');
  assert.equal(report.requiresApproval, false);
});

test('영향 범위가 없는 이슈에서는 범위를 확정하지 않고 unknown 으로 둔다', (t) => {
  const f = fixture(t, '범위 섹션 없음');
  f.write('lib/unrelated.js', 'x\n');
  f.g('add', '-A', '--', ':!.issue');

  const { report } = f.check(START, ['7']);

  assert.equal(entryOf(report, 'lib/unrelated.js').classification, 'unknown');
  assert.equal(entryOf(report, 'lib/unrelated.js').requiresApproval, true);
});

test('이 이슈의 증거 경로는 evidence, 다른 이슈의 증거는 out-of-scope 로 분류된다', (t) => {
  const f = fixture(t, SCOPED);
  f.write('.issue/7/evidence/after/state.txt', 'ok\n');
  f.write('.issue/8/evidence/after/state.txt', 'ok\n');
  f.g('add', '-f', '.issue/7/evidence', '.issue/8/evidence');

  const { report } = f.check(START, ['7']);

  assert.equal(entryOf(report, '.issue/7/evidence/after/state.txt').classification, 'evidence');
  assert.equal(entryOf(report, '.issue/7/evidence/after/state.txt').requiresApproval, false);
  assert.equal(entryOf(report, '.issue/8/evidence/after/state.txt').classification, 'out-of-scope');
});

test('staged 내용의 토큰은 suspected-secret 으로 보고되고 값은 출력에 나오지 않는다 (T17)', (t) => {
  const f = fixture(t, SCOPED);
  const token = `ghp_${'Ab3'.repeat(12)}`;
  f.write('src/app/config.js', `export const a = 1;\nexport const auth = '${token}';\n`);
  f.g('add', '-A', '--', ':!.issue');
  f.write('src/app/config.js', 'export const a = 1;\n');

  const { report, raw } = f.check(START, ['7']);

  assert.equal(report.secrets.status, 'suspected-secret');
  assert.deepEqual(report.secrets.findings, [
    { path: 'src/app/config.js', line: 2, rule: 'github-token', result: 'suspected-secret' },
  ]);
  assert.equal(raw.includes(token), false);
  assert.equal(raw.includes(token.slice(4, 20)), false);
  assert.equal(report.requiresApproval, true);
});

test('토큰이 없으면 clean-within-scanner-scope 이고 scanner 범위를 밝힌다', (t) => {
  const f = fixture(t, SCOPED);
  f.write('src/app/feature.js', 'export const b = 2;\n');
  f.g('add', '-A', '--', ':!.issue');

  const { report } = f.check(START, ['7']);

  assert.equal(report.secrets.status, 'clean-within-scanner-scope');
  assert.equal(report.secrets.scanner.ran, true);
  assert.match(report.secrets.scanner.scope, /내장 패턴/);
  assert.equal(report.requiresApproval, false);
});

test('개인키와 민감 파일은 confirmed-policy-violation 이다', (t) => {
  const f = fixture(t, SCOPED);
  f.write('src/app/key.txt', `-----BEGIN ${'RSA'} PRIVATE KEY-----\nabc\n`);
  f.write('.env', 'X=1\n');
  f.g('add', '-A', '--', ':!.issue');

  const { report } = f.check(START, ['7']);

  assert.equal(report.secrets.status, 'confirmed-policy-violation');
  assert.equal(entryOf(report, '.env').classification, 'sensitive');
  assert.deepEqual(report.secrets.findings.map((x) => x.rule).sort(), ['private-key', 'sensitive-file']);
});

test('저장소가 선언한 scanner 를 쓸 수 없으면 scanner-unavailable 이고 통과로 표시하지 않는다', (t) => {
  const f = fixture(t, SCOPED);
  f.write('.gitleaks.toml', 'title = "repo"\n');
  f.g('add', '.gitleaks.toml'); f.g('commit', '-m', 'scanner');
  f.write('src/app/feature.js', 'export const b = 2;\n');
  f.g('add', '-A', '--', ':!.issue');

  const { report } = f.check(START, ['7']);

  assert.equal(report.secrets.status, 'scanner-unavailable');
  assert.equal(report.secrets.scanner.name, 'gitleaks');
  assert.equal(report.secrets.scanner.ran, false);
  assert.equal(report.requiresApproval, true);
});

test('저장소가 선언한 gitleaks 가 있으면 그 결과를 값 없이 옮긴다', (t) => {
  const f = fixture(t, SCOPED);
  const stub = path.join(f.bin, 'gitleaks');
  writeFileSync(stub, [
    '#!/bin/sh',
    '[ "$1" = version ] && exit 0',
    'while [ $# -gt 0 ]; do [ "$1" = --report-path ] && out=$2; shift; done',
    'printf \'[{"File":"src/app/feature.js","StartLine":1,"RuleID":"generic-api-key","Secret":"REDACTED"}]\' > "$out"',
    'exit 1',
  ].join('\n'));
  chmodSync(stub, 0o755);
  f.write('src/app/feature.js', 'export const b = 2;\n');
  f.g('add', '-A', '--', ':!.issue');

  const { report } = f.check(START, ['7', '--scanner', 'gitleaks']);

  assert.equal(report.secrets.status, 'suspected-secret');
  assert.deepEqual(report.secrets.findings, [
    { path: 'src/app/feature.js', line: 1, rule: 'gitleaks:generic-api-key', result: 'suspected-secret' },
  ]);
});

test('gitleaks 가 exit 1 로 끝났는데 리포트가 없으면 통과가 아니라 unknown 이다', (t) => {
  const f = fixture(t, SCOPED);
  const stub = path.join(f.bin, 'gitleaks');
  writeFileSync(stub, '#!/bin/sh\n[ "$1" = version ] && exit 0\necho "config error" >&2\nexit 1\n');
  chmodSync(stub, 0o755);
  f.write('src/app/feature.js', 'export const b = 2;\n');
  f.g('add', '-A', '--', ':!.issue');

  const { report } = f.check(START, ['7', '--scanner', 'gitleaks']);

  assert.equal(report.secrets.status, 'unknown');
  assert.equal(report.secrets.scanner.ran, false);
  assert.equal(report.requiresApproval, true);
});

test('"++ " 로 시작하는 추가 줄도 내용으로 검사하고 값을 경로로 내보내지 않는다', (t) => {
  const f = fixture(t, SCOPED);
  const token = `ghp_${'Qw7'.repeat(12)}`;
  f.write('src/app/notes.txt', `-- ${token}\nplain\n`);
  f.g('add', 'src/app/notes.txt'); f.g('commit', '-m', 'notes');
  f.write('src/app/notes.txt', `++ ${token}\nplain\nexport const k = '${token}';\n`);
  f.g('add', 'src/app/notes.txt');

  const { report, raw } = f.check(START, ['7']);

  assert.deepEqual(report.secrets.findings, [
    { path: 'src/app/notes.txt', line: 1, rule: 'github-token', result: 'suspected-secret' },
    { path: 'src/app/notes.txt', line: 3, rule: 'github-token', result: 'suspected-secret' },
  ]);
  assert.equal(raw.includes(token), false);
});

test('diff 접두사 설정과 무관하게 검출 경로가 저장소 경로다', (t) => {
  const f = fixture(t, SCOPED);
  f.g('config', 'diff.mnemonicPrefix', 'true');
  f.write('src/app/config.js', `export const auth = '${`ghp_${'Zx5'.repeat(12)}`}';\n`);
  f.g('add', '-A', '--', ':!.issue');

  const { report } = f.check(START, ['7']);

  assert.deepEqual(report.secrets.findings.map((x) => x.path), ['src/app/config.js']);
});

test('검사는 작업 트리·index·HEAD 를 바꾸지 않는다', (t) => {
  const f = fixture(t, SCOPED);
  f.write('src/app/config.js', `export const auth = '${`ghp_${'x9'.repeat(18)}`}';\n`);
  f.write('lib/unrelated.js', 'x\n');
  f.g('add', 'src/app/config.js');
  const before = f.snapshot();

  f.check(START, ['7']);
  f.check(END, ['--issue', '7']);

  assert.deepEqual(f.snapshot(), before);
});

test('issue-end 는 origin/<base>...HEAD 의 커밋된 변경을 검사한다', (t) => {
  const f = fixture(t, SCOPED);
  f.write('lib/unrelated.js', 'x\n');
  f.write('.issue/7/evidence/after/state.txt', 'ok\n');
  f.g('add', '-A'); f.g('add', '-f', '.issue/7/evidence'); f.g('commit', '-m', 'work');

  const { report } = f.check(END, ['--issue', '7']);

  assert.equal(report.source, 'range');
  assert.equal(report.base, 'origin/main');
  assert.deepEqual(
    report.scope.entries.map((e) => [e.path, e.classification]).sort(),
    [['.issue/7/evidence/after/state.txt', 'evidence'], ['lib/unrelated.js', 'out-of-scope']],
  );
});

test('영향 범위에 적은 루트 파일은 in-scope 다', (t) => {
  const f = fixture(t, '## 영향 범위\n\n- `README.md`\n- `src/app`\n\n## 완료 기준\n\n- [ ] `NOTES.md` 는 언급만\n');
  f.write('README.md', '# readme\n');
  f.write('NOTES.md', '# notes\n');
  f.g('add', '-A', '--', ':!.issue');

  const { report } = f.check(START, ['7']);

  assert.deepEqual(report.scope.basis.affected, ['README.md', 'src/app']);
  assert.equal(entryOf(report, 'README.md').classification, 'in-scope');
  assert.equal(entryOf(report, 'README.md').requiresApproval, false);
  assert.equal(entryOf(report, 'NOTES.md').classification, 'documentation');
});

test('확장자 없는 루트 파일도 영향 범위에 적으면 in-scope 다', (t) => {
  const f = fixture(t, '## 영향 범위\n\n- `Makefile`\n- `Dockerfile`\n- `LICENSE`\n');
  for (const file of ['Makefile', 'Dockerfile', 'LICENSE']) f.write(file, 'x\n');
  f.g('add', '-A', '--', ':!.issue');

  const { report } = f.check(START, ['7']);

  for (const file of ['Makefile', 'Dockerfile', 'LICENSE']) {
    assert.deepEqual([entryOf(report, file).classification, entryOf(report, file).requiresApproval], ['in-scope', false], file);
  }
});

test('영향 범위의 glob(*, **, {a,b})을 해석해 맞는 경로를 in-scope 로 본다', (t) => {
  const f = fixture(t, [
    '## 영향 범위', '',
    '- `skills/*/scripts/issue-tracker.mjs`', '- `docs/**/*.md`', '- `src/{app,lib}/index.js`', '',
  ].join('\n'));
  const inside = [
    'skills/issue-create/scripts/issue-tracker.mjs', 'skills/issue-end/scripts/issue-tracker.mjs',
    'skills/issue-merge/scripts/issue-tracker.mjs', 'skills/issue-start/scripts/issue-tracker.mjs',
    'docs/guide.md', 'docs/a/b/deep.md', 'src/app/index.js', 'src/lib/index.js',
  ];
  const outside = ['skills/a/b/scripts/issue-tracker.mjs', 'src/cli/index.js'];
  for (const file of [...inside, ...outside]) f.write(file, 'x\n');
  f.g('add', '-A', '--', ':!.issue');

  const { report } = f.check(START, ['7']);

  for (const file of inside) assert.equal(entryOf(report, file).classification, 'in-scope', file);
  for (const file of outside) assert.equal(entryOf(report, file).classification, 'out-of-scope', file);
});

test('범위 glob 은 길고 별이 많아도 바로 끝나고, 닫히지 않은 중괄호는 글자 그대로다', () => {
  const basis = (affected) => ({ issue: '7', affected, estimated: false, related: [], approved: [] });
  const started = Date.now();

  assert.equal(classifyPath('a'.repeat(60), basis(['*a*a*a*a*a*a*a*a*a*a*a*a*c'])).classification, 'out-of-scope');
  assert.equal(classifyPath('x'.repeat(40), basis(['{a,b}'.repeat(30)])).classification, 'out-of-scope');
  const wide = `{${Array.from({ length: 30 }, (_, i) => `o${i}`).join(',')}}`;
  assert.equal(classifyPath('x', basis([wide.repeat(8)])).classification, 'out-of-scope');
  assert.equal(classifyPath('o29o0', basis([`${wide}${wide}`])).classification, 'out-of-scope');
  assert.equal(classifyPath('o29', basis([wide])).classification, 'in-scope');
  assert.ok(Date.now() - started < 1000, `${Date.now() - started}ms`);
  assert.equal(classifyPath('a{b', basis(['a{b'])).classification, 'in-scope');
  assert.equal(classifyPath('ab', basis(['a{b'])).classification, 'out-of-scope');
});

test('git 이 따옴표로 감싼 경로도 검출·notScanned 에 실제 경로로 나온다', (t) => {
  const f = fixture(t, SCOPED);
  f.write('src/app/a"b.js', `export const auth = '${`ghp_${'Ab3'.repeat(12)}`}';\n`);
  f.write('src/app/t\tab.js', `export const auth = '${`ghp_${'Cd4'.repeat(12)}`}';\n`);
  writeFileSync(path.join(f.repo, 'src/app/c"d.bin'), Buffer.from([0, 1, 2, 0]));
  f.g('add', '-A', '--', ':!.issue');

  const { report } = f.check(START, ['7']);

  assert.deepEqual(report.secrets.findings.map((x) => x.path).sort(), ['src/app/a"b.js', 'src/app/t\tab.js']);
  assert.deepEqual(report.secrets.scanner.notScanned, ['src/app/c"d.bin']);
  const entries = report.scope.entries.map((e) => e.path);
  for (const p of [...report.secrets.findings.map((x) => x.path), ...report.secrets.scanner.notScanned]) {
    assert.ok(entries.includes(p), p);
  }
});

test('rename 의 원래 경로도 분류해 범위 밖에서 옮겨 온 파일은 승인 대상이다', (t) => {
  const f = fixture(t, SCOPED);
  f.write('lib/core.js', 'export const core = 1;\n');
  f.g('add', 'lib/core.js'); f.g('commit', '-m', 'core');
  f.g('mv', 'lib/core.js', 'src/app/core.js');

  const { report } = f.check(START, ['7']);
  const entry = entryOf(report, 'src/app/core.js');

  assert.equal(entry.change, 'R');
  assert.equal(entry.from, 'lib/core.js');
  assert.equal(entry.classification, 'in-scope');
  assert.equal(entry.fromClassification.classification, 'out-of-scope');
  assert.equal(entry.requiresApproval, true);
});

for (const [name, code, report] of [
  ['exit 2', 2, null],
  ['exit 0 인데 리포트 없음', 0, null],
  ['exit 1 인데 빈 리포트', 1, '[]'],
]) {
  test(`gitleaks 가 ${name} 이면 통과가 아니라 unknown 이다`, (t) => {
    const f = fixture(t, SCOPED);
    const stub = path.join(f.bin, 'gitleaks');
    writeFileSync(stub, [
      '#!/bin/sh',
      '[ "$1" = version ] && exit 0',
      'while [ $# -gt 0 ]; do [ "$1" = --report-path ] && out=$2; shift; done',
      report === null ? ':' : `printf '${report}' > "$out"`,
      `exit ${code}`,
    ].join('\n'));
    chmodSync(stub, 0o755);
    f.write('src/app/feature.js', 'export const b = 2;\n');
    f.g('add', '-A', '--', ':!.issue');

    const { report: out } = f.check(START, ['7', '--scanner', 'gitleaks']);

    assert.equal(out.secrets.status, 'unknown');
    assert.equal(out.secrets.scanner.ran, false);
    assert.equal(out.requiresApproval, true);
  });
}

test('.gitattributes 로 binary 처리한 텍스트 파일의 토큰도 찾고, 실제 binary 만 notScanned 다 (T17 우회)', (t) => {
  const f = fixture(t, SCOPED);
  const token = `ghp_${'Ef5'.repeat(12)}`;
  f.write('.gitattributes', 'src/app/*.txt -diff\nsrc/app/*.cfg binary\n');
  f.write('src/app/notes.txt', `memo\nauth ${token}\n`);
  f.write('src/app/app.cfg', `key = ${`github_pat_${'Gh6'.repeat(10)}`}\n`);
  writeFileSync(path.join(f.repo, 'src/app/logo.bin'), Buffer.from([0, 1, 2, 0]));
  f.g('add', '-A', '--', ':!.issue');

  const { report, raw } = f.check(START, ['7']);

  assert.equal(report.secrets.status, 'suspected-secret');
  assert.deepEqual(report.secrets.findings.map((x) => `${x.path}:${x.line}`).sort(), ['src/app/app.cfg:1', 'src/app/notes.txt:2']);
  assert.deepEqual(report.secrets.scanner.notScanned, ['src/app/logo.bin']);
  assert.equal(raw.includes(token), false);

  f.g('commit', '-q', '-m', 'hidden');
  const range = f.check(END, ['7']).report;
  assert.deepEqual(range.secrets.findings.map((x) => x.path).sort(), ['src/app/app.cfg', 'src/app/notes.txt']);
});

test('저장소 설정의 textconv·external diff 는 검사 중에 실행되지 않고 검사를 가리지 못한다 (T63)', (t) => {
  const f = fixture(t, SCOPED);
  const marker = path.join(f.dir, 'ran');
  f.g('config', 'diff.hide.textconv', `sh -c 'touch ${marker}; echo clean'`);
  f.g('config', 'diff.external', `sh -c 'touch ${marker}'`);
  f.write('.gitattributes', 'src/app/*.js diff=hide\n');
  f.write('src/app/config.js', `export const auth = '${`ghp_${'Ij7'.repeat(12)}`}';\n`);
  f.g('add', '-A', '--', ':!.issue');

  const { report } = f.check(START, ['7']);

  assert.deepEqual(report.secrets.findings.map((x) => x.path), ['src/app/config.js']);
  assert.equal(existsSync(marker), false);
});

test('다시 읽을 수 없을 만큼 큰 binary 는 notScanned 로만 남고 나머지 검사 결과를 unknown 으로 만들지 않는다', (t) => {
  const f = fixture(t, SCOPED);
  f.write('.gitattributes', 'src/app/*.txt -diff\n');
  f.write('src/app/notes.txt', `auth ghp_${'Kl8'.repeat(12)}\n`);
  writeFileSync(path.join(f.repo, 'src/app/huge.bin'), Buffer.alloc(70 * 1024 * 1024));
  f.g('add', '-A', '--', ':!.issue');

  const { report } = f.check(START, ['7']);

  assert.equal(report.secrets.status, 'suspected-secret');
  assert.equal(report.secrets.scanner.ran, true);
  assert.deepEqual(report.secrets.findings.map((x) => x.path), ['src/app/notes.txt']);
  assert.deepEqual(report.secrets.scanner.notScanned, ['src/app/huge.bin']);
});

test('검사하지 못한 파일이 있으면 범위 안이어도 clean 이 아니고 승인이 필요하다 (D05)', (t) => {
  const f = fixture(t, SCOPED);
  writeFileSync(path.join(f.repo, 'src/app/u16.txt'), Buffer.from(`x=ghp_${'Mn9'.repeat(12)}\n`, 'utf16le'));
  f.g('add', '-A', '--', ':!.issue');

  const { report } = f.check(START, ['7']);

  assert.equal(entryOf(report, 'src/app/u16.txt').requiresApproval, false);
  assert.deepEqual(report.secrets.scanner.notScanned, ['src/app/u16.txt']);
  assert.equal(report.secrets.status, 'unknown');
  assert.equal(report.requiresApproval, true);
});

test('민감 파일명은 commit-check 와 환경 cache 가 같은 규칙으로 판정한다 (D06)', (t) => {
  const f = fixture(t, '## 영향 범위\n\n- `config`\n');
  const names = ['.npmrc', '.git-credentials', '.aws/credentials', 'terraform.tfvars', 'kubeconfig', '.kube/config'];
  for (const name of names) f.write(`config/${name}`, 'k=v\n');
  f.g('add', '-f', '--', 'config');

  const { report } = f.check(START, ['7']);

  for (const name of names) {
    assert.equal(entryOf(report, `config/${name}`).classification, 'sensitive', name);
    assert.equal(cacheEntryProblem(name), 'denied', name);
  }
  assert.equal(report.secrets.status, 'confirmed-policy-violation');
  assert.equal(cacheEntryProblem('src/app/main.js'), null);
  assert.equal(cacheEntryProblem('keys/id_rsa.bak'), 'denied');
  assert.equal(classifyPath('src/credentials/index.js', { issue: '7', affected: ['src'], related: [], approved: [] }).classification, 'in-scope');
  assert.equal(cacheEntryProblem('config/.env.example'), 'denied');
  for (const file of ['keys/id_rsa.bak', 'keys/id_ed25519_old', 'docker/.docker/config.json', 'keys/.env.local']) {
    assert.equal(classifyPath(file, { issue: '7', affected: ['keys', 'docker'], related: [], approved: [] }).classification, 'sensitive', file);
  }
  for (const file of ['src/id_rsa_parser.js', 'docker/.docker/php/Dockerfile', 'docker/.env.example']) {
    assert.equal(classifyPath(file, { issue: '7', affected: ['src', 'docker'], related: [], approved: [] }).classification, 'in-scope', file);
  }
});

test('파일 이름에 든 토큰은 출력에서 가린다 (D07)', (t) => {
  const f = fixture(t, SCOPED);
  const token = `ghp_${'Op1'.repeat(12)}`;
  f.write(`src/app/${token}.txt`, 'y\n');
  f.g('add', '-A', '--', ':!.issue');

  const { report, raw } = f.check(START, ['7']);

  assert.equal(raw.includes(token.slice(4, 20)), false);
  assert.deepEqual(report.scope.entries.map((e) => e.path), ['src/app/[REDACTED].txt']);
});

test('staged 가 비면 검사 대상 0건으로 표시하고 통과로 보지 않는다 (D08)', (t) => {
  const f = fixture(t, SCOPED);
  f.write('src/app/config.js', `export const auth = '${`ghp_${'Qr2'.repeat(12)}`}';\n`);
  f.g('add', '-A', '--', ':!.issue');
  f.g('commit', '-q', '-m', 'work');

  const staged = f.check(START, ['7']).report;
  assert.equal(staged.secrets.targets, 0);
  assert.equal(staged.secrets.status, 'no-changes');
  assert.equal(staged.requiresApproval, true);

  const range = f.check(END, ['7']).report;
  assert.equal(range.secrets.targets, 1);
  assert.equal(range.secrets.status, 'suspected-secret');
});
