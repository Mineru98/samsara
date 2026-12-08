/**
 * 외부 명령 실행기. gh 호출에 시간 상한을 걸고, 시간 초과된 gh 쓰기는 결과 불확실로 돌려준다.
 * issue-common 을 싣지 않는 스킬(issue-version)도 같은 규칙을 쓰도록 따로 둔다.
 * gh·git 오류 문장은 토큰을 실을 수 있어서 err 는 여기서 가린 뒤 돌려준다. 호출부가 출력·기록·JSON 어디에 써도 같다.
 */
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { redact } from './issue-redact.mjs';

/** 응답 없는 gh 가 명령 전체를 붙잡지 않게 하는 상한. SAMSARA_GH_TIMEOUT_MS 로 바꾼다. */
export const GH_TIMEOUT_MS = Number(process.env.SAMSARA_GH_TIMEOUT_MS) > 0 ? Number(process.env.SAMSARA_GH_TIMEOUT_MS) : 60_000;

const GH_WRITE_COMMANDS = new Set([
  'issue create', 'issue comment', 'issue edit', 'issue close', 'issue reopen', 'issue delete', 'issue transfer',
  'pr create', 'pr merge', 'pr edit', 'pr comment', 'pr close', 'pr reopen', 'pr ready', 'pr review',
  'issue lock', 'issue unlock', 'issue pin', 'issue unpin', 'pr lock', 'pr unlock', 'pr update-branch',
  'label create', 'label edit', 'label delete', 'label clone', 'release create', 'release edit', 'release delete',
  'release upload', 'attach upload',
]);

/** 서버 상태를 바꾸는 gh 호출인가. 시간 초과 때 결과가 불확실한지 가르는 데만 쓴다. */
export function isGhWrite(args) {
  if (GH_WRITE_COMMANDS.has(args.slice(0, 2).join(' '))) return true;
  if (args[0] !== 'api') return false;
  const method = args.reduce((found, a, i) => found
    ?? a.match(/^(?:-X|--method=)(.+)$/)?.[1]
    ?? (a === '-X' || a === '--method' ? args[i + 1] : undefined), undefined);
  if (method !== undefined) return String(method).toUpperCase() !== 'GET';
  // graphql 은 질의가 파일·stdin 으로 오면 내용을 볼 수 없다. 쓰기로 보고 불확실을 알리는 편이 안전하다.
  if (args.includes('graphql')) return !args.some((a) => /^query=\s*(query\b|\{)/.test(a));
  return args.some((a) => /^(-f|-F|--field|--raw-field|--input)(=|$)/.test(a));
}

export function run(cmd, args, opts = {}) {
  const timeout = opts.timeout ?? (cmd === 'gh' ? GH_TIMEOUT_MS : undefined);
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts, timeout });
  if (r.error?.code === 'ETIMEDOUT') {
    const what = `${cmd} ${args.slice(0, 2).join(' ')} 가 ${timeout / 1000}초 안에 응답하지 않았다.`;
    // 쓰기는 서버에서 이미 처리됐을 수 있다. 실패로 단정하거나 자동으로 다시 보내면 중복이 생긴다.
    if (cmd === 'gh' && isGhWrite(args)) {
      return {
        code: 124, out: '', timedOut: true, uncertain: true,
        err: `TIMEOUT_UNCERTAIN: ${what} 서버에서 이미 처리됐을 수 있어 결과가 불확실하다. 자동으로 다시 시도하지 않았다. 다시 실행하기 전에 실제 상태를 먼저 확인한다.`,
      };
    }
    return { code: 124, out: '', timedOut: true, uncertain: false, err: `TIMEOUT: ${what}` };
  }
  return { code: r.status ?? 1, out: (r.stdout || '').trim(), err: redact((r.stderr || '').trim()), missing: r.error?.code === 'ENOENT' };
}
