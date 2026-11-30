## 작업 요약

`herdr-orch` 로 버전 배치를 시작하면 `/issue-watch` 감시 tab 을 자동으로 하나 띄운다. 오케스트레이터가 다시 시작하거나 교체 스폰돼도 감시 tab 은 하나만 유지되고, watchdog 이 끝나면(`DONE`) tab 도 함께 사라진다.
`issue-start` 단독 실행에는 연결하지 않았다. 감시 단위는 이슈 하나가 아니라 배치이기 때문이다.

## 변경 전후

화면 변경이 없는 스킬 문서·셸 스크립트 작업이라 캡처 대신 텍스트 증거를 남겼다.

| 완료 기준 | 전 | 후 (실제 herdr 실측) |
| --- | --- | --- |
| 배치 시작 시 감시 tab 이 올바른 인자로 뜬다 | 사람이 별도 tab 에서 `watchdog.sh` 를 직접 실행 | `watch-tab.sh 9.9.9 probe-orch-234 991,992` → `STARTED`. 감시 tab 이 `--repo --version 9.9.9 --orch probe-orch-234 --workspace wC --issues 991,992` 로 실행됨 |
| 재시작·교체 스폰에도 하나만 | 중복 확인 없음 | 같은 명령 재실행 → `EXISTS <같은 tab>`, `watchdog 9.9.9` tab 1개 |
| 배치 완료 시 tab 종료·정리 | watchdog 이 끝나도 셸이 남아 tab 이 열려 있음 | `watchdog.sh ...; exit` 로 실행. watchdog 종료 3초 뒤 tab 이 목록에서 사라짐 |

증거 원문: [before.txt](https://github.com/Mineru98/samsara/blob/main/.issue/234/evidence/before.txt) · [after.txt](https://github.com/Mineru98/samsara/blob/main/.issue/234/evidence/after.txt) · [real-herdr.txt](https://github.com/Mineru98/samsara/blob/main/.issue/234/evidence/real-herdr.txt)

실측은 가짜 버전 `9.9.9` 로 했고, 이미 돌고 있던 `watchdog 0.3.13` tab 은 건드리지 않았다. 진짜 `DONE`(이슈 전부 닫힘·릴리즈 존재)은 가짜 버전으로 만들 수 없어 watchdog 프로세스를 종료시켜 같은 종료 경로를 확인했다. `DONE` 경로는 `watchdog.sh` 가 exit 0 으로 끝나는 같은 경로다.

## 변경 파일

- `skills/herdr-orch/scripts/watch-tab.sh` 는 감시 tab 을 띄우는 새 스크립트다. 이 pane 에 오케스트레이터 이름을 붙이고, workspace 에 `watchdog <버전>` tab 이 없을 때만 새로 연다. 기동 도중 실패하면 만든 tab 을 닫는다.
- `skills/herdr-orch/scripts/watch-tab.test.mjs` 는 herdr stub 으로 기동 인자, 기존 tab 재사용, 다른 버전 무시, 실패 시 정리, 사용법 오류를 검증한다.
- `skills/herdr-orch/SKILL.md` 와 `references/codex.md` 는 0단계에 감시 tab 절차를, 4단계에 감시 tab 자동 정리 규칙을 넣었다.
- `skills/issue-watch/SKILL.md` 의 띄우기 절차에 `; exit` 를 넣고 `watch-tab.sh` 를 안내한다.

## 검증

- `node --test skills/herdr-orch/scripts/watch-tab.test.mjs` 6/6 통과
- `node --test skills/issue-watch/scripts/watchdog.test.mjs` 5/5 통과 (회귀)
- `scripts/build-phase-capability-bundle.mjs --check`, `scripts/check-shared.sh` 통과
- 실제 herdr 0.9.3 에서 `STARTED` → `EXISTS` → watchdog 종료 뒤 tab 소멸 확인
- 코드 리뷰는 서브에이전트가 3회 진행했다. 최종 `4f58bdc` 기준 critical 0 / high 0 / medium 1 / low 7. 앞선 medium 2건(실패 시 빈 tab 이 남아 `EXISTS` 로 고착)은 고쳤다

## 남은 이슈

- medium: `herdr tab create` 가 tab 은 만들었는데 응답에서 tab id 를 읽지 못하면(비정상 응답) 정리 trap 이 걸리기 전이라 빈 `watchdog <버전>` tab 이 남는다. 이후 호출은 `EXISTS` 를 낸다. 정상 herdr 응답에서는 생기지 않는다
- low: tab 생성과 watchdog 실행 사이에 SIGINT·SIGTERM 이 오면 정리되지 않는다
- low: 두 오케스트레이터가 거의 동시에 실행하면 감시 tab 이 두 개 생길 수 있다(목록 확인과 생성 사이 잠금 없음)
- low: 오케스트레이터 이름 변경 실패를 알리지 않는다. 버전 문자열 형식을 검증하지 않는다
- low: 테스트가 인자 인용(공백·따옴표)과 tab id 해석 실패 경로를 검증하지 않고, 임시 폴더를 지우지 않는다
