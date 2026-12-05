# 플랫폼별 설치·실행 확인 결과

실제로 설치하고 실행한 결과만 적습니다. 실행하지 않은 것은 미확인으로 남깁니다. 설치 순서는 [README 의 설치](../README.md#설치)에 있습니다.

## 저장소 검사

저장소 검사 행은 `node scripts/platform-table.mjs` 가 행에 적힌 기준 커밋에서 잰 값으로 다시 씁니다. `--check` 는 README.md·docs/platforms.md·`.issue/` 를 뺀 코드 트리와 테스트 파일 수가 그 측정과 같은지 확인합니다.

| 플랫폼 | 결과 | 확인한 내용 |
| --- | --- | --- |
| Linux aarch64 · 저장소 검사 | 확인 | 기준 커밋 `04782e2`(main `a13c1ec` 에 이 브랜치를 얹은 커밋), 코드 트리 `57d81f3c7414`. 전체 `*.test.mjs` 65개 파일 1224건 중 1212 통과, 실패 0, skip 12. `node scripts/verify-distribution.mjs` 는 pass 11, fail 0, not-run 2(T40). skip 사유는 Worktrunk(wt) 없음 10건, pwsh 없음 1건, pwsh 없음 (SAMSARA_TEST_PWSH 로 경로를 줄 수 있다) 1건 |

## 설치 확인 (v0.4.3, 2026-12-05)

모두 GitHub 원본(`Mineru98/samsara`)에서 설치했습니다. 로그인하지 않은 상태에서 확인했습니다.

| 환경 | 결과 | 확인한 내용 |
| --- | --- | --- |
| Linux aarch64 · Claude Code 2.1.336 | 확인 | 격리 `HOME` 에서 마켓플레이스 등록, `claude plugin install` 로 v0.4.3 설치(스킬 10, 에이전트 4, hook 1). `marketplace update`, `plugin update`, `uninstall`, `marketplace remove` 는 이미 최신인 상태에서 모두 exit 0 |
| Linux aarch64 · Codex CLI 0.174.0 | 확인 | 격리 `HOME` 에서 `marketplace add`, `plugin add` 로 v0.4.3 설치. `marketplace upgrade`, `plugin add`, `plugin remove`, `marketplace remove` 모두 exit 0 |
| Ubuntu 22.04 · 24.04 컨테이너(aarch64, root) | 확인 | README 의 설치 블록을 그대로 추출해 실행했고 모두 exit 0. 필수 도구: git(22.04 는 PPA 로 2.56.1, 24.04 는 2.43.0), NodeSource Node.js 22.23.5, gh 2.106.1. AI CLI: Claude Code 2.1.337, Codex CLI 0.174.0. 두 호스트의 플러그인 설치(v0.4.3). 기능별: gh-attach 확장, ocr 1.14.9, herdr 0.9.5, Playwright 와 Chromium, `webp`. 설치 뒤 점검 스크립트는 아무것도 출력하지 않았고 `doctor --offline` 은 "조치가 필요한 문제 없음". Claude Code·Codex 의 업데이트·제거 명령도 exit 0 |
| Debian 12 컨테이너(aarch64) | 일부 | 패키지 버전만 확인. apt 의 git 은 2.39.5, nodejs 는 18.20.4. backports 에도 새 git 이 없었음 |

배포판 기본 저장소의 버전은 아래와 같습니다.

| 배포판 | apt `git` | apt `nodejs` |
| --- | --- | --- |
| Ubuntu 22.04 | 2.34.1 | 12.22.9 |
| Ubuntu 24.04 | 2.43.0 | 18.19.1 |
| Debian 12 | 2.39.5 | 18.20.4 |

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
| macOS · Windows | 실행 환경이 없습니다. lock 의 자식 프로세스 확인은 Linux 에서만 하고, 그 밖에서는 소유자가 끝난 lock 을 `unknown` 으로 보류하도록 설계했습니다 |
| x86_64 | 위 확인은 모두 aarch64 입니다 |
| Worktrunk·Tailscale·gitleaks 설치 | 실행하지 않았습니다 |
| `cc`·`cx` 임시 함수로 herdr tab 착수 | 실행하지 않았습니다. 인자 전달만 bash·zsh 에서 확인했습니다 |
| Debian 12 에서 git 2.41 이상 설치 | 방법을 확인하지 못했습니다 |

## 설치본에 함께 들어가는 개발 산출물

플러그인은 저장소 루트 전체를 설치합니다. Claude Code 마켓플레이스는 `"source": "./"`, Codex 마켓플레이스는 `"path": "."` 로 루트를 가리킵니다. 그래서 개발용 증거 폴더 `.issue/` 와 README 그림 `assets/` 도 설치본에 들어갑니다. 스킬은 이 두 폴더를 읽지 않으므로 동작에는 영향이 없습니다.

v0.4.3 에서 GitHub 원본으로 설치한 Claude Code 설치본은 약 30MB 였습니다(2026-12-05 측정). 그중 `assets/` 가 14.0MB, `.issue/` 가 10.9MB(파일 1,633개)입니다. Codex 설치본은 `.git` 을 포함해 약 58MB 였습니다. 0.4.0 QA(대상 `3887eae`)에서는 `.issue/` 증거 파일 일부에 작성자 홈 경로 같은 로컬 경로가 들어 있었고, 토큰·키 형태의 문자열은 없었습니다.

Claude Code 공식 문서([Plugin marketplaces](https://code.claude.com/docs/en/plugins/marketplace-reference.md), [Plugin loading](https://code.claude.com/docs/en/plugins/loading.md))에는 루트 플러그인에서 일부 폴더를 빼는 방법이 없습니다. 무시 파일, `plugin.json`·`marketplace.json` 의 제외 필드, `.gitignore`·`export-ignore` 반영이 모두 문서에 없습니다. 문서에 있는 방법은 플러그인 경로를 하위 폴더로 지정하는 것(상대 경로 또는 `git-subdir`)뿐이고, 이 저장소는 루트가 곧 플러그인이라 그렇게 하려면 저장소 구조를 바꿔야 합니다. Codex 의 제외 지원은 확인하지 못했습니다.
