## 작업 요약

[오케스트레이터 검토](https://github.com/Mineru98/samsara/issues/195#issuecomment-placeholder)에서 지적한 Grok Build 표시 문제를 보완했습니다.
Grok 은 SessionStart hook 의 표준 출력을 버리지만, 실패한 hook 의 stderr 첫 줄은 scrollback 에 한 줄로 남깁니다([Grok hooks 문서 · Hooks in the Status Row and Scrollback](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/10-hooks.md#hooks-in-the-status-row-and-scrollback)). Grok 이 지원하는 표시 경로는 이것 하나라서 이 경로를 씁니다.
Grok 에서 실행될 때(`GROK_HOOK_EVENT` 가 있을 때)만, 안내가 필요하면 요약 한 줄을 stderr 로 내고 exit 1 로 끝냅니다. Grok 은 hook 실패를 무시하고 세션을 잇습니다. Claude Code·Codex 동작은 그대로입니다.
한 줄에 담기지 않는 전체 설치 명령은 README 에 확인 방법 두 가지(스크립트 수동 실행, `settings.json` 의 `cli` 키)를 적었습니다.

## 완료 기준 대조

| 완료 기준 | 결과 | 근거 |
| --- | --- | --- |
| 필수 CLI 없음·구버전 → 가이드 출력 (Grok 포함) | 충족 | Grok 은 scrollback 한 줄에 문제 CLI 와 수동 실행 명령을 표시. 수동 실행 시 전체 가이드 출력 (after/grok-display.txt) |
| Codex·Grok hook 지원 확인, 제약은 문서에 | 충족 | README 에 Grok 의 표시 제약, `failed, ignored` 표기 이유, 플러그인 UI 조건, 확인 방법 두 가지 |
| hook 실패·지연이 세션을 막지 않음 | 충족 | Grok 문서상 비정상 종료는 fail-open. Claude Code·Codex 경로는 계속 exit 0 |
| 모든 CLI 정상 → 무출력 | 충족 | Grok 에서도 stderr 0바이트, exit 0 (테스트) |
| 나머지 기준(기록, 기존 키 보존, PATH 격리 테스트, wt) | 유지 | 기존 테스트 10건 그대로 통과 |

## 동작 비교 (Grok, gh 미설치)

| 항목 | 전 | 후 |
| --- | --- | --- |
| exit code | 0 | 1 |
| stderr | 0바이트 | 요약 1줄 |
| Grok scrollback | 표시 없음 | `session_start hook (…) failed, ignored: exit code 1: [samsara] CLI 점검: gh 미설치. 설치 안내는 sh "<플러그인>/hooks/check-cli.sh" 를 직접 실행해 확인하세요 (기록: ~/.issue/settings.json 의 cli 키)` |
| 수동 실행 | 전체 가이드 | 전체 가이드 (변화 없음) |

원본: [before/grok-display.txt](https://github.com/Mineru98/samsara/blob/main/.issue/195/evidence/before/grok-display.txt) · [after/grok-display.txt](https://github.com/Mineru98/samsara/blob/main/.issue/195/evidence/after/grok-display.txt) · [after/grok-sim.sh](https://github.com/Mineru98/samsara/blob/main/.issue/195/evidence/after/grok-sim.sh) · [after/test.txt](https://github.com/Mineru98/samsara/blob/main/.issue/195/evidence/after/test.txt)

## 변경 파일

- `hooks/check-cli.mjs` — `GROK_HOOK_EVENT` 가 있고 안내할 것이 있으면 문제 CLI 요약과 수동 실행 명령을 stderr 한 줄로 내고 exit 1
- `hooks/check-cli.sh` — node 종료 코드를 Grok 에서만 전달. node 가 없을 때도 Grok 이면 한 줄 요약과 exit 1
- `hooks/check-cli.test.mjs` — Grok 경우 3건(정상 무출력, 누락·구버전 요약, node 없음)
- `README.md` — Grok 표시 제약과 결과 확인 방법

## 검증

- `node --test hooks/check-cli.test.mjs scripts/*.test.mjs` 32건 통과
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check`, `claude plugin validate .` 통과
- Grok 동작은 `after/grok-sim.sh` 로 `GROK_HOOK_EVENT=session_start` 와 gh 를 뺀 PATH 를 넣어 재현했습니다. 이 컴퓨터에 grok CLI 가 없어 Grok 세션에서 직접 띄워 보지는 않았습니다. scrollback 줄 형식은 Grok 문서의 표기를 그대로 옮긴 예상입니다
- 코드 리뷰(ocr delegation): critical 0 / high 0 / medium 1 / low 3

## 남은 이슈

- medium: 설정 기록이 실패하면(쓰기 권한 없음 등) Grok scrollback 에 요약 대신 node 오류 첫 줄이 보입니다. 같은 원인의 지적이 이미 [#254](https://github.com/Mineru98/samsara/issues/254) 에 있습니다
- low: `~/.issue-plugin` 설정 이전 안내가 처음 한 번 stderr 첫 줄을 차지할 수 있음, 다른 설정 쓰기와의 잠금 없음(#254 와 같음), Grok 경로 일부(설정 파일 손상만, 기능별 CLI 만 누락) 테스트 없음
