## 작업 요약

비관리 Git 저장소와 Git 밖에서 확인된 읽기 명령을 호스트 권한 처리로 넘깁니다. 게이트 기록이 없는 관리 이슈 브랜치와 기존 쓰기 차단은 그대로입니다.

## 변경 전후

| 훅 작업 위치 | 변경 전 | 변경 후 |
| --- | --- | --- |
| 비관리 main, 비관리 이슈 브랜치, Git 밖 | `deny` | 위임(빈 stdout) |
| gate 기록 없는 관리 이슈 브랜치 | `deny` | `deny` |

`printenv HERDR_ENV`, `env`, `find docs -maxdepth 3`, `gh repo view`, `herdr --help`, `grep -n needle README.md | head`를 같은 PreToolUse 입력으로 비교했습니다. 명령을 실행하지 않고 훅의 판단만 읽었습니다. 화면을 바꾸지 않아 이미지 대신 `before/hook-read.txt`와 `after/hook-read.txt`에 출력을 남겼습니다.

## 변경 파일

- `hooks/start-gate-shell.mjs`에서 확인된 읽기 명령을 구분합니다. `shellAction`의 기존 저장소·브랜치 판정을 재사용하며, `unresolved-managed`와 `ambiguous`를 통째로 허용하지 않습니다.
- `hooks/start-gate-review-regressions.test.mjs`에서 `Bash`와 `run_terminal_command`의 위임과 거부를 검증합니다.
- `docs/platforms.md`의 Linux 검사 행을 실제 테스트 결과에 맞춥니다.

## 검증

- `node --test hooks/start-gate*.test.mjs` 통과. 519건, 실패 없음.
- `hooks/check-cli`, `issue-create`, 이슈 온톨로지, 착수 관계 테스트 통과. 241건, 실패 없음.
- 전체 회귀 2,780건 중 2,778건 통과, 실패 0건. `pwsh`가 없어 2건을 건너뛰었습니다. 공유 모듈·capability bundle·배포 검사도 통과했습니다.
- 첫 `release-check` 실행은 `platform-table`에서만 실패했습니다. 검증한 코드 트리 `08aebb998296`을 `docs/platforms.md`의 Linux 행에 반영한 뒤 `node scripts/platform-table.mjs --check`를 다시 실행해 통과했습니다. 이미 통과한 전체 회귀와 배포 검사는 반복하지 않았습니다.
- 독립 리뷰에서 차단 지적은 없었습니다.

## 남은 이슈

- 줄바꿈으로 끝나는 명령, `bash`·`source`를 검색어로 쓰거나 `-e`·`-A`를 붙인 `grep | head`, `-type`을 더한 `find -maxdepth`는 여전히 거부됩니다. 독립 리뷰의 중간 1건과 낮음 3건입니다. 이슈에 기록된 읽기 형식만 추가했습니다.
