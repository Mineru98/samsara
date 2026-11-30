// usage: node repro.mjs <path/to/handle.sh>
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(process.argv[2]);
const AGENT = 'merge-64-66';
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();

const root = mkdtempSync(path.join(tmpdir(), 'repro-276-'));
const bin = path.join(root, 'bin');
const repo = path.join(root, 'repo');
mkdirSync(bin); mkdirSync(repo);
writeFileSync(path.join(bin, 'herdr'), `#!/usr/bin/env bash
case "$1 $2" in
  "agent get") printf '{"result":{"agent":{"agent_status":"blocked"}}}';;
  "agent read") cat "$STUB_FIX/screen.txt";;
  "agent send-keys") echo "$*" >> "$STUB_FIX/keys.log";;
esac
`, { mode: 0o755 });
writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env bash
n=$3; q=
while [ $# -gt 0 ]; do case "$1" in -q|--jq) q=$2; shift;; esac; shift; done
f="$STUB_FIX/pr-$n.json"; [ -f "$f" ] || exit 1
jq -r "$q" "$f"
`, { mode: 0o755 });
git(repo, 'init', '-q', '-b', 'main');
git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base');
const rows = [];
for (const [issue, pr] of [[64, 101], [66, 102]]) {
  const wt = path.join(root, `wt${issue}`);
  git(repo, 'worktree', 'add', '-q', '-b', `feat/${issue}-x`, wt);
  git(wt, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', `w${issue}`);
  const sha = git(wt, 'rev-parse', 'HEAD');
  writeFileSync(path.join(root, `pr-${pr}.json`), JSON.stringify({ headRefOid: sha, headRefName: `feat/${issue}-x`, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }));
  rows.push(`MERGE-BATCH pr=#${pr} head=${sha.slice(0, 7)} preflight=clean ci=success critic=proceed`);
}
const block = [...rows, 'MERGE-BATCH integration=4/4'];
const question = ' issue-merge 6단계(merge · 통합 테스트)입니다. 위 표의 head 로 2개를 순서대로 merge 할까요?';
const options = ['', '❯ 1. 전부 승인 (권장)', '  2. 일부만 승인', '  3. 중단'];
const oldOptions = options.map((l) => l.replace('❯', ' '));

const screens = {
  '정상: 블록 바로 뒤 질문': [...block, question, ...options],
  '재질문: 이전 블록·질문이 남고 새 질문 앞에 블록 없음': [...block, question, ...oldOptions, '⏺ User answered: 2. 일부만 승인', '⏺ #102 를 다시 확인했습니다.', question, ...options],
  '재질문: 이전 질문은 스크롤로 사라지고 이전 블록만 남음': [...block, '', '⏺ #102 를 다시 확인했습니다.', question, ...options],
  '질문 뒤에 MERGE-BATCH 줄': [question, ...options, ...block],
};
for (const [name, lines] of Object.entries(screens)) {
  writeFileSync(path.join(root, 'screen.txt'), lines.join('\n'));
  rmSync(path.join(root, 'keys.log'), { force: true });
  const r = spawnSync('bash', [SCRIPT, AGENT], { cwd: repo, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_FIX: root } });
  console.log(`${name}\n  → ${r.stdout.split('\n')[0]}`);
}
rmSync(root, { recursive: true, force: true });
