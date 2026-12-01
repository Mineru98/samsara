## 작업 요약

> 앞 리포트를 갱신합니다. 오케스트레이터 지시에 따라 close 완료 판정이 회차를 가르지 않던 문제(리뷰 medium)도 이 이슈에서 고쳤습니다. 최종 커밋은 `5f8b74e` 입니다.

QA cycle 2 의 V01(E01, E02)을 고쳤습니다. 끊긴 `close` 를 스케줄러 없이 다시 실행해도 이제 앞 실행의 `issue-close running` 기록이 남지 않고, 코멘트도 한 번만 달립니다.
원인은 두 가지였습니다. close 가 완료될 때 자기 기록만 닫고 같은 이슈의 앞 기록은 그대로 뒀습니다. 그리고 코멘트 중복 판정이 원격 코멘트 목록에만 기대서, `issue view` 가 코멘트를 돌려주지 않는 트래커(QA 가짜 gh)에서는 중복을 알아채지 못했습니다.
QA 하네스를 경로만 바꿔 그대로 돌렸고, 수정 전 main(`68bd973`)과 최종 커밋(`5f8b74e`)에서 같은 절차로 비교했습니다.

## 재현 비교

| 완료 기준 | 재현 절차 | 전 | 후 |
| --- | --- | --- | --- |
| ① 코멘트 1회 | `s216e-closecrash.sh` 의 `counts.txt` | `comments=2 issueCloses=1` | **`comments=1 issueCloses=1`** |
| ② Journal 정리 | 같은 샌드박스의 `issue-start operations` | `중단됨 issue-close #31 running` | **끝나지 않은 작업이 없다** |
| ② doctor | 같은 샌드박스의 `doctor --offline` | `✗ RECOVERY_REQUIRED` 1건 | **발견된 문제가 없다** |
| ② Journal 파일 | 같은 샌드박스의 Journal | `issue-close running` 과 `completed` 가 함께 남음 | **`issue-close completed` 2건** |
| ③ 스케줄러 경로 | `B/215/t26.sh` 뒤 operations·doctor | exit 0, 끝나지 않은 작업 0 | **exit 0, 끝나지 않은 작업 0** |

원본 출력은 [전](https://github.com/Mineru98/samsara/blob/main/.issue/346/evidence/before-qa2/ops-doctor.txt) / [후](https://github.com/Mineru98/samsara/blob/main/.issue/346/evidence/after-qa2/ops-doctor.txt), [s216e 전](https://github.com/Mineru98/samsara/blob/main/.issue/346/evidence/before-qa2/s216e.txt) / [후](https://github.com/Mineru98/samsara/blob/main/.issue/346/evidence/after-qa2/s216e.txt), [t26 전](https://github.com/Mineru98/samsara/blob/main/.issue/346/evidence/before-qa2/t26.txt) / [후](https://github.com/Mineru98/samsara/blob/main/.issue/346/evidence/after-qa2/t26.txt) 에 있습니다. 하네스를 어떻게 옮겼는지는 [tools-qa2/README.md](https://github.com/Mineru98/samsara/blob/main/.issue/346/evidence/tools-qa2/README.md) 에 적었습니다. 가짜 gh 는 원본 그대로 썼습니다.

## 변경 내용

- Journal 에 `checkpoint` 를 추가했습니다. running 상태를 유지한 채 이미 한 외부 변경을 기록합니다. 공통 원본 `tools/shared/issue-journal.mjs` 를 고치고 사본은 빌드로 다시 만들었습니다.
- `close` 는 코멘트를 단 직후(또는 앞 실행이 단 것을 확인한 뒤) 본문 해시를 `observedState.commentSha256` 으로 남깁니다. 재실행은 이번 회차의 issue-close 기록들에서 같은 해시를 찾고, 없으면 지금처럼 원격 코멘트와 비교합니다. 연달아 끊긴 경우와 닫힘을 확인하지 못한 복구 대기 기록에서도 해시가 이어집니다.
- `close` 가 completed 로 끝나면(이미 닫힌 경우 포함) 같은 이슈의 끝나지 않은 앞 issue-close 기록을 completed 로 닫습니다. 이슈 lock 을 쥔 상태라 그 기록의 실행자는 없습니다. 통합 검증 실패(`INTEGRATION_FAILED`) 기록은 판정 자체라 남깁니다. merge 에 있던 같은 정리 함수를 `settleEarlier` 로 일반화했고, 스케줄러가 먼저 닫아 생기는 전이 충돌은 무시합니다.
- close 는 이번 회차의 기록만 봅니다. 회차는 승인한 PR 의 첫 `pr-merge` 기록부터이고, issue-merge 밖에서 merge 해 그 기록이 없으면 승인한 브랜치가 같은 `issue-close` 기록으로 가릅니다. 그래서 이슈를 다시 열고 새 PR 을 merge 한 회차에서 close 가 코멘트 전에 죽고 이슈가 다른 경로로 닫혀도, 재실행이 지난 회차 완료 기록을 보고 `alreadyClosed` 로 끝나지 않고 코멘트를 답니다. 원격 코멘트 비교도 회차 시작 뒤에 달린 코멘트만 셉니다. 작성 시각을 모르는 코멘트는 회차를 가를 수 없어 비교에 넣습니다.
- 문서 `skills/issue-merge/references/verify-and-close.md` 의 재실행 설명을 동작에 맞췄습니다.

## 변경 파일

- `tools/shared/issue-journal.mjs` 에 `checkpoint` 를 추가했습니다. `skills/issue-merge/scripts/issue-journal.mjs`, `skills/issue-start/scripts/issue-journal.mjs` 는 빌드 사본입니다.
- `skills/issue-merge/scripts/issue-merge.mjs` 의 `cmdClose`·`settleEarlier` 를 고쳤습니다. 회차를 가리지 않던 `closedHere` 는 지우고 이번 회차 기록으로 판정합니다.
- `skills/issue-merge/scripts/issue-merge-guard.test.mjs` 에 회귀 테스트 5건을 추가했습니다. 가짜 gh 에 `hideComments` 상태를 넣어 QA 가짜처럼 코멘트를 돌려주지 않게 했고, 코멘트 작성 시각도 돌려주게 했습니다. 코멘트를 돌려주지 않는 원격, 연달아 끊긴 close, 옛 버전이 남긴 running 기록 3건은 main 코드에서 실패합니다. 다시 연 회차의 close 재실행 2건(issue-merge 로 merge, 밖에서 merge)은 각각 회차 구분 직전 커밋에서 실패합니다.
- `skills/*/contracts/issue-phase-capability-bundle-v1.json` 3개와 README 플랫폼 표는 빌드·측정 산출물입니다.

## 검증

- 전체 `node --test $(git ls-files '*.test.mjs')`(TMPDIR 은 저장소 밖 `~/.cache`)는 1063건 중 통과 1051, 실패 0, skip 12 입니다.
- `sh scripts/check-shared.sh` 는 19 sources, 71 copies match 입니다. `node scripts/build-phase-capability-bundle.mjs --check` 는 3 copies match 이고, `node scripts/platform-table.mjs --check` 는 exit 0 입니다.
- 플랫폼 표 측정 중 `tools/shared/issue-lock.test.mjs` 의 대기 시간 테스트(#301 brief waiter)가 한 번 실패했습니다. 이 파일과 lock 모듈은 diff 가 없습니다. 수정 전 main 에서도 `verify-distribution.mjs` 3회 중 1회 같은 테스트가 실패했고, 당시 부하 평균은 22~57 이었습니다. 부하에 따른 기존 흔들림으로 봤습니다(추정). 표는 실패 0 인 측정으로 다시 만들었습니다.
- 코드 리뷰는 구현과 분리된 서브에이전트가 4회 했습니다. 지적을 반영할 때마다 새 서브에이전트로 다시 받았습니다.
  - 1회차의 medium 1건(연달아 끊기면 세 번째 실행이 코멘트를 다시 담), low 2건(복구 대기 경로가 해시를 덮어씀, 앞 기록 정리 예외가 이번 기록을 running 으로 남김)을 고쳤습니다.
  - 2회차 medium(회차를 가리지 않는 완료 판정)과 3회차 medium(merge 기록이 없을 때 회차 기준점이 없음)을 고쳤습니다.
  - 최종 `5f8b74e` 기준 critical 0, high 0, medium 0, low 3 입니다([review.json](https://github.com/Mineru98/samsara/blob/main/.issue/346/evidence/review.json)).

## 남은 이슈

- (low) 코멘트 직후 `checkpoint` 쓰기가 실패하거나, 코멘트 API 와 기록 사이에 죽으면 기록에 해시가 없습니다. 이때는 원격 코멘트 비교만 남아, 코멘트를 돌려주지 않는 트래커에서는 재실행이 코멘트를 다시 달 수 있습니다.
- (low) `pr-merge` 기록이 없는 회차의 시작은 로컬 Journal 시각이고 원격 코멘트 시각은 트래커 서버 시각입니다(GitHub 는 초 단위). 같은 초 안이거나 로컬 시계가 앞서면, 위 좁은 창에서 이번 회차 코멘트를 지난 회차 것으로 보고 다시 달 수 있습니다.
- (low) 기준점이 없을 때 close 는 브랜치로 회차를 가르지만 `integrationFailure` 는 마지막 기록을 봅니다. 지난 회차에 풀리지 않은 `INTEGRATION_FAILED` 가 있으면 이번 회차의 옵션 없는 close 가 `INTEGRATION_NOT_VERIFIED` 로 멈춥니다. 막히는 쪽이라 안전하고, `--integration passed` 로 진행할 수 있습니다.
- (low) `settleEarlier` 는 회차를 가리지 않고 같은 이슈의 끝나지 않은 앞 기록을 completed 로 닫습니다(통합 검증 실패 기록 제외). 이전 `errorCode` 는 그대로 남고 close 경로에서는 `observedState` 를 덮어써 해시가 지워집니다. completed 기록은 중복 판정에 쓰지 않습니다.
- (low) 빠진 테스트입니다. "코멘트 뒤, checkpoint 전" 에 죽는 지점, 스케줄러가 `failed(INTERRUPTED)` 로 닫은 기록과 코멘트를 돌려주지 않는 트래커의 조합, `checkpoint` 가 running 이 아닌 기록을 거부하는 분기는 테스트가 없습니다.
- `t26.sh` C 단계처럼 `gh issue comment` 호출 도중에 죽이면 코멘트가 실제로 달렸는지는 원격만 압니다. t26 은 빈 본문(`/dev/null`)이라 원격 비교 대상에서 빠져 수정 전처럼 빈 코멘트가 두 번 기록됩니다. 실제 gh 는 빈 본문 코멘트를 거부합니다.
- fe-qa cycle 3 재검증은 오케스트레이터가 확인합니다.
