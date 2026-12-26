# 플랫폼별 설치·실행 확인 결과

실제로 설치하고 실행한 결과만 적습니다. 실행하지 않은 것은 미확인으로 남깁니다. 설치 순서는 [README 의 설치](../README.md#설치)에 있습니다.

## 저장소 검사

Windows 네이티브 환경의 저장소 검사는 지원하지 않습니다. POSIX 셸과 프로세스 동작에 의존하는 테스트를 Linux 또는 macOS에서 실행해야 합니다. Windows에서의 제품 설치와 실행 지원 여부는 이 검사 방침과 별도로 판단합니다.

저장소 검사 행은 `node scripts/platform-table.mjs` 가 행에 적힌 기준 커밋에서 잰 값으로 다시 씁니다. `--check` 는 README.md·docs/platforms.md·`.issue/` 를 뺀 코드 트리와 테스트 파일 수가 그 측정과 같은지 확인합니다. 릴리즈 검사 전에 코드 트리가 바뀌었다면 변경을 커밋한 뒤 이 명령으로 다시 측정합니다.

| 플랫폼 | 결과 | 확인한 내용 |
| --- | --- | --- |
| Linux aarch64 · 저장소 검사 | 확인 | 기준 커밋 `b2c4848`(main `cd17b94` 에 이 브랜치를 얹은 커밋), 코드 트리 `835fa41fa510`. 전체 `*.test.mjs` 106개 파일 3426건 중 3424 통과, 실패 0, skip 2. `node scripts/verify-distribution.mjs` 는 pass 12, fail 0, not-run 2(T40). skip 사유는 pwsh 없음 1건, pwsh 없음 (SAMSARA_TEST_PWSH 로 경로를 줄 수 있다) 1건 |

### macOS·Windows 실행 결과 (2026-12-05)

`node scripts/platform-table.mjs` 는 행이 `확인` 일 때만 표 검사를 통과시킵니다. 두 환경은 그 조건을 채우지 못해 위 표에 행을 넣지 않고, 실제로 돌린 결과와 원인을 여기에 남깁니다.

| 환경 | 결과 | 확인한 내용 |
| --- | --- | --- |
| macOS 26.5 arm64(Mac mini, node v26.12.1, git 2.50.1, Worktrunk·PowerShell 없음) · `sh scripts/release-check.sh` | 일부 | 커밋 `18f0703`. 66개 파일 가운데 65개를 측정했습니다. `skills/issue-start/scripts/issue-start-recovery.test.mjs` 는 첫 테스트가 30분 넘게 끝나지 않아 중단했습니다. 측정한 1,204건 중 1,112 통과, 실패 76, skip 16, 실패한 파일 17개. `node scripts/verify-distribution.mjs` 는 pass 11, fail 1(security-tests), not-run 2(T40) |
| Windows 10 19045 x86_64(Git for Windows 2.45.2 의 `sh`, node v24.22.1, PowerShell 7.6.4) · `sh scripts/release-check.sh` | 실패 | 커밋 `18f0703`. 전체 `*.test.mjs` 66개 파일 1,226건 중 657 통과, 실패 495, skip 74. 18개 파일만 통과하고 48개 파일과 `verify-distribution` 이 실패했습니다 |

macOS 에서 확인해 고친 것:

- 진입점 판정이 심볼릭 링크 경로에서 어긋나 `build-shared-modules`·`build-phase-capability-bundle`·`verify-distribution`·`issue-version` 이 본문을 건너뛰고 exit 0 으로 끝났습니다(`9858dbf`). macOS 의 `/var`·`/tmp` 는 `/private` 로 가는 링크라 임시 폴더에서 부른 검사가 조용히 통과했습니다.
- `check-cli` hook 의 node 설치 안내는 OS 별로 다른데 테스트가 Linux 문구만 봤고, `attribution` 테스트는 임시 폴더 경로에 심볼릭 링크가 있어 단계 검사가 `PATH_SYMLINK` 로 막혔습니다(`c772138`).

macOS 에 남은 원인:

- lock 소유자 판정(`tools/shared/issue-lock.mjs`)은 남은 자식 프로세스를 Linux `/proc` 로만 확인합니다(ADR-007). 소유자가 끝난 뒤 남은 자식 유무를 알 수 없어 `unknown` 으로 보류하므로, 프로세스를 강제로 끝낸 뒤 재실행·회수를 기대하는 테스트가 `LOCK_OWNER_UNKNOWN` 으로 멈춥니다: `issue-merge-guard` 8건, `issue-merge-scheduler` 7건, `issue-merge-remote` 1건, `parallel-worktree-recovery` 2건, `issue-agent-launch` 1건, `issue-observe` 23건, `benchmark-worktree` 1건, `issue-start-recovery` 는 응답 없이 멈춤.
- 테스트 기대값이 macOS 임시 폴더의 원래 경로(`/var/folders/...`)를 그대로 쓰는데 실제 경로는 `/private/var/...` 입니다(`gh-env`, `watch-tab`, `issue-settings`, `worktree-environment`, `issue-start-base`, `issue-start-dryrun`).
- 좁힌 `PATH` 에서 `basename` 같은 기본 명령을 찾지 못하거나, 가짜 `gh`·`herdr` 대역이 macOS 에서 다르게 동작해 `watchdog`·`watchdog-integration`(24건), `issue-start-worktree` 7건, `herdr-orch` 의 `start-tab`·`herdr-lookup`·`watch-tab` 이 실패합니다.

Windows 에 남은 원인:

- 테스트 하네스는 가짜 `gh`·`git`·`herdr` 를 `#!/bin/sh` 스크립트로 만들고 `sh` 로 띄웁니다. Windows 에는 POSIX 셸이 없어(Git for Windows 의 `sh` 는 MSYS 경로 규칙을 따릅니다) 66개 파일 중 48개가 검증 전에 실패합니다.
- `PATH` 의 `wt` 가 Worktrunk 가 아니라 Windows Terminal 별칭(`.../WindowsApps/wt`)으로 잡혀, `wt` 유무로 나뉘는 skip 사유가 Linux 와 다르게 집계됩니다.


## 설치 확인 (v0.4.3, 2026-12-05)

모두 GitHub 원본(`Mineru98/samsara`)에서 설치했습니다. 로그인하지 않은 상태에서 확인했습니다.

| 환경 | 결과 | 확인한 내용 |
| --- | --- | --- |
| Linux aarch64 · Claude Code 2.1.336 | 확인 | 격리 `HOME` 에서 마켓플레이스 등록, `claude plugin install` 로 v0.4.3 설치(스킬 10, 에이전트 4, hook 1). `marketplace update`, `plugin update`, `uninstall`, `marketplace remove` 는 이미 최신인 상태에서 모두 exit 0 |
| Linux aarch64 · Codex CLI 0.174.0 | 확인 | 격리 `HOME` 에서 `marketplace add`, `plugin add` 로 v0.4.3 설치. `marketplace upgrade`, `plugin add`, `plugin remove`, `marketplace remove` 모두 exit 0. 착수 게이트 hook 동작은 아래 "Codex 착수 게이트 확인" 절 참조. [#516](https://github.com/Mineru98/samsara/issues/516) |
| Ubuntu 22.04 · 24.04 컨테이너(aarch64, root) | 확인 | README 의 설치 블록을 그대로 추출해 실행했고 모두 exit 0. 필수 도구: git(22.04 는 PPA 로 2.56.1, 24.04 는 2.43.0), NodeSource Node.js 22.23.5, gh 2.106.1. AI CLI: Claude Code 2.1.337, Codex CLI 0.174.0. 두 호스트의 플러그인 설치(v0.4.3). 기능별: gh-attach 확장, ocr 1.14.9, herdr 0.9.5, Playwright 와 Chromium, `webp`. 설치 뒤 점검 스크립트는 아무것도 출력하지 않았고 `doctor --offline` 은 "조치가 필요한 문제 없음". Claude Code·Codex 의 업데이트·제거 명령도 exit 0 |
| Debian 12 컨테이너(aarch64) | 일부 | 패키지 버전만 확인. apt 의 git 은 2.39.5, nodejs 는 18.20.4. backports 에도 새 git 이 없었음 |

배포판 기본 저장소의 버전은 아래와 같습니다.

| 배포판 | apt `git` | apt `nodejs` |
| --- | --- | --- |
| Ubuntu 22.04 | 2.34.1 | 12.22.9 |
| Ubuntu 24.04 | 2.43.0 | 18.19.1 |
| Debian 12 | 2.39.5 | 18.20.4 |

## Codex 착수 게이트 확인 (#516)

Codex CLI 0.175.0의 격리 환경에서 로컬 마켓플레이스로 samsara 0.4.6을 설치했습니다. `hooks/list`에 `PreToolUse` 2개와 `SessionStart` 1개가 등록됐습니다. 세 항목 모두 `enabled: true`였지만 `trustStatus: untrusted`였습니다.

설치 후에는 대화형 세션에서 `/hooks`를 열어 신뢰 상태를 확인하세요. 이번 검증에서는 신뢰 화면을 확인하지 못했고 승인을 우회하지 않았습니다. **실제 hook 호출은 신뢰 승인 미확보로 미검증입니다.** 합성 테스트 40개는 통과했지만, 실제 호스트의 gate 전후 편집과 `main`·`ready` 상태의 명령·읽기 동작은 이 시점에 확인하지 못했습니다.

### 0.4.7 실측 (#559)

Linux aarch64, Codex CLI 0.177.3의 격리된 `HOME`·`CODEX_HOME` 에 현재 HEAD 의 samsara 를 설치하고, 대화형 세션에서 사용자가 직접 폴더와 hook 3개(`SessionStart` 1, `PreToolUse` 2)를 신뢰했습니다. 합성 저장소에서 확인한 결과는 다음과 같습니다.

| 상황 | 시도 | 결과 |
| --- | --- | --- |
| `.issue/` 없음, gate 전 | `apply_patch` 편집 | 허용(관리 대상이 아니라 위임) |
| `.issue/` 있음, gate 전 | `apply_patch` 편집 | 거부 |
| gate 전 | 읽기 명령 | 허용 |
| gate 전 | 셸로 파일 쓰기 | 거부 |
| 합성 ready 기록 뒤 | 편집·상태 확인·읽기 | 허용 |
| `main` 브랜치 | 브랜치·로그 확인, 읽기 | 허용 |

합성 ready 는 실제 이슈 승인이 아닙니다. macOS·Windows 와 다른 Codex 버전은 확인하지 않았습니다. 출처는 [#559](https://github.com/Mineru98/samsara/issues/559) 입니다.

## PowerShell 경로 확인 (v0.4.2)

| 환경 | 결과 | 확인한 내용 |
| --- | --- | --- |
| Linux aarch64 · PowerShell 경로 | 확인 | Ubuntu 24.04.5, Node.js v24.22.1, PowerShell 7.7.0, 기준 커밋 `1c7d00f`. `SAMSARA_TEST_PWSH` 로 PowerShell 을 지정해 `gh-env.test.mjs` 의 `gh-env.ps1 폴백은` 테스트 3건을 실행해 3 통과. 이 중 두 건은 실제 PowerShell 프로세스로 설정 폴더 쓰기 실패 처리와 플랫폼·파일 권한을 확인 |

## 이전 확인 (0.4.0)

0.4.0(`main` `a31c2c8`) 사본으로 한 실험입니다. 환경은 Ubuntu 24.04.5 LTS, Node.js v24.22.1, Git 2.43.0 입니다. 실험 스크립트와 로그는 이슈 #220 의 증거(`.issue/220/evidence/after/`)에 있고, 테스트 상태는 [16. T01~T70 보고서](architecture/0.4.0/16-test-status-report.md) 의 T40 행에 있습니다.

| 환경 | 결과 | 확인한 내용 |
| --- | --- | --- |
| Linux aarch64 · Claude Code 2.1.333 | 확인 | 격리 `HOME` 에서 로컬 마켓플레이스 등록, `claude plugin install`, 0.3.15 → 0.4.0 `claude plugin update`, `uninstall`·`marketplace remove` 뒤 v0.3.15 사본으로 재설치. 설치본의 `hooks.json` 명령을 `CLAUDE_PLUGIN_ROOT` 로 직접 실행했고 스킬 스크립트를 실행. 아래 Codex 와 함께 확인 항목 58개 통과 |
| Linux aarch64 · Codex CLI 0.172.0 | 확인 | 같은 격리 환경에서 로컬 마켓플레이스 등록, `codex plugin add` 로 0.3.15 설치와 0.4.0 갱신, `codex plugin remove`·`marketplace remove` 뒤 v0.3.15 사본으로 재설치 |

## 미확인

| 항목 | 사유 |
| --- | --- |
| 실제 세션 안의 hook 실행, Codex 의 hook 신뢰(`/hooks`) | 로그인한 대화형 세션이 필요합니다 |
| 로그인한 상태의 스킬 실행, `gh auth login`, `gh-attach` 실제 업로드 | 자격 증명이 필요합니다 |
| macOS · Windows | 저장소 검사를 돌리지 못했습니다. macOS 는 66개 파일 중 65개만 측정했고 17개 파일이 실패했으며(원인은 위 표), Windows 는 POSIX 셸이 없어 실행되지 않습니다. lock 의 자식 프로세스 확인은 Linux 에서만 하고, 그 밖에서는 소유자가 끝난 lock 을 `unknown` 으로 보류하도록 설계했습니다 |
| x86_64 | 위 확인은 모두 aarch64 입니다 |
| Worktrunk·Tailscale·gitleaks 설치 | 실행하지 않았습니다 |
| `cc`·`cx` 임시 함수로 herdr tab 착수 | 실행하지 않았습니다. 인자 전달만 bash·zsh 에서 확인했습니다 |
| Debian 12 에서 git 2.41 이상 설치 | 방법을 확인하지 못했습니다 |

## 설치본에 함께 들어가는 개발 산출물

플러그인은 저장소 루트 전체를 설치합니다. Claude Code 마켓플레이스는 `"source": "./"`, Codex 마켓플레이스는 `"path": "."` 로 루트를 가리킵니다. 그래서 개발용 증거 폴더 `.issue/` 와 README 그림 `assets/` 도 설치본에 들어갑니다. 스킬은 이 두 폴더를 읽지 않으므로 동작에는 영향이 없습니다.

v0.4.3 에서 GitHub 원본으로 설치한 Claude Code 설치본은 약 30MB 였습니다(2026-12-05 측정). 그중 `assets/` 가 14.0MB, `.issue/` 가 10.9MB(파일 1,633개)입니다. Codex 설치본은 `.git` 을 포함해 약 58MB 였습니다. 0.4.0 QA(대상 `3887eae`)에서는 `.issue/` 증거 파일 일부에 작성자 홈 경로 같은 로컬 경로가 들어 있었고, 토큰·키 형태의 문자열은 없었습니다.

Claude Code 공식 문서([Plugin marketplaces](https://code.claude.com/docs/en/plugins/marketplace-reference.md), [Plugin loading](https://code.claude.com/docs/en/plugins/loading.md))에는 루트 플러그인에서 일부 폴더를 빼는 방법이 없습니다. 무시 파일, `plugin.json`·`marketplace.json` 의 제외 필드, `.gitignore`·`export-ignore` 반영이 모두 문서에 없습니다. 문서에 있는 방법은 플러그인 경로를 하위 폴더로 지정하는 것(상대 경로 또는 `git-subdir`)뿐이고, 이 저장소는 루트가 곧 플러그인이라 그렇게 하려면 저장소 구조를 바꿔야 합니다. Codex 의 제외 지원은 확인하지 못했습니다.
