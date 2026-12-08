#!/usr/bin/env node
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');

const repo = process.cwd();
const base = '22dc373b61b7b63b496ad441a756c33d67598f67';
const implementation = '2d251ed06fed63b9e0b7370c61961b170abcce7e';
const evidence = path.join(repo, '.issue/490/evidence');
const label = process.env.EVIDENCE_RUN || 'full';
assert.match(label, /^[a-z0-9-]+$/);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-490-cli-evidence-'));
const baseline = path.join(tmp, 'baseline');
fs.mkdirSync(baseline);
const archive = execFileSync('git', ['-C', repo, 'archive', base, 'skills/issue-create/scripts', 'tools/issue-ontology'], { maxBuffer: 64 * 1024 * 1024 });
execFileSync('tar', ['-x', '-C', baseline], { input: archive });
const testFile = path.join(repo, 'skills/issue-create/scripts/issue-create.test.mjs');
const test = fs.readFileSync(testFile, 'utf8');
const match = test.match(/const relationsGh = String\.raw`([\s\S]*?)`;\n\nfunction relationsRepo/);
assert.ok(match, 'existing fake gh not found');
const body = ['## 배경', '기존 문제', '## 요구사항', '수정한다', '## 현재 동작 / 기대 동작', '오류 / 성공', '## 재현 조건', 'CLI 실행', '## 완료 기준', '- [ ] 테스트 통과', '## 선행 이슈', '- [ ] #10', '## 후행 이슈', '- [ ] #11'].join('\n');
const blank = { state: 'OPEN', body: '', parent: null, blockedBy: [], blocking: [] };
function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { encoding: 'utf8', ...options });
  assert.equal(result.status, 0, `${cmd} ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}
const actualDiff = run('git', ['-C', repo, 'diff', implementation, '--', 'skills/issue-create/scripts']);
assert.equal(actualDiff, '', 'current script differs from implementation commit');
const results = [];
for (const version of ['before', 'after']) {
  const script = path.join(version === 'before' ? baseline : repo, 'skills/issue-create/scripts/issue-create.mjs');
  for (const command of ['create', 'link']) {
    for (let repeat = 1; repeat <= 3; repeat++) {
      const work = path.join(tmp, `${version}-${command}-${repeat}`);
      const bin = path.join(work, 'bin');
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, 'gh'), match[1], { mode: 0o755 });
      fs.writeFileSync(path.join(work, 'body.md'), body);
      const issues = { 5: { ...blank }, 10: { ...blank }, 11: { ...blank } };
      if (command === 'link') issues[20] = { ...blank, body };
      const stateFile = path.join(work, 'gh-state.json');
      const log = path.join(work, 'gh.jsonl');
      fs.writeFileSync(stateFile, JSON.stringify({ next: 123, partialEdit: true, issues }));
      fs.writeFileSync(log, '');
      const env = { PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`, HOME: work, USERPROFILE: work, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', TEST_GH_STATE: stateFile, TEST_GH_LOG: log };
      run('git', ['init', '-q'], { cwd: work, env });
      run('git', ['remote', 'add', 'origin', 'https://github.com/local/proj.git'], { cwd: work, env });
      fs.writeFileSync(path.join(work, 'README.md'), 'x\n');
      run('git', ['add', 'README.md'], { cwd: work, env });
      run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init'], { cwd: work, env });
      const args = command === 'create' ? ['create', '--title', 'test', '--body-file', 'body.md', '--label', 'bug', '--skip-duplicate-review', '--no-version', '--no-status', '--parent', '5'] : ['link', '20', '--parent', '5'];
      const result = spawnSync(process.execPath, [script, ...args], { cwd: work, env, encoding: 'utf8' });
      const prefix = path.join(evidence, version, `cli-${label}-${command}-${repeat}`);
      const put = (suffix, content) => fs.writeFileSync(prefix + suffix, content, { flag: 'wx' });
      put('.stdout.txt', result.stdout ?? '');
      put('.stderr.txt', result.stderr ?? '');
      put('.exit.txt', `${result.status === null ? `signal ${result.signal}` : result.status}\n`);
      put('.gh-calls.jsonl', fs.readFileSync(log));
      put('.gh-state.json', fs.readFileSync(stateFile));
      assert.equal(result.status, 3, `${prefix} exit`);
      assert.match(result.stdout, /^RELATIONS=incomplete$/m);
      assert.match(result.stderr, /관계 연결이 끝나지 않았다: .*Blocked by #10.*Blocking #11/);
      const issue = JSON.parse(fs.readFileSync(stateFile, 'utf8')).issues[command === 'create' ? 123 : 20];
      assert.deepEqual([issue.parent, issue.blockedBy, issue.blocking], [5, [], []]);
      const linked = result.stdout.match(/^  관계 연결: .*$/gm) ?? [];
      assert.deepEqual(linked, version === 'before' ? ['  관계 연결: Parent #5', '  관계 연결: Blocked by #10', '  관계 연결: Blocking #11'] : ['  관계 연결: Parent #5']);
      results.push({ version, command, repeat, status: result.status, linked });
    }
  }
}
console.log(JSON.stringify({ base, implementation, head: run('git', ['-C', repo, 'rev-parse', 'HEAD']).trim(), node: process.version, temp: tmp, fixture: 'Existing relationsGh fake; partialEdit applies parent 5 then fails before blocked-by 10 and blocking 11; no network access. Each run has its own git repository, fake gh state, HOME and PATH.', body, commands: { create: 'node issue-create.mjs create --title test --body-file body.md --label bug --skip-duplicate-review --no-version --no-status --parent 5', link: 'node issue-create.mjs link 20 --parent 5' }, results }, null, 2));
