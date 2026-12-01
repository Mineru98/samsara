## 작업 요약

QA cycle 2 의 V01(E01, E02)을 고쳤습니다. 끊긴 `close` 를 스케줄러 없이 다시 실행해도 이제 앞 실행의 `issue-close running` 기록이 남지 않고, 코멘트도 한 번만 달립니다.
원인은 두 가지였습니다. close 가 완료될 때 자기 기록만 닫고 같은 이슈의 앞 기록은 그대로 뒀습니다. 그리고 코멘트 중복 판정이 원격 코멘트 목록에만 기대서, `issue view` 가 코멘트를 돌려주지 않는 트래커(QA 가짜 gh)에서는 중복을 알아채지 못했습니다.
QA 하네스를 경로만 바꿔 그대로 돌렸고, 수정 전 main(`68bd973`)과 최종 커밋(`d6eefb8`)에서 같은 절차로 비교했습니다.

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
- 문서 `skills/issue-merge/references/verify-and-close.md` 의 재실행 설명을 동작에 맞췄습니다.

## 변경 파일

- `tools/shared/issue-journal.mjs` 에 `checkpoint` 를 추가했습니다. `skills/issue-merge/scripts/issue-journal.mjs`, `skills/issue-start/scripts/issue-journal.mjs` 는 빌드 사본입니다.
- `skills/issue-merge/scripts/issue-merge.mjs` 의 `cmdClose`·`closedHere`·`settleEarlier` 를 고쳤습니다.
- `skills/issue-merge/scripts/issue-merge-guard.test.mjs` 에 회귀 테스트 3건을 추가했습니다. 가짜 gh 에 `hideComments` 상태를 넣어 QA 가짜처럼 코멘트를 돌려주지 않게 했습니다. 3건 모두 고치기 전 코드에서 실패하는 것을 확인했습니다.
- `skills/*/contracts/issue-phase-capability-bundle-v1.json` 3개와 README 플랫폼 표는 빌드·측정 산출물입니다.

## 검증

- 전체 `node --test $(git ls-files '*.test.mjs')`(TMPDIR 은 저장소 밖 `~/.cache`)는 1061건 중 통과 1049, 실패 0, skip 12 입니다.
- `sh scripts/check-shared.sh` 는 19 sources, 71 copies match 입니다. `node scripts/build-phase-capability-bundle.mjs --check` 는 3 copies match 이고, `node scripts/platform-table.mjs --check` 는 exit 0 입니다.
- 플랫폼 표 측정 중 `tools/shared/issue-lock.test.mjs` 의 대기 시간 테스트(#301 brief waiter)가 한 번 실패했습니다. 이 파일과 lock 모듈은 diff 가 없습니다. 수정 전 main 에서도 `verify-distribution.mjs` 3회 중 1회 같은 테스트가 실패했고, 당시 부하 평균은 22~57 이었습니다. 부하에 따른 기존 흔들림으로 봤습니다(추정). 표는 실패 0 인 측정으로 다시 만들었습니다.
- 코드 리뷰는 구현과 분리된 서브에이전트가 2회 했습니다. 1회차의 medium 1건(연달아 끊기면 세 번째 실행이 코멘트를 다시 담), low 2건(복구 대기 경로가 해시를 덮어씀, 앞 기록 정리 예외가 이번 기록을 running 으로 남김)을 고쳤습니다. 최종 `d6eefb8` 기준 critical 0, high 0, medium 1, low 3 입니다([review.json](https://github.com/Mineru98/samsara/blob/main/.issue/346/evidence/review.json)).

## 남은 이슈

- (medium, 이번 변경 전부터 있음) `closedHere` 는 회차를 가리지 않습니다. 이슈를 다시 열고 새 PR 을 merge 한 회차에서 close 가 코멘트 전에 죽고, 그 사이 이슈가 다른 경로로 닫히면 재실행이 지난 회차의 완료 기록을 보고 `alreadyClosed` 로 끝나 코멘트를 달지 않습니다. 전에는 끊긴 기록이 running 으로 남아 doctor 가 드러냈지만, 이제 그 기록도 completed 로 닫혀 조용해집니다. 완료 판정을 pr-merge 기록 기준 회차로 좁히면 됩니다. V01 범위 밖이라 이번에는 고치지 않았습니다.
- (low) `settleEarlier` 로 닫힌 기록은 이전 `errorCode`(예 `CLOSE_FAILED`)를 그대로 두고 close 경로에서는 `observedState` 를 덮어써 해시가 지워집니다. completed 기록은 중복 판정에 영향이 없습니다.
- (low) 코멘트 직후 `checkpoint` 쓰기가 실패하면 기록이 해시 없이 interrupted 로 남습니다. 코멘트를 돌려주지 않는 트래커에서는 재실행이 코멘트를 다시 달 수 있습니다. 코멘트 API 와 기록 사이에 죽는 경우도 같습니다.
- (low) 빠진 테스트입니다. 다시 연 회차의 close 재실행, 스케줄러가 `failed(INTERRUPTED)` 로 닫은 기록과 코멘트를 돌려주지 않는 트래커의 조합, `checkpoint` 가 running 이 아닌 기록을 거부하는 분기는 테스트가 없습니다.
- `t26.sh` C 단계처럼 `gh issue comment` 호출 도중에 죽이면 코멘트가 실제로 달렸는지는 원격만 압니다. t26 은 빈 본문(`/dev/null`)이라 원격 비교 대상에서 빠져 수정 전처럼 빈 코멘트가 두 번 기록됩니다. 실제 gh 는 빈 본문 코멘트를 거부합니다.
- fe-qa cycle 3 재검증은 오케스트레이터가 확인합니다.
