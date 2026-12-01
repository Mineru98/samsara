## 작업 요약

QA cycle 1(3887eae)에서 재현된 D13·D14·D15 를 고쳤습니다. 워크트리 생성이 메타데이터 복사 도중 끊겨도 `--recover` 뒤 워크트리의 `.issue/<n>/` 가 원본과 같아집니다. 읽을 수 없는 메타데이터는 스택 대신 원인 경로와 함께 보류합니다.

- 원인: `carryIssueDir` 가 대상 이름에 바로 `cpSync` 했고, 이미 있는 파일은 크기·내용을 보지 않고 건너뛰었습니다. 재조정의 남은 복사 계산도 같은 규칙이라 잘린 파일을 완료로 봤습니다.
- 복사는 같은 폴더의 임시 이름에 쓴 뒤 rename 합니다. 끊겨도 잘린 파일이 제 이름으로 남지 않습니다.
- 재조정은 원본과 크기·내용이 다른 파일도 남은 복사로 셉니다. 승인된 `--recover` 만 그 파일을 원본으로 다시 옮깁니다. 완료 기록이 있는 워크트리를 재사용할 때는 지금처럼 덮지 않습니다.
- 원본의 파일·폴더를 읽지 못하거나 일반 파일이 아니면(FIFO 등) `✗ 이슈 메타데이터를 옮기지 못했다(<사유>): <경로>` 를 내고 기록을 `recovery-required`(`METADATA_COPY_FAILED`)로 둔 채 exit 7 로 멈춥니다.
- 워크트리 폴더가 사라져 `git status` 를 띄우지 못한 `unknown-state` 는 "워크트리로 등록된 경로 <경로> 가 없다" 를 사유로 보입니다.
- `worktree.md` 분류표와 `19-error-code-map.md` 에 바뀐 동작과 `METADATA_COPY_FAILED` 를 적었습니다. 공통 모듈 사본과 phase capability 번들은 빌드로 다시 만들었습니다.

## 변경 전후

화면이 없는 작업이라 이미지 대신 관측 로그를 증거로 남깁니다. 격리 HOME 과 로컬 bare 원격에서 같은 스크립트(`t205.sh`)를 수정 전(3887eae)과 수정 후 코드로 돌렸습니다. 중단은 PATH 앞 git wrapper 가 `worktree add` 직후 issue-start 를 SIGKILL 하거나, 64MB 파일 복사 중에 실제로 SIGKILL 해서 만들었습니다.

| 시나리오 | 전 | 후 |
| --- | --- | --- |
| D13-a 중단 뒤 대상 `issue.json` 0바이트 → `--recover` | `completed/RECOVERED`, 워크트리 0바이트(원본 64), diff 3줄 | 다른 파일까지 세어 보류(exit 7). `--recover` 뒤 64바이트, diff 0 |
| D13-b 크기는 같고 내용만 다른 파일 | 완료로 판정, diff 5줄 | 보류 뒤 `--recover` 로 diff 0 |
| D13-c 64MB 복사 도중 실제 SIGKILL | 대상 `big.bin` 4.3MB 로 잘려 남음, `--recover` 뒤에도 diff 1줄 | 대상 이름엔 아무것도 없음(임시 파일만). `--recover` 뒤 diff 0, 임시 파일 없음 |
| D15 EACCES 파일 | Node 스택, exit 1, `interrupted/PROCESS_EXITED` | `✗ 이슈 메타데이터를 옮기지 못했다(EACCES): <경로>`, exit 7, `recovery-required/METADATA_COPY_FAILED`. 고친 뒤 `--recover` 로 diff 0 |
| D15 FIFO | Node 스택, exit 1 | `(일반 파일이 아니다): <경로>`, exit 7. 치운 뒤 `--recover` 로 diff 0 |
| D14 T59 워크트리 폴더 삭제 | `조회하지 못했다: ` 로 사유가 빔 | `조회하지 못했다: 워크트리로 등록된 경로 <경로> 가 없다`. `unknown-state`, `retryable=false`, exit 7 유지 |
| 4.6 T06 add 뒤 SIGKILL | 재실행 exit 7, `--recover` 로 diff 0, 재요청 멱등 | 같음 |
| 4.6 T33·T57 다른 브랜치로 전환·커밋 | `conflicting-state`, exit 7, 사용자 파일 보존 | 같음 |
| 4.6 T08 미커밋 사용자 변경 | `externally-modified`, exit 7, 변경 보존 | 같음 |

QA 하네스 `s04`·`s26` 도 수정 전후에 돌렸습니다. 두 하네스는 파일이 작아 이번 실행에서는 수정 전에도 잘린 파일이 생기지 않았습니다(전후 모두 diff 0). 잘림의 결정적·실측 재현은 위 D13-a~c 입니다. QA 의 `s05`(a) 는 Journal 을 손으로 고치면서 checksum 이 깨져 `JOURNAL_CORRUPT` 로 빠지므로 재조정 경로를 타지 않습니다. 그래서 실제 SIGKILL 로 `running` 기록을 남긴 뒤 대상 파일만 잘라 같은 상태를 만드는 D13-a 로 대신했습니다.

원본: [after/qa1/t205.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/after/qa1/t205.txt) · [before/qa1/t205.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/before/qa1/t205.txt) · [after/qa1/s04.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/after/qa1/s04.txt) · [after/qa1/s26.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/after/qa1/s26.txt) · [t205.sh](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/t205.sh)

## 검증

- 전체 회귀 `node --test $(git ls-files '*.test.mjs')`: 수정 전 895건 pass 884 / fail 0 / skip 11, 수정 후 901건 pass 890 / fail 0 / skip 11. skip 은 모두 Worktrunk(wt) 미설치·플랫폼 조건입니다. [before/qa1/tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/before/qa1/tests.txt) · [after/qa1/tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/after/qa1/tests.txt)
- `sh scripts/check-shared.sh` 17 원본·64 사본 일치, `node scripts/build-phase-capability-bundle.mjs --check` closure 92/92 · 사본 3개 일치.
- `issue-start-recovery.test.mjs` 에 테스트 6개를 더했습니다(잘림·내용 다름 복구, 완료 워크트리 재사용 시 덮지 않음, EACCES 파일, EACCES 폴더, FIFO, T59 사유). 재사용 테스트를 뺀 5개는 수정 전 코드에서 실패하고 수정 후 통과합니다.
- 코드 리뷰(issue-review, 분리된 서브에이전트) 2회. 1회차 medium 2·low 1 중 하위 폴더 EACCES 크래시를 고쳤습니다. 2회차는 critical·high 0, low 5 입니다.

## 남은 이슈

- 생성은 끝났는데 `completed` 기록 쓰기만 실패해 기록이 `running` 으로 남고, 그 뒤 사용자가 워크트리의 메타데이터를 고쳤다면 `partially-executed` 로 보류됩니다. 사용자가 `--recover` 를 승인하면 원본으로 덮입니다. "크기·내용이 다르면 완료로 보지 않는다" 기준과 맞바꾼 절충입니다. 보류 사유가 "원본과 다르다" 를 함께 말하므로 승인 전에 알 수 있습니다.
- 대상(워크트리) 쪽 `mkdir`·`symlink` 실패는 아직 `METADATA_COPY_FAILED` 로 감싸지 않습니다. 복사 실패는 원인이 대상 쪽(ENOSPC 등)이어도 원본 경로로 보고되고, 그때 남은 임시 파일을 지우지 않습니다. 보류 안내 문구는 "이 파일을" 로 고정돼 있습니다(리뷰 low).
- 권한·FIFO 테스트는 root 에서만 건너뜁니다. Windows 에서는 실패할 수 있습니다(리뷰 low).
- #205 원래 기준 4(checkpoint ref push)는 #219 에서 기능이 삭제돼(ADR-017) 글자 그대로는 해당하지 않습니다(SUMMARY N01). 오케스트레이터 결정 대상이라 이슈 본문은 바꾸지 않았습니다.
