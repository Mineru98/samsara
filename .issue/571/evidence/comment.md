## 작업 요약

비관리 Git 저장소와 Git 밖에서 확인된 읽기 명령을 호스트 권한 처리로 넘깁니다. 게이트 기록이 없는 관리 이슈 브랜치와 기존 쓰기 차단은 그대로입니다.

## 변경 전후

| 훅 작업 위치 | 변경 전 | 변경 후 |
| --- | --- | --- |
| 비관리 main, 비관리 이슈 브랜치, Git 밖 | `deny` | 위임(빈 stdout) |
| gate 기록 없는 관리 이슈 브랜치 | `deny` | `deny` |

`printenv HERDR_ENV`, `printenv PATH SHELL`, `find docs -maxdepth 3`, `gh repo view`, `herdr --help`, `grep -n needle README.md | head`를 같은 PreToolUse 입력으로 비교했습니다. 환경 조회는 진단 변수(`HERDR_ENV`, `HERDR_WORKSPACE_ID`, `HERDR_TAB_ID`, `HERDR_PANE_ID`, `PATH`, `SHELL`)를 인자로 준 `printenv`만 위임합니다. `env`, 인자 없는 `printenv`, `printenv GH_TOKEN`처럼 목록 밖 변수를 묻는 조회는 모든 위치에서 변경 전과 같이 `deny`입니다. 명령을 실행하지 않고 훅의 판단만 읽었습니다. 화면을 바꾸지 않아 이미지 대신 `before/hook-read.txt`와 `after/hook-read.txt`에 출력을 남겼습니다.

## 변경 파일

- `hooks/start-gate-shell.mjs`에서 확인된 읽기 명령을 구분합니다. 환경 조회는 진단 변수 목록으로 제한합니다. `shellAction`의 기존 저장소·브랜치 판정을 재사용하며, `unresolved-managed`와 `ambiguous`를 통째로 허용하지 않습니다.
- `hooks/start-gate-review-regressions.test.mjs`에서 `Bash`와 `run_terminal_command`의 위임과 거부를 검증합니다.
- `docs/platforms.md`의 Linux 검사 행을 실제 테스트 결과에 맞춥니다.

## 검증

- Dots 리뷰 보정(`bb5e08c0`) 뒤 `node --test hooks/start-gate*.test.mjs` 522건 통과, 실패 0건. 새 회귀 테스트는 보정 전 코드에서 14건 중 6건이 실패합니다.
- 합성 환경 테스트는 `GH_TOKEN`·`GITHUB_TOKEN`·`ANTHROPIC_API_KEY`·`AWS_SECRET_ACCESS_KEY`에 가짜 값을 넣고, `Bash`와 `run_terminal_command`에서 목록 밖 조회가 `deny`인지 확인합니다. 위임된 진단 변수 조회를 실제로 실행해 출력에 가짜 값이 없는지도 확인합니다.
- `origin/main`(`86bc4986`)을 merge 커밋으로 반영한 HEAD `ce7e3608`에서 `sh scripts/release-check.sh`를 전체 실행했습니다. 2,795건 중 2,793건 통과, 실패 0건, `pwsh`가 없어 2건 건너뜀. 공유 모듈·capability bundle·platform-table·배포 검사 모두 exit 0, `RELEASE_CHECK=pass`.
- 독립 리뷰(보정 후): 차단·주요 지적 0건, 낮음 3건. 위임 경로로 자격 증명이나 전체 환경이 출력되는 형태를 찾지 못했습니다.

## 남은 이슈

- 줄바꿈으로 끝나는 명령, `bash`·`source`를 검색어로 쓰거나 `-e`·`-A`를 붙인 `grep | head`, `-type`을 더한 `find -maxdepth`는 여전히 거부됩니다. 독립 리뷰의 중간 1건과 낮음 3건입니다. 이슈에 기록된 읽기 형식만 추가했습니다.
