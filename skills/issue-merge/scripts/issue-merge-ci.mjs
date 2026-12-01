/**
 * issue-merge-ci.mjs — PR check 결과를 merge 판정으로 바꾼다.
 *
 *   ci [--set none|present]   이 저장소의 CI 유무 설정을 보여주거나 기록한다
 *
 * 설정은 저장소 설정(projectSettingsPath)의 `merge.noCi` 다.
 *   true   CI 없음 — check 0개는 "검사 없음" 이라 막지 않는다
 *   false  CI 있음 — check 0개는 CI 가 돌지 않은 것이라 보류한다
 *   없음   미정(기본값) — check 0개를 만나면 한 번 묻는다
 */
import { fail, projectSettingsPath, readProjectSettings, repoRoot, writeProjectSettings } from './issue-common.mjs';
import { redact } from './issue-redact.mjs';

const SET_VALUES = { none: true, present: false };

/**
 * pass        모든 check 통과
 * no-checks   check 0개 + CI 없음 설정. base-tree 누적 검증과 이슈 증거가 merge 근거다
 * ask         check 0개 + 설정 미정. 한 번 묻는다
 * hold        실패·진행 중·조회 실패, 또는 CI 가 있어야 하는데 check 0개
 */
export function ciGate(checks, noCi) {
  if (checks === 'pass') return 'pass';
  if (checks !== 'none') return 'hold';
  if (noCi === true) return 'no-checks';
  if (noCi === false) return 'hold';
  return 'ask';
}

export function readNoCi(root) {
  const value = readProjectSettings(root).merge?.noCi;
  return typeof value === 'boolean' ? value : null;
}

export function cmdCi(args) {
  const root = repoRoot();
  if (args.set !== undefined) {
    if (!Object.hasOwn(SET_VALUES, args.set)) {
      console.error(`✗ --set 은 none 또는 present 다: ${redact(args.set)}\n\n사용법: node issue-merge.mjs ci [--set none|present]`);
      process.exit(2);
    }
    if (!writeProjectSettings(root, { merge: { noCi: SET_VALUES[args.set] } })) {
      fail(`${projectSettingsPath(root)} 에 기록하지 못했다.`);
    }
  }
  console.log(JSON.stringify({ noCi: readNoCi(root) }, null, 2));
}
