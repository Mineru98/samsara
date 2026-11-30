import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const skills = path.resolve(process.argv[2], 'skills');
const FAKE_GH = `#!/bin/sh
case "$1 $2" in
  "pr view") printf '%s\\n' '{"headRefName":"docs/999-x","headRefOid":"${'a'.repeat(40)}","title":"PR","body":"","commits":[]}' ;;
esac
exit 0
`;

function scenario(name, files) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'probe-'));
  const repo = path.join(tmp, 'repo'); const bin = path.join(tmp, 'bin'); const home = path.join(tmp, 'home');
  mkdirSync(repo); mkdirSync(bin); mkdirSync(home);
  writeFileSync(path.join(bin, 'gh'), FAKE_GH, { mode: 0o755 });
  const g = (a) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' });
  g(['init', '-q', '-b', 'main']);
  g(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  g(['switch', '-q', '-c', 'docs/999-x']);
  for (const f of files) {
    const p = path.join(repo, '.issue', '999', 'evidence', f);
    mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, 'x\n');
  }
  const env = { ...process.env, HOME: home, PATH: bin + path.delimiter + process.env.PATH };
  delete env.ISSUE_ONTOLOGY_ROOT;
  const run = (script, args) => spawnSync(process.execPath, [path.join(skills, script), ...args], { cwd: repo, env, encoding: 'utf8' });
  const ctx = run('issue-end/scripts/issue-end.mjs', ['context']);
  let complete = '?';
  try { complete = JSON.parse(ctx.stdout).evidenceComplete; } catch { complete = `parse-fail(exit ${ctx.status})`; }
  const guard = run('issue-end/scripts/issue-end.mjs', ['ontology-guard']);
  const merge = run('issue-merge/scripts/issue-merge.mjs', ['merge', '--pr', '42', '--head', 'a'.repeat(40)]);
  const mergeOk = !/온톨로지 guard 실패/.test(merge.stderr);
  console.log(`| ${name} | ${files.join(', ')} | ${complete} | ${guard.status === 0 ? 'pass' : 'block'} | ${mergeOk ? 'pass' : 'block'} |`);
}

console.log('| 시나리오 | 증거 파일 | context evidenceComplete | end ontology-guard | merge guard |');
console.log('| --- | --- | --- | --- | --- |');
scenario('리포트만', ['comment.md']);
scenario('pr-comment 만', ['pr-comment.md']);
scenario('before 하나', ['before/state.txt', 'comment.md']);
scenario('before+after', ['before/state.txt', 'after/state.txt', 'comment.md']);
