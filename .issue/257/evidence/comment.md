## 작업 요약

목표는 배치 감시(issue-watch)와 herdr 착수 경로가 0.4.0 의 lock·scheduler·상태 조회·의존 그래프와 같은 상태 원천을 쓰게 하는 것입니다. 그래서 같은 상태를 두 곳이 따로 판정하지 않고, agent 가 두 번 뜨지 않게 했습니다.

- watchdog 은 이제 판정을 하지 않습니다. 선행 게이트는 `issue-merge deps --facts` 가, merge 대기열은 `issue-start queue --json` 이 판정하고 watchdog 은 그 결과를 표시합니다. gh 조회 형태는 그대로 두었습니다.
- herdr agent 를 띄우는 세 경로를 모두 새 명령 `issue-start agent-launch <name>` 아래로 모았습니다. 세 경로는 herdr-orch 의 `start-tab.sh`, 같은 스크립트를 쓰는 issue-create 의 herdr 착수, watchdog 의 교체 오케스트레이터입니다. 이 명령은 #202 lock 에 새로 둔 `agent` 범위(agent 이름 하나 단위)를 쥐고, Journal 에 `agent-launch` 기록을 남깁니다.
- 교체 오케스트레이터는 다음 규칙을 따릅니다.
  - 오케스트레이터를 herdr 전체 목록에서 이름으로 찾습니다.
  - 회차 관측 시각 뒤에 같은 이름의 launch 기록이 있으면 띄우지 않습니다.
  - lock 안에서 그 이름을 다시 확인해, 살아 있으면 tab 을 만들지 않습니다.
  - 깨우기에 답하지 않는 이전 세션은 아직 idle·done 일 때만 이름을 비웁니다.

## 변경 전후

같은 재현 스크립트를 실행했습니다. 가짜 herdr(이름 유일성 흉내)와 가짜 gh, 임시 저장소와 로컬 bare remote 를 씁니다.

| 시나리오 | 전 (`5d9022e`) | 후 (`b4f5c14`) | 기대 |
| --- | ---: | ---: | ---: |
| S1 watchdog 2개 동시 · 교체 tab 수 | 2 | **1** | 1 |
| S2 응답 없는 오케스트레이터 교체 · 이름을 가진 pane | 이전 pane(p1) | **새 pane** | 새 pane |
| S2 · 교체 첫 프롬프트 | 이전 pane 으로 가서 실패 | **새 pane 에 전달** | 새 pane |
| S3 다른 workspace 에 살아 있는 오케스트레이터 · 교체 tab 수 | 1 | **0** | 0 |
| S4 선행 게이트 (목록 밖 `#860` 언급, `status:close` 선행, 본문 조회 실패 #870) | #870 착수 가능, #850 ← #853 #860 | **#850 착수 가능, #870 판정 못 함** | `issue-merge deps` 와 같음(ready 850, unknown 870) |
| S5 start-tab 동시 2회(herdr-orch + issue-create) · tab 수 | 2 | **1** (다른 쪽 `LAUNCH_IN_PROGRESS`) | 1 |

원본: [before/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/257/evidence/before/repro.txt), [after/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/257/evidence/after/repro.txt), 스크립트 [repro.mjs](https://github.com/Mineru98/samsara/blob/main/.issue/257/evidence/repro.mjs).

## 완료 기준

| 기준 | 결과 | 근거 |
| --- | --- | --- |
| `watchdog.test.mjs`, `watch-tab.test.mjs` 기존 테스트 통과 | 충족 | 두 파일은 한 줄도 바뀌지 않았고 14건 모두 통과([after/existing-tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/257/evidence/after/existing-tests.txt)) |
| 이미 agent 가 붙은 이슈는 세 경로 어디서도 중복 실행되지 않음 | 충족 | `start-tab.test.mjs` 의 #257 테스트 2건(issue-create 형태 호출, 동시 착수), `watchdog-integration.test.mjs`(다른 workspace, lock 안 재확인) |
| watchdog 두 개를 동시에 띄워도 교체는 한 번 | 충족 | `watchdog-integration.test.mjs` 첫 두 테스트, 재현 S1 |
| 선행 게이트·PR 판정·워크트리 소유를 두 모듈이 따로 정본으로 저장하지 않음(#219 점검 항목) | 충족 | watchdog 은 `status.txt`·`watchdog.log`·`DONE`·`issues.txt` 와 회차 입력 파일만 씀. 정본 표와 #219 점검 항목은 `docs/architecture/0.4.0/20-watch-integration.md` |
| gh·herdr 조회 실패 시 `DONE` 아님 | 충족 | 기존 완료 판정 테스트에 더해 본문·선행 상태·deps·queue·scheduler 파일 손상·herdr 실패를 조회 오류로 처리(통합 테스트) |
| 관계를 `docs/architecture/0.4.0/` 와 사용자 문서에 적음 | 충족 | 새 문서 20, README 색인, ADR-007 보강(agent lock)과 ADR-012 후속, 19 오류 코드, 13 #219 행, issue-watch·herdr-orch·issue-create 문서, 저장소 README |

## 변경 파일

- `tools/shared/issue-lock.mjs` 는 `agent` 범위(id = herdr agent 이름)를 추가했습니다. 순위는 `worktree` 다음, `git-admin` 앞입니다. 사본은 `build-shared-modules` 로 만들었습니다.
- `skills/issue-start/scripts/issue-agent-launch.mjs` 를 새로 만들었습니다. `issue-start.mjs agent-launch` 가 이 파일을 씁니다. exit 는 감싼 명령의 exit, 75(실행 안 함), 76(lock·Journal 오류) 입니다.
- `skills/issue-start/scripts/issue-observe.mjs` 는 agent lock 을 쥔 launch 를 진행 중으로 보이고, 멈춘 launch 에는 복구 안내를 냅니다.
- `skills/issue-merge/scripts/issue-merge.mjs` 의 `deps` 에 `--facts <file>` 를 더했습니다. 같은 `dependencyGraph` 에 이미 조회한 결과를 넣는 옵션입니다.
- `skills/herdr-orch/scripts/start-tab.sh` 는 확인부터 이름 붙이기까지를 agent-launch 로 감쌌습니다. 새 상태는 `LAUNCH_IN_PROGRESS` 와 `LAUNCH_LOCK_FAILED` 이고, 둘 다 exit 4 입니다.
- `skills/issue-watch/scripts/watchdog.sh` 는 deps·queue 를 읽고, 오케스트레이터를 herdr 전체에서 찾습니다. 교체는 agent-launch 와 교체 모드로 합니다. 새 출력은 `[merge 대기열]` 섹션과 `판정 못 함` 줄입니다.
- 테스트는 `issue-agent-launch.test.mjs`(5건)와 `watchdog-integration.test.mjs`(10건)를 새로 만들었습니다. 기존 파일에는 `start-tab.test.mjs` 2건, `issue-deps.test.mjs` 1건을 더했습니다.
- 문서는 위 완료 기준 표의 목록과 같습니다.

## 검증

- 전체 테스트(`git ls-files '*.test.mjs'` 53개): 전 825건 실패 0, 후 843건 실패 0, 건너뜀은 양쪽 모두 11건입니다([before/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/257/evidence/before/tests.txt), [after/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/257/evidence/after/tests.txt)).
  - 중간 실행 한 번에서 이번 변경과 무관한 `worktree-environment.test.mjs` T48 이 부하 때문에 1번 실패했습니다. 이 파일만 다시 3회 돌렸을 때는 모두 통과했습니다.
- `build-shared-modules --check`, `build-phase-capability-bundle --check` 가 통과했습니다.
- 커밋된 트리로 돌린 `verify-distribution` 결과는 pass 10, fail 0, not-run 3 입니다. not-run 3건은 기준선과 같은 항목입니다.
- 코드 리뷰(issue-review, 별도 서브에이전트)는 세 번 했습니다.
  - 1차는 high 1, medium 1, low 2 를 냈고 모두 고쳤습니다. high 는 lock 안에서 오케스트레이터를 다시 확인하지 않던 문제였습니다.
  - 2차는 critical·high 가 0 이었습니다. low 중 `gh.err` 공유 문제를 고쳤습니다.
  - 마지막 기록은 critical 0, high 0, medium 1, low 2 입니다.

## 남은 이슈

- (medium) 미해결 배치 이슈 자체에 `status:close` 라벨이 붙어 있고 다른 이슈의 선행이 아니면, watchdog 은 그 이슈를 착수 가능으로 보지만 `deps` 는 끝난 것으로 봅니다. merge 직후 닫히기 전 잠깐 생기는 상태이고, 완료(`DONE`) 판정에는 영향이 없습니다. 맞추려면 배치 이슈마다 라벨 조회가 하나씩 늘어나서 API 한도를 고려해 남겼습니다.
- (low) 교체 모드에서 새 세션의 이름 붙이기가 실패하면, cc 기동이 늦은 경우와 이름 충돌을 구분하지 않고 tab 을 닫습니다. 오케스트레이터가 없어지면 다음 회차가 다시 교체하므로 결국 하나로 돌아옵니다.
- (low) 교체 모드의 lock 안 재확인에서 `herdr agent get` 조회가 실패해도, 오케스트레이터가 없는 경우와 똑같이 진행합니다. 이름 붙이기 단계가 중복을 막지만 tab 을 쓸데없이 하나 만들 수 있습니다.
- 실제 herdr 에서는 아직 실측하지 않았습니다. 이름 유일성은 `herdr --skill` 문서를 근거로 stub 에서 흉내 냈습니다.
