// #518 재현: 다른 대상의 판정과 식별자 없는 기록을 hook 이 적용하는지 본다. 인자: 워크트리 경로.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tree = path.resolve(process.argv[2]);
const dir = mkdtempSync(path.join(tmpdir(), 'repro-518-'));
const home = path.join(dir, 'home');
const bin = path.join(dir, 'bin');
mkdirSync(path.join(home, '.issue'), { recursive: true });
mkdirSync(bin);
writeFileSync(path.join(home, '.issue', 'settings.json'), '{}\n');
// 모의 gh: issue view 는 OTHER 저장소의 열린 이슈로 답한다.
writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
case "$*" in
  "auth status"*) exit 0 ;;
  *blockedBy*) printf '{"url":"https://github.com/other/app/issues/%s","parent":null,"subIssues":{"nodes":[],"totalCount":0},"blockedBy":{"nodes":[],"totalCount":0},"blocking":{"nodes":[],"totalCount":0}}\\n' "$3" ;;
  "issue view"*) printf '{"number":%s,"title":"t","state":"OPEN","body":"","labels":[],"url":"https://github.com/other/app/issues/%s"}\\n' "$3" "$3" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
const env = { ...process.env, HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
const repo = path.join(dir, 'repo');
const git = (...a) => spawnSync('git', a, { cwd: repo, env, encoding: 'utf8' });
mkdirSync(repo);
git('init', '-q', '-b', 'fix/42-x');
git('remote', 'add', 'origin', 'https://github.com/acme/app.git');
mkdirSync(path.join(repo, '.issue'));

const hook = (label) => {
  const r = spawnSync(process.execPath, [path.join(tree, 'hooks/start-gate.mjs')], {
    cwd: repo, env, encoding: 'utf8',
    input: JSON.stringify({ cwd: repo, tool_name: 'Edit', tool_input: { file_path: path.join(repo, 'a.js') } }),
  });
  const decision = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecision : 'allow';
  console.log(`${label}: hook=${decision}`);
};

const cli = path.join(tree, 'skills/issue-start/scripts/issue-start.mjs');
const gate = spawnSync(process.execPath, [cli, 'gate', '42', '--repo', 'other/app'], { cwd: repo, env, encoding: 'utf8' });
console.log(`origin=acme/app, 조회 대상=other/app#42: ${gate.stdout.trim().split('\n').join(' ')}`);
console.log(`  gate 기록 존재: ${existsSync(path.join(repo, '.git/samsara/gates/42.json'))}`);
hook('다른 저장소 판정 뒤 편집');

mkdirSync(path.join(repo, '.git/samsara/gates'), { recursive: true });
writeFileSync(path.join(repo, '.git/samsara/gates/42.json'), JSON.stringify({
  schemaVersion: 1, command: 'gate', issue: 42, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [],
  checkedAt: '2026-01-01T00:00:00.000Z',
}));
hook('식별자 없는 schemaVersion 1 ready 기록');
rmSync(dir, { recursive: true, force: true });
