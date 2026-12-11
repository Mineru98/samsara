# 21. issue-watch 와 0.4.0 상태 조회·scheduler·lock 의 관계

0.3.13~0.3.14 에 들어온 배치 감시(`/issue-watch` watchdog, herdr-orch 감시 tab, issue-create 의 herdr 착수)는 0.4.0 의 lock(#202), merge scheduler(#215), 상태 조회(#217), 의존 그래프(#221)보다 먼저 만들어졌다. 그래서 같은 상태를 따로 판정했다. 이 문서는 #257 에서 정한 관계를 적는다(설계 5.3, 5.6, 13장, 19장, 21장, 23.6).

기준 커밋은 `main` `5d9022e` 이다. 재현과 검증 원본은 `.issue/257/evidence/` 에 있다.

## 결론

watchdog 은 상태를 저장하지 않는 관측자다. 판정은 0.4.0 명령이 하고, watchdog 은 그 결과를 `status.txt` 에 옮겨 적고 진척 서명에 넣는다. herdr agent 를 띄우는 세 경로는 모두 `issue-start agent-launch` 가 agent 이름 하나의 lock 아래에서 실행한다.

## 상태 항목별 정본

| 상태 항목 | 정본 | 판정하는 곳 | watchdog 이 하는 일 | watchdog 저장 |
| --- | --- | --- | --- | --- |
| 배치 이슈 열림·닫힘 | GitHub 이슈 | `gh api` (버전 라벨 이슈 목록·추적 이슈 상태) | 없는 번호는 `없음(not found)` 으로 표시한다. 상태를 읽지 못한 추적 이슈는 `확인 못 함` 으로 구분하고 미해결로 세지 않는다. 버전 라벨 목록 조회가 실패하면 미해결·착수 가능은 `알 수 없음` 이다. 조회 오류가 있는 회차는 완료로 세지 않는다. | 없음 |
| 선행 게이트 | 이슈 본문 `## 선행 이슈` (ADR-012) | `issue-merge deps` 의 `dependencyGraph`·`analyzeDependencies` | 미해결 이슈 본문과 선행 이슈 상태·라벨을 gh 로 읽어 `deps --facts` 에 넘기고 결과를 표시한다 | 없음. `deps-facts.*` 는 회차마다 덮어쓰는 입력 파일이다 |
| PR·체크·merge 가능 여부 | GitHub PR | GitHub (`mergeable`, `mergeStateStatus`, check rollup) | 원래 값을 한국어로 옮겨 표시한다. MERGE·HOLD 를 판정하지 않는다 | 없음 |
| merge 후보 판정과 진행 상태 | merge scheduler `<git-common-dir>/samsara/scheduler/` (#215) | `issue-merge schedule` | `issue-start queue --json` 으로 읽어 `[merge 대기열]` 에 표시하고 진척 서명에 넣는다 | 없음 |
| 워크트리 존재 | 실제 `git worktree list` | Git | 메인 체크아웃을 뺀 목록을 표시하고 완료 조건(0개)에 쓴다 | 없음 |
| 워크트리 소유(이슈·agent) | 브랜치 이름과 herdr agent 작업 폴더 | `issue-start worktrees`·`agents` (#217) | 판정하지 않는다. 소유는 `issue-start worktrees` 로 본다 | 없음 |
| agent 와 중복 실행 | herdr 의 살아 있는 agent 목록(이름은 서버 전체에서 하나) | `issue-start agents --for` (`conflictingAgents`) | 오케스트레이터를 herdr 전체 목록에서 이름으로 찾는다 | 없음 |
| agent 띄우기 진행 | Operation Journal `agent-launch` 작업과 `agent` lock | `issue-start agent-launch` | 교체 오케스트레이터를 이 명령으로 띄운다 | 없음 |
| 감시 회차 결과 | watchdog | watchdog | `status.txt`(매 회차 덮어씀), `watchdog.log`(행동 기록), `DONE`(완료 표식) | 이 세 파일과 `issues.txt` 만 |

`status.txt` 는 위 정본에서 매 회차 계산한 파생 값이다. 다른 명령은 이 파일을 판정 근거로 읽지 않는다. 반대로 doctor·scheduler·Journal 은 `.issue/watchdog/` 를 읽지 않는다.

## 선행 게이트

ADR-012 가 파서를 `predecessorNumbers` 하나로 정했지만 watchdog 은 awk 로 섹션 안 모든 `#N` 을 잡고 `CLOSED` 만 끝난 것으로 봤다. 결과가 갈리는 입력이 셋 있었다(before 재현 S4).

| 입력 | 이전 watchdog | `issue-merge deps` | 지금 watchdog |
| --- | --- | --- | --- |
| 선행 섹션의 목록 줄이 아닌 문장 속 `#860` | 선행으로 셈 | 선행 아님 | 선행 아님 |
| 선행 이슈가 열려 있고 `status:close` 라벨 | 대기 | 끝남 | 끝남 |
| 미해결 배치 이슈 자체에 `status:close` 라벨(다른 이슈의 선행이 아님) | 착수 가능 | 끝남(ready 아님) | `끝남(닫는 중)`, 미해결 목록에는 남김 |
| 미해결 이슈 본문 조회 실패 | 착수 가능 | 판정 못 함(unknown) | `판정 못 함`, 조회 오류 |

watchdog 은 읽은 값을 issueLookup 결과 모양으로 `deps --facts` 에 넘긴다. 미해결 배치 이슈의 `status:close` 라벨은 이미 하던 조회의 응답에서 함께 받는다(버전 라벨 목록 `--json number,state,labels`, 추적 이슈 `--json state,labels`). 조회 횟수는 늘지 않는다. 이 이슈가 끝났는지는 watchdog 이 정하지 않고 deps 결과(ready·blocked·unknown 어디에도 없는 미해결 이슈)에서 그대로 가져와 `끝남(닫는 중)` 으로 표시한다. 닫히기 전까지는 미해결 목록에 남아 완료를 막는다. 선행 번호도 deps 가 본문에서 찾는다. 첫 판정에서 facts 에 없는 번호(unknown)를 받아 그 상태·라벨·url 을 읽고 한 번 더 판정한다. 선행 이슈의 본문은 읽지 않는다. 열린 선행 이슈는 그 자체로 후행을 막으므로 한 단계로 충분하다.

## agent 띄우기와 lock

agent 를 띄우는 경로는 셋이다.

| 경로 | 명령 | 중복 확인 | lock |
| --- | --- | --- | --- |
| herdr-orch tab 시작 | `start-tab.sh issue-<N> …` | lock 안에서 `issue-start agents --for issue-<N>` | `agent issue-<N>` |
| issue-create 의 herdr 착수(#235) | 같은 `start-tab.sh` (`references/next-actions.md`) | 같음 | 같음 |
| watchdog 교체 오케스트레이터 | `agent-launch <orch> --observed-at <회차 시각> -- watchdog.sh(교체 모드)` | 오케스트레이터를 herdr 전체 목록에서 이름으로 찾고, 관측 뒤 같은 이름의 launch 기록이 있으면 실행하지 않는다 | `agent <orch>` |

`agent` lock 은 #202 lock 모듈의 새 범위다. id 는 herdr agent 이름이고 파일은 `<git-common-dir>/samsara/locks/agent-<name>.lock` 이다. 순위는 `worktree` 와 `git-admin` 사이다. agent 를 띄우는 구간은 다른 lock 을 함께 잡지 않는다. 이 범위만 잡으므로 다른 저장소 작업을 막지 않는다.

lock 이 덮는 구간은 확인에서 이름 붙이기까지다. tab 생성과 세션 기동을 기다리므로 수십 초가 걸릴 수 있다. 설계 13.3 의 "장시간 공유 lock 금지" 는 저장소 전체 lock 을 두고 한 말이다. agent 범위는 같은 이름을 띄우려는 실행만 기다리게 하고, 기다리는 쪽은 1초 뒤 포기한다(`LAUNCH_IN_PROGRESS`, `AGENT_LAUNCH=skipped reason=busy`).

lock 만으로는 부족한 경우가 하나 있다. watchdog A 가 교체를 마치고 lock 을 놓은 뒤, A 가 띄우기 전에 관측한 watchdog B 가 lock 을 잡으면 B 는 낡은 관측으로 다시 띄운다. 그래서 watchdog 은 회차 시작 시각을 `--observed-at` 으로 넘기고, lock 안에서 그 뒤에 갱신된 `agent-launch:<orch>` Journal 기록이 있으면 실행하지 않는다(exit 75). 다음 회차의 새 관측으로 다시 판단한다. 기록은 정본이 아니다. 띄우려 한 사실과 감싼 명령의 exit 만 남긴다.

### 응답 없는 오케스트레이터의 이름

herdr 이름은 살아 있는 agent 사이에서 하나다. 격리 세션(`herdr --session zz257probe`, 실측 뒤 삭제)에서 실측했다. 이미 쓰는 이름으로 rename 하거나 `agent start` 하면 `agent_name_taken`(exit 1)으로 거부되고, `--clear` 로 비우면 다른 pane 이 받는다. 기동 중인 세션의 rename 은 `agent_launch_pending` 으로 거부되고, 없는 이름 조회는 `agent_not_found`(exit 1)다(`.issue/257/evidence/after/herdr-name-probe.txt`). 깨우기가 `--spawn-after` 번 실패해 교체할 때 이전 세션이 이름을 쥐고 있으면 새 세션이 이름을 받지 못하고, 첫 프롬프트가 이전 세션으로 갔다(before 재현 S2). 교체 모드는 lock 안에서 이전 pane 을 다시 조회해 아직 idle·done 일 때만 이름을 비운다. 세션은 닫지 않는다.

lock 과 관측 시각 비교는 `agent-launch` 를 거친 실행끼리만 막는다. 사람이 같은 이름으로 띄웠거나 교체하려던 세션이 다시 working 이 된 경우는 기록에 없다. 그래서 교체 모드는 tab 을 만들기 전에 lock 안에서 `herdr agent get <orch>` 를 다시 본다. 그 이름이 교체 대상 pane(아직 idle·done)이 아닌 살아 있는 세션에 있으면 아무것도 만들지 않고 끝낸다(`교체 취소`, exit 4). 이 조회가 `agent_not_found` 가 아닌 이유로 실패하거나 exit 0 인데 agent JSON 으로 읽을 수 없으면 없음으로 보지 않고 이번 회차는 만들지 않는다(`교체 보류`, exit 4). 교체 함수의 herdr 호출(`tab create`, `pane run`, `agent get`, `agent rename`, `tab close`, `agent prompt`)은 모두 바깥 `timeout 20` 안에서 돌아, herdr 가 응답하지 않아도 회차와 agent lock 이 멈추지 않는다. 새 세션의 이름 붙이기는 `agent_launch_pending` 이면 2초 간격으로 15번까지 기다린다. 그래도 못 붙이면(`agent_name_taken` 이면 다른 세션이 쓰는 중) 프롬프트를 보내지 않고 방금 만든 tab 을 닫는다. 배치를 오케스트레이터 둘이 진행하지 않게 하기 위해서다.

## 조회 실패

기존 규칙은 그대로다. 조회가 하나라도 실패한 회차는 진척으로도 완료로도 세지 않는다. 0.4.0 명령에도 같은 규칙을 적용한다.

| 실패 | 조회 오류 이름 | 결과 |
| --- | --- | --- |
| 미해결 이슈 본문 | `이슈 #N 본문` | 그 이슈는 `판정 못 함`. 착수 가능으로 세지 않는다 |
| 선행 이슈 상태 | `선행 이슈 #P 상태` | 그 선행은 끝나지 않은 것으로 본다 |
| `issue-merge deps` 실행·출력 | `선행 이슈 판정` | 착수 가능·선행 대기를 비운다 |
| `issue-start queue` 실행·출력 | `merge 대기열` | 대기열을 비워 표시한다 |
| scheduler 파일 손상 | `merge 대기열 파일` | 파일 이름과 오류 코드를 표시한다. DONE 을 쓰지 않는다 |
| 교체 모드의 `herdr agent get <orch>` (lock 안 재확인) | 로그 `교체 보류 — … 다시 조회하지 못했다` | 이번 회차는 교체를 만들지 않는다. `agent_not_found` 만 없음으로 보고, exit 0 이어도 읽을 수 없는 응답은 판정 불가다 |
| herdr agent 목록 | `herdr 에이전트 목록` | 오케스트레이터를 없음으로 보지 않는다. 깨우기·교체를 보류한다 |

`issue-start`·`issue-merge` 스킬이 없으면 watchdog 은 시작하지 않는다(exit 2). 0.4.0 판정을 대신할 예비 로직을 두지 않기 위해서다. 플러그인 설치는 이 조건을 늘 만족한다. 스킬 하나만 홈에 설치한 경우는 herdr-orch 의 `start-tab.sh` 가 이미 issue-start 를 요구하는 것과 같다.

## 유지한 계약

- 경로 `<state-dir>/status.txt`, `watchdog.log`, `DONE`, `issues.txt` 와 기본 `<repo>/.issue/watchdog`.
- `watch-tab.sh` 출력 `STARTED <tab> <pane>`, `EXISTS <tab>`.
- `start-tab.sh` 출력 형식과 기존 exit. 새 상태는 `LAUNCH_IN_PROGRESS`, `LAUNCH_LOCK_FAILED`(둘 다 exit 4, tab 을 만들지 않음)다.
- `status.txt` 의 기존 섹션과 줄. 새 줄은 `[merge 대기열]` 섹션, `판정 못 함:` 줄, 다른 workspace 오케스트레이터 표시다.
- `watchdog.test.mjs` 8건, `watch-tab.test.mjs` 6건은 단언을 바꾸지 않고 통과한다. `watchdog.test.mjs` 의 가짜 herdr 에는 실측한 `agent get` 응답(찾으면 `result.agent`, 없으면 `agent_not_found` exit 1)을 더했다. 이전 stub 은 이 명령에 빈 응답·exit 0 으로 답해 실제 herdr 와 달랐다.

## #219 점검 항목

#219(복잡도 점검과 아키텍처 리뷰)는 아래를 확인한다.

1. 선행 게이트, PR 판정(merge 대기열), 워크트리 소유를 watchdog 과 0.4.0 모듈이 따로 정본으로 저장하지 않는다. watchdog 상태 디렉터리에는 `status.txt`·`watchdog.log`·`DONE`·`issues.txt`·회차 입력 파일(`deps-facts.<pid>.*`, 프로세스마다 따로)만 있다.
2. 선행 섹션 파서는 `predecessorNumbers` 하나다. `skills/` 에 `## 선행 이슈` 를 따로 파싱하는 셸 코드가 없다.
3. herdr agent 세션을 띄우는 코드는 `start-tab.sh` 와 watchdog 교체 모드 둘이고, 둘 다 `issue-start agent-launch` 를 거친다. `watch-tab.sh` 는 agent 가 아닌 watchdog 셸 tab 을 열고, 같은 버전 tab 이 있으면 `EXISTS` 로 멈춘다. 그래도 감시 tab 이 둘 뜨는 경우(동시 실행, 다른 workspace)는 위 lock 과 관측 시각 비교가 교체를 하나로 막는다.
4. `agent-launch` Journal 기록과 `agent` lock 이 doctor 에 보인다. 띄우는 중이면 진행 중, 띄우다 죽었으면 복구 안내가 나온다.

## 검증

| 확인 | 근거 |
| --- | --- |
| 기존 watchdog·watch-tab 테스트 유지 | `watchdog.test.mjs` 8건, `watch-tab.test.mjs` 6건 |
| watchdog 둘이 동시에 교체해도 하나 | `watchdog-integration.test.mjs` 첫 두 테스트, before/after 재현 S1 |
| 응답 없는 오케스트레이터 교체 시 이름 이전, 살아 있는 오케스트레이터가 있으면 교체 취소, 재확인 조회 실패면 보류, 기동 중 이름 거부는 대기 | `watchdog-integration.test.mjs`, 재현 S2 |
| herdr 이름 유일성·오류 코드 | 실측 `after/herdr-name-probe.txt`(herdr 0.9.3, 격리 세션) |
| 다른 workspace 오케스트레이터를 없음으로 보지 않음 | `watchdog-integration.test.mjs`, 재현 S3 |
| 선행 게이트가 `issue-merge deps` 와 같은 이슈 집합에서 같은 판정 | `watchdog-integration.test.mjs`(트래커 경로와 비교), `issue-deps.test.mjs` `--facts`, 재현 S4 |
| herdr-orch·issue-create 동시 착수가 하나 | `start-tab.test.mjs` #257 두 테스트, 재현 S5 |
| 조회 실패 시 DONE 없음 | `watchdog-integration.test.mjs` 대기열 손상·herdr 실패, 기존 `watchdog.test.mjs` 완료 판정 |
| agent-launch 의 lock·기록·복구 안내 | `issue-agent-launch.test.mjs` |
