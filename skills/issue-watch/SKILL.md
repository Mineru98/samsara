---
name: issue-watch
description: herdr-orch 버전 배치를 오케스트레이터와 독립된 herdr tab 에서 감시하는 watchdog 을 띄운다. 30초마다 herdr 에이전트·배치 이슈·선행 이슈 게이트·PR·체크·워크트리·릴리즈를 GitHub 실제 상태로 확인하고, 진척이 없으면 오케스트레이터를 깨우거나 교체 세션을 띄우며, 끝나면 2회 연속 확인 뒤 종료한다. 상태와 로그는 한국어로 남긴다. "/issue-watch", "$issue-watch", "배치 watchdog", "배치 감시 띄워줘" 요청에 사용.
---

# issue-watch

`herdr-orch` 로 버전 배치를 돌릴 때 오케스트레이터 세션이 멈추거나 사라지면 아무도 알아채지 못한다.
이 스킬은 오케스트레이터와 **나란히, 별도 herdr tab 에서** watchdog 스크립트를 돌려 그 빈자리를 메운다.
watchdog 은 코드를 고치거나 merge 하지 않는다. 상태를 읽고, 필요할 때 오케스트레이터에게 말을 걸 뿐이다.

상태 표시: `[검증]` 은 herdr·gh stub 테스트(`scripts/watchdog.test.mjs`)로 확인한 동작, `[미검증]` 은 실제 herdr 에서 아직 확인 전.

## 0.4.0 조회 명령과의 관계

watchdog 은 상태를 판정하거나 저장하지 않는다. 0.4.0 명령의 판정을 읽어 `status.txt` 에 옮긴다(#257, 설계 문서 `docs/architecture/0.4.0/21-watch-integration.md`).

| 항목 | 판정하는 명령 |
| --- | --- |
| 선행 이슈 게이트 | `issue-merge deps --facts` (본문 `## 선행 이슈` 목록 줄 ∪ GitHub Blocked by, sub-issue·조상 사유, 끝난 이슈 = 닫힘 또는 `status:close`. `issue-start gate` 와 같은 판정) |
| merge 대기열 | `issue-start queue --json` (`issue-merge schedule` 이 저장한 상태) |
| 교체 오케스트레이터 | `issue-start agent-launch <orch>` (오케스트레이터 이름의 lock, 한 번만 띄움) |

그래서 `issue-start`·`issue-merge` 스킬과 함께 설치돼 있어야 한다. 플러그인 설치는 늘 그렇다. 없으면 watchdog 은 사유를 적고 exit 2 로 시작하지 않는다.
작업·lock·scheduler·agent 를 따로 보려면 `issue-start` 의 `doctor`·`operations`·`locks`·`queue`·`agents` 를 쓴다.

## 언제 쓰는가

- `herdr-orch` 가 버전 라벨(`version:X.Y.Z`) 배치를 진행 중이고, 끝까지 사람 없이 굴러가야 할 때.
- 오케스트레이터 pane 은 그대로 두고, watchdog 은 다른 tab 에서 띄운다. 같은 pane 에서 돌리지 않는다.

## 띄우기 [검증: 실제 herdr tab, #234]

`herdr-orch` 배치는 `skills/herdr-orch/scripts/watch-tab.sh` 가 아래 절차를 대신하고, 같은 버전 tab 이 이미 있으면 새로 띄우지 않는다. 손으로 띄울 때는 다음과 같다.

```bash
R=$(herdr tab create --workspace "$HERDR_WORKSPACE_ID" --cwd "$PWD" --label "watchdog 0.3.13" --no-focus)
P=<R 의 .result.root_pane.pane_id>
herdr pane run "$P" "bash <이 스킬 폴더>/scripts/watchdog.sh --repo $PWD --version 0.3.13 --orch orch-0313 --issues 233,234,235; exit"
```

`<이 스킬 폴더>` 는 플러그인 설치 위치의 `skills/issue-watch` 다.
끝의 `; exit` 때문에 watchdog 이 완료나 오류로 끝나면 셸과 tab 이 함께 사라진다.

## 인자 [검증]

| 인자 | 기본값 | 뜻 |
| --- | --- | --- |
| `--repo <경로>` | 필수 | 감시할 저장소. 워크트리를 만든 메인 체크아웃 |
| `--version <X.Y.Z>` | 필수 | 라벨 `version:X.Y.Z` 이슈와 릴리즈 `vX.Y.Z` 를 본다 |
| `--orch <이름>` | 필수 | herdr 오케스트레이터 에이전트 이름(`herdr agent rename` 으로 붙인 이름) |
| `--workspace <id>` | `$HERDR_WORKSPACE_ID` | herdr workspace. 둘 다 없으면 필수 인자 누락 |
| `--issues <850,852>` | 없음 | 처음 배치에 넣은 이슈. 라벨이 바뀌어도 감시에서 빠지지 않는다. 실행 중에 더할 이슈는 아래 `추적 목록 파일` |
| `--interval <초>` | 30 | 점검 간격 |
| `--stall <초>` | 300 | 이 시간 동안 진척이 없으면 정체 |
| `--wake-cooldown <초>` | 300 | 깨우기 최소 간격 |
| `--spawn-after <회>` | 3 | 깨우기가 연속 이 횟수만큼 실패하면 교체 오케스트레이터 스폰 |
| `--timeout <초>` | 25 | 조회 명령 하나의 제한 시간 |
| `--base <브랜치>` | main | 기준 브랜치(CI·HEAD 확인) |
| `--state-dir <경로>` | `<repo>/.issue/watchdog` | `status.txt`·`watchdog.log`·`DONE` 위치 |
| `--plan <파일>` | 없음 | 교체 오케스트레이터에게 읽힐 배치 계획 파일. 기본 프롬프트에 들어간다 |
| `--spawn-prompt <문구>` | 스킬 기본 문구 | 교체 오케스트레이터 첫 프롬프트 전체. merge 실행 방식 등을 여기에 적는다 |
| `--spawn-cmd <명령>` | `cc --mode=dev --model=opus` | 교체 tab 에서 띄울 명령 |
| `--rounds <회>` | 0(끝없이) | 이 횟수만큼 점검하고 끝낸다. 1회 점검·테스트용 |

필수 인자가 빠지거나 숫자 자리에 숫자가 아니면 한국어 사용법을 내고 exit 2 로 끝난다.

## 단건 감시 `--issues-only` [검증: stub 테스트]

버전 배치가 아니라 `issue-create` 의 "바로 착수" 처럼 이슈 하나를 herdr tab 으로 띄울 때 쓴다(#591). 배치용 watchdog 을 그대로 띄우면 릴리즈가 나올 때까지 계속 깨우고, 오케스트레이터가 사라지면 배치를 merge·릴리즈까지 진행하는 교체 세션을 띄우기 때문이다.

| 항목 | 버전 배치 | `--issues-only` |
| --- | --- | --- |
| 필수 인자 | `--version` | `--issues` (`--version` 불필요) |
| 감시 이슈 | `version:X.Y.Z` 라벨 이슈 + 추적 이슈 | 추적 이슈(`--issues` + `issues.txt`)만 |
| 릴리즈 | 조회하고 완료 조건에 넣는다 | 조회하지 않는다 |
| 완료 | 이슈 전부 닫힘 + 열린 PR 0 + 워크트리 0 + 릴리즈 | 추적 이슈 전부 닫힘 (오류 없는 조회 2회 연속) |
| 교체 오케스트레이터 | 깨우기 실패·오케스트레이터 없음이면 띄운다 | 띄우지 않고 로그만 남긴다 |

`watch-tab.sh --issues-only <orch> <이슈 목록>` 이 workspace 당 하나의 `watchdog issues` tab 을 열고 state-dir 을 `<repo>/.issue/watchdog-issues` 로 둔다. 이미 있으면 `EXISTS` 로 끝나고 호출한 pane 이름을 바꾸지 않는다. 새 번호는 그 폴더의 `issues.txt` 에 더한다.

## 추적 목록 파일 [검증]

`<state-dir>/issues.txt` 는 watchdog 이 매 회차 다시 읽는다. 이슈 번호를 한 줄에 하나씩(`#` 은 있어도 된다) 더하면 다음 회차부터 `--issues` 와 똑같이 감시한다.
버전 라벨이 다르거나 기동 뒤에 등록돼 처음 목록에 없는 이슈를 재기동 없이 더할 때 쓴다. `issue-create` 의 "바로 착수" 가 herdr tab 을 띄울 때, 배치 watch 가 돌고 있으면 여기에 번호를 더하고 아니면 아래 `단건 감시` 를 띄운다.

```bash
echo 860 >> .issue/watchdog/issues.txt   # 기본 state-dir 기준
```

같은 워크스페이스나 이 저장소의 워크트리 workspace 에 뜬 tab(`issue-<번호>`)은 따로 등록하지 않아도 `[에이전트]` 에 나타난다.

## 점검 항목 [검증]

GitHub 조회는 전부 REST(`gh api repos/{owner}/{repo}/...`)로 읽는다. GraphQL 한도가 소진돼도 조회가 이어지고, 조회 실패로 끝난 배치를 완료로 확정하지 못하거나 거짓 경보를 내는 일이 없다(#519). `gh issue`·`gh pr`·`gh run`·`gh release` 는 부르지 않는다.

1. herdr 에이전트 상태 — `[에이전트]` 는 지정 workspace 의 에이전트와, 다른 workspace 에서 이 저장소의 워크트리(또는 그 하위 폴더)를 cwd 로 도는 에이전트를 보여 준다(이슈 tab 은 워크트리 workspace 에 생긴다, #590). 오케스트레이터는 herdr 전체에서 이름으로 찾는다. 다른 workspace 에 살아 있으면 `· 다른 workspace <id>` 를 붙이고 없음으로 보지 않는다.
2. 배치 이슈 — 버전 라벨 이슈(`issues?labels=` 응답에 섞인 PR 은 거른다) + `--issues` 목록 + `<state-dir>/issues.txt`. 열린 상태를 확인한 이슈만 미해결로 센다. 추적 이슈의 상태 조회에 실패하면 그 번호를 따로 표시하고 이번 회차를 완료로 세지 않는다. GitHub 에 없는 번호는 `없음(not found)` 으로 표시만 하고 미해결·완료 판정에서 뺀다.
3. 선행 이슈 게이트 — `issue-merge deps` 와 같은 규칙이다. `## 선행 이슈` 섹션의 목록 줄(`- #852`, `- [ ] [#852](…)`)과 GitHub Blocked by 가 선행이다. 관계는 이슈 응답의 요약(`parent_issue_url`·`sub_issues_summary`·`issue_dependencies_summary`)이 가리킬 때만 `issues/<번호>/parent`·`sub_issues`·`dependencies/blocked_by`·`dependencies/blocking` 으로 따로 읽는다. 선행이 모두 닫혔거나 `status:close` 라벨이고 sub-issue·조상 사유가 없으면 착수 가능, 아니면 선행 대기(`#900 ← #901`, 조상 사유는 `PARENT_BLOCKED` 처럼 코드로 적는다). 배치 밖 선행·조상은 상태·본문·관계를 읽어 넣고 다시 판정한다(최대 8회). 관계 필드가 없는 GHES 는 본문 선행만 본다. 본문·관계·선행을 읽지 못한 이슈는 `판정 못 함` 으로 따로 적는다. 미해결 이슈 자체에 `status:close` 라벨이 있으면 deps 가 끝난 것으로 판정해 `끝남(닫는 중)` 으로 적고, 닫히기 전까지는 미해결로 남긴다.
4. 열린 PR · 체크 · merge 상태, 최근 merge 15개, 기준 브랜치 CI 최근 3개. PR 목록·상세·체크에는 페이지를 포함해 회차당 최대 13회, 최근 merge 목록에는 1회를 쓴다. REST 잔여량이 100 이하이면 추가 PR 조회를 유예한다. 열린 목록은 매 회차 다시 읽되 최대 12페이지(1,200개)까지 지원한다. 12페이지에 다음 페이지가 있으면 `목록 지원 범위 초과`로 보류한다. 일부 목록으로 판정하지 않는다. 전체 순회를 시작할 때 120초 이상 지난 상세·체크 결과를 갱신 대상으로 정한다. 예산이 다하면 다음 회차에 남은 PR과 체크 페이지를 이어 읽는다. PR 번호·head/base 브랜치와 전체 SHA·초안 여부·갱신 시각 중 하나라도 달라지면 해당 PR의 결과와 중간 집계를 버린다. 실패한 PR이나 마지막 페이지까지 확인하지 못한 PR은 `확인 못 함`으로 남기고 그 회차의 진척·완료 판정을 보류한다.
5. 워크트리(메인 체크아웃 제외) · `origin/<base>` HEAD · 릴리즈 `vX.Y.Z`.
6. merge 대기열 — `issue-merge schedule` 이 저장한 항목(PR, 이슈, 상태, claim, 판정, 보류 사유). 상태가 바뀌면 진척으로 센다. scheduler 파일을 읽지 못하면 조회 오류다.

## 출력 읽는 법 [검증]

`<state-dir>/status.txt` 는 매 회차 통째로 바뀐다. 오케스트레이터에게도 이 파일을 읽으라고 알린다.

```text
=== 2026-11-30 22:40:01 · version:0.3.13 배치 감시
정체 판정 보류 · 상태 서명 3f9c1a2b7d10
조회 오류: 이슈 #858 상태 — 이번 회차는 진척·완료로 세지 않음

[오케스트레이터]
  orch-0313 — 작업 중(working)

[미해결 이슈] version:0.3.13 + 추적 이슈
  #850 #853
  확인 못 함: #858 (조회 실패 — 미해결로 세지 않음)

[착수 가능 / 선행 대기]
  착수 가능: #853
  선행 대기:
    #850 ← #853

[열린 PR]
  PR #901 feat/850-x (abc1234)
    merge: 충돌 없음 · 바로 merge 가능 (MERGEABLE/CLEAN)
    체크: 실패 1 · 진행 중 1 · 성공 2
```

- `진척 없음` — 오류 없는 회차에서 마지막으로 상태가 바뀐 뒤 누적한 시간. 유예 뒤 같은 상태를 오류 없이 다시 확인하면 유예가 몇 회였든 `--interval` 한 번만 더한다. `--stall` 에 닿으면 정체 처리한다. 단, 누적 시간이 0이었다면 첫 회복만으로 양수인 정체 기준을 적용하지 않고 한 번 더 확인한다.
- `정체 판정 보류` — 이슈 상태 조회 실패, PR 조회 예산 소진, REST 제한 등으로 정체를 판정할 수 없다. 이 회차에는 깨우거나 교체하지 않는다.
- `조회 오류` — 이번 회차에 실패한 조회. 하나라도 있으면 그 회차는 진척으로도 완료로도 세지 않는다.
- `확인 못 함: #N` — 추적 이슈 하나의 상태를 읽지 못했다. 이 번호는 미해결 목록이나 착수 가능 목록에 넣지 않는다.
- `알 수 없음` — 버전 라벨 이슈 목록을 읽지 못하면 `[미해결 이슈]` 와 `착수 가능:` 에 이렇게 표시한다. 일부 이슈를 읽었어도 선행 게이트를 계산하지 않는다. 이슈가 없다는 뜻이 아니다.
- 에이전트 상태는 `작업 중(working)` · `대기(idle)` · `끝남(done)` · `질문 대기(blocked)` 로 쓴다.
- merge 상태와 체크 결과는 한국어 요약 뒤에 원래 값(`MERGEABLE/CLEAN`)을 괄호로 남긴다.

`<state-dir>/watchdog.log` 에는 행동만 남는다.

| 로그 | 뜻 |
| --- | --- |
| `깨움 <orch> (사유: …)` | idle·done 인 오케스트레이터에게 상황 프롬프트를 보냈다 |
| `깨우기 실패 #n <orch>` | 프롬프트 전송 실패. `--spawn-after` 에 닿으면 교체 스폰 |
| `질문 대기 중 — 건드리지 않음` | 오케스트레이터가 blocked(사용자 질문 대기). 건드리지 않는다 |
| `작업 중 — 방해하지 않음` | 오케스트레이터가 working. 방해하지 않는다 |
| `herdr 조회 실패 — 깨우기·교체 보류` | 오케스트레이터 상태를 모르는 회차라 아무것도 하지 않았다 |
| `교체 오케스트레이터 스폰 (사유: …)` | 새 tab 에 교체 세션을 띄우고 같은 이름을 붙였다 |
| `교체 보류 — 다른 watchdog 이 교체 중이거나, 이번 회차 관측 뒤에 <orch> 교체 기록이 있다` | 같은 저장소의 다른 watchdog 이 이미 띄웠거나 띄우는 중이다. 다음 회차에 다시 본다 |
| `응답 없는 이전 <orch>(<pane>)의 이름을 비웠다` | 깨우기에 답하지 않던 세션이 아직 idle·done 이라 이름만 넘겼다. 세션은 닫지 않는다 |
| `교체 취소 — <orch> 가 이미 살아 있다(<pane> <상태>)` | lock 안에서 다시 보니 관측 뒤에 그 이름으로 살아 있는 세션이 있다. tab 을 만들지 않았다 |
| `교체 취소 — 새 세션(<pane>)에 이름을 붙이지 못했다(<orch> 를 다른 세션이 쓰는 중)` | 그 사이 다른 세션이 이름을 가져갔다(`agent_name_taken`). 프롬프트를 보내지 않고 만든 tab 을 닫았다 |
| `교체 실패 — 새 세션(<pane>)에 이름을 붙이지 못했다(<코드>)` | 기동을 30초 기다려도 이름을 받지 못했다. 만든 tab 을 닫았다. 다음 정체 처리에서 다시 시도한다 |
| `교체 보류 — <orch> 를 다시 조회하지 못했다(exit n)` | lock 안 재확인이 실패했거나 응답을 읽을 수 없었다. 없음으로 보지 않고 이번 회차는 만들지 않았다 |
| `완료 검증: …` | 종료 조건을 만족했다 |

교체는 `issue-start agent-launch` 가 오케스트레이터 이름의 lock 을 쥔 채 실행한다. 같은 배치에 watchdog 이 둘 떠 있어도 교체 세션은 하나만 생긴다.

정체 사유는 `오케스트레이터 없음` · `진척 없음 N분 N초` · `하위 에이전트 확인 필요`(오케스트레이터는 쉬는데 다른 tab 이 blocked·idle·done) 중 하나다.

## 종료 조건 [검증]

다음이 **오류 없는 조회로 2회 연속** 확인되면 `<state-dir>/DONE` 을 쓰고, 오케스트레이터에게 완료를 알린 뒤 exit 0 으로 끝난다.

- 배치 이슈가 전부 닫힘
- 열린 PR 0
- 워크트리 0(메인 체크아웃 제외)
- 릴리즈 `vX.Y.Z` 존재

중간에 조회 오류가 한 번이라도 끼면 연속 횟수는 0 으로 돌아간다. 선행 판정·merge 대기열 조회 실패도 조회 오류다. `--rounds` 를 준 경우 그 횟수를 채우면 완료가 아니어도 exit 0 으로 끝난다.
그 밖에는 사용자가 tab 을 닫을 때까지 돈다.
