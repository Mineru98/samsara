## 작업 요약

릴리즈 검사 스크립트에 스크립트 PID 로 직접 보내는 SIGINT·SIGTERM 처리를 실제 macOS 에서 확인했습니다. Windows 는 실행 경로와 지원하지 않는 동작을 명시했습니다.

## macOS (실제 실행)

macOS 26.5 arm64(Mac mini, node v26.12.1, git 2.50.1)에서 `node --test scripts/release-check.test.mjs` 를 돌렸습니다. **9건 중 9건 통과, skip 0건**입니다.

- `interrupt removes the temporary TAP directory`: 프로세스 그룹에 SIGINT → 종료 코드 130, 임시 TAP 디렉터리 삭제.
- `direct SIGINT stops the running test and removes temporary TAP output`: 스크립트 PID 에만 SIGINT → 130, 실행 중이던 자식 테스트 종료(SIGKILL 확인), 임시 TAP 디렉터리 삭제.
- `direct SIGTERM stops the running test and removes temporary TAP output`: 스크립트 PID 에만 SIGTERM → 143, 같은 정리 확인. SIGTERM 을 무시하는 자식도 종료합니다.
- 주변 동작도 macOS 에서 통과: 상대 TAP 경로·`CDPATH`, 상대 `TMPDIR` 정리, 저장소 밖에서 실패, 추적하지 않은 테스트 파일 보고, 추적 트리 symlink 거부.

## Windows

- win32 에는 POSIX 신호와 프로세스 그룹이 없습니다. `interrupt` 테스트는 `win32 에는 프로세스 그룹 신호가 없다`, 직접 SIGINT·SIGTERM 테스트는 기존 skip 으로 남겼습니다(커밋 `18f0703`).
- Git for Windows 의 MSYS 셸은 상대 `TMPDIR` 을 프로세스 시작 디렉터리 기준 절대 경로로 미리 바꿉니다. 그래서 `relative TMPDIR` 회귀는 Windows 에서 성립하지 않아 skip 사유로 남겼습니다.
- 결과: 9건 중 3 통과, 0 실패, 6 skip(그중 4건은 POSIX symlink·신호 전용).
- Windows 에서 실제로 쓰는 신호 경로는 `scripts/release-check-run-test.mjs` 의 win32 분기(자식 PID 하나에 SIGKILL)뿐입니다. 이 분기는 이번 확인에서 검증하지 못했습니다.

## PowerShell

- macOS: `pwsh` 없음 → `skip: pwsh 없음` 1건.
- Windows: PowerShell 7.6.4 가 있지만 gh-env.ps1 폴백 테스트는 "Windows pwsh 는 HOME 대신 USERPROFILE 을 써서 실제 사용자 설정을 건드린다" 사유로 skip 됩니다. Windows PowerShell 경로도 실환경 회귀 검증이 없습니다.

## Worktrunk

- macOS·Linux: `wt` 없음 → `not-run: Worktrunk(wt) 없음` 으로 10건 skip.
- Windows: `PATH` 의 `wt` 가 Worktrunk 가 아니라 Windows Terminal 별칭(`.../WindowsApps/wt`)으로 잡힙니다. 그래서 실환경 Worktrunk 검증은 못 했고, `wt` 유무로 나뉘는 skip 사유도 Linux 와 다르게 집계됩니다.
- Worktrunk 설치 환경의 실환경 검증은 여전히 미확인입니다.

## 플랫폼 표

- Linux aarch64 에서 변경된 코드(커밋 `18f0703`, 코드 트리 `2ad7ecd89b80`)로 다시 측정해 Linux 행을 `확인` 으로 갱신했습니다: 66개 파일 1,247건 중 1,235 통과, 실패 0, skip 12. `node scripts/platform-table.mjs --check` 가 통과합니다.
- macOS·Windows 는 행이 `확인` 이어야 통과하는 표 검사 조건을 채우지 못해 표에 넣지 않고, `docs/platforms.md` 의 별도 표에 실행 결과와 원인을 남겼습니다.

- macOS 잔여 실패와 Windows 실행 불가는 #428 로 분리했습니다.
