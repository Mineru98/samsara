## 작업 요약 (갱신)

첫 리포트 뒤 오케스트레이터 요청으로 같은 충돌 해소 push 흐름의 결함 하나를 더 고쳤습니다. `--continue` 로 merge 를 커밋한 뒤 critic 요구로 고친 내용을 `--continue --push` 하면 빈 커밋 메시지로 멈추던 문제입니다. 이 리포트는 최종 커밋 기준으로 다시 쓴 것입니다.


0.4.0 QA cycle 1(W06)에서 재현된 issue-merge 결함 6건을 고쳤습니다. 충돌 해소 push(D03), 남은 마커 검사(D04), git 사용자 정보 오류 문구(D60), scheduler 완료 뒤 Journal 정리(D16), close 재실행 코멘트 중복(D17), 손상된 Journal 을 실패 기록으로 세지 않던 문제(D18)입니다.
QA 재현 절차를 손대지 않은 워크트리(before)와 최종 커밋 `50bcdc7`(after)에서 같은 방식으로 돌렸습니다.

## 재현 비교

| 결함 | 재현 절차 | 전 | 후 |
| --- | --- | --- | --- |
| D03 | e2e phase6a~7c, untracked `pr-body.md` 있음 | 마지막 `--continue --push` exit 1 "커밋 실패" | **exit 0, `pushed:true`** |
| D03 | 같은 절차, untracked 없음 | exit 0, `pushed:true` | exit 0, `pushed:true` |
| D03 | 같은 절차, 승인 없음 | exit 3 `CONFLICT_PUSH_APPROVAL_REQUIRED`, 원격 그대로 | exit 3, 원격 그대로 |
| D04 | phase7c 의 sed(`<<<<<<<`·`=======`·`>>>>>>>` 만 삭제) 뒤 `git add` | `committed:true` | **exit 1, `remaining` 에 `index.js` 6행(`\|\|\|\|\|\|\| 3bb6df5`)** |
| D60 | perf `10-resolve-clean-home.sh`(전역 identity 없음) | "merge 가 실패했지만 충돌 파일이 없습니다…" | **"git 사용자 정보(user.name·user.email)가 없어…" 로 시작** |
| D16 | func-merge `B/215/t26.sh` 뒤 `operations`·`doctor --offline` | running 3건, RECOVERY_REQUIRED 3건 | **끝나지 않은 작업 0, RECOVERY_REQUIRED 0** |
| D17 | func-merge `s216e-closecrash.sh` | 코멘트 2회 | **코멘트 1회**(아래 주의 참고) |
| 보정 | e2e 같은 절차에서 `--continue` 뒤 critic 요구로 `index.js` 수정, approve, `--continue --push` | `02a91a7` 에서 exit 1 "Aborting commit due to empty commit message" | **exit 0, `pushed:true`, merge 커밋 위에 보정 커밋 1개** |
| D18 | edge `s13-merge-edge.mjs` E8 | `closed:true`, close 호출 1회 | **exit 3 `JOURNAL_UNREADABLE`, close 호출 0회** |

원본 출력은 [before](https://github.com/Mineru98/samsara/tree/main/.issue/346/evidence/before) · [after](https://github.com/Mineru98/samsara/tree/main/.issue/346/evidence/after) 폴더에 있습니다. QA 도구는 읽기만 하고 scratchpad 사본에서 경로만 바꿔 돌렸습니다. 사본은 [tools](https://github.com/Mineru98/samsara/tree/main/.issue/346/evidence/tools) 폴더에 있습니다.

**D17 주의.** QA 의 가짜 gh(`A/harness/gh`)는 `issue view` 응답에 코멘트를 넣지 않습니다. 실제 `gh issue view --json comments` 는 코멘트를 돌려줍니다. 이번 수정은 원격 코멘트를 정본으로 보고(ADR-014) 끊긴 직전 실행이 이미 단 코멘트를 확인합니다. 그래서 응답에 코멘트를 넣도록 한 줄 고친 가짜에서 before 2회, after 1회를 측정했습니다([차이](https://github.com/Mineru98/samsara/blob/main/.issue/346/evidence/after/d17-fake-gh-fidelity.diff)). 원본 가짜 그대로면 after 도 2회입니다(`after/d17-s216e.txt`). 독립 QA 재검증에서도 코멘트를 돌려주는 가짜를 써야 합니다.

## 변경 내용

- `resolve --continue --push`: 커밋할 것이 없는지를 git 출력 문구가 아니라 상태로 판정합니다(MERGE_HEAD 없음 + staged 변경 없음). untracked 파일과 언어 설정에 흔들리지 않습니다.
- `resolve --continue`: 아직 unmerged 인 경로와, git 이 이번 merge 에서 충돌로 기록한 경로(`MERGE_MSG` 의 Conflicts 목록, git add 한 뒤에도 남음)를 검사합니다. 마커 4종의 길이는 그 경로의 `conflict-marker-size` 를 따릅니다. 양쪽 어디에도 없던 마커 줄이 있거나 마커 모양 줄이 양쪽 원본이 가질 수 있는 수보다 많으면 거부합니다. 문서에 원래 있던 마커 모양 예시와 이름 변경 충돌도 다룹니다.
- `resolve`: merge 전에 `git var GIT_COMMITTER_IDENT` 로 사용자 정보를 확인하고, 없으면 그 원인을 첫머리에 알립니다.
- scheduler: 항목이 completed 가 되면 실행자가 없는 그 PR 의 pr-merge 기록은 completed(RECONCILED)로 닫습니다. 이번 회차 issue-close 기록은 failed(INTERRUPTED)로, 시작하지 못한 기록은 cancelled 로 닫습니다. 이슈 lock 을 쥔 실행은 건드리지 않습니다.
- `close`: 이번 회차의 직전 close 가 끝나지 못했으면(중단, INTERRUPTED, 코멘트 뒤 close 실패) 원격 코멘트에 같은 본문이 있는지 보고 다시 달지 않습니다. 옵션 없는 close 는 Journal 에 읽지 못한 기록이 있으면 `JOURNAL_UNREADABLE` 로 멈추고, `--integration passed` 로만 닫습니다.
- 보정 커밋: merge 를 이미 커밋한 뒤 고친 추적 파일은 merge 커밋을 고치지 않고 `fix(merge): critic 지적에 따라 충돌 해소 보정` 커밋으로 담습니다. HEAD 가 해소 merge 커밋이나 그 위 보정 커밋일 때만 만들고, 그 밖의 변경은 건드리지 않고 멈춥니다. 보정에 새 마커 줄이 있으면 거부합니다. push 는 고친 내용으로 approve 를 다시 기록한 뒤에만 합니다. 보정 커밋은 코드 변경이라 PR merge 승인 전에 `issue-review` 를 다시 돌려야 합니다(`REVIEW_STALE`, 문서와 테스트로 고정).
- 문서 `references/merge-plan.md`·`verify-and-close.md` 를 동작에 맞췄습니다. phase capability bundle 은 빌드로 다시 만들었습니다.

## 변경 파일

- `skills/issue-merge/scripts/issue-merge.mjs`. resolve·commitResolution·close 를 고쳤습니다.
- `skills/issue-merge/scripts/issue-merge-scheduler.mjs`. `settleInterrupted` 를 추가했습니다.
- `skills/issue-merge/scripts/issue-merge-guard.mjs`. `JOURNAL_UNREADABLE` 안내 문구를 추가하고, `REVIEW_STALE` 안내에 보정 커밋을 적었습니다.
- 테스트 3개 파일(`issue-merge-resolve`·`-guard`·`-scheduler.test.mjs`)에 회귀 테스트 27건을 추가했습니다. 3건을 뺀 24건은 고치기 전 코드에서 실패하는 것을 확인했습니다. 뺀 3건 가운데 2건은 정상 경로를 짝으로 확인합니다(코멘트 전 중단 뒤 재실행, INTERRUPTED 뒤 재실행). 나머지 1건은 보정 커밋 뒤 리뷰를 다시 요구하는 동작을 고정합니다.
- `skills/*/contracts/issue-phase-capability-bundle-v1.json` 3개는 빌드 산출물입니다.

## 검증

- 전체 `node --test $(git ls-files '*.test.mjs')`: before 895건 실패 0, after 922건(통과 911, skip 11) 실패 0.
  - 변경 뒤 전체 실행 14회 가운데 2회는 이번 변경과 무관한 `tools/shared/issue-lock.test.mjs` 의 대기 시간 테스트(#301 brief waiter)가 실패했습니다. 이 파일과 lock 모듈은 기준 커밋과 diff 가 없고, 단독 3회 실행은 모두 통과했습니다.
  - 그래서 전체 부하에서 생기는 타이밍 흔들림으로 판단했습니다(추정).
- `sh scripts/check-shared.sh`: 17 sources, 64 copies match.
- `node scripts/build-phase-capability-bundle.mjs --check`: closure 92/92 match.
- 코드 리뷰: 구현과 분리된 서브에이전트가 12회 검토했습니다. 지적을 반영할 때마다 다시 받았고, 최종 `50bcdc7` 기준 critical 0, high 0, medium 0, low 2 입니다([review.json](https://github.com/Mineru98/samsara/blob/main/.issue/346/evidence/review.json)).

## 남은 이슈

- (low) 보정 커밋을 허용하는 기준은 HEAD 가 merge 커밋인지(`HEAD^2`)만 봅니다. 사용자가 직접 만든 merge 커밋 위의 무관한 변경도 push 없는 `--continue` 는 보정 커밋으로 담습니다. `--push` 는 승인 기록의 해소 내용 비교에서 막힙니다.
- (low) merge 를 시작한 적 없는 워크트리에 마커 모양 줄이 있는 변경이 있으면, "무관한 변경" 대신 "해소되지 않은 충돌" 안내로 멈춥니다. 커밋은 하지 않습니다.
- (low) 보정에서 정확히 7자 `=======` setext 밑줄을 새로 넣으면 마커로 보고 거부합니다. 밑줄 길이를 바꾸거나 `conflict-marker-size` 속성으로 피할 수 있습니다.
- (low) D17 중복 판정은 본문을 공백만 접어 비교합니다. Jira 에서 `*`·`+` 목록이나 언어 표기가 있는 코드 펜스는 왕복하며 바뀌어, 중단 뒤 재실행 때 코멘트가 다시 달릴 수 있습니다. 문서의 코멘트 템플릿은 이런 표기를 쓰지 않습니다.
- (low) Journal 에 읽지 못한 파일이 하나라도 있으면 무관한 이슈의 옵션 없는 close 도 멈춥니다. `--integration passed` 로 진행할 수 있습니다.
- (low) scheduler 정리의 빈틈입니다.
  - 자동으로 닫힌 이슈에서는 끊긴 close 를 INTERRUPTED 로 닫은 뒤 재실행 안내가 사라집니다.
  - issue-merge 밖에서 merge 한 PR 은 기준 기록이 없어 끊긴 close 가 running 으로 남습니다.
  - 다른 head 로 시도하다 죽은 merge 기록도 completed 로 닫힙니다.
- 확인하지 못함: git 2.45+ 의 여러 글자 `core.commentString` 은 이 기계의 git 이 2.43 이라 실행해 보지 못했습니다. 코드만 맞췄습니다.
