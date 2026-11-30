## 작업 요약

일회용 배치 watchdog 을 `/issue-watch` 스킬(`skills/issue-watch/`)로 일반화했습니다. 저장소·버전·이슈·오케스트레이터·workspace 는 모두 인자로 받고, 점검 항목 5종과 안전 규칙은 원본대로 유지했습니다.
`status.txt` 는 섹션 제목이 있는 한국어 블록으로, 로그·체크·merge 상태는 사람이 읽는 한국어 요약(원래 값은 괄호)으로 바꿨습니다.
UI 가 없는 스크립트라 화면 대신 **같은 herdr·gh stub 데이터로 원본과 새 스크립트를 돌린 출력**을 비교합니다.

## 변경 전후

| 전 (원본 스크립트) | 후 (`watchdog.sh`) |
| --- | --- |
| ![원본 watchdog 의 status.txt 와 로그 - 전](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/233/evidence/before/watchdog-output.webp) | ![issue-watch watchdog 의 status.txt 와 로그 - 후](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/233/evidence/after/watchdog-output.webp) |

빨간 박스가 변경 구간입니다. 위는 1회 점검 `status.txt`(오케스트레이터 working, #858 조회 실패, #850 선행 대기), 아래는 깨우기가 계속 실패하는 정체 시나리오 로그입니다.
원문 텍스트: [before/original-status.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/233/evidence/before/original-status.txt) · [after/status.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/233/evidence/after/status.txt) · [after/log.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/233/evidence/after/log.txt)

## 변경 파일

- `skills/issue-watch/scripts/watchdog.sh` — 새 watchdog. 인자 파싱·검증, 섹션별 함수(`check_agents` `check_issues` `check_dependencies` `check_prs` `check_repo` `write_status` `check_completion` `handle_stall` `spawn_replacement`), 한국어 표기 변환
- `skills/issue-watch/scripts/watchdog.test.mjs` — herdr·gh stub 테스트 5개
- `skills/issue-watch/SKILL.md` — 언제 쓰는지, 띄우는 법, 인자, 출력 읽는 법, 종료 조건
- `skills/herdr-orch/SKILL.md` — 2절 감시에 `/issue-watch` 를 별도 tab 으로 띄우는 안내 한 줄
- `README.md` — 스킬 목록에 `issue-watch` 항목

원본과 달라진 동작(안전 쪽 보강):

- herdr 조회가 실패한 회차에는 오케스트레이터 상태를 모르므로 깨우기·교체를 보류합니다. 원본은 정체 판정이 겹치면 교체를 스폰할 수 있었습니다.
- 교체 스폰을 시도하면 성공·실패와 관계없이 연속 실패 횟수를 비웁니다. 스폰 실패 뒤 working 오케스트레이터를 두고 다시 스폰하지 않습니다.
- 선행 이슈 본문 조회 실패도 조회 오류로 셉니다. 상태 폴더가 없으면 만듭니다.
- 상태 폴더 기본값은 `<repo>/.issue/watchdog`(이미 gitignore 대상)이며 `--state-dir` 로 바꿀 수 있습니다.

## 검증

- `bash -n` 통과, `shellcheck` 0.11.0 경고 0건 — [after/verify.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/233/evidence/after/verify.txt)
- 필수 인자 누락 → 한국어 사용법 + exit 2, `--interval`·`--spawn-after`·`--timeout` 0 → exit 2
- 스크립트에 `OpenManyfast`·`w9`·`0.2.21`·`orch-0221`·절대경로 없음(grep exit 1)
- `node --test skills/issue-watch/scripts/watchdog.test.mjs` 5/5 통과
  - 1회 점검에서 `status.txt` 가 한국어 섹션으로 나오고 조회 실패를 `조회 오류` 로 표시
  - 조회 실패 회차는 상태가 바뀌어도 `진척 없음` 이 초기화되지 않음
  - 완료는 오류 없는 조회 2회 연속에서만 `DONE` 기록·종료. 정상→오류→정상→오류→정상 5회는 완료 아님
  - 깨우기 실패 → 교체 스폰, working·blocked 는 건드리지 않음, 오케스트레이터 부재 → 스폰, herdr 실패 → 보류, 스폰 실패 뒤 working 은 재스폰 안 함
- 안전 규칙 4종을 일부러 깨뜨린 사본에서 각각 테스트가 실패하는 것을 확인(변이 검사)
- jq 식 3개는 실제 `jq` 로 샘플 GitHub JSON 에 돌려 출력 형식 확인(stub 은 jq 결과를 흉내 냄)
- 코드 리뷰(issue-review) 2회: 1차 medium 2건 수정 후 2차 critical 0 / high 0 / medium 0 / low 6

## 남은 이슈

리뷰 low 지적(고치지 않음):

- `--repo` 에 연결 워크트리 경로를 주면 메인 체크아웃이 워크트리 목록에 남아 완료가 나지 않습니다. branch 없는(detached) 워크트리는 목록에서 빠지고, `git worktree list` 실패는 오류로 세지 않습니다(원본과 같음).
- 이슈 본문 조회가 실패하면 그 이슈가 `착수 가능` 으로 표시됩니다(오류로 기록되어 진척·완료에는 영향 없음).
- 진행 중 체크의 conclusion 이 빈 문자열이면 jq `//` 가 대체하지 못해 `결과 없음` 으로 표시될 수 있습니다(원본 jq 식과 같음).
- 완료 알림 `agent prompt`, 스폰 중 `pane run`·`agent rename` 에 timeout 이 없고 실패 확인이 없습니다(원본과 같음).
- bash 4.4 미만(macOS 기본 3.2)에서는 `--issues` 없이 실행하면 빈 배열 전개로 죽습니다.
- 실제 herdr 에서 tab 을 띄워 돌린 확인은 아직 하지 않았습니다(stub 검증만).
