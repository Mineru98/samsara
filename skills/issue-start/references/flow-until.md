# 한 번 정한 단계까지 묻지 않고 진행하기 — `--until`

`/issue-start #N --until pr|merge|release` 또는 저장소 설정 `flow.until` 로 어디까지 진행할지 한 번만 정한다.
이 파일이 규칙의 정본이고 issue-end·issue-merge·herdr-orch 도 여기를 따른다. 읽지 못하면 정한 범위가 없는 것으로 보고 단계마다 묻는다.

## 값

| 값 | 멈추는 곳 |
| --- | --- |
| `pr` | issue-end 가 PR 을 만든 뒤 |
| `merge` | issue-merge 가 merge, 통합 검증, 이슈 close, 정리를 끝낸 뒤 |
| `release` | 위에 이어 `issue-version` 에 `--until release` 로 넘어가 태그와 릴리즈까지 낸다. 올릴 단계(`major`·`minor`·`patch`)와 확인받지 않은 후속 작업은 묻는다 |

- 우선순위는 옵션 → 저장소 설정 `flow.until` → 없음이다. 없으면 기존 질문 흐름 그대로다.
- 저장소 설정은 `pr`·`merge` 만 받는다. 릴리즈는 되돌리기 어려워 `release` 는 옵션으로만 받는다. 사용자 설정(`~/.issue/settings.json`)의 값은 읽지 않는다.

## 시작할 때

인자에서 `--until <값>` 과 `— 이 tab 은 PR 까지만 한다` 문구를 떼어 낸 나머지로 이슈 번호를 판별한다. 옵션이 없어도 아래 명령을 실행한다. 지난 착수의 기록을 지우고 저장소 설정을 반영하기 위해서다.

```bash
node <skill>/scripts/issue-start.mjs flow {issue_number} [--until <값>] --dry-run   # 값만 검사한다. 기록하지 않는다
node <skill>/scripts/issue-start.mjs fetch {issue_number}                            # 착수 게이트와 중복 착수 검사
node <skill>/scripts/issue-start.mjs flow {issue_number} [--until <값>]             # 기록. FLOW_UNTIL= · FLOW_SOURCE=option|repo|none
```

- 앞 명령의 exit 가 0 이 아니면 다음 명령을 실행하지 않는다. 값이 잘못됐으면 `fetch` 전에 오류를 그대로 알린다. `fetch` 가 보류한 착수는 진행 중인 다른 세션의 기록을 건드리지 않는다.
- `fetch` 가 보류한 뒤 사용자가 기존 PR·브랜치에서 이어 가거나 병행 착수하기로 답하면, 작업을 잇기 전에 세 번째 명령을 실행해 이번 값으로 기록을 바꾼다. 빠뜨리면 지난 착수의 기록이 이번 승인으로 쓰인다.
- `FLOW_UNTIL` 이 비어 있으면 이 문서의 나머지를 적용하지 않는다.
- 인자가 작업 설명이면 `issue-create` 로 넘길 때 값을 보관했다가, 등록된 번호로 착수할 때 이 명령에 넘긴다.
- 한 이슈의 착수마다 한 번만 기록한다. 중간에 다시 실행하면 옵션으로 정한 값이 지워진다.

기록은 `<git-common-dir>/samsara/flows/<번호>.json` 에 남고 모든 워크트리와 세션이 같은 값을 읽는다. 옵션이나 설정이 사용자의 승인이라는 근거다.
issue-end 는 `context` 의 `flow.until`, issue-merge 는 `inventory` 의 `worktrees[].flow.until` 로 읽는다. 대화에 남은 값이 아니라 이 필드로 판단한다. 예외는 아래 `herdr tab` 의 문구뿐이고, 그 문구는 범위를 줄이기만 한다.
`issue-merge close` 가 이슈를 닫으면 기록도 지운다. 이슈를 다시 열어 만든 PR 에는 지난 승인이 이어지지 않는다.
그 밖에는 기록이 만료되지 않는다. 그만둔 착수의 기록이나 바꾸기 전 저장소 설정으로 남은 기록은 `issue-start.mjs flow <번호> --clear` 로 지운다.

## 묻지 않는 것

| 지점 | 정한 범위 안에서 할 일 |
| --- | --- |
| issue-start 13단계 | 4지선다 없이 같은 워크트리에서 `issue-end` 로 이어 간다 |
| issue-start 12 · issue-end 7단계 메인 최신화가 막힘 | 메인 폴더를 건드리지 않고 사유만 마무리 보고에 적는다 |
| issue-start 11단계 이미지 렌더링 확인 | 코멘트의 이미지 URL 이 모두 HTTP 200 이고 내려받아 연 after 이미지가 주장과 맞으면 묻지 않는다. 아니면 묻는다 |
| issue-end 1단계 이슈 확인 | 브랜치에서 추론한 이슈에 기록이 있으면 그 이슈로 진행한다 |
| issue-end 9 · 10단계 | 리포트 승인, 작업 브랜치 push, PR 생성을 승인된 것으로 본다. 일치하는 열린 PR 이 있으면 새로 만들지 않고 그 PR 을 쓴다 |
| issue-end 11단계 | `pr` 이면 완료 브리핑만 내고 끝낸다. `merge`·`release` 면 `/issue-merge #<이 이슈>` 로 이어 간다. 번호를 생략하지 않는다 |
| issue-merge 3 · 6단계 | 아래 `merge 승인` 을 따른다 |
| issue-merge 8단계 | 완료 브리핑만 내고 끝낸다. close 전에 `inventory` 로 읽은 값이 후보 전부 `release` 였으면 `/issue-version <단계> --until release` 로 이어 간다. 하나라도 `merge` 면 릴리즈하지 않는다 |

검사는 하나도 건너뛰지 않는다. `guard`, `commit-check`, `issue-review`, `report-check`, `ontology-guard`, preflight, CI, critic, 통합 테스트는 그대로 돈다.
마무리 보고에 `승인 근거` 행을 더해 `--until merge 옵션` 또는 `저장소 설정 flow.until=pr` 처럼 적는다.

## merge 승인

- 인자로 이슈 번호를 받았고, 그 후보 **전부**의 `flow.until` 이 `merge`·`release` 일 때만 묻지 않는다. 번호 없이 부른 `/issue-merge` 이거나 하나라도 아니면 기존처럼 후보 확정과 일괄 승인을 묻는다.
- 다른 워크트리의 PR 을 후보에 더하지 않는다.
- 승인표와 `MERGE-BATCH` 줄은 그대로 출력하고, 질문 대신 아래로 기록한다. 배치 파일에 `MERGE-BATCH integration=<통과>/<전체>` 줄도 넣는다. 이 줄이 하나이고 전부 통과가 아니면 `--flow` 는 기록하지 않고 멈춘다.

```bash
node <issue-merge>/scripts/issue-merge.mjs approve --operation pr-merge --batch-file <파일> --flow
```

`--flow` 는 PR 마다 그 이슈의 기록을 다시 확인하고 승인 레코드의 `approvalChannel` 에 근거를 남긴다.
기록이 없거나 `pr` 까지면 `refused` 에 `FLOW_NOT_APPROVED` 로 남는다. 그 PR 은 merge 하지 않는다. 사용자가 답한 승인에는 `--flow` 를 붙이지 않는다.

충돌 해소 push 와 워크트리 정리는 지금처럼 `merge.autoProceed` 와 자동 판정이 정한다.

## 멈추고 묻는 것

아래 중 하나라도 나오면 범위가 남아 있어도 멈춘다. 그 단계의 기존 질문을 그대로 쓰고, 끝낸 커밋·증거·PR·merge 는 되돌리지 않고 질문 앞에 적는다.

- 검증 명령, CI, 통합 테스트, `guard`, `report-check`, `ontology-guard` 실패. 검사를 돌리지 못한 경우도 실패로 본다
- `commit-check` 의 `requiresApproval: true`(범위 밖 변경, secret 의심), `evidence-mirror` 의 `SUSPECTED_SECRET`·`UNSCANNED_FILE`
- 고친 뒤에도 남은 critical·high 리뷰 지적, 끝나지 않은 리뷰
- 한쪽을 버려야 하는 충돌(`escalate`), 해소하지 못한 충돌
- critic 의 `block`
- `head-changed` 처럼 검사한 뒤 대상이 바뀐 경우, 승인 레코드의 `refused`
- 계획에 끝내지 못한 항목, 요구사항·설계 결정, 이미지 직접 업로드처럼 사람만 할 수 있는 일
- 되돌릴 수 없는데 계획에 없던 작업

답을 받아 문제가 풀리면 다시 묻지 않고 정한 단계까지 이어 간다. 사용자가 중단이나 종료를 고르면 어느 스킬에 있든 issue-start 의 스크립트로 기록을 지운다. 이번 착수가 기록하기 전에 `fetch` 에서 중단했으면 지우지 않는다. 그 기록은 다른 세션의 것일 수 있다.

```bash
node <issue-start>/scripts/issue-start.mjs flow {issue_number} --clear
```

## herdr tab

- 오케스트레이터가 `--until` 을 받았으면 이슈 tab 의 첫 프롬프트에 그대로 넘긴다: `/issue-start #N --until <값> — 이 tab 은 PR 까지만 한다`.
- 받은 값이 없고 저장소 설정 `flow.until` 이 있으면 문구만 붙인다: `/issue-start #N — 이 tab 은 PR 까지만 한다`. 값은 tab 이 설정에서 읽어 근거가 `repo` 로 남는다. 문구가 없으면 tab 마다 merge 하므로 빠뜨리지 않는다.
- 둘 다 없으면 아무것도 붙이지 않는다. 기존 질문 대리와 merge 판정이 그대로다.
- 배치에 정한 값(받은 옵션, 없으면 저장소 설정)이 `pr` 이면 오케스트레이터는 `schedule` 의 `action` 이 `merge` 여도 merge tab 을 열지 않는다. PR 목록을 알리고 끝낸다. 선행 PR 의 merge 를 기다리는 이슈가 남았으면 함께 알린다. 사용자가 merge 를 지시하면 그 지시가 우선한다.
- 이 문구를 받은 tab 은 값이 `merge`·`release` 여도 PR 을 만들고 끝낸다. 여러 tab 이 같은 base 에 동시에 merge 하지 않게 하기 위해서다.
- 질문 없이 끝난 이슈 tab 은 `issue-end 11단계` 질문을 띄우지 않고 `done`·`idle` 이 된다. 오케스트레이터는 PR 이 열렸는지 확인하고 `end-tab.sh --close <agent>` 로 정리한다. 중단 조건에 걸린 tab 은 평소처럼 질문으로 멈춘다.
- 통합 tab 은 같은 기록을 `inventory` 로 읽어 묻지 않고 merge 한다. 첫 프롬프트가 승인을 물으라고 하면(`merge-launch.sh` 의 cx 프롬프트) 그대로 묻고, 오케스트레이터가 herdr-orch 6절의 확인을 거쳐 사용자 대신 답한다. 프롬프트에 `herdr 배치` 가 있으면 `release` 여도 merge 까지만 한다.
- `release` 면 배치의 이슈가 모두 merge 된 뒤 오케스트레이터가 `/issue-version <단계> --until release` 로 한 번만 넘어간다.
- `pr`·`merge` 면 오케스트레이터는 그 범위에서 끝낼 때 감시 tab(`watchdog <X.Y.Z>`)을 `herdr tab close` 로 닫는다. 감시 tab 은 정한 범위를 모르고 릴리즈가 나올 때까지 배치를 깨우기 때문이다.
- 감시 tab 이 띄운 교체 오케스트레이터는 첫 프롬프트가 릴리즈까지 진행하라고 해도 배치 이슈의 기록(`inventory` 의 `flow.until`)과 저장소 설정을 먼저 확인한다. 값이 `pr`·`merge` 면 그 범위를 넘지 않는다.
