## 작업 요약

- 테스트와 워크트리 벤치마크는 Herdr를 호출하지 않습니다. 일반 `issue-start`의 workspace 자동 열기는 그대로입니다.
- Samsara가 Git 워크트리를 제거하면 저장소 식별자와 체크아웃 경로가 모두 일치하는 연결 workspace만 닫습니다. 정리 명령이 실행 중인 workspace는 경고하고 남깁니다. 닫기 명령이 실패해도 Git 제거 결과는 유지합니다.

## 변경 전후

| 같은 벤치마크 테스트를 실행한 결과 | 변경 전 | 변경 후 |
| --- | ---: | ---: |
| Herdr stub에 기록된 `worktree open` 요청 | 25 | 0 |

변경 전에도 테스트는 통과했습니다. 위 수치는 실제 생성된 workspace가 아니라 stub이 받은 요청입니다. CLI 동작 변경이라 스크린샷과 박스는 없습니다.

## 변경 파일

- `tools/shared/herdr-worktree.mjs`, `tools/shared/worktree-provider.mjs`, `tools/shared/issue-common.mjs`
- `scripts/benchmark-worktree.mjs`, `scripts/worktree-herdr-cleanup.test.mjs`, `skills/issue-start/references/worktree.md`

## 검증

- 기존 자동 열기, 테스트·벤치마크 차단, 저장소와 경로가 일치하는 workspace만 닫기, 이동한 현재 pane 보존을 stub과 실제 임시 Git 저장소로 확인했습니다.
- 실제 Herdr 서버는 `workspace list`로만 조회했습니다. 전체 검증 셸에서는 PATH의 실패 stub으로 실서버를 보호했습니다.

## 전체 릴리즈 검사

- Linux에서 `sh scripts/release-check.sh`의 전체 회귀 2617개 중 2615개 통과, 실패 0개, 스킵 2개. 공유 모듈, 계약 번들, 배포 검사도 통과했습니다.
- 최초 실행에서는 이전 플랫폼 표 때문에 `platform-table`만 실패했습니다. 같은 코드의 Linux 행을 격리 실측해 갱신한 뒤 `node scripts/platform-table.mjs --check`가 통과했습니다. 다른 릴리즈 항목은 통과 결과를 재사용했습니다.
- 실제 Herdr의 전체 workspace는 검사 직전 333개, 직후 36개였습니다. 공유 서버의 다른 작업도 집계됩니다. 이 검사에서 만든 임시 workspace 잔여물은 0개입니다.
- 외부 Herdr stub에서 workspace 또는 worktree 명령은 0건이었습니다. 읽기 전용 명령인 버전 및 agent 조회는 stub에서 차단했습니다.

## 남은 이슈

- 없음. macOS·Windows는 이번 Linux 검사에서 실행하지 않았습니다.
