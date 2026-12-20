## 작업 요약

착수 게이트 hook 두 개가 stdin 을 기다리는 기한을 **프로세스 시작 기준 2.5초**로 통일했습니다(`hooks/read-stdin.mjs` 공용). 입력이 끝내 닫히지 않으면 `issue-create.mjs` 는 `inspection failed (stdin timeout)` 안내를 남기고 통과하고, `start-gate.mjs` 는 deny 합니다. start-gate 의 판정(git 확인) 기한은 stdin 기한에서 끌어낸 프로세스 시작 + 3.5초라, hook 제한(5초)까지 출력·종료에 1.5초가 남습니다.

## 측정 비교 — 닫히지 않는 stdin

hook 을 닫히지 않는 stdin 으로 반복해 띄우고, 5초(hook 제한)를 넘기면 강제 종료해 timeout 으로 셌습니다. 부하는 20코어(aarch64, node v26.15.0)에서 바쁜 node 프로세스 40·100개입니다.

| hook · 조건 | 회수 | 전 max (ms) | 후 max (ms) | 후 median (ms) | 5초 초과 (전 → 후) | 판정 (후) |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| start-gate · 부하 없음 | 20 | 4,057 | 2,514 | 2,511 | 0 → 0 | deny 20/20 |
| start-gate · 부하 40 | 20 | 4,156 | 2,531 | 2,525 | 0 → 0 | deny 20/20 |
| start-gate · 부하 100 | 20 | 4,277 | 2,556 | 2,541 | 0 → 0 | deny 20/20 |
| issue-create · 부하 없음 | 10 | 5,011 (강제 종료) | 2,513 | 2,511 | **10 → 0** | 안내 후 통과 10/10 |
| issue-create · 부하 100 | 10 | 미측정 (변경 전은 부하 없이도 전부 강제 종료) | 2,569 | 2,546 | - → 0 | 안내 후 통과 10/10 |

- start-gate 의 hook 제한까지 여유: 부하 100 최악값 기준 **0.72초 → 2.44초**.
- 리뷰 지적(판정 기한 축소로 부하 중 잘못된 거부가 늘 수 있다)을 확인하려고, 같은 부하 100에서 닫히는 정상 입력(`git status`, 관리 저장소 cwd)도 쟀습니다. 전 20/20, 후 20/20 위임으로 잘못된 거부는 없었습니다(후 max 276ms).
- 재현 명령 `{ printf '<입력>'; sleep 7; } | timeout 6 node hooks/issue-create.mjs` 는 rc=124·무출력에서 rc=0 · `issue-create hook: inspection failed (stdin timeout)` 로 바뀌었습니다.
- 표의 loadavg 는 1분 평균이라 짧은 측정에서는 늦게 따라옵니다. 원본 JSON 에 함께 남겼습니다.

측정 스크립트와 원본: [measure.mjs](https://github.com/Mineru98/samsara/blob/main/.issue/605/evidence/measure.mjs), [before/](https://github.com/Mineru98/samsara/tree/main/.issue/605/evidence/before), [after/](https://github.com/Mineru98/samsara/tree/main/.issue/605/evidence/after)

## 변경 파일

- `hooks/read-stdin.mjs` (신규) — 기한까지 stdin 을 읽는 `readStdin()`. 기한은 `performance.now()`(프로세스 시작부터 재는 단조 시계) 기준 2.5초, 기동이 늦어도 이미 들어온 입력은 읽도록 최소 200ms 대기.
- `hooks/start-gate.mjs` — 공용 `readStdin` 사용, 판정 기한을 프로세스 시작 + stdin 기한 + 1초로 변경.
- `hooks/issue-create.mjs` — 공용 `readStdin` 사용, 기한 초과 시 `stdin timeout` 안내 후 stdin 을 닫고 끝냄.
- `tests/hook-process.mjs` (신규) — 두 테스트 파일에 중복되던 지연 입력 헬퍼를 공용 `runHook` 으로 옮김. 제한 시간을 넘기면 자식을 죽이고 `timedOut` 으로 돌려줌.
- `hooks/start-gate-fail-closed.test.mjs` — '닫히지 않는 입력' 테스트에 `timeout: 8000` + 헬퍼 6초 제한.
- `hooks/issue-create.test.mjs` — 닫히지 않는 입력에서 5초 전에 안내 후 통과하는 테스트 추가.
- `hooks/read-stdin.test.mjs` (신규) — 기동이 2.7초 늦어도 이미 들어온 입력을 읽는지 확인(최소 대기를 빼면 실패함을 확인).

## 완료 기준

- [x] 닫히지 않는 stdin 에서 `issue-create.mjs` 가 hook 제한 시간보다 먼저 끝나는 테스트 — `hooks/issue-create.test.mjs` '입력이 닫히지 않으면 hook 제한 시간 전에 알리고 통과시킨다'
- [x] 닫히지 않는 stdin 에서 `start-gate.mjs` 가 CPU 부하 중에도 hook 제한 안에 deny 하는 반복 측정 — 위 표(부하 40·100 각 20회, 최대 2,556ms)
- [x] '닫히지 않는 입력' 테스트에 시간 제한 — `{ timeout: 8000 }` + `runHook` 6초 제한. 기한 없는 가짜 hook 으로 `timedOut: true` 가 나오는 것을 확인
- [x] `node --test hooks/*.test.mjs` 통과 — 616/616

## 검증

- `node --test hooks/*.test.mjs` — tests 616, pass 616, fail 0 (Git 경로 환경 변수 해제 셸)
- 코드 리뷰(issue-review, 독립 서브에이전트) 3회. 1차 low 5 · 2차 medium 1 / low 2 를 모두 고쳤고, 최종 커밋 `4f62f95a` 기준 3차는 critical 0 · high 0 · medium 0 · low 2.

## 남은 이슈

- (리뷰 low) `start-gate.mjs` 주석의 "git 확인에 최소 1초" 는 기동이 2.3초를 넘기면 줄어듭니다. 기동이 약 3.3초를 넘기면 git 이 필요한 경로는 정상 입력도 deny 합니다(fail-closed 쪽). 그 구간을 직접 재는 start-gate 수준 테스트는 없습니다.
- (리뷰 low) `issue-create.mjs` 는 프로세스 시작 2.5초 뒤에 도착한 입력을 검사 없이 통과시킵니다. 이전에는 hook 제한(5초)까지 기다렸습니다. fail-open hook 이 hook 제한 전에 끝나도록 하려는 이 이슈의 의도된 트레이드오프입니다.
- macOS·Windows 검증은 후행 이슈 #606 에서 합니다.
