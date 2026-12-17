## 작업 요약

비관리 위치(`.issue/` 가 없는 Git 저장소, Git 밖 폴더)에서 PowerShell·rg·sed 같은 리터럴 읽기 명령을 호스트 권한 처리로 넘깁니다. gate 기록이 없는 관리 이슈 브랜치와 기존 쓰기·실행 차단은 그대로입니다.

## 변경 전후

| 훅 작업 위치 | 변경 전 | 변경 후 |
| --- | --- | --- |
| 비관리 main, Git 밖: 리터럴 읽기 9종 | `deny` | 위임(빈 stdout) |
| 비관리 main, Git 밖: 쓰기·실행·환경 조회·원격 경로 7종 | `deny` | `deny` |
| gate 기록 없는 관리 이슈 브랜치: 16종 전부 | `deny` | `deny` |

`Get-Content`, `Get-Content | Select-Object -First`, `Get-ChildItem`, `Select-String`, `rg -n`, `sed -n 1,5p`, `head -n`, `wc -l` 을 `Bash` 와 `run_terminal_command` 두 도구에 같은 PreToolUse 입력으로 넣어 비교했습니다. `sed -i`, `rg --pre`, `| Set-Content`, `\$env:GH_TOKEN`, `env:GH_TOKEN`, `//host/share`, `rg --% ... %GH_TOKEN%` 은 변경 후에도 거부됩니다. 명령을 실행하지 않고 훅의 판정만 읽었습니다. 화면을 바꾸지 않아 이미지 대신 `before/hook-read.txt` 와 `after/hook-read.txt` 에 출력을 남겼습니다. 같은 측정을 3회 반복해 결과가 같음을 확인했습니다.

## 변경 파일

- `hooks/start-gate-shell.mjs`: `isUnmanagedRead` 에 읽기 명령 표(PowerShell cmdlet·별칭은 대소문자 무시, rg 는 옵션 허용 목록, `sed -n N[,M]p`, head/tail/wc)와 파이프 필터 하나(`Select-Object`, head, tail, wc, `Select-String`)를 추가했습니다. bash 와 PowerShell 이 다르게 나눌 수 있는 입력은 위임하지 않습니다. 대상은 `$`, 백틱, `%`, 따옴표 밖 `@`, 유니코드 따옴표와 대시, 특수 공백, 따옴표에 붙은 백슬래시나 문자, 공급자 경로(`env:` 등), UNC 경로입니다. 기존 경로가 이미 처리하던 단일 명령(`cat file`, `grep` 등)은 그대로 기존 경로를 탑니다.
- `hooks/start-gate-review-regressions.test.mjs`: 두 도구에서 위임 20종과 거부 사례(리뷰에서 찾은 우회 입력 포함)를 검증합니다.
- `docs/platforms.md`: Linux 저장소 검사 행을 현재 코드 트리 기준으로 다시 측정했습니다.

## 검증

- `node --test hooks/start-gate*.test.mjs`: 522건 통과, 실패 0건.
- `node scripts/platform-table.mjs`(HEAD `dbf98f3`): 전체 `*.test.mjs` 3030건 중 3028 통과, 실패 0, `pwsh` 부재로 skip 2. `verify-distribution` pass 12, fail 0, not-run 2(T40). `--check` 통과.
- 코드 리뷰(issue-review, 구현과 분리된 서브에이전트) 6회: 1~5회차에서 high 지적이 나와 모두 고쳤습니다. 공급자 경로, 쉼표 배열 UNC, 특수 공백, `--%`, rg `-0z`, 따옴표 인접 토큰이 대상이었습니다. 6회차와 문서 변경분 리뷰는 critical 0, high 0, medium 0, low 3.
- 이 기계에 `pwsh` 가 없어 실제 PowerShell 해석은 실행하지 못했습니다. PowerShell 쪽 위험 판단은 about_Parsing 등 문서 기준 추론입니다.

## 남은 이슈

- (low) 원격·공급자 경로 검사가 검색 패턴 인자에도 걸려 `rg -n "//TODO" .`, `Select-String -Pattern "https://x"` 같은 정상 읽기도 거부됩니다. 안전 쪽 오탐입니다.
- (low) 거부 목록은 비관리 main 에서만 검증하고, 중괄호 스크립트 블록 거부를 고정하는 테스트가 없습니다.
- (low) `powershellLiteral` 등 보안 경계 함수에 주석이 없습니다.
- 범위 밖 기존 동작: `cat env:GH_TOKEN`, `ls env:` 는 변경 전 main 에서도 `classify` 의 무해 명령 목록(cat, ls) 경로로 위임됩니다. 별도 이슈로 다룰 대상입니다.
- 범위 밖 관찰: 훅은 git 호출마다 600ms 제한을 두고 넘기면 거부합니다. 부하가 큰 동안 같은 명령의 판정이 흔들리는 것을 봤습니다. Windows 처럼 git 실행이 느린 환경에서도 같은 거부가 날 수 있다는 것은 추론이며 실측하지 않았습니다.
- Codex 가 명령을 `powershell.exe -Command "..."` 로 감싸서 넘기는 경우는 실제 입력 형태를 확인하지 못해 다루지 않았습니다.
