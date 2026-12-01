## 작업 요약 (QA cycle 2 V03)

관측 명령이 손상된 파일을 doctor 와 같은 방식으로 표기하게 하는 것이 목표입니다. QA cycle 2 가 남긴 두 건(E11·E12)을 최신 main(68bd973)에서 다시 재현했습니다. E12 는 실제 결함이라 고쳤습니다. E11 은 제품 결함이 아니었고, 기준을 테스트로 고정했습니다. 이 리포트는 최종 커밋(928db7f) 기준입니다.

| 항목 | 전 (68bd973) | 후 (928db7f) |
| --- | --- | --- |
| E12. Journal 파일 하나만 권한 000, `operations` | `✗ EACCES: permission denied, open '…/20261201T000001Z-trunc.json'`, exit 1. 나머지 기록을 못 봄 | `✗ 읽지 못한 Journal 파일 20261201T000001Z-trunc.json (JOURNAL_PERMISSION_DENIED)` 와 나머지 손상 파일 7개 `(JOURNAL_CORRUPT)`, exit 0 |
| E12. 같은 상태, `doctor --offline` | `✗ EACCES: permission denied, …` 한 줄로 끝남 | `[error] journal: 끝나지 않은 작업 0개, 읽지 못한 파일 8개` 와 `✗ JOURNAL_PERMISSION_DENIED  Journal 파일을 읽지 못했다: …` |
| E12. QA `s09-journal.sh` 마지막 구간(파일 전부 000) | `✗ EACCES: …`, exit 1 | 9개 파일 모두 `(JOURNAL_PERMISSION_DENIED)`, exit 0 |
| E11. 허용값 밖 status scheduler, `queue` | `PR #12`·`#13` 다음 줄에 `✗ 읽지 못한 scheduler 파일 0d6e4079e36703eb.json (SCHEDULER_CORRUPT)`, exit 0 | 같음(코드 변경 없음) |

E11 원인. 68bd973 의 `queue` 는 이미 ✗ 줄을 냅니다. QA `s20-scheduler.sh` 가 `N=3 r node $IS queue` 로 출력을 3줄로 잘라 네 번째 줄인 ✗ 줄이 보이지 않았습니다. 자르지 않은 출력은 `before/qa2-queue-badstatus-full.out` 에 있습니다. doctor 는 같은 파일을 `[error] queue: scheduler 1개, 읽지 못한 파일 1개` 와 `✗ SCHEDULER_CORRUPT` 로 세므로 두 명령의 판정이 같습니다. cycle 3 재검증 때 이 스크립트의 `N=3` 을 늘려야 ✗ 줄이 보입니다.

E12 원인. `tools/shared/issue-journal.mjs` 의 `readFile` 이 `ENOENT`·`ELOOP` 만 Journal 오류로 바꾸고 `EACCES` 는 원래 오류를 다시 던졌습니다. `listOperations` 는 Journal 오류만 읽지 못한 파일로 세므로 권한 오류가 명령 전체를 실패시켰습니다. 이제 `EACCES`·`EPERM` 은 `JOURNAL_PERMISSION_DENIED` 로 바뀝니다. 이미 있던 `JOURNAL_UNREADABLE` 은 issue-merge 의 저장소 단위 보류 코드라 파일 단위 코드로 재사용하지 않았습니다.

원본 출력.

- before: [qa2-journal-one-file-000.out](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/before/qa2-journal-one-file-000.out) · [qa2-s09-journal.out](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/before/qa2-s09-journal.out) · [qa2-s20-scheduler.out](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/before/qa2-s20-scheduler.out) · [qa2-queue-badstatus-full.out](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/before/qa2-queue-badstatus-full.out)
- after: [qa2-journal-one-file-000.out](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after/qa2-journal-one-file-000.out) · [qa2-s09-journal.out](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after/qa2-s09-journal.out) · [qa2-s20-scheduler.out](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after/qa2-s20-scheduler.out) · [qa2-queue-badstatus-full.out](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/after/qa2-queue-badstatus-full.out)
- 재현 도구: [repro.sh](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/tools/qa2/repro.sh) 는 QA 의 `s20-scheduler.sh`·`s09-journal.sh` 를 임시 HOME·`~/.cache` 아래에서 그대로 돌립니다. [full-queue.sh](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/tools/qa2/full-queue.sh) 는 자르지 않은 queue 출력, [one-file.sh](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/355/evidence/tools/qa2/one-file.sh) 는 Journal 파일 하나만 000 인 경우입니다.

## 변경 파일

- `tools/shared/issue-journal.mjs`. `readFile` 이 `EACCES`·`EPERM` 을 `JOURNAL_PERMISSION_DENIED` 로 바꿉니다. 스킬 사본 2개와 capability bundle 3개는 빌드로 다시 만들었습니다.
- `skills/issue-start/scripts/issue-observe.test.mjs`. 권한 000 파일이 있어도 `operations` 가 나머지 작업을 보이고 그 파일을 코드와 함께 세며 `EACCES` 문구가 없는지, doctor 가 같은 코드를 내는지 확인합니다. root 와 Windows 는 권한 0 파일도 읽으므로 건너뜁니다. 허용값 밖 status 테스트에 `queue` 사람용 ✗ 줄 단언을 더했습니다.
- `docs/architecture/0.4.0/19-error-code-map.md`, `skills/issue-start/references/observe.md`. 새 코드를 Journal 손상 코드 행에 적었습니다.
- `README.md`. 플랫폼 표 저장소 검사 행을 928db7f 의 코드 트리 실측으로 다시 만들었습니다.

## 검증

- 전체 회귀 `node --test $(git ls-files '*.test.mjs')`(TMPDIR 은 `~/.cache` 아래). 1059건 중 1047 통과, 실패 0, skip 12.
- `sh scripts/check-shared.sh` 19개 원본·71개 사본 일치. `node scripts/build-phase-capability-bundle.mjs --check` 사본 3개 일치. `node scripts/platform-table.mjs --check` 통과.
- 새 권한 테스트는 68bd973 의 Journal 모듈로 돌리면 `✗ EACCES: permission denied` 로 실패합니다. E11 단언은 수정 전에도 통과합니다(동작이 이미 맞았다는 근거).
- 코드 리뷰 2회. 1차의 low 지적(Windows 에서 `chmod 0` 이 읽기를 막지 않아 새 테스트가 실패)을 고쳤고, 2차 결과는 critical 0 · high 0 · medium 0 · low 1 입니다.
- 첫 전체 실행에서 `tools/shared/issue-lock.test.mjs` 의 대기 시간 테스트 하나가 `waited 295ms` 로 실패했습니다. 단독 3회와 이후 전체 2회는 통과했습니다. 이 변경은 lock 코드를 건드리지 않아 부하에 따른 시간 흔들림으로 봅니다(추정).

## 남은 이슈

- 리뷰 low 1건. `readFile` 변환은 `operations` 밖의 경로도 바꿉니다. Journal 정리(prune)는 권한 000 파일을 건너뛰고, `transition`·`readOperation` 은 Node 원문 대신 `JOURNAL_PERMISSION_DENIED` 한 줄로 끝나며, `issue-merge close` 는 멈추는 대신 `JOURNAL_UNREADABLE` 로 보류합니다. 모두 기존 `JOURNAL_CORRUPT` 처리와 같은 방향이지만 이 경로들을 직접 단언하는 테스트는 없습니다.
- QA `s20-scheduler.sh` 의 `N=3` 은 queue ✗ 줄을 자릅니다. cycle 3 재검증에서 줄 수를 늘려야 기준 1을 눈으로 확인할 수 있습니다.
- fe-qa cycle 3 재검증은 오케스트레이터가 확인합니다.
