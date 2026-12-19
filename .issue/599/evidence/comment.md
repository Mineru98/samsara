## 작업 요약

비관리 위치(`.issue/` 없는 저장소의 main·이슈 형식 브랜치, Git 밖 폴더)에서 리터럴 스크립트 경로를 넘긴 `bash|sh|zsh|dash x.sh`·`source x.sh`·`. x.sh` 를 `./x.sh` 와 같게 위임합니다.
`bash -c`·`sh -c`·`dash -c` 는 인자 문자열을 앞의 `cd` 를 반영한 위치에서 다시 판정해, Git 호출·위치 옵션·관리 저장소 경로가 없을 때만 위임합니다.
`eval`, 동적 명령어, ANSI-C 인용, 관리 저장소 대상, gate 미통과 관리 이슈 브랜치, override 거부는 그대로입니다.

## 판정 비교

같은 PreToolUse 입력을 `hooks/start-gate.mjs` 에 넣은 결과입니다(도구 `Bash`, `run_terminal_command` 둘 다 같은 값).

| 명령 | 비관리 main | 비관리 이슈 브랜치 | Git 밖 | 관리 이슈 브랜치(gate 없음) |
| --- | --- | --- | --- | --- |
| `bash scripts/x.sh` · `sh` · `zsh` · `dash` | deny → **delegate** | deny → **delegate** | deny → **delegate** | deny → deny |
| `source x.sh` · `. x.sh` | deny → **delegate** | deny → **delegate** | deny → **delegate** | deny → deny |
| `bash -c "echo hi"` · `sh -c "echo hi"` | deny → **delegate** | deny → **delegate** | deny → **delegate** | deny → deny |
| `./scripts/x.sh` · `node scripts/x.mjs` · `make build` | delegate → delegate | delegate → delegate | delegate → delegate | deny → deny |
| `bash -c "git commit -m x"` | deny → deny | deny → deny | deny → deny | deny → deny |
| `bash -c "cd <관리 저장소> && touch a"` | deny → deny | deny → deny | deny → deny | deny → deny |
| `eval "echo hi"` · `$cmd x.sh` | deny → deny | deny → deny | deny → deny | deny → deny |
| `bash <관리 저장소>/x.sh` | deny → deny | deny → deny | deny → deny | deny → deny |
| `bash -c -e "cd <관리 저장소> && git commit -m x"` | deny → deny | deny → deny | deny → deny | deny → deny |
| `bash //dev/stdin` · `zsh -c '=git …'` | deny → deny | deny → deny | deny → deny | deny → deny |

측정: `node .issue/599/evidence/repro.mjs` (before 는 변경 전 hook 코드 `7176b11b`). 판정은 결정적이라 1회 실행입니다. 원본은 `.issue/599/evidence/before/decisions.txt`, `.issue/599/evidence/after/decisions.txt`.

## 변경 파일

- `hooks/start-gate-shell.mjs` — 셸 스크립트 실행 판정 `shellScript()` 추가. `strict`(비관리 완화를 끄는 신호) 계산에서 해당 명령 단위를 빼고, `-c` 문자열은 `cd` 반영 위치에서 다시 판정, `/dev`·`/proc` 경로와 `-c` 뒤 옵션·`zsh -c` 는 계속 strict. 공개 `shellActions()` 시그니처는 그대로
- `hooks/start-gate-review-regressions.test.mjs` — #599 회귀 테스트(두 도구 × 비관리 세 위치 위임/거부, gate 없는 관리 이슈 브랜치 거부)
- `docs/security.md` — 비관리 위치 설명과 셸 형태별 표(`eval`, 스크립트 파일 경유)를 새 정책으로 수정

`hooks/start-gate.mjs` 의 `shellAction()` 은 바꾸지 않았습니다. 비관리 위임 분기(`!action.strict`)가 그대로 새 판정을 받습니다.

## 검증

- `node --test hooks/*.test.mjs` — 607 pass / 0 fail
- `sh scripts/release-check.sh` — `platform-table` 만 실패(코드 트리 변경에 따른 재측정 필요, 이슈 완료 기준의 0.4.10 재측정 대상). 나머지 검사 통과. 원본 `.issue/599/evidence/after/release-check.txt`
- 코드 리뷰(issue-review, 독립 서브에이전트) 4회. 1~2회차 high(`bash -c -e …` 옵션 끼우기, `cd` 뒤 상대 경로) 와 3회차 medium(`zsh -c` 문법)을 고쳐 다시 리뷰. 최종 `7300c497` — critical 0 / high 0 / medium 0 / low 1

## 남은 이슈

- (리뷰 low) 재해석 판정에서 빼는 명령 단위는 연산자로 자른 토큰 기준이고, `-c`·경로 재판정은 리다이렉션 대상을 뺀 명령 단위 기준이라 `bash > log x.sh` 처럼 리다이렉션이 앞에 오면 거부됩니다. 거부 쪽으로만 어긋나 우회는 아닙니다.
- 요구사항 밖이라 계속 거부하는 형태: `bash -lc`, `bash -x x.sh` 처럼 옵션이 더 붙은 형태, `env bash x.sh`·`FOO=1 bash x.sh` 같은 래퍼·앞쪽 할당, `~`·glob 이 든 스크립트 경로, `zsh -c`.
- 이번 변경과 별개로 변경 전부터 최상위 명령으로도 위임되던 틈(리뷰 확인): `… | xargs` 로 Git 호출, `CDPATH` 를 바꾼 뒤 `cd`, 중괄호 확장(`{git,-C}`)·alias·위치 인자로 조립한 명령. `bash -c` 로 감싸도 같은 판정입니다.
