## 작업 요약

자동 오케스트레이터용 phase API(`issue-merge-phase.mjs`)가 [#185](https://github.com/Mineru98/samsara/issues/185) 의 대화형 흐름과 같은 조건에서 해소 push 와 닫힌 이슈 워크트리 정리를 승인 없이 제안합니다. 조건이 하나라도 빠지면 예전처럼 `approval-required` 입니다. 새 필드를 넣지 않은 기존 요청은 응답이 바뀌지 않습니다.

화면이 없는 CLI·계약 변경이라 캡처 대신 같은 phase 요청 9개에 대한 실제 응답을 텍스트 증거로 남겼습니다.

## 변경 전후

| 요청 | 전 | 후 |
| --- | --- | --- |
| [A] push, 자동 판정 필드 없음 | `approval-required` | `approval-required` (그대로) |
| [B] push, `autoProceed` + critic PASS + 경로 결정 0 | 모르는 필드로 거부 (exit 2) | `EFFECT_PROPOSED`, `local-idempotent`, approvalId 없음 |
| [C] push, warnings 1 | 거부 (exit 2) | `approval-required` |
| [D] push, 경로 결정 1 | 거부 (exit 2) | `approval-required` |
| [E] push, `autoProceed: false` | 거부 (exit 2) | `approval-required` |
| [F] cleanup, 자동 판정 필드 없음 | `approval-required` | `approval-required` (그대로) |
| [G] cleanup, `autoProceed` + `cleanupAuto` | 거부 (exit 2) | `EFFECT_PROPOSED`, `local-idempotent`, approvalId 없음 |
| [H] cleanup, `cleanupAuto: false` | 거부 (exit 2) | `approval-required` |
| [I] 자동 정리 뒤 `worktreeRemoved: true` | 거부 (exit 2) | `complete` |

원본: `.issue/191/evidence/before/phase-probe.txt`, `.issue/191/evidence/after/phase-probe.txt`, `.issue/191/evidence/after/verify.txt`

자동 조건:

- 해소 push: `autoProceed: true`, `criticVerdict: proceed`, `criticBlocking`·`criticWarnings`·`pathDecisions` 가 모두 0. argv 는 그대로 `resolve --continue --push` 이고 force 가 없어서, fast-forward 가 아니면 원격이 거부합니다.
- 정리: `autoProceed: true` 와 `cleanupAuto: true`(`cleanup --dry-run` 의 `auto`). 통합 검증·이슈 닫힘·경로 검증 게이트는 그대로 거칩니다.

## 변경 파일

- `skills/issue-merge/scripts/issue-merge-phase.mjs`: 새 data 필드 5개, push·cleanup 의 자동/승인 분기.
- `skills/issue-merge/contracts/issue-merge-phase-api-v1.json`: `autoProceed`, `cleanupAuto`, `criticBlocking`, `criticWarnings`, `pathDecisions`.
- `skills/*/contracts/issue-phase-capability-bundle-v1.json`: `resolve-review`·`close-cleanup` 에 `local-idempotent` 효과 추가, 해시 재생성.
- `skills/issue-merge/SKILL.md`: 기계 단계 API 절에 자동 조건 한 문장.
- `skills/issue-merge/scripts/issue-merge-phase-auto.test.mjs` (신규): 자동/승인 분기 테스트 7개.

## 검증

- `node --test skills/issue-merge/scripts/issue-merge-phase-auto.test.mjs`: 7/7 통과.
- `node --test skills/*/scripts/*.test.mjs`: 156/156 통과. `skills/issue-merge/scripts/*.test.mjs scripts/*.test.mjs`: 82/82 통과(변경 전 기준선은 75/75).
- `node scripts/build-phase-capability-bundle.mjs --check`: closure 43/43 일치, 3벌 일치. `sh scripts/check-shared.sh`: 4벌 일치.
- 코드 리뷰(issue-review, 구현 세션과 분리된 서브에이전트): critical 0 / high 0 / medium 1 / low 3.

## 남은 이슈

- (medium) 자동 해소 push 의 분류가 `local-idempotent` 입니다. 실제로는 원격을 바꾸는 push 입니다. 계약에서 승인 없는 분류로 실제로 쓰이는 것이 이것뿐이라 골랐습니다. 원격용 분류를 따로 두거나 분류의 의미를 문서화할지는 별도로 정할 일입니다.
- (low) 자동 정리는 호출자가 넘긴 `cleanupAuto`·`autoProceed` 불리언을 믿고, dry-run 판정이 바로 그 워크트리에 대한 것인지 묶어 확인하지 않습니다. 경로·레지스트리 검증과 force 없는 `worktree remove` 가 피해 범위를 막아 줍니다.
- (low) `DATA_KEYS` 에서 `pathDecisions` 의 위치가 알파벳 순서를 벗어나 있습니다.
- (low) 승인 분기 테스트에 `criticBlocking` 누락 경우가 없고, 자동 정리가 경로 검증을 건너뛰지 않는지 보는 테스트도 없습니다.
