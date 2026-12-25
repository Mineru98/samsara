## 작업 요약

`issue-merge` 가 끝나면 메인 체크아웃, Parent, 밖에서 merge 된 이슈의 상태를 실제와 맞추는 명령 세 개를 추가했습니다. `merge`·`close` 와 따로 실행하므로 여기서 실패해도 이미 끝난 결과는 그대로 보고됩니다.

| 명령 | 하는 일 |
| --- | --- |
| `sync-base` | 메인 체크아웃의 기본 브랜치를 최신화합니다. 기존 `sync-base` 판정을 그대로 쓰고, 받아올 내용과 다른 미커밋 변경이 있거나 다른 브랜치면 바꾸지 않고 사유를 냅니다 |
| `close-parents <닫은 번호>...` | 하위 이슈가 모두 닫혔고 본문에 체크 안 된 항목이 없는 Parent 를 위로 올라가며 닫습니다. 조회하지 못하면 닫지 않습니다 |
| `external-merged [<번호>...]` | 밖에서 merge 됐는데 열려 있는 이슈를 목록으로 보여 줍니다. `--close <이슈>:<PR>` 로 확인받은 것만 닫습니다 |

## 전후 비교

임시 저장소와 가짜 gh 로 같은 시나리오를 돌렸습니다. 실제 이슈는 바꾸지 않았습니다.

| 지표 | 전 | 후 |
| --- | --- | --- |
| 메인 체크아웃이 뒤처진 커밋 | 2 | **0** |
| 하위 이슈가 모두 닫히고 기준을 다 체크한 Parent | OPEN, status:open | **CLOSED, status:close** |
| 완료 기준이 남은 상위 Parent | OPEN, 사유 없음 | OPEN, **남은 기준을 표시** |
| 웹에서 merge 된 이슈 | OPEN, status:review | **CLOSED, status:close** |

밖에서 merge 된 이슈에는 PR 번호, merge 커밋, 통합 검증을 거치지 않았다는 사실을 코멘트로 남깁니다. 원본은 `.issue/619/evidence/` 의 `before/scenario.txt`, `after/scenario.txt`, `scenario.mjs` 입니다.

## 함께 고친 것

- `close` 가 닫힘을 확인하지 못했을 때는 `--until` 진행 범위 기록을 지우지 않습니다.
- 공유 `syncBaseCheckout` 은 받아올 내용과 같은 파일을 먼저 치운 뒤 최신화합니다. 최신화에 실패하면 그 파일이 치워진 채 남던 문제를 고쳐, 내용·권한·링크를 되돌립니다. issue-start 와 issue-end 의 `sync-base` 에도 적용됩니다.

## 변경 파일

- `skills/issue-merge/scripts/issue-merge-wrapup.mjs` (신규), `issue-merge.mjs`, `issue-merge-sweep.mjs`
- `tools/shared/issue-common.mjs` 와 생성된 사본 5개, capability bundle 3개
- `skills/issue-merge/SKILL.md`, `references/verify-and-close.md` 5.1절, `inventory.md`, `ask.md`, `docs/operations.md`, `docs/security.md`
- 테스트: `issue-merge-wrapup.test.mjs` (신규 18건), `issue-merge-guard.test.mjs`, `scripts/cli-usage.test.mjs`

## 검증

- 마지막 코드 `ba4ae824` 로 `scripts/release-check.sh` 전체를 돌렸습니다. 테스트 3,311건 중 통과 3,309, 실패 0, 건너뜀 2(pwsh 없음)이고 배포본 검사는 통과 12, 실패 0입니다.
- 실패한 항목은 `platform-table` 하나입니다. `docs/platforms.md` 의 측정값이 낡은 것이며 릴리즈 PR 에서 갱신합니다.
- 독립 코드 리뷰: critical 0, high 0, medium 0, low 4. 앞선 리뷰에서 나온 medium 은 모두 고쳤습니다.
- 실제 저장소에서는 읽기 전용 명령만 돌렸습니다. 실제 이슈를 닫아 본 적은 없습니다.

## 남은 이슈

- PR 과 이슈는 브랜치 이름의 번호로만 잇습니다. 본문에만 이슈 번호가 있는 PR 은 목록에 나오지 않습니다.
- issue-merge 가 merge 했는지는 이 clone 의 기록으로 봅니다. 다른 clone 에서 merge 했거나 기록이 정리됐거나 `MERGE_FAILED` 로 끝났으면 막지 못합니다. `external-merged` 는 닫기 전에 사람이 확인하지만, `close-parents` 는 확인 없이 닫습니다.
- `close-parents` 는 Parent 자신의 열린 PR 을 보지 않습니다.
- `sync-base` 는 받아올 커밋과 경로가 겹치는 gitignore 대상 파일을 덮어씁니다. 전부터 있던 동작입니다.
- (low) `## 완료 기준 (p95 200ms 이하)` 처럼 기준을 제목에만 적고 아래를 비워 두면 남은 기준으로 보지 못해 Parent 를 닫을 수 있습니다. 체크박스와 섞어 적은 일반 글머리도 세지 않습니다.
- (low) 체크박스가 더 깊은 제목 아래에만 있으면 모두 체크했어도 Parent 를 남길 수 있습니다.
- (low) 완료 기준 제목 아래의 `- [ ] #12` 는 연결된 하위 이슈여도 남은 것으로 셉니다. `verify-and-close.md` 에는 이 예외가 적혀 있지 않습니다.
- (low) 제목 줄에 공백이 수천 개 이어지면 본문 판정이 수 초 이상 걸립니다.
