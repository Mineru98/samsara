## 작업 요약

herdr-orch 가 merge 후보를 매번 새로 계산하고, 중단되면 어디서 이어야 할지 잃던 문제를 고쳤습니다.
`merge-candidates.py` 의 MERGE·HOLD·EXCLUDE 규칙을 `issue-merge candidates` 로 옮기고(ADR-013), 그 위에 저장소·base 별 영속 scheduler `issue-merge schedule` 을 올렸습니다.
새 merge 엔진은 없습니다. 실행과 승인은 기존 `issue-merge merge`·`close`·`approve`(#206) 가 하고, 실행 상태는 Journal(#203)과 실제 PR 상태에서 계산합니다.

## 변경 전후 (재현)

같은 재현 스크립트(`.issue/215/evidence/repro-215.mjs`)를 임시 저장소, 가짜 gh, 실패 주입 git 으로 돌렸습니다.

| 시나리오 | 전 (`merge-candidates.py`) | 후 (`issue-merge candidates`) |
| --- | --- | --- |
| T59 `gh pr list` 실패 | exit 0, PR 행 없음, `action=none` | **exit 2** `GH_QUERY_FAILED` |
| T59 `gh issue list` 실패 | exit 0, 모든 PR EXCLUDE | **exit 2** `GH_QUERY_FAILED` |
| R-03 `git worktree list` 실패, 미push 커밋 있음 | **MERGE**, `action=merge` | HOLD `워크트리 목록을 조회하지 못함` |
| R-03 `git rev-parse` 실패, 미push 커밋 있음 | **MERGE**, `action=merge` | HOLD `워크트리 HEAD 를 조회하지 못함` |
| R-04 check 0개, `merge.noCi` 미정 | **MERGE**, `action=merge` | HOLD `check 0개, merge.noCi 미정` (`ciGate` 와 같은 판정) |

원본은 [before/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/215/evidence/before/repro.txt), [after/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/215/evidence/after/repro.txt) 입니다.

## 완료 기준 대응

| 기준 | 확인 |
| --- | --- |
| T25 같은 scheduler 동시 실행에도 같은 PR 은 한 번만 merge 단계 | 세 프로세스가 동시에 `schedule --claim`. `claimed` 합이 `[1]` 하나, 나머지는 `wait`. 항목도 하나 |
| T26 merging 중 프로세스 kill 뒤 재실행 | 이슈 lock 을 쥐고 Journal 을 running 으로 둔 프로세스를 SIGKILL. 재실행이 lock 회수로 죽음을 확인하고 `gh pr view` 로 상태를 조회. 열려 있으면 `awaiting-approval` 로 두고 `release` 뒤 재시도 1회로 다시 넘김 |
| T26·T55 merging·verifying 중 kill, 원격은 merge 됨 | `verifying` 으로 잇고 `resume` 에 `issue-merge close --issue 1`. close 도중 kill 하면 같은 resume 을 다시 내고, 이슈가 닫히면 `completed` |
| 대기 PR 의 새 commit 재평가, 기존 승인 미사용 | `approve` 로 기록한 승인이 `approvalReference` 에 잡힌 뒤 새 commit 이 오면 `discovered` 로 다시 판정, 보류·재시도 초기화, `approvalReference: null` |
| T59 gh 조회 실패는 오류 | `candidates`·`schedule` 모두 exit 2. scheduler 는 저장 파일을 바꾸지 않음. 선행 이슈·PR 상태 조회 실패도 `errors` 와 exit 2, 그 실행은 claim 하지 않음 |
| 기존 판정 불변 | 20행 parity 시나리오(맡지 않음·번호 없음·base·draft·충돌·check 실패·status·증거·live·닫힌 이슈·dirty·작업 파일·미push·check 0개+noCi·overlap·PR 없는 워크트리)를 옛 Python 분류기와 새 분류기에 같은 입력으로 돌려 판정·사유·overlap·action 이 같음. [after/parity-old-python.txt](https://github.com/Mineru98/samsara/blob/main/.issue/215/evidence/after/parity-old-python.txt), [after/parity-new-node.txt](https://github.com/Mineru98/samsara/blob/main/.issue/215/evidence/after/parity-new-node.txt) |
| R-03 / R-04 (기준선 Risk 매핑) | 위 재현 표. 판정 규칙은 `ciGate` 한 곳(13 Phase 2 "판정 규칙이 한 곳에 있다") |

## 설계 결정

- 저장 위치는 `<git-common-dir>/samsara/scheduler/<base 해시>.json` 입니다. PR 번호가 키라 같은 PR 은 한 항목뿐입니다. 쓰기는 `repository` lock 아래 임시 파일 → fsync → rename 입니다. watchdog(`.issue/watchdog/`)과 정본이 겹치지 않습니다(통합은 #257).
- 상태 15개와 전이표는 `issue-merge-scheduler.mjs` 의 `TRANSITIONS` 하나입니다. scheduler 가 저장하는 것은 대기 상태(`discovered`·`waiting`·`blocked`·`ready`)와 넘김 상태(`analyzing`~`awaiting-approval`), `failed`·`cancelled` 입니다. `merging`·`verifying`·`completed`·`recovery-required` 는 매 실행 Journal 의 `pr-merge`·`issue-close` 작업과 원격 PR·이슈 상태에서 다시 계산합니다. 원격이 정본입니다(ADR-014).
- 실행이 살아 있는지는 그 이슈 lock 으로 봅니다. lock 을 쥔 프로세스가 죽었으면 lock 이 회수되고, 그 작업은 끊긴 것으로 보고 원격을 조회합니다.
- 19.3 필드 중 `schemaVersion`, `schedulerEntryId`, `repositoryId`, `issueId`, `prNumber`, `branch`, `baseBranch`, `expectedHeadSha`, `dependencyIds`, `status`, `retryCount`, `operationId`, `holdReason`, `approvalReference` 를 씁니다. base·checks·본문 digest 와 onto 는 승인 레코드(#206)가 이미 갖고 있어 `approvalReference` 로 가리킵니다. `priority` 는 쓰지 않고 순서는 선행 이슈 위상 정렬입니다.
- 넘긴 항목은 `schedule release` 로만 되돌립니다. 이 규칙이 동시 실행의 중복 dispatch 를 막습니다. merge 가 실패·중단돼도 sync 는 claim 을 풀지 않습니다. 재시도 상한은 3회이고, 넘으면 `failed` 로 멈춥니다. 새 commit 이 오면 다시 판정합니다.
- HOLD 유지: `schedule hold --reason` 으로 남긴 보류는 새 commit 전까지 MERGE 판정이어도 `waiting` 입니다. 기존 SKILL 에서 사람이 손으로 하던 "이전 회차 보류 PR 제외" 를 대신합니다.
- 다른 오케스트레이터가 맡은 PR 은 등록·취소·dispatch·release 하지 않습니다(`--owned`).
- 순서의 최종 결정은 그대로 issue-merge 계획과 일괄 승인입니다. scheduler 의 `merge_issues` 는 제안입니다.

## 변경 파일

- `skills/issue-merge/scripts/issue-merge-candidates.mjs`: Python 분류 규칙 이관, T59·R-03·R-04
- `skills/issue-merge/scripts/issue-merge-scheduler.mjs`: 영속 scheduler (`schedule`, `hold`, `mark`, `release`)
- `skills/issue-merge/scripts/issue-merge-scheduler.test.mjs`: 29건
- `skills/issue-merge/scripts/issue-merge.mjs`: `candidates`·`schedule` 하위 명령, 오류 exit 2
- `skills/herdr-orch/SKILL.md`, `skills/herdr-orch/references/codex.md`: 5·6절을 `schedule` 로 교체
- `skills/herdr-orch/scripts/merge-candidates.py`: 삭제(호출부 이관 뒤)
- `scripts/issue-number-inference.test.mjs`: 이슈 번호 판정기가 둘로 줄어 Python 경로 제거
- `skills/*/contracts/issue-phase-capability-bundle-v1.json`: 빌드 재생성

## 검증

- 전체 테스트 554건 통과(착수 전 기준선 204건은 issue-merge·scripts·herdr-orch 범위). [after/full-suite.txt](https://github.com/Mineru98/samsara/blob/main/.issue/215/evidence/after/full-suite.txt), [after/scheduler-tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/215/evidence/after/scheduler-tests.txt)
- `scripts/check-shared.sh` 50개 사본 일치, `build-phase-capability-bundle.mjs --check` 76/76 일치
- 구현과 분리된 코드 리뷰를 8회 돌렸습니다. 1~7차에서 나온 high 9건·medium 11건은 모두 이 이슈에서 고치고 회귀 테스트를 붙였습니다(선행 보류 전파, recovery 고착, 새 commit 경로, 오케스트레이터 격리, 재시도 이중 계산, 전이 오류로 인한 sync 정지, claim 유실, 지난 회차 close 기록). 최종 8차는 지적 0건입니다.
- 증거는 화면 변경이 없어 캡처 대신 명령 출력입니다.

## 남은 이슈

완료 기준과 무관한 개선입니다. 이 이슈의 결함은 아닙니다.

- 끝난 항목(`completed`·`cancelled`)은 저장 파일에서 지우지 않습니다. 정리 기준은 #217 doctor 와 함께 정하는 편이 맞습니다.
- 이슈 조회는 옛 스크립트와 같은 `gh issue list --limit 500` 입니다. 이슈가 500개를 넘으면 오래된 이슈가 목록 밖으로 빠질 수 있습니다.
- close 가 `recovery-required` 로 남은 뒤 사람이 GitHub 에서 이슈를 직접 닫으면, 새 close 작업이 끝날 때까지 항목이 `recovery-required` 로 보입니다. dispatch 는 막지 않습니다.
- 실행 상태 조회(`gh pr view`)와 lock 확인이 저장소 lock 안에서 돌아, gh 가 매우 느리면 동시에 부른 `hold`·`mark`·`release` 가 60초 대기 뒤 실패할 수 있습니다.
- lock 소유자를 확인할 수 없는 경우(`LOCK_OWNER_UNKNOWN`)는 살아 있는 것으로 봅니다(안전한 쪽).
