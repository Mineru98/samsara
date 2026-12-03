# 🌀 SAMSARA (輪廻)

![SAMSARA issue ontology workflow](assets/samsara-og-main-v2.png)

> **"술법은 손끝에서 시작된다. 문제는 인(印)에서 시작된다."**
>
> **"소프트웨어에 영원한 죽음(Closed)이란 없다. 단지 다음 생(Issue)으로 전생할 뿐이다."**

`samsara`는 이슈를 **인(印)** 으로 다루는 이슈 온톨로지 하네스(Harness) 시스템입니다.
기본 운영 모드에서 개발자는 변경 작업에 앞서 인을 맺고, 그 인에 계획·증거·검토·통합 기록을 잇습니다.

현재 릴리즈는 **v0.3.15** 입니다. 이 문서는 다음 릴리즈 0.4.0 의 동작(`main`)을 설명합니다. 0.3.x 에서 올리는 방법은 [0.3.x 에서 0.4.0 으로 올리기](docs/migration-0.4.0.md) 에 있습니다.

---

## 제0장 · 서장 (The First Seal)

태초의 코드베이스는 고요했습니다.

그러나 사람이 무언가를 원하는 순간 — 고쳐야 할 것, 만들어야 할 것, 되돌려야 할 것을 마음에 품는 순간 — 그 열망은 형체를 얻어 세상에 떨어집니다. 우리는 그것을 **이슈**라 부르고, 이 세계에서는 **인(印)** 이라 부릅니다.

인을 맺지 않고 발동한 술법은 반드시 폭주합니다.
이유를 남기지 않은 커밋, 근거 없는 수정, 아무도 모르는 배포. 그 모든 재앙은 **결인(結印)을 생략한 대가**입니다.

`samsara`의 첫 번째 계율은 단 하나입니다.

> **변경 작업이라면 먼저 인을 맺어라. 그 다음에 술법을 써라.**

읽기 전용 조사, 새 저장소의 초기 뼈대 작업, 이미 연결된 이슈가 있는 작업은 새 인을 만들지 않습니다.
설정이 `direct` 모드이거나 저장소 성숙도 게이트가 건너뛰기를 선택한 경우에도 원래 요청을 그대로 진행합니다.

---

## 워크플로우 사용 흐름 순서도

스킬이 어떤 순서로 이어지는지 먼저 훑어 보면 이후 장이 읽기 쉬워집니다.

```
[준비]   gh-setup ─▶ github-issue-pr-convention
         (gh 설치·인증)  (저장소 이슈·PR 관례 기록)

[본류]   issue-create ─▶ issue-start ─▶ 검토·승인 ─▶ issue-end ─▶ issue-merge
          (결인 · 寅)     (술법 발동)      (neji)       (해인)      (창조재생)
                                                                    shikamaru
                                                                    yamato
                                                                    itachi

[내부]   issue-review ◀─ issue-start 가 구현 커밋 뒤에 호출 (코드 리뷰)
                       ◀─ issue-end 가 PR 전에 호출 (리뷰가 현재 코드 기준인지 확인)

[병렬]   herdr-orch ─▶ 이슈마다 tab 을 열어 issue-start 를 동시에 진행 ─▶ PR 을 모아 issue-merge

[봉인]   issue-version ─▶ bump PR ─▶ (merge) ─▶ 태그 · 릴리즈
          (결계 각인)
```

* **`gh-setup`** 과 **`github-issue-pr-convention`** 은 본류에 들어서기 전의 준비 단계입니다. 이미 준비되어 있으면 건너뜁니다.
* **`issue-review`** 는 사용자가 직접 부르지 않는 내부 스킬입니다(`user-invocable: false`). `issue-start` 와 `issue-end` 가 필요한 시점에 스스로 호출합니다.
* **`herdr-orch`** 는 herdr 안에서만 동작하며, 독립 이슈를 여러 tab 으로 나눠 착수한 뒤 모인 PR 을 `issue-merge` 로 넘깁니다.
* **`issue-version`** 은 이 흐름 밖에 있습니다. 이슈가 몇 개 잠들었든 상관없이, 릴리즈를 낼 시점에 독립적으로 부릅니다.

---

## 설치 (Installation)

`samsara`는 하나의 저장소(`Mineru98/samsara`)로 배포됩니다. Claude Code · Codex 는 마켓플레이스를 등록한 뒤 플러그인을 설치하고, Grok Build 는 저장소에서 플러그인을 바로 설치합니다.

### Claude Code

터미널(bash)에서 먼저 설치합니다.

```bash
# 1. samsara 저장소를 마켓플레이스로 등록합니다.
claude plugin marketplace add Mineru98/samsara

# 2. 등록한 마켓플레이스에서 samsara 플러그인을 설치합니다.
claude plugin install samsara@samsara
```

이미 Claude Code 세션 안에 있다면 같은 작업을 슬래시 명령으로 실행할 수 있습니다.

```
/plugin marketplace add Mineru98/samsara
/plugin install samsara@samsara
```

설치가 끝나면 `issue-create`, `issue-start` 등 결인(結印) 스킬과 네 명의 감시자 에이전트(`neji-verifier` 등)가 바로 사용 가능합니다.

코드 리뷰 단계(`issue-review`)는 [Open Code Review](https://github.com/alibaba/open-code-review) 의 `ocr` CLI 를 사용합니다. 선택 사항이며, 없으면 리뷰를 건너뛰고 그 사실을 리포트에 남깁니다. Git 2.41 이상이 필요하고, delegation 모드만 쓰므로 별도 API 키는 필요 없습니다.

```bash
npm install -g @alibaba-group/open-code-review
```

<details>
<summary>Codex CLI에서 설치하기</summary>

```bash
# 1. samsara 저장소를 마켓플레이스로 등록합니다. (--ref로 브랜치/태그 지정 가능)
codex plugin marketplace add Mineru98/samsara --ref main

# 2. 등록한 마켓플레이스에서 samsara 플러그인을 설치합니다.
codex plugin add samsara@samsara
```

> Codex는 플러그인 마켓플레이스 기능이 비교적 최근에 도입되어 CLI 버전에 따라 세부 옵션이 달라질 수 있습니다. 위 명령이 동작하지 않으면 `codex plugin --help`로 최신 문법을 확인해 주세요.

</details>

<details>
<summary>Grok Build(xAI)에서 설치하기</summary>

```bash
# samsara 저장소에서 플러그인을 바로 설치합니다. (--trust는 플러그인의 hook 실행을 허용합니다)
grok plugin install Mineru98/samsara --trust
```

업데이트는 `grok plugin update samsara` 입니다. 특정 버전은 `Mineru98/samsara@v0.4.0` 처럼 `@<태그>` 를 붙여 설치합니다. 이렇게 설치하면 그 태그에 고정되어 `update` 가 건너뜁니다.

> `grok plugin marketplace add Mineru98/samsara` 는 쓰지 않습니다. Grok Build 1.0.97 의 마켓플레이스는 저장소 루트를 가리키는 플러그인 경로(`./`)를 받지 않아 "No installable plugins found" 로 실패합니다. samsara 는 저장소 루트가 곧 플러그인입니다.

</details>

### 설치본에 함께 들어가는 개발 산출물

플러그인은 저장소 루트 전체를 설치합니다. Claude Code 마켓플레이스는 `"source": "./"`, Codex 마켓플레이스는 `"path": "."` 로 루트를 가리킵니다. 그래서 개발용 증거 폴더 `.issue/` 와 README 그림 `assets/` 도 설치본에 들어갑니다. 스킬은 이 두 폴더를 읽지 않으므로 동작에는 영향이 없습니다.

Claude Code 공식 문서([Plugin marketplaces](https://code.claude.com/docs/en/plugins/marketplace-reference.md), [Plugin loading](https://code.claude.com/docs/en/plugins/loading.md))에는 루트 플러그인에서 일부 폴더를 빼는 방법이 없습니다. 무시 파일, `plugin.json`·`marketplace.json` 의 제외 필드, `.gitignore`·`export-ignore` 반영이 모두 문서에 없습니다. 문서에 있는 방법은 플러그인 경로를 하위 폴더로 지정하는 것(상대 경로 또는 `git-subdir`)뿐이고, 이 저장소는 루트가 곧 플러그인이라 그렇게 하려면 저장소 구조를 바꿔야 합니다. Codex·Grok 의 제외 지원은 확인하지 못했습니다.

0.4.0 QA(대상 `3887eae`)에서 GitHub 원본으로 설치한 Claude Code 설치본은 30MB 였습니다. 그중 `assets/` 가 15MB, `.issue/` 가 11MB(파일 968개)입니다. `.issue/` 의 증거 파일 일부에는 작성자 홈 경로 같은 로컬 경로가 들어 있고, 토큰·키 형태의 문자열은 없었습니다.

### 세션 시작 CLI 점검

플러그인은 세션을 시작할 때 `hooks/check-cli.sh` 를 한 번 실행해 아래 CLI 의 설치 여부와 버전을 점검합니다. 결과(이름, 경로, 버전, 점검 시각, 상태)는 `~/.issue/settings.json` 의 `cli` 키에 기록되고, 다른 설정 키는 그대로 남습니다.

| 구분 | CLI | 최소 버전 |
| --- | --- | --- |
| 필수 | `git`, `node`, `gh` | git 2.41, Node 18 |
| 기능별 | `gh-attach`(private 저장소 증거 업로드), `herdr`(`herdr-orch`·`issue-watch`), `ocr`(`issue-review`) | - |
| 선택 | `wt`(Worktrunk) | 0.81.0 |

모두 정상이면 아무것도 출력하지 않습니다. 없거나 최소 버전보다 낮으면 OS 에 맞는 설치·업데이트 명령을 출력하며, 설치를 직접 실행하지는 않습니다. `gh` 설치 명령은 `gh-setup` 과 같은 계획을 씁니다. `wt` 는 `git.provider` 가 `worktrunk` 나 `auto` 일 때만 안내하고, 그 밖에는 미설치로 기록만 합니다. Windows 에서는 winget 이 설치하는 `git-wt` 를 찾습니다(`wt` 는 Windows Terminal 입니다). node 가 없으면 Node.js 안내만 출력하고 기록은 건너뜁니다. 설정 파일에 쓸 수 없어도 안내는 그대로 출력하고 경고 한 줄을 덧붙입니다. 점검이 실패하거나 CLI 가 응답하지 않아도 세션은 막히지 않습니다.

세 CLI 모두 플러그인 루트의 `hooks/hooks.json` 을 읽으므로 같은 스크립트가 연결됩니다.

* **Claude Code** 는 설치만 하면 바로 실행합니다.
* **Codex** 는 플러그인 hook 을 신뢰하기 전까지 실행하지 않습니다. 설치하거나 업데이트한 뒤 세션에서 `/hooks` 로 검토하고 신뢰해 주세요.
* **Grok Build** 는 `--trust` 로 설치한 플러그인의 hook 만 실행합니다.

Claude Code 와 Codex 에서는 안내를 `systemMessage` 로 내서 사용자 화면에 보이게 하고, 같은 내용을 모델 컨텍스트(`additionalContext`)에도 넣습니다. 평문 출력은 모델에게만 전달되기 때문입니다. 스크립트를 터미널에서 직접 실행하면 평문으로 출력합니다.

**Grok Build 에서는 설치 안내가 한 줄로만 보입니다.** Grok 은 SessionStart hook 의 표준 출력을 버리고, 실패한 hook 의 stderr 첫 줄만 화면(scrollback)에 남깁니다([Grok hooks 문서](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/10-hooks.md#hooks-in-the-status-row-and-scrollback)). 그래서 Grok 에서 실행될 때(`GROK_HOOK_EVENT` 가 있을 때)는 문제가 있으면 요약 한 줄을 stderr 로 내고 exit 1 로 끝냅니다. 화면에는 아래처럼 `failed, ignored` 로 표시되지만 점검은 정상적으로 끝났고 세션도 그대로 이어집니다. 모두 정상이면 아무것도 표시되지 않습니다.

```text
session_start hook (…) failed, ignored: exit code 1: [samsara] CLI 점검: gh 미설치. 설치 안내는 sh "<플러그인 경로>/hooks/check-cli.sh" 를 직접 실행해 확인하세요 (기록: ~/.issue/settings.json 의 cli 키)
```

전체 설치·업데이트 명령은 두 가지로 확인합니다. 이 한 줄은 Grok 의 플러그인 UI 가 켜져 있을 때(기본값)만 보이므로, 꺼 두었다면 아래 방법을 씁니다.

* 줄에 적힌 `sh "<플러그인 경로>/hooks/check-cli.sh"` 를 터미널에서 직접 실행합니다. Claude Code 에서와 같은 OS 별 안내가 출력되고 `cli` 기록도 갱신됩니다.
* `~/.issue/settings.json` 의 `cli` 키에서 도구마다 `status`(`ok`·`missing`·`outdated`·`unknown`)와 `version` 을 봅니다. `unknown` 은 실행 파일은 있지만 버전을 읽지 못한 경우로, 설치된 것으로 보고 안내하지 않습니다. 예: `node -e "console.table(require(require('os').homedir() + '/.issue/settings.json').cli)"`

### 설정 파일

설정은 사용자 파일 하나와 저장소 파일 하나에 둡니다. 두 파일은 같은 키 구조를 씁니다. 플러그인은 바꾼 키만 병합해 원자적으로 저장합니다.

| 파일 | 범위 | 주로 담는 키 |
| --- | --- | --- |
| `~/.issue/settings.json` | 이 컴퓨터의 사용자 설정 | `worktree.layout`, `git.defaultBaseBranch`, `git.provider`, `merge.autoProceed`, `merge.resolverRunner`, `issue.createMode`, `provider.*`, `docs.*`, gh-setup 의 `platform`·`gh` 등, `cli` |
| `<주 체크아웃>/.issue/settings.json` | 일반 저장소의 공유 설정(git 무시 대상) | `git.baseBranch`, `merge.noCi`, 저장소에서만 바꿀 키 |
| `<git-common-dir>/samsara/settings.json` | bare 저장소의 공유 설정 | 위 저장소 설정과 같은 키 |

0.3.x 에서 쓰던 사용자 설정과 일반 저장소 설정은 그대로 읽힙니다. 예전 사용자 경로 `~/.issue-plugin/settings.json` 도 읽힙니다. bare 저장소의 기존 워크트리별 `.issue/settings.json` 은 자동 이관하지 않습니다.

**값을 정하는 순서.** 키 하나는 실행 때 넘긴 명시적 값 → 저장소 설정 → 사용자 설정 → 안전한 기본값 순서로 정해집니다. `worktree.layout`(`--layout`), `git.provider`(세션 시작 CLI 점검 포함), `merge.autoProceed`, `merge.resolverRunner`, `issue.createMode`, `provider.type`, `docs.type` 을 이 규칙으로 읽습니다. `provider.jira` 같은 접속 설정은 사용자 설정에서 읽습니다. 기본값은 `git.provider` 가 `native`, `merge.autoProceed` 가 `true`, `issue.createMode` 가 `issue-first`, `provider.type` 이 `github`, `docs.type` 이 `none` 입니다. 허용되지 않는 값을 만나면 `provider.type` 은 다른 트래커에 쓰지 않도록 멈추고, `docs.type` 은 게시 경고를 냅니다. `issue.createMode` 는 경고 뒤 `issue-first`, `worktree.layout` 은 배치를 다시 묻고, `merge.resolverRunner` 는 경고 뒤 설치 상태로 정하며, 세션 시작 점검의 `git.provider` 는 `native` 로 봅니다. 기준 브랜치는 따로 정해진 순서(`--base` → `git.baseBranch` → 원격 판별 → `git.defaultBaseBranch`)를 그대로 씁니다.

**승인 정책 키는 느슨하게 바꿀 수 없습니다.** `merge.autoProceed` 는 실행 중 명시적 값으로 켤 수 없고, 저장소·사용자 설정 중 한 곳이라도 `false` 면 `false` 가 이깁니다. 값을 읽지 못하면 `false` 로 보고 매번 묻습니다. `merge.noCi` 는 기존 계약대로 저장소 설정에서만 읽습니다. 설정을 쓰는 경로(`issue-merge ci --set`, 배치·기준 브랜치 기록, 세션 시작 점검, gh-setup 의 node 경로)는 같은 저장 함수를 거쳐 다른 키(`merge.*`, `issue.createMode`, `git.*`)를 지우지 않습니다. gh-setup 의 python 경로도 lock 안에서 자기 키만 얹어 원자적으로 쓰지만 스키마 검사(`SETTINGS_INVALID`·`SETTINGS_SECRET`)는 하지 않습니다. sh·ps1 폴백은 파일이 없을 때만 만듭니다. `merge.autoProceed` 가 켜져 있어도 merge·해소 push·정리는 실행 직전의 승인 기록과 재검증을 거칩니다.

**검사.** 허용되지 않는 값(`"git": { "provider": "foo" }`, 문자열 `"false"` 같은 잘못된 형식)을 쓰려 하면 `SETTINGS_INVALID` 로 멈추고 파일은 그대로 둡니다. 파일에 이미 잘못된 값이 있으면 그 키를 읽을 때 같은 오류가 파일 경로와 함께 나옵니다. 플러그인이 모르는 키는 지우지 않고 남기며, 새로 생길 때 경고 한 줄을 냅니다. 토큰·비밀번호처럼 보이는 키(`token`, `password`, `secret`, `apiKey` 등)와 GitHub 토큰 형태의 값은 `SETTINGS_SECRET` 으로 거부합니다. 토큰은 환경변수에 두고 그 이름을 `tokenEnv` 에 적습니다.

전체 스키마와 결정 근거는 [ADR-019](docs/architecture/0.4.0/adr/ADR-019-configuration-schema-precedence.md) 에 있습니다.

### 상태 조회와 복구

작업 기록(Journal), lock, merge scheduler, 승인 레코드는 `<git-common-dir>/samsara/` 아래 파일로 남습니다. 일반 저장소면 `.git/samsara/` 이고 커밋·push 에 실리지 않습니다. 아래 조회 명령은 이 파일과 실제 Git 상태를 읽기만 합니다.

```bash
node <플러그인>/skills/issue-start/scripts/issue-start.mjs operations   # 끝나지 않은 작업과 복구 명령
node <플러그인>/skills/issue-start/scripts/issue-start.mjs worktrees    # 워크트리별 이슈·브랜치·dirty
node <플러그인>/skills/issue-start/scripts/issue-start.mjs locks        # 남은 lock 과 소유자 상태
node <플러그인>/skills/issue-start/scripts/issue-start.mjs queue        # merge scheduler 항목
node <플러그인>/skills/issue-start/scripts/issue-start.mjs agents       # herdr agent 와 이슈 대응
node <플러그인>/skills/issue-start/scripts/issue-start.mjs doctor [--offline]
node <플러그인>/skills/issue-start/scripts/issue-start.mjs overview <번호>   # 이슈 묶음의 의존 그래프와 진행 상태
```

`doctor` 는 `overview` 를 뺀 위 조회와 node·git·저장소 점검을 한 번에 돌려 문제를 모읍니다. `--offline` 을 빼면 트래커의 열린 이슈를 한 번 조회해 라벨 불일치도 찾습니다. 모든 명령은 `--json` 을 받습니다. 출력과 판정은 [상태 조회와 doctor](skills/issue-start/references/observe.md) 에 있습니다.

중단된 작업은 같은 명령을 다시 실행해 이어 갑니다. 스크립트가 끝나지 않은 기록을 실제 Git 상태와 대조해 분류하고, 확인이 필요하면 아무것도 바꾸지 않고 멈춥니다.

* 워크트리 생성이 끊겼으면 `worktree <번호>` 가 분류를 한 줄씩 보여 줍니다. 아무것도 만들어지지 않았거나 이미 다 끝난 기록이면 기록만 닫고 이어서 진행합니다. 일부만 만들어졌거나 확인이 필요하면 exit 7 로 멈춥니다. 남은 단계만 이어서 하려면 `--recover`, 직접 확인한 기록을 닫으려면 `--dismiss <operationId>` 를 붙입니다. 사용자 변경이 있거나 다른 작업이 경로를 차지했으면 `--recover` 로도 진행하지 않습니다([중단된 생성의 재조정](skills/issue-start/references/worktree.md#중단된-생성의-재조정)).
* 워크트리 정리가 끊겼으면 `issue-merge.mjs cleanup ... --dry-run` 으로 확인한 뒤 `--recover` 로 남은 브랜치 정리만 이어서 합니다.
* merge·close 가 끊겼으면 `issue-merge.mjs schedule --base <base>` 가 Journal 과 원격 PR 상태로 다시 계산합니다. 원격 상태가 정본입니다.
* merge 뒤 통합 테스트가 실패하면 `issue-merge.mjs close --issue <번호> --integration failed` 로 실패를 기록합니다. scheduler 는 `recovery-required` 를 표시합니다. 복구 후 통합 테스트를 다시 통과하면 `issue-merge.mjs close --issue <번호> --integration passed` 로 이슈를 닫습니다. [통합 검증과 이슈 close 절차](skills/issue-merge/references/verify-and-close.md) 에 실패 기록과 승인 조건이 있습니다.

복구는 `git reset --hard`, `git clean`, 브랜치 강제 삭제를 하지 않습니다. 소유자를 확인할 수 없는 lock(`unknown`, 다른 호스트나 Linux 밖에서 자식 프로세스를 확인할 수 없는 경우)은 자동으로 회수하지 않으므로 사람이 확인한 뒤 지웁니다. Journal·lock·Provider·승인·조회의 오류 코드와 exit code 는 [19. 오류 코드 대응표](docs/architecture/0.4.0/19-error-code-map.md) 에 있습니다. 설정 오류(`SETTINGS_*`)와 merge·push 의 보류 코드(`MERGE_QUEUED`, `REMOTE_HISTORY_REWRITE` 등)는 각 스킬 문서에 있습니다.

### Worktrunk 선택 사용

워크트리는 기본으로 `git worktree` 가 만듭니다(`git.provider: native`). [Worktrunk](https://github.com/max-sixty/worktrunk)(`wt` v0.81.0 이상)를 쓰려면 사용자 설정이나 저장소 설정에 `git.provider` 를 `auto` 나 `worktrunk` 로 적습니다. `auto` 는 Worktrunk 를 쓸 수 없을 때 실행 전에 native 로 대체하고, `worktrunk` 는 대체하지 않고 exit 8 로 멈춥니다. SAMSARA 는 `wt` 를 언제나 `--no-hooks` 로 부르고 Worktrunk 의 hook 승인을 보지 않습니다. 워크트리 직후의 cache 복사(`git.worktrunk.autoSetup`)와 `pre-start` hook 실행(`git.worktrunk.hooksEnabled`)은 따로 켜고, `issue-start.mjs environment` 로 명령을 보고 승인한 것만 돌립니다. 두 키는 이름과 달리 native 에서도 동작합니다. 절차는 [마이그레이션 가이드의 Worktrunk 절](docs/migration-0.4.0.md#worktrunk-를-쓰려면) 에 있습니다.

### SAMSARA 가 강제하는 범위와 한계

SAMSARA 의 검사는 스킬과 그 스크립트를 거친 실행에만 걸립니다. 같은 OS 사용자 권한과 GitHub 자격 증명을 가진 사람이나 에이전트가 `git`·`gh` 를 직접 실행하면 막지 못합니다. 강한 보장이 필요하면 GitHub 쪽 보호를 함께 켭니다.

| 대상 | 스크립트가 막는 것 | 막지 못하는 것 |
| --- | --- | --- |
| PR merge | `issue-merge merge` 에서 승인 레코드, head·base·본문·checks 재검증, `--match-head-commit`, merge 뒤 merge commit 확인. base 에 merge queue 가 켜져 있으면 queue 에 넣는 데서 멈추고 `MERGE_QUEUED` 로 보류 | `gh pr merge`·웹 UI·API 직접 호출. base 를 원자적으로 고정하는 것(head 만 원자적으로 고정) |
| 이슈 close | `issue-merge close` 에서 merge 승인과 PR `MERGED`·merge commit 확인. 이번 merge 의 통합 실패가 기록돼 있으면 `--integration passed` 없이 이슈를 닫을 수 없음 | 통합 테스트 실행과 통과 여부 확인, `gh issue close`·웹 UI, SAMSARA 를 거치지 않은 merge 의 자동 close |
| 워크트리 정리 | `issue-merge cleanup` 에서 등록된 워크트리인지, 승인 때와 같은 상태인지 확인. 미커밋 변경은 승인과 `--force` 가 있어야 버림 | `git worktree remove`·`git push --delete` 직접 실행 |
| 브랜치 push | `branch-push` 는 원격 head 가 로컬 HEAD 의 조상일 때만 force 없이 push. 아니면 exit 3 으로 멈춤(`REMOTE_HISTORY_REWRITE`, `REMOTE_AHEAD`, `REMOTE_HISTORY_UNVERIFIED`) | 사용자가 직접 실행하는 `git push --force` |
| ontology guard | 검증기를 못 쓰면 막음. 스킬 폴더만 설치하면 `ISSUE_ONTOLOGY_ROOT` 없이는 막음 | guard 가 받는 사실은 호출 스크립트가 만든다. 사실 수집이 틀리면 guard 도 틀린다 |
| secret 검사 | 커밋할 변경의 추가된 줄에서 내장 패턴 8종과 민감 파일 경로(환경 cache 거부 목록과 같은 규칙)를 찾음. `.gitattributes`·textconv 로 가릴 수 없음. 검사하지 못한 파일이 있거나 검사할 변경이 없으면 통과로 표시하지 않음. 출력의 경로에 든 토큰 형태 값은 가림 | 패턴 밖 형식, 압축·암호화된 binary, 너무 큰 파일(`notScanned` 로 보고하고 승인을 요구). 결과는 보고용이라 커밋을 막지 않음 |
| 승인 주체 | 레코드가 `approve` 로 만들어진 뒤 바뀌지 않았는지(MAC), 대상·만료·저장소가 맞는지 | 실제로 사람이 승인했는지. 서명 키는 같은 OS 사용자면 읽을 수 있음 |

**로컬 lock 과 원격.** lock 은 같은 기계·같은 clone 안의 SAMSARA 프로세스끼리만 서로 막습니다. 다른 clone, 다른 기계, 사용자 터미널, GitHub 웹 UI·Actions 는 이 lock 을 모릅니다. 원격 경쟁은 조건부 원격 연산(`--match-head-commit`, `--force-with-lease`)과 서버 규칙이 막고, 결과가 어긋나면 원격 상태를 정본으로 봅니다.

**서버 측 보호 권장 설정.** 기본 브랜치에 아래를 켜 두면 SAMSARA 를 거치지 않은 실행도 서버가 막습니다. `issue-merge merge` 는 base 의 merge queue, branch protection, ruleset, required up-to-date 를 조회해 `governance` 로 보고합니다. 설정을 대신 바꾸지는 않습니다.

* branch protection 또는 ruleset 에서 force push 와 브랜치 삭제 금지
* required status checks 와 required review
* 필요하면 merge queue. 켜면 SAMSARA 의 merge 는 queue 에 넣는 데서 멈추고, 같은 명령을 다시 실행하면 원격이 `MERGED` 인지 확인합니다
* 에이전트용 토큰은 필요한 저장소·권한만 가진 것으로 분리

근거는 [ADR-007·ADR-008 의 강제 범위와 한계](docs/architecture/0.4.0/11-adr.md#강제-범위와-한계) 와 [14. 강제 범위](docs/architecture/0.4.0/14-security-packaging-validation.md#강제-범위) 에 있습니다.

### hook 과 환경 준비의 신뢰 경계

* **SessionStart hook.** `hooks/check-cli.sh` 가 실행하는 외부 명령은 조회뿐입니다. 점검 대상 CLI 의 `--version`, 저장소 설정 위치를 찾는 `git rev-parse`·`git worktree list`, 설치 안내가 필요할 때 패키지 관리자를 찾는 `command -v` 입니다. 설치 명령은 출력만 하고 실행하지 않습니다. `~/.issue/settings.json` 에 `cli` 키를 쓰고, 처음 쓸 때 `schemaVersion`·`updatedAt` 을 더합니다. 다른 키는 바꾸지 않습니다.
* **환경 준비 hook.** 워크트리의 `.config/wt.toml` 은 저장소에 커밋된 코드라 누구나 바꿀 수 있습니다. 그래서 `pre-start` hook 은 사용자가 명령을 보고 승인한 것만, 승인한 명령 그대로일 때만 실행합니다. 승인은 `<git-common-dir>/samsara/environment-approvals.json` 에 명령 sha256 으로 남습니다. 승인한 명령은 사용자 권한으로 실행되므로, 무엇을 하는지 읽고 승인합니다.
* **저장소의 Git hook.** 워크트리 생성·커밋이 부르는 저장소 자체의 Git hook(`post-checkout` 등), filter, credential helper 는 사용자의 저장소 설정이라 끄지 않습니다. 커밋 전 검사(`commit-check`)는 저장소가 지정한 diff 프로그램을 실행하지 않습니다.
* **secret 검사의 한계.** 내장 패턴은 알려진 토큰 형식 8종입니다. 형식이 알려지지 않은 비밀값, 압축·암호화된 파일은 찾지 못합니다. 검사 결과가 깨끗해도 비밀값이 없다는 보장이 아닙니다. Journal·실패 출력의 가림도 알려진 토큰 형식과 이름이 민감한 환경변수의 값에만 적용됩니다.

전체 내용은 [15. Environment Setup Trust Boundary](docs/architecture/0.4.0/15-environment-trust-boundary.md) 와 [14. 신뢰 경계](docs/architecture/0.4.0/14-security-packaging-validation.md#신뢰-경계) 에 있습니다.

### 플랫폼별 설치·실행 확인 결과

실제로 설치하고 실행한 결과만 적습니다. 실행하지 않은 것은 미확인으로 남깁니다. Claude Code·Codex 설치 실험은 0.4.0(`main` `a31c2c8`) 사본으로 했습니다. 저장소 검사 행은 `node scripts/platform-table.mjs` 가 행에 적힌 기준 커밋에서 잰 값으로 다시 씁니다. `--check` 는 README.md·`.issue/` 를 뺀 코드 트리와 테스트 파일 수가 그 측정과 같은지 확인합니다.

| 플랫폼 | 결과 | 확인한 내용 |
| --- | --- | --- |
| Linux aarch64 · Claude Code 2.1.333 | 확인 | 격리 `HOME` 에서 로컬 마켓플레이스 등록, `claude plugin install`, 0.3.15 → 0.4.0 `claude plugin update`, `uninstall`·`marketplace remove` 뒤 v0.3.15 사본으로 재설치. 설치본의 `hooks.json` 명령을 `CLAUDE_PLUGIN_ROOT` 로 직접 실행했고 스킬 스크립트를 실행. 아래 Codex 와 함께 확인 항목 58개 통과 |
| Linux aarch64 · Codex CLI 0.172.0 | 확인 | 같은 격리 환경에서 로컬 마켓플레이스 등록, `codex plugin add` 로 0.3.15 설치와 0.4.0 갱신, `codex plugin remove`·`marketplace remove` 뒤 v0.3.15 사본으로 재설치 |
| Linux aarch64 · 저장소 검사 | 확인 | 기준 커밋 `1c7d00f`, 코드 트리 `f44b0985dd72`. 전체 `*.test.mjs` 65개 파일 1224건 중 1214 통과, 실패 0, skip 10. `node scripts/verify-distribution.mjs` 는 pass 11, fail 0, not-run 2(T40). skip 사유는 Worktrunk(wt) 없음 10건 |
| Linux aarch64 · PowerShell 경로 | 확인 | Ubuntu 24.04.5, Node.js v24.22.1, PowerShell 7.7.0, 기준 커밋 `1c7d00f`. `SAMSARA_TEST_PWSH`로 PowerShell을 지정해 `gh-env.test.mjs`의 `gh-env.ps1 폴백은` 테스트 3건을 실행했으며 통과 3, 실패 0, skip 0. 이 중 두 건은 실제 PowerShell 프로세스를 실행해 설정 폴더 쓰기 실패 처리와 플랫폼·파일 권한을 확인함 |
| 실제 세션 안의 hook 실행 · Codex hook 신뢰(`/hooks`) | 미확인 | 로그인된 대화형 세션이 필요해 자동 실험에 넣지 못함. hook 명령은 위처럼 직접 실행함 |
| GitHub 원본 마켓플레이스(`Mineru98/samsara`) | 미확인 | 0.4.0 이 아직 릴리즈 전이라 로컬 사본으로 대신함 |
| Linux aarch64 · Grok Build 1.0.97 | 확인 | 빈 `HOME` 에서 위 설치 명령으로 GitHub 원본 설치, `plugin list`·`details`. 로컬 git 사본으로 0.3.14 설치 뒤 `grok plugin update samsara` 로 0.3.15 갱신. `marketplace add` 가 저장소 루트 플러그인을 받지 않는 것도 확인 |
| Grok Build 세션 안의 hook 실행 | 미확인 | 로그인된 세션이 필요함 |
| macOS · Windows | 미확인 | 실행 환경이 없음. lock 의 자식 프로세스 확인은 Linux 에서만 하고, 그 밖에서는 소유자가 끝난 lock 을 `unknown` 으로 보류하도록 설계됨 |

환경은 Ubuntu 24.04.5 LTS(`/etc/os-release`), Node.js v24.22.1, Git 2.43.0 입니다. 실험 스크립트와 로그는 이슈 #220 의 증거(`.issue/220/evidence/after/`)에 있고, 테스트 상태는 [16. T01~T70 보고서](docs/architecture/0.4.0/16-test-status-report.md) 의 T40 행에 있습니다.

---

## 제1장 · 인(印) — 이슈의 본질

### 인이란 무엇인가

인은 티켓이 아닙니다. 인은 **권한이자 좌표이자 계약**입니다.

* **권한:** 하나의 인이 맺어지는 순간, 그 인은 코드베이스의 특정 영역을 건드릴 자격을 술자에게 부여합니다. 인이 없는 손은 코드에 닿을 수 없습니다.
* **좌표:** 인은 자신이 어떤 경락(모듈)에 닿아 있는지를 스스로 알고 있습니다. 그래서 인은 언제나 위치를 가집니다.
* **계약:** 인은 "무엇이 끝나야 이 인이 풀리는가"를 명시합니다. 조건이 채워지지 않은 인은 절대 스스로 풀리지 않습니다.

### 최초의 결인, 인(寅)

모든 이슈는 **호랑이의 인(寅)** 으로 시작됩니다.

십이지의 인(寅)은 겨울의 끝, 만물이 땅을 뚫고 나오는 절기의 인입니다. 잠들어 있던 문제가 처음으로 형체를 얻어 세상 밖으로 튀어나오는 순간의 인이기에, 이 세계의 술자들은 새로운 이슈를 열 때 반드시 이 인부터 맺습니다.

`issue-create`가 하는 일이 바로 이것입니다. 세상에 없던 인을 하나 새로 세우는 일.

### 인은 홀로 발동하지 않는다

닌자의 술법은 인 하나로 완성되지 않습니다. **인의 순서와 조합**이 술법을 정의합니다.
같은 인이라도 앞에 무엇이 오고 뒤에 무엇이 이어지느냐에 따라 전혀 다른 술법이 됩니다.

이슈도 마찬가지입니다.
`Issue-104` 하나만 보면 그것은 그저 인증 버그입니다. 그러나 그 앞에 `PR-32`가 있었고, 그 앞의 전생에 `Issue-48`이 있었음을 알게 되는 순간, 그것은 **하나의 완성된 술식**으로 읽힙니다.

그래서 이 시스템은 이슈를 낱개로 저장하지 않고, **연쇄(連鎖)** 로 저장합니다.

---

## 제2장 · 인의 연쇄 — 차크라 경락도 (Ontology)

`samsara`는 인과 인을 잇는 실을 **인의 표면(이슈 본문)** 에 직접 새깁니다. 따로 보관하는 경락도 사본은 없고, GitHub 이슈가 유일한 정본입니다.

| 실 | 본문 섹션 | 의미 |
| --- | --- | --- |
| ⛓️ **선행 봉인** | `## 선행 이슈` | 앞의 인이 풀려야 착수할 수 있는 실행 의존성 |
| 🌿 **후행** | `## 후행 이슈` | 이 인이 풀려야 진행할 수 있는 인 |

경락도가 존재하는 이유는 단 하나입니다.

> **하나의 인을 건드리면, 어느 인이 함께 떨린다.**

닌자는 적의 급소를 찌르기 전에 경락의 흐름을 먼저 읽습니다.
술자가 `Issue-104`에 손을 대려 할 때, `issue-start`는 본문의 선행 인을 GitHub에서 하나씩 조회해 아직 풀리지 않은 인이 있으면 착수를 막습니다. 시스템이 코드 파급 범위를 자동으로 예측하지는 않습니다.

---

## 제3장 · 윤회 — 인은 죽지 않는다

인이 풀리면(Closed) 그 인은 소멸할까요?

아닙니다. **명부(冥府)로 내려갈 뿐입니다.**

닫힌 인은 GitHub와 완전 스냅샷 속에 자신의 형상을 간직한 채 잠듭니다. 통합 뒤 검증이 실패하면 기존 인을 다시 열거나, 사용자의 선택에 따라 후속 회귀 이슈를 만듭니다. 새로운 커밋을 감지해 닫힌 인을 자동으로 깨우는 감시자는 없습니다.

그래서 이 하네스는 이슈를 '닫는 것'에 집착하지 않습니다.
**어떻게 다음 생으로 이어지는가**, 그 판단과 증거를 사람이 통제합니다.

```
                  [ 輪廻 : SAMSARA CYCLE ]

        결인(寅) ──────▶ [ 인의 발동 ]
           ▲                    │
           │                    ▼
      [ 재오픈·후속 인 ]       [ 술법의 완성 ]
      (검증 실패 시 선택)           │
           ▲                    ▼
           └─── [ 명부 (Closed) ] ◀───┘
                        │
                        │ (원할 때, 몇 번이든)
                        ▼
             [ 결계 각인 · vX.Y.Z ]
```

명부에 인이 쌓이면, 술자는 그 무덤들에 하나의 이름을 새길 수 있습니다. 이것이 `issue-version` 의 결계 각인입니다.
각인은 순환에서 갈라져 나올 뿐 **순환을 끊지 않습니다.** 인은 각인 뒤에도 계속 맺히고 풀리며, 다음 각인은 지난 각인 이후에 쌓인 커밋을 비문에 새깁니다.

---

## 제4장 · 결인의 순서 (Skills)

핵심 결인은 `issue-create → issue-start → issue-end → issue-merge` 순서로 이어집니다.
`issue-version`은 인의 순환과 별개로, 쌓인 변경을 하나의 이름으로 봉인하는 결계 각인의 술식입니다.
아래 **[설화]** 는 세계관을 위한 서사이며, **[술식]** 이 실제로 수행되는 동작입니다. 설화는 술식의 동작을 바꾸지 않습니다.

### 1. `issue-create` — 결인 (結印 · 寅)

> **[설화]** 새로운 인을 세상에 세웁니다. 그러나 그 전에 반드시 명부를 뒤져야 합니다 — **이미 같은 얼굴의 인이 어딘가에서 숨 쉬고 있지는 않은가.** 중복된 인은 경락을 둘로 찢고 술법을 폭주시킵니다. 대조가 끝난 뒤에야 비로소 호랑이의 인이 맺힙니다.
>
> **[술식]** 중복을 확인한 뒤 이슈를 등록합니다. 버전을 관리하는 저장소라면 대상 버전 라벨(`version:X.Y.Z`)을 함께 붙입니다.

### 2. `issue-start` — 술법 발동 (印術發動)

> **[설화]** 맺어진 인에 차크라가 흘러 들어가고, 술자는 분신을 내어 자신만의 결계(워크트리) 안으로 들어섭니다. 그곳에서 문제의 기원을 꿰뚫어 보고, 손을 대고, 자신이 무엇을 했는지에 대한 **증거를 인의 표면에 새깁니다.** 증거 없는 술법은 아무도 믿지 않습니다.
>
> **[술식]** 이슈를 분석하고 구현한 뒤, 코드 리뷰(`issue-review`)를 거쳐 증거를 게시합니다.

### 3. `issue-end` — 인의 해방 (解印)

> **[설화]** 술자가 스스로 술법을 끝냈다고 선언할 수는 없습니다. 오직 **심판을 통과한 인만이** 풀려나 세상 앞에 자신의 결과를 내놓을 자격을 얻습니다. 여기서 인은 봉인의 형태를 벗고, 모두가 검토할 수 있는 하나의 제안(PR)이 됩니다.
>
> **[술식]** 승인된 작업에 대해 PR을 생성합니다. 그 전에 코드 리뷰 결과가 현재 코드에 대한 것인지 확인하고, 없거나 낡았으면 `issue-review` 를 다시 돌립니다.

### 4. `issue-merge` — 창조재생 (創造再生)

> **[설화]** 흩어져 있던 여러 결계를 하나의 몸으로 되돌리는 최후의 술식입니다. 서로 다른 술자가 같은 경락을 건드렸다면 여기서 충돌이 터집니다. 목둔이 갈라진 줄기를 하나로 엮고, 검증이 끝나야 비로소 인은 명부로 내려가 잠듭니다. **소멸이 아니라, 잠드는 것입니다.**
>
> **[술식]** 여러 워크트리를 통합·검증하고 이슈를 종료합니다.

### 5. `issue-version` — 결계 각인 (結界刻印)

> **[설화]** 인들이 하나씩 잠들어 명부에 쌓이면, 술자는 그 무덤 전체에 하나의 이름을 새깁니다. 이름 없는 결계는 어느 시점의 것인지 아무도 되짚지 못하고, 각인이 서로 어긋난 결계는 다음 술자가 발을 들이는 순간 무너집니다. 일곱 개의 석판에 같은 이름을 동시에 새기고, 지난 각인 이후 잠든 인들을 모두 헤아려 비문으로 남깁니다.
>
> **[술식]** `major`·`minor`·`patch` 중 하나를 받아 현재 버전을 판정하고 한 단계 올립니다. 버전이 박힌 7개 파일을 함께 갱신한 bump PR 을 만들고 거기서 멈추며, 그 PR 이 merge 된 뒤 다시 부르면 태그를 달고 직전 태그 이후의 커밋을 type 별로 묶은 릴리즈를 발행합니다. 태그도 파일에 적힌 버전도 없는 첫 릴리즈라면 인자와 무관하게 `v0.1.0` 에서 시작합니다.

```bash
# 지금 태그가 v1.4.2 라면
/issue-version patch     # → v1.4.3   버그 수정·문서 정리
/issue-version minor     # → v1.5.0   기능 추가
/issue-version major     # → v2.0.0   호환성이 깨지는 변경
```

**한 번 불러서는 절반까지만 갑니다.** 1단계가 만든 bump PR 을 사람이 검토해 merge 한 뒤, 같은 명령을 한 번 더 불러야 2단계에서 태그가 박힙니다.

이름을 새기는 일을 술식 혼자 끝내지 않는 이유는 하나입니다. 각인은 되돌리기 가장 어려운 술법이고, 되돌릴 수 없는 것 앞에는 반드시 사람이 서야 하기 때문입니다.

### 결계를 여는 준비 술식

본 술식은 아니지만, 결계에 들어서기 전 손을 씻는 절차입니다.

* `gh-setup` — GitHub CLI 설치·인증 상태를 확인합니다.
* `github-issue-pr-convention` — 저장소의 이슈·PR 관례를 스캔해 기록합니다.

### 술법 안에서만 쓰이는 내부 술식

사용자가 직접 부르지 않고, 본 술식이 필요한 시점에 스스로 호출합니다.

* `issue-review` — `ocr` CLI 의 delegation 모드로 리뷰 대상 파일과 규칙을 정하고, 구현 세션과 분리된 서브에이전트가 작업 브랜치의 변경을 검토합니다. 결과는 검토한 커밋과 함께 `.issue/<번호>/evidence/review.json` 에 남습니다.
  * `issue-start` 는 구현 커밋 뒤, after 증거를 찍기 전에 호출합니다. critical · high 지적은 고쳐서 다시 커밋한 뒤에 증거를 찍습니다.
  * `issue-end` 는 PR 을 만들기 전에 리뷰 뒤로 코드가 바뀌지 않았는지 확인합니다.
  * `ocr` 이 없거나 리뷰할 코드 파일이 없으면 건너뛰고 사유를 기록합니다. 흐름은 멈추지 않습니다.

### 여러 인을 동시에 발동하는 술식

* `herdr-orch` — herdr 안에서 이슈마다 tab 을 열어 `issue-start` 를 병렬로 진행하고, 끝난 PR 을 모아 `issue-merge` 로 통합합니다. 오케스트레이터 pane 은 직접 코드를 고치지 않고 감시와 질문 대리, 종료, 통합 판단만 맡습니다.
* `issue-watch` — `herdr-orch` 버전 배치와 나란히 별도 tab 에서 돌며 GitHub 실제 상태를 주기적으로 확인합니다. 진척이 없으면 오케스트레이터를 깨우거나 교체 세션을 띄우고, 상태와 로그를 한국어로 남깁니다. 선행 이슈 판정은 `issue-merge deps`, merge 대기열은 `issue-start queue` 결과를 그대로 쓰고 따로 판정하거나 저장하지 않습니다. 교체 세션은 `issue-start agent-launch` 가 오케스트레이터 이름의 lock 아래에서 한 번만 띄우므로 watchdog 이 둘 떠도 하나만 생깁니다. 그래서 `issue-start`·`issue-merge` 와 함께 설치돼 있어야 합니다(관계는 `docs/architecture/0.4.0/21-watch-integration.md`).

---

## 제5장 · 인을 감시하는 자들 (Agents)

인은 스스로 자신을 심판하지 못합니다. 그래서 네 명의 닌자가 결계 곳곳에 서 있습니다.

### 👁️ `neji-verifier` — 휴우가 네지 (Verifier)

<img src="assets/agents/neji-verifier.png" width="300" align="right" alt="neji-verifier — 휴우가 네지" />

> **"백안에는 사각(死角)이 없다."**

`issue-create`, `issue-start`, `issue-end` 곳곳에서 짧고 명확한 판정이 필요할 때 나서는 자입니다.
네지는 저장소 전제, 중복 후보, 변경의 성격, before·after 증거의 완결성을 실제 파일과 명령 출력으로 확인합니다. 코드를 고치거나 이슈를 등록하지 않고 판정 결과만 돌려줍니다.

<br clear="all" />

### ♟️ `shikamaru-merge-analyst` — 나라 시카마루 (Merge Analyst)

<img src="assets/agents/shikamaru-merge-analyst.png" width="300" align="right" alt="shikamaru-merge-analyst — 나라 시카마루" />

> **"귀찮군… 하지만 이미 200수 앞까지 다 읽었다."**

여러 결계를 하나로 합치기 직전, 자신에게 배정된 워크트리 하나를 읽는 전략가입니다.
변경 범위, 연결 이슈, 증거, PR·CI 상태, 다른 워크트리와 겹치는 경로를 조사해 구조화된 분석을 돌려줍니다. 전체 통합 순서는 이 분석들을 받은 `issue-merge`가 세우며, 시카마루는 코드에 손대지 않습니다.

<br clear="all" />

### 🌳 `yamato-merge-resolver` — 야마토 (Merge Resolver)

<img src="assets/agents/yamato-merge-resolver.png" width="300" align="right" alt="yamato-merge-resolver — 야마토" />

> **"갈라진 것은 다시 엮으면 된다."**

시카마루의 분석을 모아 `issue-merge`가 세운 계획에서, 충돌한 코드를 실제로 엮는 손입니다.
목둔은 서로 다른 두 성질을 억지로 하나의 나무로 길러내는 술법입니다. 야마토는 충돌한 코드의 양쪽 의도를 모두 살피고, 어느 한쪽을 버리는 대신 **둘 다 살아남는 형태**로 줄기를 엮어냅니다. 그럼에도 엮이지 않는 줄기가 있다면, 그는 억지로 덮지 않고 술자를 부릅니다.

<br clear="all" />

### 🔥 `itachi-merge-critic` — 우치하 이타치 (Merge Critic)

<img src="assets/agents/itachi-merge-critic.png" width="300" align="right" alt="itachi-merge-critic — 우치하 이타치" />

> **"자만한 술식은 반드시 무너진다. 무너지기 전에 내가 부순다."**

병합 전에 세운 통합 계획을 깨뜨려 보는 비평가입니다.
모호한 단계, 검증되지 않은 전제, 빠진 충돌 시나리오, 되돌릴 수 없는 순서와 증거 부족을 찾아냅니다. 계획을 고쳐 쓰거나 merge·push·close를 실행하지 않으며, 문제가 없을 때만 빈 blocking 목록을 돌려줍니다.

<br clear="all" />

네 명의 닌자는 Claude와 Codex 양쪽에 같은 이름으로 서 있습니다.

---

## 종장 · 윤회의 종착지

우리는 버그를 박멸할 수 없습니다. 생성과 소멸은 시스템의 본질이기 때문입니다.

`samsara`는 인을 없애려 하지 않습니다.
인을 **읽고, 잇고, 순환시킴**으로써 완전한 안정성 — 해탈에 이르는 길을 제시할 뿐입니다.

> **"당신의 손은 오늘 어떤 인을 맺으셨습니까?"**
