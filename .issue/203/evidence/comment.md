## 작업 요약

워크트리 생성이 중간에 끊겨도 어디까지 실행됐는지 남도록 파일 기반 Operation Journal 을 추가했습니다.
`tools/shared/issue-journal.mjs` 가 단일 원본이고, `issue-start worktree` 의 생성 경로에만 연결했습니다.
Journal 은 정본이 아닙니다. 승인 여부를 정하지 않고, 기록한 상태(`status`)와 실제로 관측한 상태(`observedState`)를 따로 저장합니다.

## 변경 전후

임시 bare 원격, clone, 가짜 HOME 에서 같은 스크립트(`probe.mjs`)로 관측했습니다. 이미지 대신 관측 로그를 증거로 남깁니다.

| 시나리오 | 전 | 후 |
| --- | --- | --- |
| `worktree --dry-run` | journal 없음 | journal 없음, 전후 해시 동일 |
| 생성 성공 | 기록 없음 | `completed` (requested>prepared>running>completed) |
| 경로가 이미 있음(실행 전 실패) | 기록 없음 | `failed` / `PATH_EXISTS` |
| `git worktree add` 가 브랜치를 만든 뒤 실패 | 기록 없음 | `recovery-required` / `ADD_FAILED`, `observedState.branchExists=true` |
| 생성 뒤 다시 `--dry-run` | 기록 없음 | journal 해시 동일 |
| 생성 뒤 journal 기록 실패 | 해당 없음 | 경고만 내고 `.issue/<번호>/` 복사·`WORKTREE_PATH` 출력 계속 (exit 0) |
| 실패 뒤 실제 상태 조회 불가 | 해당 없음 | `interrupted` / `ADD_FAILED`, `observedState=null` |
| `GH_TOKEN`·`*_API_KEY` 값 | 해당 없음 | journal 에 없음 |
| 권한 | 해당 없음 | 디렉터리 700, 파일 600 |

원본: [before/probe.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/203/evidence/before/probe.txt) · [after/probe.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/203/evidence/after/probe.txt) · [before/tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/203/evidence/before/tests.txt) · [after/tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/203/evidence/after/tests.txt) · [after/dryrun-settings.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/203/evidence/after/dryrun-settings.txt)

## 완료 기준 대응

| 완료 기준 | 근거 |
| --- | --- |
| 허용되지 않은 상태 전이가 오류로 거부된다 | `TRANSITIONS` 표 밖의 모든 (from, to) 쌍이 `JOURNAL_INVALID_TRANSITION` 으로 거부되고 레코드가 그대로인지 전수 검사 (`issue-journal.test.mjs` state machine) |
| 쓰기 도중 kill 해도 기존 레코드가 깨지지 않고, 잘린 파일은 손상으로 감지된다(T54) | 2MB 레코드를 연속으로 쓰는 프로세스를 임시 파일이 보이는 순간 SIGKILL 하는 것을 15회 반복했고, 매번 레코드를 정상으로 읽음. 5회 연속 통과. 잘린 파일과 수정된 파일은 `JOURNAL_CORRUPT`, 다른 schemaVersion 은 `JOURNAL_UNSUPPORTED_SCHEMA` |
| 두 linked worktree 에서 같은 Journal 을 읽는다 | 한 linked worktree 의 하위 디렉터리에서 쓰고 다른 linked worktree 에서 전이한 결과를 주 체크아웃까지 세 곳에서 똑같이 읽음 |
| 생성 성공 시 completed, 실패 시 실제 상태 미확인이면 interrupted 또는 recovery-required | 통합 테스트에서 성공은 `completed`, 브랜치가 남은 실패는 `recovery-required`, 실패 뒤 실제 상태를 조회하지 못하면 `interrupted`. `running` 중 `process.exit` 나 잡히지 않은 예외는 `interrupted`. 관측이 변화 없음을 확인한 경우에만 `failed` |
| `worktree --dry-run` 전후로 Journal 디렉터리가 변하지 않는다 | 첫 dry-run 은 디렉터리를 만들지 않음. 기록이 있는 상태에서 dry-run 두 번과 기존 워크트리 재사용 실행 전후로 파일 이름과 내용이 같음 |
| Journal 에 토큰·환경변수 값이 기록되지 않는다 | 스키마 밖 필드는 거부. `errorSummary`·`observedState` 에서 민감한 이름의 환경변수 값, GitHub·Slack 토큰, `Bearer`/`token` 값, URL 자격증명을 가림. 통합 테스트에서 `GH_TOKEN` 값이 journal 파일에 없음 |

## 변경 파일

- `tools/shared/issue-journal.mjs` 는 신규 모듈입니다. 상태 기계, 원자적 쓰기, checksum, 권한, symlink 방어, secret 가림, 보존 정책을 담고 있습니다.
- `tools/shared/issue-journal.test.mjs` 는 신규 단위 테스트입니다(17건).
- `skills/issue-start/scripts/issue-start.mjs` 에서 `cmdWorktree` 를 Journal 에 연결했고 실패 시 실제 상태를 관측하도록 했습니다. 생성 뒤 결과 기록이 실패하면 경고만 내고 나머지 준비를 이어 갑니다.
- `skills/issue-start/scripts/issue-start-base.test.mjs` 에 통합 테스트 5건을 추가했습니다.
- `scripts/build-shared-modules.mjs` 에서 issue-start 사본 대상에 `issue-lock.mjs` 와 `issue-journal.mjs` 를 추가했습니다. 개수를 고정한 테스트 2건도 함께 갱신했습니다.
- `skills/issue-start/scripts/issue-journal.mjs` 와 `issue-lock.mjs` 는 빌드가 만든 사본입니다. 계약 번들 3개는 빌드로 다시 만들었습니다.
- `docs/architecture/0.4.0/11-adr.md` 의 ADR-005 에 상태 기계와 21.2 이벤트 메타데이터 매핑을 적었습니다. ADR-006 에는 저장 위치, 원자적 쓰기, 권한, 보존 정책을 적었습니다.

## 검증

- 같은 범위(`skills/issue-start`, `tools/shared`, `scripts`)의 테스트는 변경 전 117건 통과, 변경 후 139건 통과입니다.
- 전체 스킬 테스트는 374건 모두 통과합니다.
- `sh scripts/check-shared.sh` 결과는 12개 원본, 35개 사본 일치입니다. `node scripts/build-phase-capability-bundle.mjs --check` 결과는 closure 58/58 일치입니다.
- 코드 리뷰는 두 번 했습니다. 1차는 medium 1건, low 5건이었습니다. medium 1건은 저장소 경로에 민감 환경변수 값이 들어 있으면 다음 전이가 실패하는 문제였고 고쳤습니다. 회귀 테스트가 수정 전 코드에서 실패하는 것도 확인했습니다. 2차 결과는 critical·high·medium 0건, low 3건이었습니다. 그중 생성 뒤 기록 실패가 `.issue/` 복사를 막는 결함과 `interrupted` 분기 테스트 공백을 `cbb8387` 에서 고쳤습니다. 기록 실패 회귀 테스트는 수정 전 코드에서 `JOURNAL_CORRUPT` 로 exit 1 이 나는 것을 확인했습니다. 3차 결과는 critical·high·medium 0건, low 3건입니다.

## 남은 이슈

- `completed` 쓰기가 일시적으로 실패한 뒤 정상 종료하면 종료 처리기가 그 레코드를 `interrupted`(`PROCESS_EXITED`)로 바꿉니다. 워크트리는 이미 만들어져 검증된 상태입니다. 확인하지 않았다는 쪽으로 틀리는 것이라 재조정(#205)이 이미 완료된 작업으로 판정할 수 있습니다. (3차 리뷰 low)
- Ctrl+C·SIGTERM 은 `exit` 이벤트를 거치지 않아 SIGKILL 처럼 `running` 으로 남습니다. 지금 주석과 ADR-005 는 SIGKILL 만 적고 있습니다. 이 기록은 재조정(#205)이 다룹니다. (리뷰 low)
- 실제 상태 조회가 실패해도 성공은 `completed` 로 닫는 경로와, 보존 정리 중 임시 파일 경쟁(ENOENT)을 건너뛰는 경로에는 회귀 테스트가 없습니다. (3차 리뷰 low)

## dry-run 의 `.issue/settings.json` 쓰기 (07 gap B) 재현 조건

현재 코드에서는 재현 조건이 없습니다. 07 gap B 의 네 시나리오를 [dryrun-settings.sh](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/203/evidence/dryrun-settings.sh) 로 돌린 결과는 [after/dryrun-settings.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/203/evidence/after/dryrun-settings.txt) 에 있습니다.
현재 브랜치 HEAD `cbb8387` 에서는 네 시나리오 모두 저장소와 HOME 이 바뀌지 않습니다. `ff1d4a7`(#275) 직전 코드에서는 네 시나리오 모두 재현됩니다.

```sh
# 재현(#275 직전 코드)
T=$(mktemp -d); git archive ff1d4a7~1 skills/issue-start/scripts | tar -x -C "$T"
sh .issue/203/evidence/dryrun-settings.sh "$T/skills/issue-start/scripts/issue-start.mjs"
# → 1 sibling, 무시 블록 커밋됨: CHANGED (.issue/settings.json 생성) 등 4건 모두 CHANGED
# 현재 코드
sh .issue/203/evidence/dryrun-settings.sh skills/issue-start/scripts/issue-start.mjs
# → 4건 모두 unchanged
```

`ff1d4a7` 이 dry-run 에서 기준 브랜치 기록, 레거시 설정 이관, `.gitignore` 블록 추가를 막아 해결했습니다. 이 이슈에서 따로 고칠 것은 없습니다.
