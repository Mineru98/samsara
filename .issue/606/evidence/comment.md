## 작업 요약

#602·#605 의 착수 게이트 hook stdin 읽기(`hooks/read-stdin.mjs`)를 macOS·Windows(pwsh 포함)에서 측정했습니다. 네 입력 방식(pipe·redirect·지연 pipe·닫히지 않는 입력)의 판정은 세 OS 모두 같았습니다.

다만 macOS 에서 한 가지 차이를 찾았습니다. `/tmp` 처럼 **심볼릭 링크가 든 경로로 `issue-create.mjs` 를 실행하면 진입점 판정이 어긋나 검사 없이 통과**했습니다(macOS 의 `/tmp` 는 `/private/tmp` 링크). 이 PR 에서 진입점 판정을 실제 경로 기준으로 고쳤고, 고친 뒤에는 세 OS 결과가 모두 같습니다.

## 측정 비교 — 네 입력 방식 판정

`sh repro.sh <저장소> 20`(Linux·macOS·Windows MSYS sh), `pwsh -File repro.ps1 <저장소> 20`(Windows). `never-closed` 의 `inspection-failed` 는 기한 초과 안내(start-gate 는 deny, issue-create 는 안내 후 통과)입니다.

| OS · 셸 | 커밋 | start-gate pipe/redirect/지연 | start-gate 닫히지 않음 | issue-create pipe/redirect/지연 | issue-create 닫히지 않음 | 검사 probe |
| --- | --- | --- | --- | --- | --- | --- |
| Linux aarch64 · sh | `201d26d` (전) | 20/20 ×3 | 기한 안내 3/3 | 20/20 ×3 | 기한 안내 3/3 | - |
| Linux aarch64 · sh | `7a511cc` (후) | 20/20 ×3 | 기한 안내 3/3 | 20/20 ×3 | 기한 안내 3/3 | deny |
| macOS arm64 · sh, 실제 경로 | `201d26d` (전) | 20/20 ×3 | 기한 안내 3/3 | 20/20 ×3 | 기한 안내 3/3 | deny |
| macOS arm64 · sh, `/tmp` 링크 경로 | `201d26d` (전) | 20/20 ×3 | 기한 안내 3/3 | 20/20 ×3 | **검사 없이 통과 3/3** | **allow (검사 안 함)** |
| macOS arm64 · sh, `/tmp` 링크 경로 | `7a511cc` (후) | 20/20 ×3 | 기한 안내 3/3 | 20/20 ×3 | 기한 안내 3/3 | deny |
| Windows 10 · MSYS sh | `201d26d` (전) | 20/20 ×3 | 기한 안내 3/3 | 20/20 ×3 | 기한 안내 3/3 | deny |
| Windows 10 · pwsh 7.6 | `201d26d` (전) | 20/20 ×3 | 기한 안내 3/3 (2,544~2,551ms) | 20/20 ×3 | 기한 안내 3/3 (2,541~2,555ms) | deny |
| Windows 10 · pwsh 7.6 | `7a511cc` (후) | 20/20 ×3 | 기한 안내 3/3 (2,547~2,553ms) | 20/20 ×3 | 기한 안내 3/3 (2,550~2,564ms) | deny |

- 닫히지 않는 입력의 종료 시간은 세 OS 모두 약 2.5초로, hook 제한(5초) 안에서 끝납니다.
- 심볼릭 링크 진입 재현(Linux, 관리 저장소의 `gh issue create`): 변경 전 링크 경로는 출력 없이 통과, 변경 후 링크 경로도 실제 경로와 같은 deny.

원본: [linux/](https://github.com/Mineru98/samsara/tree/main/.issue/606/evidence/linux), [macos/](https://github.com/Mineru98/samsara/tree/main/.issue/606/evidence/macos), [windows/](https://github.com/Mineru98/samsara/tree/main/.issue/606/evidence/windows), [before/](https://github.com/Mineru98/samsara/tree/main/.issue/606/evidence/before), [after/](https://github.com/Mineru98/samsara/tree/main/.issue/606/evidence/after), 측정 스크립트 [repro.sh](https://github.com/Mineru98/samsara/blob/main/.issue/606/evidence/repro.sh)·[repro.ps1](https://github.com/Mineru98/samsara/blob/main/.issue/606/evidence/repro.ps1)

## 각 OS 의 저장소 검사

| OS | 실행 | 결과 | stdin 관련 테스트 |
| --- | --- | --- | --- |
| Linux aarch64 | `sh scripts/release-check.sh` (`7a511cc`) | 3,090건 중 실패 0, skip 2. `platform-table` 만 실패(기록이 v0.4.10 측정값이라 main 에서도 같음) | 통과 |
| macOS arm64 | `sh scripts/release-check.sh` (`7a511cc`) | 2,998건 중 실패 65(12개 파일), skip 11 | `issue-create`·`read-stdin`·`start-gate-fail-closed` 모두 통과 |
| Windows 10 | `sh scripts/release-check.sh` | 245줄에서 끊김(부분 결과 보관) | - |
| Windows 10 | 대체: `node --test hooks/*.test.mjs` (`7a511cc`) | 617건 중 실패 106 | 심볼릭 링크·늦은 입력·닫히지 않는 입력·기동 지연 테스트 모두 통과 |
| Windows 10 | 대체: `node scripts/verify-distribution.mjs` | MSYS `tar` 가 `C:` 경로를 원격 호스트로 해석해 실패 | - |

macOS·Windows 의 실패는 이 PR 이 바꾸지 않은 파일에서 나며, `docs/platforms.md` 의 "macOS 에 남은 원인"·"Windows 에 남은 원인"과 같은 분류입니다. macOS 는 임시 폴더의 실제 경로(`/private/var`·`/private/tmp`)와 테스트 기대값 차이, 가짜 `gh`·`herdr` 대역의 동작 차이이고, Windows 는 테스트 하네스가 `#!/bin/sh` 대역을 쓰는데 POSIX 셸이 없는 문제입니다. Windows 네이티브 저장소 검사는 문서상 지원 범위 밖입니다. 그래서 후속 이슈는 만들지 않았습니다.

## 변경 파일

- `hooks/issue-create.mjs` — 직접 실행 판정을 `import.meta.url` 과 `process.argv[1]` 의 실제 경로(realpath) 비교로 바꿈. 링크 경로로 실행돼도 검사함.
- `hooks/issue-create.test.mjs` — 저장소 `hooks/` 를 가리키는 링크(Windows 는 junction) 경로로 실행해도 deny 하는 테스트 추가.

## 완료 기준

- [x] macOS 측정 원본 — `macos/` (실제 경로·`/tmp` 링크 경로, 전·후)
- [x] Windows(pwsh) 측정 원본 — `windows/repro-pwsh.txt`(전), `windows/repro-pwsh-fixed.txt`(후), `windows/repro-sh.txt`
- [x] 세 OS 결과 차이의 원인 — macOS 링크 경로 진입점 판정. 이 PR 에서 고쳐 후속 이슈 없음. 저장소 검사 실패는 `docs/platforms.md` 에 이미 적힌 기존 원인
- [x] 각 OS 의 `release-check` 결과 — Linux·macOS 전체, Windows 는 부분 결과 + hooks 테스트·verify-distribution 대체 실행

## 검증

- Linux `node --test hooks/*.test.mjs` 통과, `sh scripts/release-check.sh` 실패 0(`platform-table` 기존 실패만).
- 새 테스트는 변경 전 코드에서 실패하고 변경 후 통과합니다. Windows junction 에서도 통과했습니다.
- 코드 리뷰(issue-review, 독립 서브에이전트) `7a511cc` 기준 critical 0 · high 0 · medium 0 · low 4.

## 남은 이슈

- (리뷰 low) 새 `isMainModule()` 은 `issue-start.mjs`·`gh-env.mjs` 의 같은 함수와 세 번째 사본입니다.
- (리뷰 low) 진입점 판정이 false 가 되면 이 hook 은 출력 없이 exit 0 으로 끝나 검사 없이 통과합니다(fail-open). 이번 macOS 증상이 그 경우였습니다.
- (리뷰 low) 테스트 정리의 `rmSync(recursive)` 가 Windows junction 을 따라갈 수 있는지 확인하지 않았습니다. 이번 Windows 실행에서는 저장소 `hooks/` 가 지워지지 않았습니다.
- (리뷰 low) 테스트의 임시 저장소 준비 코드가 같은 파일에서 세 번 반복됩니다.
- Windows 전체 `release-check` 는 끝까지 돌지 못했습니다(대체 검사로 갈음).
