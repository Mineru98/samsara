# 🌀 SAMSARA (輪廻)

![SAMSARA issue ontology workflow](assets/samsara-og-main-v2.png)

[![최신 릴리즈](https://img.shields.io/github/v/release/Mineru98/samsara)](https://github.com/Mineru98/samsara/releases/latest)
[![라이선스 MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

> **"소프트웨어에 영원한 죽음(Closed)이란 없다. 단지 다음 생(Issue)으로 전생할 뿐이다."**

`samsara` 는 GitHub 이슈를 중심으로 코드 변경을 진행하는 하네스 플러그인이며 Claude Code 와 Codex CLI 에서 씁니다. 코드를 바꾸기 전에 이슈를 만들고, 그 이슈에 계획·증거·리뷰·통합 기록을 잇습니다. 이 세계에서는 이슈를 **인(印)** 이라 부릅니다. 세계관은 [설화](docs/lore.md)에 따로 두었습니다.

[무엇을 해 주나](#무엇을-해-주나) · [빠른 시작](#빠른-시작) · [설치](#설치) · [스킬 사용법](#스킬-사용법) · [묻지 않고 하는 일](#묻지-않고-하는-일) · [설정](#설정) · [문제 해결](#문제-해결)

---

## 무엇을 해 주나

```mermaid
flowchart LR
    C["issue-create<br/>이슈 등록"] --> S["issue-start<br/>구현 · 증거"]
    S --> H{"사람 검토"}
    H --> E["issue-end<br/>PR 생성"]
    E --> M["issue-merge<br/>통합 · 검증 · close"]
    R["issue-review<br/>코드 리뷰(내부)"] -.-> S
    R -.-> E
    O["herdr-orch<br/>여러 이슈 병렬 진행"] -.-> S
    O -.-> M
    W["issue-watch<br/>배치 감시"] -.-> O
    P["issue-plan<br/>큰 계획 일괄 등록(선택)"] -.-> C
```

| 단계 | 하는 일 | 사람이 확인하는 지점 |
| --- | --- | --- |
| `issue-plan` (선택) | 설계 문서나 로드맵을 마일스톤·선후 관계가 있는 이슈 계획으로 나눠 검사하고 일괄 등록합니다 | 분할안, 초안 전문, 등록 실행을 각각 승인 |
| `issue-create` | 비슷한 열린 이슈를 찾고, 초안을 써서 라벨과 함께 등록합니다 | 분할안과 초안 승인 |
| `issue-start` | 워크트리를 만들어 분석·구현·커밋하고, 코드 리뷰를 거쳐 before·after 증거를 이슈에 남깁니다 | 끝난 결과 검토 |
| `issue-end` | 증거와 리뷰가 현재 코드와 맞는지 확인하고 PR 을 만듭니다 | push 와 PR 생성을 각각 확인 |
| `issue-merge` | 충돌을 확인·해소하고 누적 검증을 한 뒤, 통합 테스트를 통과한 이슈를 닫습니다 | merge 대상을 표 한 장으로 일괄 승인 |

`issue-version` 은 이 흐름과 별개로 버전을 올리고 릴리즈를 냅니다. 지금은 samsara 저장소에서만 씁니다.

기본 설정에서는 코드를 바꾸는 요청이 오면 에이전트가 `issue-create` 부터 시작합니다. 읽기 전용 조사, 빈 저장소의 초기 뼈대 작업, 이미 이슈가 연결된 작업은 대상이 아닙니다. 알아서 끼어들지 않게 하려면 [설정](#설정)에서 `issue.createMode` 를 `direct` 로 바꿉니다.

---

## 빠른 시작

AI 에이전트 CLI 하나, git 2.41 이상, Node.js 18 이상, GitHub CLI(`gh`)가 필요합니다. 없으면 [설치](#설치)부터 봅니다. 아래는 Claude Code 기준입니다.

```bash
gh auth status                                    # 로그인이 안 돼 있으면 gh auth login
claude plugin marketplace add Mineru98/samsara
claude plugin install samsara@samsara
```

GitHub 원격이 있는 작업 저장소에서 새 세션을 열고 차례로 부릅니다. `12` 자리에는 첫 명령이 알려 주는 이슈 번호를 넣습니다.

```text
/issue-create 모바일에서 로그인 버튼이 잘려 보여요
/issue-start 12
/issue-end 12        # issue-start 의 결과를 검토한 뒤
/issue-merge 12
```

Codex CLI 에서는 `/` 대신 `$` 를 붙입니다(`$issue-create`). private 저장소에 증거 이미지를 올리거나 UI 화면을 캡처하려면 [기능별 도구](#5단계-기능별-도구-쓰는-것만)도 설치합니다.

---

## 설치

1~4단계는 필수이고 5단계는 쓰는 기능만 설치합니다.

Ubuntu 22.04·24.04(aarch64) 컨테이너에서 Linux 설치 명령을 그대로 실행해 확인했습니다. GitHub 로그인과 macOS·Windows 명령은 실행하지 않았습니다. 확인 범위는 [플랫폼 확인 결과](docs/platforms.md)에 있습니다.

### 1단계. AI 에이전트 CLI (하나 이상)

| CLI | macOS · Linux | Windows(PowerShell) |
| --- | --- | --- |
| Claude Code | `curl -fsSL https://claude.ai/install.sh \| bash` | `irm https://claude.ai/install.ps1 \| iex` |
| Codex CLI | `curl -fsSL https://chatgpt.com/codex/install.sh \| sh` 또는 `npm install -g @openai/codex` | `powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 \| iex"` |

Linux 에서는 Claude Code 설치 스크립트와 Codex 의 npm 설치를 실행했습니다. 나머지는 각 공식 문서의 명령입니다. `curl` 이 없으면 2단계의 준비 도구부터 설치합니다. npm 으로 설치하려면 2단계의 Node.js 가 먼저 있어야 합니다.

### 2단계. 필수 도구

| 도구 | 버전 |
| --- | --- |
| git | 2.41 이상 |
| Node.js | 18 이상. 22 이상을 권장합니다(최신 Playwright 는 20 이상이 필요합니다) |
| GitHub CLI `gh` | 2.94.0 이상(착수 게이트가 Blocked by·Parent 를 읽습니다). 2.106.1 에서 확인했습니다 |

<details>
<summary>Ubuntu 22.04 · 24.04</summary>

먼저 준비 도구를 설치합니다.

```bash
sudo apt-get update
sudo apt-get install -y curl ca-certificates software-properties-common
```

**22.04 에서만** 실행합니다. 기본 저장소의 git 이 2.34.1 이라 PPA 를 먼저 더합니다.

```bash
sudo add-apt-repository -y ppa:git-core/ppa
```

git, Node.js 22(NodeSource), GitHub CLI(공식 apt 저장소)를 설치합니다.

```bash
sudo apt-get update && sudo apt-get install -y git

curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs

sudo mkdir -p -m 755 /etc/apt/keyrings
curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
  | sudo tee /etc/apt/keyrings/githubcli-archive-keyring.gpg > /dev/null
sudo chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
  | sudo tee /etc/apt/sources.list.d/github-cli.list > /dev/null
sudo apt-get update && sudo apt-get install -y gh
```

</details>

<details>
<summary>macOS</summary>

```bash
brew install git node gh
```

</details>

<details>
<summary>Windows</summary>

```powershell
winget install --id Git.Git -e --source winget
winget install --id OpenJS.NodeJS.LTS -e --source winget
winget install --id GitHub.cli --source winget
```

</details>

<details>
<summary>Debian 12 와 그 밖의 배포판</summary>

Debian 12 기본 저장소의 git 은 2.39.5 라 필수 버전에 못 미칩니다. 2.41 이상을 얻는 방법은 아직 확인하지 못했습니다. Fedora·Arch·Alpine·openSUSE 의 `gh` 설치 명령은 [설치 매트릭스](skills/gh-setup/references/install-matrix.md)에 있습니다.

</details>

버전을 확인합니다.

```bash
git --version && node --version && gh --version
```

### 3단계. GitHub 로그인

세션 시작 점검은 로그인 여부를 알려 주지 않습니다. 직접 확인합니다.

```bash
gh auth login --hostname github.com --git-protocol https --web
gh auth status
```

브라우저가 없는 서버에서는 classic 토큰을 씁니다. `gh` 가 요구하는 최소 스코프는 `repo`, `read:org`, `gist` 입니다. 워크플로 파일을 고치려면 `workflow` 를 더합니다.

```bash
gh auth login --hostname github.com --git-protocol https --with-token < token.txt
gh auth setup-git    # git 이 HTTPS 인증에 gh 토큰을 쓰게 합니다
rm token.txt
```

[`issue-plan`](#큰-계획-나누기-issue-plan) 의 `project`·`sync` 명령으로 GitHub Projects 를 다루려면 `project` scope 가 더 필요합니다(`--dry-run` 포함). `lint`·`register`·`status`·`verify` 에는 필요 없습니다. 저장된 `gh` 인증에는 직접 더합니다.

```bash
gh auth refresh -h github.com -s project
```

스킬은 토큰을 갱신하거나 바꾸지 않습니다. `gh auth status` 의 `Token scopes` 에 `project` 가 없거나 scope 가 표시되지 않으면 `project`·`sync` 는 아무것도 쓰기 전에 멈춥니다. `read:project` 만으로는 부족합니다. `GH_TOKEN`·`GITHUB_TOKEN` 환경 변수의 토큰은 `gh auth refresh` 로 바뀌지 않으므로, `project` scope 가 있는 classic 토큰을 발급처에서 준비해 설정합니다.

새 컴퓨터라면 커밋에 남길 이름과 이메일도 정합니다.

```bash
git config --global user.name "이름"
git config --global user.email "you@example.com"
```

### 4단계. 플러그인 설치

**Claude Code**

```bash
claude plugin marketplace add Mineru98/samsara
claude plugin install samsara@samsara
```

세션 안에서는 `/plugin marketplace add Mineru98/samsara` 와 `/plugin install samsara@samsara` 로 같은 일을 합니다.

**Codex CLI**

```bash
codex plugin marketplace add Mineru98/samsara --ref main
codex plugin add samsara@samsara
```

Bash 실행 전 훅은 `.issue/` 폴더가 있는 저장소에서 `gh issue create` 직접 호출을 차단하고 `issue-create.mjs create`를 안내합니다. `issue.createMode=direct`이거나 훅 입력·설정을 읽을 수 없으면 명령을 허용합니다.

Codex 는 플러그인 hook 을 신뢰하기 전까지 실행하지 않습니다. 설치한 뒤 세션에서 `/hooks` 로 검토하고 신뢰합니다. 착수 게이트는 0.4.7에서 Linux aarch64의 Codex 0.177.3 으로 실측했습니다. hook 3개를 직접 신뢰한 뒤 `.issue/` 가 있는 저장소에서 gate 전 편집과 셸 쓰기가 거부됐고, 읽기 명령과 ready 기록 뒤의 편집은 허용됐습니다. `.issue/` 가 없는 저장소는 관리 대상이 아니라 편집과 일반 셸 실행을 허용합니다([#595](https://github.com/Mineru98/samsara/issues/595)). macOS·Windows 와 다른 Codex 버전은 확인하지 않았습니다. [#516](https://github.com/Mineru98/samsara/issues/516)과 [#559](https://github.com/Mineru98/samsara/issues/559)를 참고하세요.

Antigravity CLI(agy)는 아래 환경에서 역할별 모델 지정과 비대화 권한 규칙을 확인했습니다. 설치 방법과 주의할 점은 [설치 상세](docs/installation.md#antigravity-cliagy)에서 다룹니다.

| 환경 | 결과 | 확인한 내용 |
| --- | --- | --- |
| Linux aarch64 · agy 1.5.25 | 일부 확인 | 네 역할에 지정 모델을 전달해 응답을 확인했습니다. 기본 에이전트에 yamato 지침을 전달한 충돌 해소와 제한된 명령 권한을 검증했습니다. |

### 5단계. 기능별 도구 (쓰는 것만)

| 쓰려는 기능 | 필요한 것 |
| --- | --- |
| private 저장소의 증거 이미지 업로드 | `gh-attach` |
| 코드 리뷰(`issue-review`) | `ocr` |
| UI 변경의 before·after 캡처 | Playwright, `cwebp` 또는 `ffmpeg` |
| 여러 이슈 병렬 진행·감시(`herdr-orch`, `issue-watch`) | herdr, `python3`, `cc`·`cx` 셸 함수 |
| UI 시안을 띄워 보기(`issue-create`) | `python3` |
| GitHub Projects 설정·재동기화(`issue-plan` 의 `project`·`sync`) | `gh` 인증의 `project` scope([3단계](#3단계-github-로그인)) |

<details>
<summary>증거 이미지 업로드: gh-attach</summary>

```bash
gh extension install sudosubin/gh-attach    # 로그인 전에도 설치됩니다
```

`gh-attach` 0.5.0 부터 github.com 의 이미지·영상은 `gh` 토큰으로 올리고, 토큰이 거부되면 브라우저 쿠키로 대체합니다(공식 릴리즈 노트 기준이며 업로드는 실행해 확인하지 않았습니다). 이전 버전은 `gh extension upgrade attach` 로 올립니다.

</details>

<details>
<summary>코드 리뷰: Open Code Review</summary>

[Open Code Review](https://github.com/alibaba/open-code-review) 의 `ocr` CLI 를 delegation 모드로 씁니다. 별도 API 키는 필요 없습니다.

```bash
npm install -g @alibaba-group/open-code-review
ocr --version
```

</details>

<details>
<summary>UI 증거 캡처: Playwright 와 webp 변환기</summary>

작업 저장소 루트에서 실행합니다. Playwright 가 개발 의존성으로 추가됩니다.

```bash
npm i -D playwright
npx playwright install --with-deps chromium    # --with-deps 는 Linux 시스템 라이브러리까지 설치합니다
```

webp 변환기는 OS 에 맞는 명령으로 설치합니다.

```bash
sudo apt-get install -y webp    # Ubuntu. cwebp 를 설치합니다
```

```bash
brew install webp               # macOS
```

프로젝트에 `sharp` 만 설치해서는 webp 가 만들어지지 않습니다. 지금 캡처 스크립트는 프로젝트의 `sharp` 를 찾지 못합니다.

</details>

<details>
<summary>병렬 진행과 감시: herdr</summary>

```bash
curl -fsSL https://herdr.dev/install.sh | sh    # ~/.local/bin 에 설치됩니다
python3 --version                               # 없으면 sudo apt-get install -y python3
```

`herdr-orch` 와 `issue-watch` 는 기본으로 `cc`(Claude Code)와 `cx`(Codex)라는 셸 함수를 부르는데 이 함수는 플러그인에 들어 있지 않습니다. 임시 방법은 아래 함수를 `~/.bashrc` 나 `~/.zshrc` 에 넣는 것입니다.

```bash
cc() { local a args=(); for a in "$@"; do case $a in --mode=*) ;; *) args+=("$a") ;; esac; done; command claude "${args[@]}"; }
cx() { local a args=(); for a in "$@"; do case $a in --mode=*) ;; *) args+=("$a") ;; esac; done; command codex "${args[@]}"; }
```

이 함수를 넣은 셸에서는 `cc` 가 C 컴파일러 대신 Claude Code 를 실행합니다. 인자 전달만 bash·zsh 에서 확인했고, herdr tab 에서 착수하는 것은 확인하지 않았습니다. `issue-watch` 는 `timeout` 명령도 씁니다. macOS 에 이 명령이 기본으로 있는지는 확인하지 못했습니다.

</details>

<details>
<summary>선택 도구: Worktrunk, Tailscale, gitleaks (설치는 실행해 확인하지 않음)</summary>

| 도구 | 설치 | 쓰임 |
| --- | --- | --- |
| [Worktrunk](https://github.com/max-sixty/worktrunk) | `brew install worktrunk && wt config shell install`, `cargo install worktrunk && wt config shell install`, `winget install max-sixty.worktrunk` 중 하나 | 설치하면 `git.provider` 미설정·`auto`·`worktrunk` 에서 씁니다(`native` 면 쓰지 않음). 0.81.0~0.83.0 에서 동작을 실측했습니다 |
| Tailscale | `curl -fsSL https://tailscale.com/install.sh \| sh` | 시안 링크를 다른 장비에서 열 때. 없으면 localhost 로 엽니다 |
| gitleaks | `brew install gitleaks` 또는 릴리즈 바이너리 | 저장소에 `.gitleaks.toml` 이 있으면 필요합니다. 없으면 secret 검사를 끝내지 못해 커밋할 때 묻고, 증거 미러 push 를 보류합니다 |

</details>

Jira 나 Confluence 를 쓰는 방법은 [설정 상세](docs/configuration.md#외부-연동)에서 다룹니다.

### 설치 확인

플러그인 경로는 호스트마다 다릅니다.

| 호스트 | 플러그인 경로 |
| --- | --- |
| Claude Code | `~/.claude/plugins/cache/samsara/samsara/<버전>` |
| Codex CLI | `~/.codex/plugins/cache/samsara/samsara/<버전>` |

```bash
sh "<플러그인 경로>/hooks/check-cli.sh"    # 점검 대상에 문제가 없으면 아무것도 출력하지 않습니다
gh auth status                              # 로그인 상태는 따로 확인합니다
node "<플러그인 경로>/skills/issue-start/scripts/issue-start.mjs" doctor --offline    # 작업 저장소에서 실행합니다
```

세션을 시작할 때도 같은 점검이 한 번 실행됩니다. `gh-attach`, `herdr`, `ocr` 도 점검 대상이라 설치하지 않으면 세션을 시작할 때마다 안내가 나옵니다. 그 기능을 쓰지 않으면 무시해도 됩니다. 점검은 GitHub 로그인, `python3`, Playwright, webp 변환기를 보지 않습니다. 호스트별 표시 방식은 [설치 상세](docs/installation.md#세션-시작-cli-점검)에 있습니다.

### 업데이트와 제거

| 호스트 | 업데이트 | 제거 |
| --- | --- | --- |
| Claude Code | `claude plugin marketplace update samsara` 후 `claude plugin update samsara@samsara` | `claude plugin uninstall samsara@samsara` 후 `claude plugin marketplace remove samsara` |
| Codex CLI | `codex plugin marketplace upgrade samsara` 후 `codex plugin add samsara@samsara` | `codex plugin remove samsara@samsara` 후 `codex plugin marketplace remove samsara` |

업데이트한 뒤에는 새 세션을 엽니다. Codex 는 `/hooks` 에서 hook 을 다시 검토합니다. 신뢰한 뒤의 착수 게이트 동작은 0.4.7에서 Linux 의 Codex 0.177.3 으로만 확인했습니다. [#559](https://github.com/Mineru98/samsara/issues/559)를 참고하세요. 0.3.x 에서 올린다면 [마이그레이션 가이드](docs/migration-0.4.0.md)를 먼저 봅니다.

---

## 스킬 사용법

직접 부르는 스킬은 여덟 개입니다. 예시는 Claude Code 기준이고, Codex CLI 에서는 `/` 대신 `$` 를 씁니다.

| 스킬 | 하는 일 | 부르는 예 |
| --- | --- | --- |
| `issue-plan` | 설계 문서·로드맵을 이슈 계획으로 나눠 검사하고 승인 뒤 일괄 등록합니다 (**GitHub 전용**) | `/issue-plan docs/design.md` |
| `issue-create` | 중복을 확인하고 이슈를 등록합니다 | `/issue-create 검색 필터가 새로고침하면 풀려요` |
| `issue-start` | 이슈를 분석해 워크트리에서 구현하고 증거를 남깁니다 | `/issue-start 12` |
| `issue-end` | 증거를 다시 확인하고 PR 을 만듭니다. 번호를 생략하면 브랜치에서 추론합니다 | `/issue-end 12` |
| `issue-merge` | 워크트리를 통합·검증하고 이슈를 닫습니다. 번호를 생략하면 모든 워크트리가 후보입니다 | `/issue-merge 12 15` |
| `issue-version` | 버전을 한 단계 올리고 태그·릴리즈를 냅니다 (**samsara 저장소 전용**) | `/issue-version patch` |
| `herdr-orch` | herdr 안에서 이슈마다 tab 을 열어 병렬로 진행하고 PR 을 모아 통합합니다 | "12, 13, 15 이슈를 herdr tab 으로 병렬 진행해 줘" |
| `issue-watch` | 버전 라벨 배치를 별도 tab 에서 감시합니다. 진척이 없으면 오케스트레이터를 깨우거나 교체 세션을 띄웁니다. 보통 `herdr-orch` 가 띄웁니다 | "배치 watchdog 띄워 줘" |

스킬을 부를 때 알아 둘 점입니다.

* `issue.createMode: direct` 설정과 저장소 성숙도 게이트는 에이전트가 알아서 `issue-create` 를 부를 때만 적용됩니다. `/issue-create` 를 직접 부르면 둘 다 건너뜁니다.
* 성숙도 게이트는 커밋 수, GitHub 원격, 이슈·PR 이력, 빌드 설정, 소스 파일 수를 봅니다. 커밋이 2개 이하이거나 충족한 신호가 1개 이하면 이슈 없이 진행하고, 2~3개면 한 번 묻습니다.
* `issue-start` 는 착수 게이트를 통과해야 이슈를 수집하고 워크트리를 만듭니다. 본문 `## 선행 이슈` 와 GitHub 의 Blocked by 중 끝나지 않은 것이 있거나, 열린 sub-issue 가 남은 상위 이슈이거나, 상위 이슈가 막혔거나 닫혔거나, 이것들을 조회하지 못하면 멈춥니다. `issue-start.mjs gate <번호>` 로 미리 확인할 수 있습니다. 병행하는 것이 맞으면 `--allow-pending-predecessors` 를 붙입니다(닫힌 이슈·상위 이슈는 넘길 수 없습니다).
* `issue-version` 은 한 번 부르면 bump PR 까지만 만듭니다. 그 PR 을 사람이 merge 한 뒤 같은 명령을 다시 불러야 태그와 릴리즈가 나갑니다. `--until release` 를 붙이면 검사, PR merge, 태그, 릴리즈, [저장소에 적어 둔 후속 작업](docs/configuration.md#릴리즈-뒤에-실행할-작업)까지 한 번에 진행하고, 끊기면 같은 명령으로 이어 갑니다. 갱신하는 버전 파일 6개의 경로가 samsara 저장소에 맞춰 고정돼 있어, 다른 저장소에서는 bump 가 거부됩니다.
* `herdr-orch` 는 herdr 안에서만 동작합니다. 오케스트레이터 pane 은 코드를 고치지 않고 감시, 질문 전달, 통합 판단을 맡습니다.

### 큰 계획 나누기: issue-plan

설계 문서 수십 개를 이슈 50여 건으로 나눈 비공개 저장소 사례처럼, 많은 이슈를 선후 관계와 함께 등록할 때 씁니다. 선택 단계라 쓰지 않아도 나머지 흐름은 같습니다. 한 요청이 5건을 넘으면 `issue-create` 가 `issue-plan` 을 선택지로 제안합니다. `provider.type` 이 `jira` 면 중단합니다.

스킬이 `.issue/plan/<plan-id>/` 에 `plan.json` 과 이슈 본문 초안을 쓰고([계획 초안 형식](skills/issue-plan/references/plan-format.md)), 아래 명령을 계획 → 검사 → 승인 → 등록 → project → sync 순서로 실행합니다. 직접 실행할 때는 작업 저장소에서 부릅니다.

```bash
PLAN=".issue/plan/<plan-id>/plan.json"
CLI="<플러그인 경로>/skills/issue-plan/scripts/issue-plan.mjs"

# 검사: 순환, 없는 선행, 마일스톤 순서 등을 찾고 Wave 를 계산합니다
node "$CLI" lint "$PLAN"
# 승인 전 확인: 본문, 중복 후보, VERSION_LABEL_PLAN을 확인합니다. 원격에 쓰지 않습니다
node "$CLI" register "$PLAN" --dry-run
# 분할안, 초안 전문, 라벨 계획과 등록 실행을 승인한 뒤 출력된 VERSION_LABEL_APPROVAL 값을 사용합니다
APPROVAL="<VERSION_LABEL_APPROVAL 값>"
node "$CLI" register "$PLAN" --approve-label-plan "$APPROVAL"
node "$CLI" status "$PLAN"    # PLAN_COMPLETE=1 이면 완료
node "$CLI" verify "$PLAN"    # 실제 이슈와 계획을 대조
# Projects 설정(선택): 이름과 실행을 승인한 뒤
node "$CLI" project "$PLAN" --name "<프로젝트 이름>" --dry-run
node "$CLI" project "$PLAN" --name "<프로젝트 이름>"
# 이슈의 선행·라벨·닫힘 상태가 바뀐 뒤
node "$CLI" sync "$PLAN" --dry-run
node "$CLI" sync "$PLAN"
```

알아 둘 점은 다음과 같습니다.

* **마일스톤은 선택 기능입니다.** `issue-plan` 을 쓰지 않으면 마일스톤 없이 `version:*` 라벨만으로 진행합니다. `issue-plan` 계획 안에서는 모든 항목에 마일스톤을 배정해야 합니다. `lint` 는 배정 누락, 빈 마일스톤, 선행이 더 뒤 마일스톤에 놓인 관계를 거부하고, 재배정안은 제안만 합니다.
* **`version:*` 라벨과 마일스톤은 다릅니다.** 라벨은 어느 릴리즈에 넣는지, 마일스톤은 계획 안의 착수 단계를 뜻합니다. 계획 하나의 항목은 모두 같은 `version:X.Y.Z` 라벨을 받습니다.
* **진행 상태의 정본은 `status:*` 라벨입니다.** 프로젝트의 Status 는 `project`·`sync` 가 이슈의 닫힘 상태, 라벨과 본문 선행의 완료 여부에서 계산해 덮어씁니다. 본문 선행이 닫혔거나 `status:close` 이면 완료로 봅니다.

| 이슈 상태 | 프로젝트 Status |
| --- | --- |
| 닫힘 또는 `status:close` | Done |
| `status:review` | In Review |
| `status:plan`, `status:in-process` | In Progress |
| `status:open` 이고 선행이 모두 끝남 | Ready |
| `status:open` 이고 끝나지 않은 선행이 있음 | Backlog |

* **Wave 는 파생 캐시입니다.** 본문 선행이 없으면 1, 있으면 선행 Wave 의 최댓값 + 1 입니다. `project`·`sync` 는 Ready 와 Wave 를 이슈 본문 `## 선행 이슈`만으로 계산하는 현행 동작을 유지합니다. 따라서 GitHub Blocked by 가 열려 있어도 Ready 일 수 있습니다. [ADR-020](docs/architecture/0.4.0/adr/ADR-020-relationship-start-gate.md)의 착수 게이트는 본문 선행과 Blocked by 를 함께 보고 Parent·sub-issue 도 확인합니다. Ready 는 착수 허가가 아니므로 `issue-start.mjs gate <번호>` 로 확인합니다.
* **실제 GitHub 에서는 미확인입니다.** `register`·`project`·`sync` 의 GitHub 쓰기는 가짜 `gh` 로 하는 자동 테스트만 거쳤습니다. 처음에는 `--dry-run` 출력을 확인합니다.

중단된 등록의 재개와 Projects 운영 절차는 [issue-plan 운영](docs/operations.md#issue-plan-운영)에 있습니다.

### 필요할 때 알아서 불리는 스킬

| 스킬 | 하는 일 |
| --- | --- |
| `gh-setup` | OS 를 감지해 `gh` 와 `gh-attach` 를 설치하고 설정 파일을 기록합니다. 관리자 권한이 필요한 명령은 대신 실행하지 않고, 로그인은 사용자가 직접 합니다 |
| `github-issue-pr-convention` | 저장소의 이슈·PR·브랜치 관례를 읽어 `AGENTS.local.md` 나 `CLAUDE.local.md` 에 기록합니다 |
| `issue-review` | `issue-start` 가 구현 커밋 뒤에 부르고, `issue-end` 는 PR 전에 리뷰가 현재 코드 기준인지 확인합니다. 구현 세션과 분리된 서브에이전트가 검토합니다. critical·high 지적은 고쳐 다시 커밋한 뒤 증거를 찍고, 결과는 `.issue/<번호>/evidence/review.json` 에 남습니다. `ocr` 이 없으면 설치할지 이번만 건너뛸지 한 번 묻고, 리뷰할 파일이 없으면 묻지 않고 건너뜁니다 |

### 남는 기록

* **`.issue/<번호>/`**: 계획, 증거, 리뷰 결과가 쌓입니다. 증거 폴더 `evidence/` 는 커밋됩니다.
* **`.issue/plan/<plan-id>/`**: `issue-plan` 의 계획, 본문 초안, 등록 기록 `ledger.json`, 프로젝트 연결 `project.json` 이 남습니다. `.gitignore` 의 `.issue` 블록이 커밋에서 빼므로 다른 컴퓨터에는 따라가지 않습니다. 블록은 `issue-create` 가 첫 이슈를 만들 때 넣습니다. 블록이 없는 저장소에서는 그 전에 초안을 커밋하지 않도록 확인합니다.
* **워크트리**: `../<저장소>-issue-<번호>`(sibling) 또는 `<저장소>/.issue/worktrees/<번호>-<slug>`(children) 중 하나입니다. 처음 한 번 묻고 저장합니다.
* **라벨**: 진행 상태는 `status:open` → `status:plan` → `status:in-process` → `status:review` → `status:close` 로 바뀝니다. GitHub 이슈 상태도 [함께 맞춥니다](docs/configuration.md#github-이슈-상태). 버전을 관리하는 저장소에는 `version:X.Y.Z` 도 붙습니다.

---

## 묻지 않고 하는 일

아래 동작은 사용자에게 따로 묻지 않으니 설치하기 전에 알아 두면 좋습니다.

| 시점 | 하는 일 |
| --- | --- |
| 세션 시작 | CLI 점검 결과를 `~/.issue/settings.json` 의 `cli` 키에 기록합니다 |
| `gh-setup` | 관리자 권한이 필요 없는 `gh` 설치와 `gh-attach` 확장 설치를 자동으로 실행합니다 |
| `issue-create` | `status:open` 라벨과 대상 버전 라벨을 붙입니다. 버전 라벨이 없으면 만듭니다. `.gitignore` 에 `.issue` 블록을 넣습니다. UI 시안이 필요하고 Tailscale 에 로그인돼 있으면 시안 서버를 tailnet 에 엽니다 |
| `issue-start`, `issue-end` | 주 체크아웃이 기준 브랜치에 있으면 원격을 받아와 rebase 합니다. 저장하지 않은 변경이 있으면 묻습니다. 진행 상태 라벨을 옮깁니다 |
| `issue-start` | guard 와 커밋 전 검사를 통과하면 커밋합니다. 작업 브랜치를 push 합니다. **증거 커밋은 기준 브랜치에 직접 push 합니다.** 거부되면 `evidence/issue-<번호>` 브랜치로 push 합니다. 이슈에 증거 코멘트를 게시합니다. `docs.type` 이 `confluence` 면 리포트를 Confluence 에도 게시합니다 |
| `issue-merge` | merge 전에 PR 제목·본문·커밋 메시지의 `Closes #N` 류 문구와 Development 수동 연결을 제거합니다. 충돌 해소 결과를 비평 에이전트가 지적 없이 통과시켰고, 한쪽을 골라야 할 결정이 없고, fast-forward 로 올라가면 push 합니다. merge 되고 닫힌 이슈의 깨끗한 워크트리는 로컬·원격 브랜치까지 정리합니다 |
| `issue-version` | `--until release` 를 주면 버전 PR 을 check 통과 뒤 merge 하고, 태그와 릴리즈를 만들고, `release/vX.Y.Z` 브랜치를 로컬과 원격에서 지웁니다. 확인받은 후속 명령을 실행합니다 |
| `herdr-orch` | 조건을 확인한 뒤 tab 의 질문에 대신 답합니다. 주 폴더의 저장하지 않은 변경을 stash 로 치우고 받아오기, 검토 승인, 증거 이미지 확인, PR 생성, merge 후보 확정과 일괄 승인, 워크트리 정리, 보정 커밋 push 가 여기에 들어갑니다. 도구 설치 질문과 비평 `block` 뒤의 재검토에도 답합니다. 감시 tab 열기, 끝난 tab 정리, 직접 만든 폴더 신뢰도 묻지 않습니다. 설계 범위를 정하는 질문은 사용자에게 넘깁니다 |
| `issue-watch` | 배치가 멈추면 오케스트레이터를 깨웁니다. 깨우기가 연달아 실패하면 교체 세션을 띄웁니다 |

증거를 기준 브랜치나 `evidence/issue-<번호>` 브랜치로 push 하기 전에 secret 검사를 하며, 의심되는 값이 있으면 그 push 를 보류합니다. **작업 브랜치 push 와 Confluence 게시는 이 검사보다 먼저 일어납니다.** 보류가 났다면 값이 이미 원격에 올라갔을 수 있으니 폐기하고 새로 발급합니다.

원격 작업 브랜치는 안전 조건을 모두 만족할 때만 지웁니다. PR 이 merge 됐고 원격 HEAD 가 merge 된 head 와 같고 증거 URL 이 그 브랜치를 가리키지 않는 것 등이 그 조건입니다.

`issue-merge` 의 push 와 정리를 매번 묻게 하려면 `~/.issue/settings.json` 에 `"merge": { "autoProceed": false }` 를 둡니다. `herdr-orch` 로 돌리면 늘어난 질문 중 워크트리 정리는 오케스트레이터가 조건을 확인하고 대신 답합니다. 충돌 해소 push 승인은 사용자에게 넘어오고, 보정 커밋 push 는 대신 승인합니다. 모든 승인을 직접 하려면 `herdr-orch` 를 쓰지 말고 스킬을 하나씩 부릅니다.

---

## 설정

설정 파일은 두 곳에 두며 키 구조는 같습니다.

| 파일 | 범위 |
| --- | --- |
| `~/.issue/settings.json` | 이 컴퓨터의 사용자 설정 |
| `<주 체크아웃>/.issue/settings.json` | 저장소 설정(git 무시 대상). bare 저장소는 `<git-common-dir>/samsara/settings.json` |

자주 쓰는 키만 추렸습니다.

| 키 | 기본값 | 뜻 |
| --- | --- | --- |
| `issue.createMode` | `issue-first` | `direct` 면 에이전트가 알아서 이슈를 만들지 않습니다 |
| `merge.autoProceed` | `true` | `false` 면 `issue-merge` 가 해소 push 와 정리를 매번 묻습니다 |
| `merge.noCi` | 없음 | CI 가 없는 저장소에서 `true` 로 두면 check 가 0개인 PR 도 merge 합니다. 정하지 않으면 그런 PR 을 만났을 때 한 번 묻습니다. 저장소 설정에서만 읽습니다 |
| `merge.resolverRunner` | 하나만 설치돼 있으면 그것, 둘 다면 `codex` | 충돌 해소에 쓸 CLI. `codex`, `claude` 또는 `agy` |
| `worktree.layout` | 처음 한 번 질문 | `sibling` 또는 `children` |
| `git.baseBranch` | 원격에서 판별 | 작업 브랜치를 떼어 낼 기준 브랜치 |
| `git.provider` | 미설정(`auto` 로 동작) | `native`, `auto`, `worktrunk`. 미설정이면 `wt` 를 쓸 수 있을 때 Worktrunk, 없으면 안내 없이 `git worktree`. `wt` 가 있어도 `git worktree` 만 쓰려면 `native` |
| `session.start`, `session.merge` | `cc --mode=dev --model=opus`, 모델 사다리 | 착수·merge tab 의 도구·모드·모델·effort. [하위 세션 실행 설정](docs/configuration.md#하위-세션-실행-설정) |
| `session.instructions` | 없음 | 모든 하위 세션이 따를 공통 지시 파일. 저장소 안 상대 경로 |
| `provider.type` | `github` | 이슈 트래커. `github` 또는 `jira` |
| `docs.type` | `none` | `confluence` 면 증거 리포트를 Confluence 에도 게시합니다 |

```json
{
  "issue": { "createMode": "direct" },
  "merge": { "autoProceed": false }
}
```

우선순위, 값 검사, 외부 연동은 [설정 상세](docs/configuration.md)에서 설명합니다.

---

## 안전 범위

* SAMSARA 의 검사는 스킬과 그 스크립트를 거친 실행에만 걸립니다. `git`·`gh` 를 직접 실행하면 막지 못합니다.
* merge 와 이슈 close 는 승인 기록을 확인합니다. merge 는 승인받은 head 로 고정합니다.
* secret 검사는 알려진 토큰 형식과 민감한 파일명을 찾습니다. 깨끗하게 나와도 비밀값이 없다는 보장은 아닙니다.
* 워크트리의 환경 준비 명령은 사용자가 보고 승인한 것만 실행합니다.
* 강한 보장이 필요하면 GitHub 의 branch protection·ruleset 을 함께 켭니다.

막는 것과 막지 못하는 것의 전체 표는 [강제 범위와 신뢰 경계](docs/security.md)에 있습니다.

---

## 문제 해결

먼저 작업 저장소에서 `doctor` 를 돌립니다. `--offline` 을 빼면 트래커의 라벨 불일치도 찾습니다.

```bash
node "<플러그인 경로>/skills/issue-start/scripts/issue-start.mjs" doctor --offline
```

| 증상 | 원인과 조치 |
| --- | --- |
| Ubuntu 22.04 에서 점검 안내대로 `apt-get install git` 을 해도 경고가 남습니다 | 기본 저장소의 git 이 2.34.1 입니다. [2단계](#2단계-필수-도구)의 PPA 를 더합니다 |
| 점검은 조용한데 이슈 작업이 인증에서 멈춥니다 | 점검은 로그인을 보지 않습니다. `gh auth status` 를 확인합니다 |
| UI 증거가 png 로 저장됩니다 | `cwebp` 나 `ffmpeg` 를 설치합니다. 프로젝트의 `sharp` 는 인식하지 못합니다 |
| `herdr-orch` 에서 `cc: command not found` 나 `unrecognized command-line option` 이 납니다 | [5단계](#5단계-기능별-도구-쓰는-것만)의 `cc`·`cx` 함수가 필요합니다 |
| Codex 에서 세션 시작 점검이 돌지 않습니다 | 세션에서 `/hooks` 로 hook 을 신뢰합니다 |

작업이 중간에 끊겼으면 같은 명령을 다시 실행합니다. 확인이 필요한 상태면 아무것도 바꾸지 않고 멈춥니다. 조회 명령과 복구 절차는 [상태 조회와 복구](docs/operations.md)에 있습니다.

---

## 에이전트

스킬이 판정, 분석, 충돌 해소, 비평을 맡기는 네 에이전트입니다.

| | 에이전트 | 맡는 일 |
| --- | --- | --- |
| <img src="assets/agents/thumb/neji-verifier.webp" width="96" alt="휴우가 네지" /> | `neji-verifier`<br/>휴우가 네지 | 전제 확인, 중복 후보, 작업 성격, 증거 완결성, 충돌 검증을 판정합니다. 코드를 고치지 않습니다 |
| <img src="assets/agents/thumb/shikamaru-merge-analyst.webp" width="96" alt="나라 시카마루" /> | `shikamaru-merge-analyst`<br/>나라 시카마루 | merge 전에 워크트리 하나씩을 분석합니다. 통합 순서는 `issue-merge` 가 정합니다 |
| <img src="assets/agents/thumb/yamato-merge-resolver.webp" width="96" alt="야마토" /> | `yamato-merge-resolver`<br/>야마토 | 충돌한 코드를 양쪽 의도를 살려 해소합니다. 해소하지 못하면 사용자를 부릅니다 |
| <img src="assets/agents/thumb/itachi-merge-critic.webp" width="96" alt="우치하 이타치" /> | `itachi-merge-critic`<br/>우치하 이타치 | 통합 계획과 해소 결과를 비평합니다. 막을 문제가 있으면 `block`, 경고만 있으면 `revise`, 둘 다 없으면 `proceed` 를 냅니다 |

Claude Code 용 manifest(`.claude-plugin/plugin.json`)에는 네 에이전트가 등록돼 있습니다. Codex 용 정의(`agents/*.toml`)도 저장소에 있지만 Codex manifest 에는 등록돼 있지 않습니다. 플러그인 설치만으로 Codex 에서 쓸 수 있는지는 확인하지 못했습니다.

---

## 개발과 라이선스

테스트는 파일 단위로 `node --test <파일>` 을 실행합니다. 릴리즈 전에는 전체 회귀와 배포 검사를 한 번에 돌립니다.

```bash
sh scripts/release-check.sh
```

`reason=missing-tap-summary`이면 기본 출력에는 원본 진단이 남지 않습니다. 원본이 필요하면 `sh scripts/release-check.sh <비공개 디렉터리>`로 다시 실행합니다. 예를 들어 `scripts/example.test.mjs`의 stdout과 stderr는 지정한 디렉터리의 `scripts_example.test.mjs.tap`에 저장됩니다. 이 파일은 공개 증거로 올리지 않습니다.

이 검사에는 [플랫폼 확인 결과](docs/platforms.md)의 저장소 검사 행이 현재 코드와 맞는지 보는 항목이 있습니다. 행은 `node scripts/platform-table.mjs` 로 다시 씁니다.

| 문서 | 내용 |
| --- | --- |
| [설치 상세](docs/installation.md) | 세션 시작 점검, 호스트별 차이 |
| [설정 상세](docs/configuration.md) | 우선순위, 값 검사, Jira·Confluence |
| [상태 조회와 복구](docs/operations.md) | 조회 명령, 중단된 작업, `issue-plan` 운영, Worktrunk |
| [강제 범위와 신뢰 경계](docs/security.md) | 막는 것, 막지 못하는 것, hook |
| [플랫폼 확인 결과](docs/platforms.md) | 실제로 설치·실행한 환경 |
| [설화](docs/lore.md) | 세계관 |
| [설계 문서](docs/architecture/0.4.0/README.md) | 0.4.0 설계와 ADR |

라이선스는 [MIT](LICENSE) 입니다.
