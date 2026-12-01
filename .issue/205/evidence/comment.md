## 작업 요약

QA cycle 1(3887eae)에서 재현된 D13·D14·D15 를 고쳤습니다. 워크트리 생성이 메타데이터 복사 도중 끊겨도 `--recover` 뒤 워크트리의 `.issue/<n>/` 가 원본과 같아집니다. 읽을 수 없는 메타데이터는 스택 대신 원인 경로와 함께 보류합니다.

- 원인: `carryIssueDir` 가 대상 이름에 바로 `cpSync` 했고, 이미 있는 파일은 크기·내용을 보지 않고 건너뛰었습니다. 재조정의 남은 복사 계산도 같은 규칙이라 잘린 파일을 완료로 봤습니다.
- 복사는 같은 폴더의 임시 이름에 쓴 뒤 rename 합니다. 끊겨도 잘린 파일이 제 이름으로 남지 않습니다.
- 재조정은 원본과 크기·내용이 다른 파일도 남은 복사로 셉니다. 승인된 `--recover` 만 그 파일을 원본으로 다시 옮깁니다. 완료 기록이 있는 워크트리를 재사용할 때는 지금처럼 덮지 않습니다.
- 복구와 재조정은 워크트리 쪽 같은 자리가 원본과 같지 않으면(내용이 다른 파일, FIFO·폴더처럼 종류가 다른 것, 다른 링크, 읽을 수 없는 파일·폴더, `.issue`·`.issue/<n>` 자리가 폴더가 아님) 완료로 보지 않습니다. `--recover` 가 그 자리를 원본으로 바꾸고, 바꿀 수 없으면(파일과 폴더가 엇갈린 자리, 읽을 수 없는 폴더) 경로와 함께 보류합니다. 완료 기록이 있는 워크트리를 재사용할 때는 이 비교와 임시 파일 정리를 하지 않아 워크트리 쪽을 건드리지 않습니다.
- 원본이나 워크트리 쪽에서 메타데이터를 읽거나 쓰지 못하면(EACCES, FIFO 같은 일반 파일이 아닌 것, 공간 부족 등) 스택 대신 `✗ 이슈 메타데이터를 옮기지 못했다(<사유>): <원인 경로>` 를 냅니다. 파일 복사 실패는 `<원본> → <대상>` 을 함께 적습니다. 기록은 `recovery-required`(`METADATA_COPY_FAILED`)로 두고 exit 7 로 멈춥니다.
- 복사에 실패하면 그 자리에서 임시 파일을 지웁니다. 이전 실행이 남긴 `.<이름>.samsara-copy` 는 재조정이 남은 일로 세고 `--recover` 가 지웁니다. `--recover` 도중 실패하면 이어서 실행하던 기록(`running`·`interrupted`)에도 `METADATA_COPY_FAILED` 와 원인을 남깁니다.
- `copy-issue-metadata` 보류, dry-run, `--recover` 출력에 `· --recover 가 원본으로 바꿀 자리(원본과 다르다): <경로>`, `· --recover 가 지울 임시 파일: <경로>`, `· 파일과 폴더가 엇갈려 --recover 로 바꿀 수 없다. 직접 치운다: <경로>`, `· 읽을 수 없어 --recover 가 보류할 폴더. 권한을 고친다: <경로>` 를 한 줄씩 보입니다. 사용자가 무엇이 덮이는지 보고 승인합니다. 덮어쓰기 자체는 그대로입니다.
- 워크트리 폴더가 사라져 `git status` 를 띄우지 못한 `unknown-state` 는 "워크트리로 등록된 경로 <경로> 가 없다" 를 사유로 보입니다. 브랜치·워크트리 목록 조회가 출력 없이 실패해도 exit 코드를 사유로 적습니다.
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
| D13-d 중단 뒤 남은 임시 파일(원본에는 없는 `.gone.txt.samsara-copy`) | `already-completed` 로 닫힘, 파일이 남아 diff 1줄 | 보류(exit 7) 뒤 `--recover` 가 지움, diff 0 |
| D15-c 워크트리 `.issue/129` 에 쓸 수 없음 | Node 스택, exit 1 | `(EACCES): <원본> → <대상>`, exit 7, 임시 파일 0개. 권한 복구 뒤 `--recover` 로 diff 0 |
| D13-a·b·c·d 바꿀 자리·지울 임시 파일 표시 | 표시 없음 | 보류·`--recover` 출력에 `.issue/129/issue.json`·`plan.md` 를 바꿀 자리로, `.big.bin.samsara-copy`·`.gone.txt.samsara-copy` 를 지울 임시 파일로 보임 |
| D14 T59 워크트리 폴더 삭제 | `조회하지 못했다: ` 로 사유가 빔 | `조회하지 못했다: 워크트리로 등록된 경로 <경로> 가 없다`. `unknown-state`, `retryable=false`, exit 7 유지 |
| 4.6 T06 add 뒤 SIGKILL | 재실행 exit 7, `--recover` 로 diff 0, 재요청 멱등 | 같음 |
| 4.6 T33·T57 다른 브랜치로 전환·커밋 | `conflicting-state`, exit 7, 사용자 파일 보존 | 같음 |
| 4.6 T08 미커밋 사용자 변경 | `externally-modified`, exit 7, 변경 보존 | 같음 |

QA 하네스 `s04`·`s26` 도 수정 전후에 돌렸습니다. 두 하네스는 파일이 작아 이번 실행에서는 수정 전에도 잘린 파일이 생기지 않았습니다(전후 모두 diff 0). 잘림의 결정적·실측 재현은 위 D13-a~c 입니다. QA 의 `s05`(a) 는 Journal 을 손으로 고치면서 checksum 이 깨져 `JOURNAL_CORRUPT` 로 빠지므로 재조정 경로를 타지 않습니다. 그래서 실제 SIGKILL 로 `running` 기록을 남긴 뒤 대상 파일만 잘라 같은 상태를 만드는 D13-a 로 대신했습니다.

원본: [after/qa1/t205.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/after/qa1/t205.txt) · [before/qa1/t205.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/before/qa1/t205.txt) · [after/qa1/s04.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/after/qa1/s04.txt) · [after/qa1/s26.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/after/qa1/s26.txt) · [t205.sh](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/t205.sh)

## 검증

- 전체 회귀 `node --test $(git ls-files '*.test.mjs')`: 수정 전 895건 pass 884 / fail 0 / skip 11, 수정 후 910건 pass 899 / fail 0 / skip 11. skip 은 모두 Worktrunk(wt) 미설치·플랫폼 조건입니다. [before/qa1/tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/before/qa1/tests.txt) · [after/qa1/tests.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/205/evidence/after/qa1/tests.txt)
- `sh scripts/check-shared.sh` 17 원본·64 사본 일치, `node scripts/build-phase-capability-bundle.mjs --check` closure 92/92 · 사본 3개 일치.
- `issue-start-recovery.test.mjs` 에 테스트 15개를 더했습니다. 다루는 것은 잘림·내용 다름 복구와 보류·dry-run 의 바꿀 자리 목록, 완료 워크트리 재사용 시 파일·임시 이름 파일을 건드리지 않음, 남은 임시 파일 표시·정리, 원본 링크 자리의 다른 것, 워크트리 쪽 `.issue/<n>` 자리의 파일, 워크트리 쪽 자리의 FIFO·폴더·읽을 수 없는 파일, 워크트리 쪽 폴더 쓰기·읽기 실패와 기록의 실패 원인, 원본 EACCES 파일·폴더, FIFO, T59 사유입니다. 재사용 테스트를 뺀 14개는 수정 전 코드(3887eae)에서 실패하고 수정 후 31개 모두 통과합니다. 권한·FIFO 테스트는 Windows 와 root 에서 건너뛰고, 실패해도 권한을 되돌립니다.
- 코드 리뷰(issue-review, 매번 새 서브에이전트) 7회, 마지막 리뷰 대상은 29345d6 입니다. 1회차 medium 2·low 1, 2회차 low 5, 3회차 medium 1·low 3, 4회차 medium 2·low 4, 5회차 low 3, 6회차 high 1·medium 1·low 3 에서 지적된 결함을 고쳤습니다. 7회차는 critical·high·medium 0, low 4 입니다.

## 남은 이슈

- 생성은 끝났는데 `completed` 기록 쓰기만 실패해 기록이 `running` 으로 남고, 그 뒤 사용자가 워크트리 메타데이터를 고쳤다면 `partially-executed` 로 보류됩니다. 사용자가 `--recover` 를 승인하면 원본으로 덮입니다. 덮일 파일은 보류·dry-run 출력에 목록으로 나오므로 승인 전에 알 수 있습니다.
- 원본에 `foo` 와 `.foo.samsara-copy` 가 함께 있으면 임시 이름이 겹쳐 하나가 빠질 수 있습니다. 리뷰가 코드를 읽고 지적한 것이고 재현은 하지 않았습니다. 이런 이름은 드물어 이번 범위에서 고치지 않았습니다.
- 7회차 리뷰 low 4건은 고치지 않았습니다. 첫째, 임시 이름이 원래 이름보다 14바이트 길어 242바이트를 넘는 파일 이름은 ENAMETOOLONG 으로 보류됩니다. 둘째, 새 워크트리를 만들 때(복구가 아닐 때) 워크트리 쪽 `.issue` 자리가 폴더가 아니면 경고 없이 건너뜁니다. 막 만든 워크트리라 생길 가능성은 낮습니다. 셋째, 기록 없이 기존 워크트리를 재사용하다 복사가 실패해도 `--recover` 를 안내하는데, 이때는 붙이지 않은 실행과 같습니다. 넷째, 워크트리 쪽 권한 실패의 dry-run 출력은 테스트가 없습니다. 코드상 동작은 원본 쪽과 같습니다.
