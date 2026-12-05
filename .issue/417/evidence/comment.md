## 작업 요약

macOS(arm64)와 Windows(x86_64)에서 `sh scripts/release-check.sh` 를 실제로 돌려 결과와 원인을 [docs/platforms.md](https://github.com/Mineru98/samsara/blob/main/docs/platforms.md) 에 남겼습니다. 돌리는 과정에서 macOS 에서 조용히 통과하던 검사 결함과 Linux 회귀를 찾아 고쳤습니다.

## 실행 환경

| 환경 | 구성 |
| --- | --- |
| macOS | macOS 26.5 arm64 (Mac mini), node v26.12.1, git 2.50.1, Worktrunk 없음, PowerShell 없음 |
| Windows | Windows 10 19045 x86_64, Git for Windows 2.45.2 의 `sh`(MINGW64), node v24.22.1, PowerShell 7.6.4 |

## 결과

- macOS: 66개 파일 가운데 65개를 측정했습니다. `skills/issue-start/scripts/issue-start-recovery.test.mjs` 는 첫 테스트가 30분 넘게 끝나지 않아 중단했습니다. 측정한 1,204건 중 1,112 통과, 실패 76, skip 16, 실패한 파일 17개. `verify-distribution` 은 pass 11, fail 1(security-tests), not-run 2(T40).
- Windows: 66개 파일 1,226건 중 657 통과, 실패 495, skip 74. 18개 파일만 통과하고 48개 파일과 `verify-distribution` 이 실패했습니다.
- Linux aarch64 재측정(커밋 `18f0703`, 코드 트리 `2ad7ecd89b80`): 66개 파일 1,247건 중 1,235 통과, 실패 0, skip 12. 표의 Linux 행을 `확인` 으로 갱신해 `node scripts/platform-table.mjs --check` 가 통과합니다.

## 찾아서 고친 것

- `9858dbf` 진입점 판정 symlink 결함: macOS 의 `/var`·`/tmp` 는 `/private` 로 가는 링크입니다. Node ESM 로더는 모듈 URL 을 realpath 로 정규화하지만 `process.argv[1]` 은 준 경로 그대로라 `build-shared-modules`·`build-phase-capability-bundle`·`verify-distribution`·`issue-version` 이 본문을 건너뛰고 exit 0 으로 끝났습니다. 임시 폴더에서 부른 검사가 조용히 통과했습니다.
- `c772138` 테스트 기대값: `check-cli` hook 의 node 설치 안내는 OS 별로 다른데(macOS brew, Windows winget) 테스트가 Linux 문구만 봤고, `attribution` 테스트는 macOS 임시 폴더의 심볼릭 링크 때문에 단계 검사가 `PATH_SYMLINK` 로 막혔습니다.
- `b468b9a` resolver 순서: `resolver run` 이 프롬프트 파일을 읽기 전에 `codex debug models` 를 불러, codex 가 없는 Linux 에서 exit 2 대신 JSON 오류를 stdout 에 냈습니다.
- `d89c9a5`, `18f0703` Windows 회귀 테스트: MSYS 셸의 상대 `TMPDIR` 처리와 프로세스 그룹 신호가 Windows 에 없다는 점을 skip 사유로 남겼습니다.

## 남은 것

- macOS 17개 파일의 실패 원인은 docs/platforms.md 에 적었습니다. 대부분 비 Linux lock 소유자 판정(`LOCK_OWNER_UNKNOWN`), 테스트 기대값의 `/var` ↔ `/private/var` 차이, 좁힌 `PATH`·가짜 CLI 대역의 macOS 동작 차이입니다.
- Windows 는 테스트 하네스가 `#!/bin/sh` 가짜 CLI 를 `sh` 로 띄우는 구조라 검증 전에 멈춥니다.

증거는 `main` 의 [`.issue/417/evidence/`](https://github.com/Mineru98/samsara/tree/main/.issue/417/evidence) 에 있습니다(`macos-release-check.log`, `windows-release-check.log`, `macos-verify-distribution.log`, `linux-platform-table.md`).

- 남은 macOS 17개 파일·Windows 실행 불가 항목은 #428 로 분리했습니다.
