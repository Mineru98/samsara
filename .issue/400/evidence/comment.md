## 작업 요약

`issue-start.mjs phase` 와 `agent-launch` 가 `--help`·`-h` 를 받으면 stdout 에 사용법을 내고 exit 0 으로 끝나게 했습니다. issue-end·issue-merge 의 `phase --help` 와 같은 동작이고, `docs/architecture/0.4.0/19-error-code-map.md` 의 CLI 출력 규칙을 따릅니다. migration 가이드의 예외 문장도 지웠습니다.

## 원인

`issue-start.mjs` 의 `main()` 은 `phase`·`agent-launch` 를 전역 `--help` 검사보다 먼저 하위 함수에 넘깁니다. 넘겨받는 `runIssueStartPhase` 와 `runAgentLaunchCli` 에는 help 분기가 없어서 `--help` 를 잘못된 인자로 보고 exit 2 로 끝냈습니다.

## 변경 전후

CLI 동작이라 화면 캡처 대신 명령 출력을 남깁니다. 원본: [before/help-exit.txt](https://github.com/Mineru98/samsara/blob/main/.issue/400/evidence/before/help-exit.txt), [after/help-exit.txt](https://github.com/Mineru98/samsara/blob/main/.issue/400/evidence/after/help-exit.txt), 재현 스크립트 [repro.sh](https://github.com/Mineru98/samsara/blob/main/.issue/400/evidence/repro.sh).

| 명령 | 전 | 후 |
| --- | --- | --- |
| `issue-start.mjs phase --help` / `-h` | exit 2, stderr `✗ PHASE_USAGE` | exit 0, stdout `사용법: node issue-start.mjs phase --request ...`, stderr 없음 |
| `issue-start.mjs agent-launch --help` / `-h` | exit 2, stderr `AGENT_LAUNCH=error code=INVALID_REQUEST` | exit 0, stdout `사용법: node issue-start.mjs agent-launch ...`, stderr 없음 |
| `issue-end.mjs phase --help` / `-h` | exit 0 | exit 0 (변화 없음) |
| `issue-merge.mjs phase --help` / `-h` | exit 0 | exit 0 (변화 없음) |

`agent-launch` 는 `--` 앞 인자만 help 로 봅니다. `--` 뒤 자식 명령의 `--help` 는 그대로 자식에게 넘어가는 것을 임시 저장소에서 실행해 확인했습니다.

## 변경 파일

- `skills/issue-start/scripts/issue-start-phase.mjs` 는 help 분기를 넣고, 사용법 문장을 상수로 모아 오류와 help 가 같은 문장을 씁니다.
- `skills/issue-start/scripts/issue-agent-launch.mjs` 는 `--` 앞 인자에 help 분기를 넣었습니다.
- `skills/{issue-start,issue-end,issue-merge}/contracts/issue-phase-capability-bundle-v1.json` 은 위 두 스크립트의 raw-byte 해시가 바뀌어 `node scripts/build-phase-capability-bundle.mjs` 로 다시 만들었습니다.
- `scripts/cli-usage.test.mjs` 에 두 하위 명령 × 두 플래그 회귀 케이스를 넣었습니다. 이 테스트 커밋(c776b5b)이 수정 커밋보다 먼저 있고, 수정 전에는 `phase --help` 에서 실패하는 것을 확인했습니다.
- `docs/migration-0.4.0.md` 명령줄 사용법 오류 절의 예외 문장을 지웠습니다.

## 검증

- 전체 회귀 `node --test` (scripts, skills, tools, hooks): tests 1176, pass 1164, fail 0, skipped 12. 원본 [after/full-test.txt](https://github.com/Mineru98/samsara/blob/main/.issue/400/evidence/after/full-test.txt). skip 12개는 수정 전 실행에서도 같은 수였습니다.
- `node scripts/build-phase-capability-bundle.mjs --check`: closure 104/104 일치, 사본 3개 일치.
- doc-claims (`.issue/220/evidence/after/doc-claims.mjs`): 대조한 주장 565개, 어긋남 0개. 원본 [after/doc-claims.txt](https://github.com/Mineru98/samsara/blob/main/.issue/400/evidence/after/doc-claims.txt).
- 코드 리뷰(issue-review): critical 0, high 0, medium 0, low 1.

## 남은 이슈

- 리뷰 low 1건. 새 테스트는 `--help` 단독 호출만 고정합니다. `agent-launch x -- <cmd> --help` 가 자식에게 넘어가는 경계와 `phase --request <경로> --help` 가 request 를 처리하지 않는 경계는 테스트로 고정하지 않았습니다. 수동 실행으로는 확인했고, 테스트 보강은 이번 범위 밖으로 둡니다.
