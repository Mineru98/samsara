// NODE_OPTIONS=--import 로 붙는다. issue-merge.mjs cleanup 실행 직전에 사용자 승인을 approve 로 기록한다(스킬 7단계의 "정리" 답).
// approve 는 gh 를 부르지 않으므로 원본 테스트의 gh 호출 단언을 건드리지 않는다.
import { appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const argv = process.argv.slice(1);
const at = argv.findIndex((a) => a.endsWith('issue-merge.mjs'));
if (at >= 0 && argv[at + 1] === 'cleanup' && !argv.includes('--dry-run')) {
  const rest = argv.slice(at + 2);
  const opt = (name) => (rest.includes(name) ? [name, rest[rest.indexOf(name) + 1]] : []);
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const approved = spawnSync(process.execPath, [argv[at], 'approve', '--operation', 'worktree-cleanup', ...opt('--worktree'), ...opt('--branch')], { env, encoding: 'utf8' });
  if (process.env.APPROVE_PRELOAD_LOG) {
    appendFileSync(process.env.APPROVE_PRELOAD_LOG, `${JSON.stringify({ cleanup: rest, approveExit: approved.status })}\n`);
  }
}
