# 브랜치와 워크트리

## 기본 브랜치는 한 번 정해서 재사용한다

`main` 인지 `master` 인지를 매번 다시 알아내지 않는다. 아래 순서로 정한다.

```text
1. --base 인자                        이번 실행에만 적용
2. <repo>/.issue/settings.json        git.baseBranch          ← 이 저장소의 기록. 있으면 여기서 끝
3. origin/HEAD → main → master        실제 저장소에서 판별하고 그 값을 2 에 적어 둔다
4. ~/.issue-plugin/settings.json      git.defaultBaseBranch   ← 사용자 습관. 3 이 실패할 때만
```

**저장소 실제 상태가 사용자 습관보다 우선이다.** 사용자가 평소 `main` 을 쓰더라도 이 저장소가 `master` 면 `master` 를 쓴다. 4번은 원격이 없거나 브랜치가 아직 없어서 3번이 아무것도 못 찾을 때만 쓰인다.

```json
// <repo>/.issue/settings.json — .issue/** 로 무시되므로 커밋되지 않는다
{ "git": { "baseBranch": "main", "detectedAt": "..." } }
```

이 파일은 저장소에 하나뿐이고 **메인 체크아웃**에 있다. 워크트리 안에서 실행해도 메인 체크아웃의 파일을 읽고 쓰며, 워크트리에 따로 만들지 않는다.

`detectBase` 가 이 순서를 내장하고 있으므로 4개 스킬 어디서 들어와도 같은 값이 나온다. 직접 `git symbolic-ref` 를 다시 호출하지 않는다.

### 확인과 고정

```bash
node <skill>/scripts/issue-start.mjs base                    # 지금 무엇으로 정해지는지 확인
node <skill>/scripts/issue-start.mjs base --set master       # 이 저장소를 master 로 고정
node <skill>/scripts/issue-start.mjs base --default master   # 사용자 기본값을 master 로 고정
```

출력의 `BASE=` 가 기준 브랜치, `SOURCE=` 가 어디서 왔는지, `DETECTED_AT=` 이 언제 기록됐는지 알려준다.
`--set` 은 원격에 그 브랜치가 없으면 기록하지 않고 실패한다.

```text
project        .issue/settings.json 에 이미 기록돼 있었다
detected       원격에서 판별했고 방금 기록했다
home-default   판별 실패 — 사용자 기본값을 썼다
fallback       판별도 실패, 사용자 기본값도 없다 → DEFAULT_BASE_UNSET=1
```

`DEFAULT_BASE_UNSET=1` 이 뜨면 **딱 한 번** AskUserQuestion 으로 묻고 `base --default` 로 고정한다.

```text
질문   issue-start 5단계(워크트리 생성)입니다. 이 컴퓨터에서는 보통 어떤 브랜치를 기준으로 작업하시나요?
       한 번 정하면 저장소에서 판별이 안 될 때만 씁니다.

1. main (권장)   요즘 대부분의 저장소가 쓰는 이름입니다.
2. master        예전부터 쓰던 저장소가 많다면 이쪽입니다.
```

### 기록이 낡았을 때 — 영향 경로 검사

`.issue/settings.json` 의 기록은 한 번 적히면 다시 판별하지 않는다. 저장소가 `dev/...` 에서 `main` 으로 옮겨 가도 기록은 그대로 남는다.
그래서 `worktree` 는 **새 브랜치를 기준 브랜치에서 뗄 때** 이슈 본문 `## 영향 범위` 의 백틱 경로를 먼저 본다.
기준이 `origin/HEAD`(없으면 main → master)와 다르고, 영향 경로 중 `origin/<기준>` 에는 없는데 `origin/HEAD` 에는 있는 것이 하나라도 있으면
낡은 기준으로 보고 워크트리도 브랜치도 만들지 않은 채 exit 5 로 빠진다.
새로 만들 파일이나 스킬 폴더 기준 상대 경로처럼 어느 쪽에도 없는 경로는 판단 근거로 쓰지 않는다.

```text
✗ 기준 브랜치 origin/dev/0.4.0-alpha 에 이슈 #129 의 영향 경로가 없다. 워크트리를 만들지 않았다.
    - skills/herdr-orch/SKILL.md
BASE_PATHS_MISSING=skills/herdr-orch/SKILL.md
BASE=dev/0.4.0-alpha
BASE_CANDIDATE=main          ← 위 경로가 있는 origin/HEAD
```

이때 AskUserQuestion 으로 묻는다. 권장안은 `BASE_CANDIDATE` 가 있으면 그 브랜치로 고정하는 것이다.

```text
질문   issue-start 5단계(워크트리 생성)입니다. 기준 브랜치 dev/0.4.0-alpha 에 이슈가 고칠 파일이 없습니다.
       어느 브랜치에서 작업할까요?

1. main 으로 고정 (권장)   base --set main 후 다시 worktree. 이후 이슈도 main 을 씁니다.
2. 이번만 main            worktree ... --base main. 기록은 그대로 둡니다.
3. 그대로 진행             worktree ... --allow-missing-paths. 이 기준 브랜치에서 작업하는 게 맞을 때만 고릅니다.
```

기준이 `origin/HEAD` 와 같을 때, 이미 있는 브랜치·워크트리를 재사용할 때, `## 영향 범위` 가 없는 이슈는 검사하지 않는다.

## 배치 방식은 설정으로 고정한다

워크트리가 매번 다른 곳에 생기면 정리도 추적도 안 된다. 그래서 배치 방식을 `~/.issue/settings.json` 에 한 번만 정해 두고, `issue-create` / `issue-start` / `issue-end` / `issue-merge` 어디서 들어오든 같은 값을 쓴다.

```json
{
  "worktree": { "layout": "sibling", "decidedAt": "..." }
}
```

| layout | 경로 | 성격 |
| --- | --- | --- |
| `sibling` | `<repo 부모>/<repo>-issue-<번호>` | 기존 기본값. 소스 디렉터리에 형제로 쌓인다 |
| `children` | `<repo>/.issue/worktrees/<번호>-<slug>` | 프로젝트 안에 모인다. `.issue/**` 로 무시되므로 커밋되지 않는다 |

### 미결정일 때

스크립트가 배치를 못 정하면 이렇게 빠진다.

```text
✗ 워크트리 배치 방식이 결정되지 않았다.
WORKTREE_LAYOUT_UNSET=1
WORKTREE_LAYOUT_CHOICES=sibling,children
```

이때 **딱 한 번** AskUserQuestion 으로 묻는다. 질문 본문에 현재 단계를 함께 적는다.

```text
질문   issue-start 5단계(워크트리 생성)입니다.
       워크트리를 어디에 만들까요? 한 번 정하면 이후 계속 이 방식을 씁니다.

1. sibling    ../<repo>-issue-<번호>. 소스 폴더 옆에 나란히 생깁니다.
2. children   <repo>/.issue/worktrees/<번호>-<slug>. 프로젝트 안에 모이고 git 이 무시합니다.
              다만 IDE·파일 감시자·ripgrep 이 중복 트리를 훑을 수 있습니다.
```

답을 받으면 고정한다.

```bash
node -e "import('<skill>/scripts/issue-common.mjs').then(m=>m.setWorktreeLayout('children'))"
```

이후로는 묻지 않는다. 바꾸고 싶으면 사용자가 명시적으로 요청할 때만 다시 설정한다.

**예전 설정에 `nested` 가 들어 있으면** 모르는 값으로 취급되어 위 질문이 다시 뜬다. 같은 뜻이던 이름이 `children` 으로 바뀌었기 때문이다. 사용자에게는 이 사정을 한 줄로만 알리고 넘어간다.

```text
워크트리 배치 이름이 바뀌어서 한 번만 다시 여쭙습니다. 예전의 `nested` 가 지금의 `children` 입니다.
```

### children 안전장치

children 은 워크트리 사본이 부모 저장소 안에 생긴다. `.issue/**` 무시가 깨져 있으면 부모에서 `git add -A` 한 번에 워크트리 전체가 스테이징되는 사고가 난다.

스크립트가 워크트리를 만들기 전에 `git check-ignore` 로 실제 무시 여부를 확인하고, 안 걸리면 **생성을 중단한다**. 이 오류를 보면 `.gitignore` 의 `.issue` 블록부터 고쳐야 한다.

## 브랜치 이름

```text
<prefix>/<이슈번호>-<영문-slug>      예) fix/59-tab-active-state
```

- **prefix** 는 라벨로 추론한다: `bug|fix`→`fix`, `enhancement|feature|feat`→`feat`, `documentation|docs`→`docs`, `chore|maintenance`→`chore`. 기본값은 `fix`.
- **slug** 는 영문 kebab-case 로 **직접 지어서** `--slug` 로 넘긴다. 영문·숫자가 없는 slug(`--slug 한글`)는 경고와 함께 `issue-59` 로 대신한다. 브랜치가 `-` 로 끝나지 않는다.
- 저장소에 기존 컨벤션이 있으면 그쪽을 우선한다.

```bash
git branch -a --sort=-committerdate | head -20   # 기존 컨벤션 확인
```

**브랜치에 이슈 번호는 필수다.** `issue-end` 와 `issue-merge` 가 브랜치 이름에서 이슈를 역추론한다. 숫자 앞은 `/` 나 `_` 여야 인식되므로 `fix/59-login` 은 되고 `fix-59-login` 은 안 된다. (`-` 를 인정하면 `worktree-cc-20260726-044434` 같은 이름에서 엉뚱한 숫자를 이슈로 집는다.)

## 생성

```bash
node <skill>/scripts/issue-start.mjs worktree {issue_number} --slug <영문-slug>
node <skill>/scripts/issue-start.mjs worktree {issue_number} --slug <영문-slug> --dry-run
```

- `--prefix` 로 라벨 추론을 덮어쓴다.
- `--branch` 로 이름 전체를 직접 지정한다. 다른 이슈 번호가 든 이름(`worktree 13 --branch fix/12-x`)과 `git check-ref-format --branch` 를 통과하지 못하는 이름(공백, `..`, `.lock`, `-x`)은 dry-run 과 실제 실행 모두 exit 1 로 거부한다. 기준 브랜치(`--branch main`)도 같은 이유로 거부한다.
- `--base <branch>` 로 이번 실행의 분기 기준을 정한다. 기본은 위의 `detectBase` 순서.
- `--allow-missing-paths` 로 영향 경로 검사를 건너뛴다.
- 착수 게이트(`references/operations.md` 의 `착수 게이트`)가 ready 가 아니면 `fetch` 와 마찬가지로 `worktree` 도 exit 2 로 멈춘다. `issue.json` 을 쓰지 않고 트래커에서 실시간으로 본문·관계를 읽으므로 `fetch` 뒤에 건 Blocked by 도 잡는다. 조회하지 못하면 통과로 보지 않고 `GATE=unverified` 로 exit 2 다. 병행 착수가 맞으면 두 명령에 `--allow-pending-predecessors` 를 붙인다(닫힌 이슈·조상·판정 대상 확인 실패는 넘길 수 없다). 기존 워크트리 재사용과, 이 이슈에 끝나지 않은 생성 기록이 있을 때의 `--recover`·`--dismiss` 는 이미 착수한 이슈에 다시 들어가는 것이라 선행을 확인하지 않는다. 기록이 없으면 두 옵션을 붙여도 선행을 확인한다.
- `--layout` 으로 이번 실행만 배치를 강제한다(설정은 바뀌지 않는다).
- `--path` 로 경로를 직접 지정한다. 설정과 다르면 경고가 뜨지만 진행한다.

출력의 `WORKTREE_PATH=` 와 `BRANCH=` 를 다음 단계에 쓴다.

브랜치 줄의 괄호는 생성 방식이다. `신규, origin/<base> 기준`, `기존 재사용`(로컬 브랜치·기존 워크트리), `원격 브랜치 재사용, origin/<branch> 추적`.

`--dry-run` 은 받아오지 않는다. 새 브랜치나 원격 브랜치 재사용이면 기준 브랜치가 원격에 있는지 `git ls-remote` 로 묻는다. 없으면 실제 실행처럼 exit 1 이고, 신규 착수에서 원격 브랜치나 열린 PR을 확인하지 못하면 dry-run과 실제 실행 모두 `DUPLICATE_START_HOLD`로 멈춘다.

`WORKTREE_DISPLAY=` 도 함께 나온다. **사용자에게 경로를 보여줄 때는 이 값을 쓴다.** 배치에 맞는 형태라서 터미널에서 `ctrl+클릭` 으로 열린다. 자세한 이유는 각 SKILL.md 의 `링크와 경로 쓰는 법`.

### 인라인 (스크립트가 없을 때)

```bash
REMOTE=origin
# .issue/settings.json 기록 → origin/HEAD → main → master 순
BASE=$(node -e "import('<skill>/scripts/issue-common.mjs').then(m=>console.log(m.detectBase(process.cwd())))")
git fetch $REMOTE "$BASE" --prune
git worktree list                     # 중복 확인 먼저
git worktree add -b fix/59-tab-active-state ../<repo>-issue-59 "$REMOTE/$BASE"
```

공용 모듈조차 없으면 아래로 떨어진다. 이때도 `main` 을 단정하지 않는다.

```bash
BASE=$(git symbolic-ref --quiet refs/remotes/origin/HEAD | sed 's#refs/remotes/origin/##')
[ -n "$BASE" ] || BASE=$(git show-ref --verify --quiet refs/remotes/origin/main && echo main || echo master)
```

children 으로 만들 때는 `.gitignore` 에 `.issue` 블록이 있는지 먼저 확인한다.

## 중단된 생성의 재조정

`worktree` 는 만들기 전에 이 이슈의 끝나지 않은 생성 기록(Journal)을 찾아 실제 Git 상태와 대조한다.
기록마다 한 줄을 낸다.

```text
RECOVERY=<operationId> <분류> retryable=<true|false> action=<다음 단계>
```

| 분류 | 뜻 | 처리 |
| --- | --- | --- |
| `already-completed` | 브랜치·워크트리·HEAD·이슈 메타데이터가 다 맞다 | 기록만 닫고 그대로 진행 |
| `not-executed` | 아무것도 만들어지지 않았다 | 기록만 닫고 처음부터 진행 |
| `partially-executed` | 브랜치만 있거나(`attach-worktree`), 메타데이터가 덜 옮겨졌거나 원본과 크기·내용이 다르다(`copy-issue-metadata`) | exit 7. `--recover` 가 있어야 남은 단계만 이어서 하고, 다른 파일은 원본으로 다시 옮긴다 |
| `externally-modified` | 브랜치나 워크트리 HEAD 가 움직였거나 워크트리에 사용자 변경이 있다 | exit 7. `--recover` 로도 진행하지 않는다 |
| `conflicting-state` | 브랜치가 다른 경로에 붙었거나 경로를 다른 것이 차지했다 | exit 7. `--recover` 로도 진행하지 않는다 |
| `unknown-state` | 실제 상태를 조회하지 못했다 | exit 7. `retryable=false`. 기록도 바꾸지 않는다 |

메타데이터 파일과 링크는 임시 이름(`.<이름>.samsara-copy`)에 만든 뒤 rename 하므로 복사 도중 끊겨도 잘린 파일이 제 이름으로 남지 않는다. 재조정은 원본과 같지 않은 자리(내용이 다른 파일, FIFO·폴더처럼 종류가 다른 것, 다른 링크)와 남은 임시 파일을 남은 일로 센다. 완료 기록이 있는 워크트리를 재사용할 때는 둘 다 건드리지 않는다.
`copy-issue-metadata` 보류는 `--recover` 가 할 일을 `· --recover 가 원본으로 바꿀 자리(원본과 다르다): <경로>`, `· --recover 가 지울 임시 파일: <경로>` 로 한 줄씩 보인다. dry-run 도 같다. 파일과 폴더가 엇갈린 자리(워크트리 쪽 `.issue`·`.issue/<n>` 자리 포함)는 `· 파일과 폴더가 엇갈려 --recover 로 바꿀 수 없다. 직접 치운다: <경로>`, 읽지 못한 폴더는 `· 읽을 수 없어 --recover 가 보류할 폴더. 권한을 고친다: <경로>` 로 따로 보이고, `--recover` 는 그 경로를 원인으로 보류한다. 승인 질문의 <이유> 에 이 목록을 그대로 옮겨, 사용자가 무엇이 덮이는지 알고 고르게 한다.
원본이나 워크트리 쪽에서 메타데이터를 읽거나 쓰지 못하면(EACCES, FIFO 같은 일반 파일이 아닌 것, 공간 부족 등) `✗ 이슈 메타데이터를 옮기지 못했다(<사유>): <원인 경로>` 를 낸다. 파일 복사 실패는 `<원본> → <대상>` 을 함께 적는다. 기록은 `recovery-required`(`METADATA_COPY_FAILED`)로 두고 exit 7 로 멈춘다. 원인을 고치거나 치운 뒤 `--recover` 로 잇는다.

exit 7 이면 `RECOVERY_HOLD=1` 이 함께 나온다. 이때 AskUserQuestion 으로 묻는다.

```text
질문   issue-start 5단계(워크트리 생성)입니다. 이 이슈의 워크트리 생성이 전에 중간에 끊겼습니다(<분류>, <이유>).
       어떻게 할까요?

partially-executed 일 때
1. 남은 단계만 이어서 (권장)   worktree ... --recover. 이미 만든 브랜치·워크트리를 그대로 쓰고 빠진 단계만 합니다.
2. 멈추고 직접 확인           아무것도 바꾸지 않습니다.

그 밖의 보류일 때
1. 멈추고 직접 확인 (권장)     다른 작업자나 사용자가 바꾼 것을 덮지 않습니다. 확인해서 정리한 뒤 다시 실행합니다.
2. 지금 상태를 그대로 쓰기      worktree ... --dismiss <operationId>. 기록만 닫고 지금 브랜치·워크트리를 그대로 씁니다.
```

보류를 사용자가 직접 확인해 그대로 두기로 했으면(예: 그 워크트리에서 이미 작업을 이어 갔다) `--dismiss <operationId>` 로 그 기록만 닫고 다시 실행한다.
`unknown-state` 처럼 기록이 그대로 남는 보류도 같은 방법으로 닫는다. 브랜치·워크트리는 건드리지 않는다. 사용자가 고른 뒤에만 붙인다.

재조정은 `git reset --hard`, `git clean`, 브랜치 삭제, 워크트리 제거를 하지 않는다. 사용자 변경은 그대로 둔다.
`--dry-run` 은 분류만 보여 주고 기록을 바꾸지 않는다.

`base --set`·`--default` 도 같은 원칙을 따른다. 이미 같은 값이면 다시 쓰지 않고, 설정 파일을 읽을 수 없으면 덮지 않고
`RECOVERY=settings unknown-state …` 와 exit 7 로 멈춘다. 파일을 고치거나 지운 뒤 다시 실행한다.

## 워크트리를 만드는 도구 — `git.provider`

설정 `git.provider` 가 실행 전에 도구를 고른다. 브랜치 이름·기준 브랜치·경로·배치는 어느 도구든 이 문서의 규칙 그대로다.

| 값 | 동작 | 출력 |
| --- | --- | --- |
| 없음 (기본) | `auto` 와 같다. 다만 `wt` 가 아예 없으면 경고 없이 `git worktree` 로 만든다 | `wt` 없음이면 기존 세 키만, 아니면 `auto` 와 같다 |
| `native` | `wt` 가 있어도 찾지 않고 `git worktree` 로 만든다 | 기존 세 키만 |
| `worktrunk` | Worktrunk(`wt`, v0.81.0~v0.83.0 검증)로 만든다. 필요한 기능을 확인하지 못하면 아무것도 만들지 않는다 | `PROVIDER=worktrunk` 또는 `PROVIDER_HOLD=<사유>` · exit 8 |
| `auto` | 확인되면 Worktrunk, 아니면 실행 전에 native 로 대체하고 사유를 stderr 와 Journal 에 남긴다 | `PROVIDER=worktrunk` 또는 `PROVIDER=native` |

native 대체를 허용하는 설정은 `auto` 하나다(미설정은 `auto` 로 본다). 실행이 시작된 뒤의 실패(Worktrunk 오류, 시간 초과, JSON 해석 실패, 결과 불일치)는
어느 모드에서도 native 로 다시 만들지 않는다. 다시 실행하면 위 `중단된 생성의 재조정` 이 실제 상태를 분류한다(exit 7).

선택은 계획보다 먼저 한다. 그래서 `worktrunk` 에서 `wt` 가 사라지면 `wt` 를 부르지 않는 기존 워크트리 재사용도 exit 8 로 멈춘다.
`native` 의 신규 브랜치는 받아온 뒤 해석한 기대 SHA 와 실제 HEAD 를 비교한다. 그 사이 다른 프로세스가 같은 원격을 받아와 ref 가 움직이면 성공으로 보지 않고 멈춘다.

exit 8 이면 AskUserQuestion 으로 묻는다.

```text
질문   issue-start 5단계(워크트리 생성)입니다. git.provider=worktrunk 인데 Worktrunk 를 쓸 수 없습니다(<PROVIDER_HOLD 값>).
       워크트리는 만들지 않았습니다. 어떻게 할까요?

1. 이번 저장소는 auto 로 (권장)   Worktrunk 를 쓸 수 없을 때 실행 전에 native 로 대체합니다.
2. Worktrunk 설치·갱신 뒤 다시   wt v0.81.0 이상을 설치한 뒤 같은 명령을 다시 실행합니다.
3. native 로 되돌리기             git.provider 를 native 로 둡니다.
```

## Herdr workspace

`worktree` 명령은 Herdr workspace를 열지 않는다(#637). workspace는 그 안에 agent 를 띄우는 herdr-orch 의 `start-tab.sh` 가 대상 워크트리가 있을 때 연다. 대상은 `WORKTREE=<경로>` 이고, 없으면 `$PWD` 의 연결 워크트리, 그것도 아니면 `issue-<N>` 의 기존 워크트리다(#636). `/issue-start` 를 직접 실행한 세션은 원래 tab 에서 계속 실행한다.

Samsara의 워크트리 정리 명령은 Git 워크트리를 실제로 제거한 뒤 연결된 Herdr workspace를 닫는다. `herdr workspace list` 에서 체크아웃 경로와 Git common-dir의 실제 절대 경로(`repo_key`)가 모두 일치하는 연결 workspace를 찾는다. 일치하는 항목이 하나이고 그 안의 agent 가 모두 idle·done 일 때만 `herdr workspace close <id>` 를 실행한다. 여러 개가 일치하거나, 작업 중인 agent 가 있거나, 정리 명령을 실행한 workspace 면 닫지 않고 사유를 stderr에 알린다.

Herdr 실행 파일이 없거나 서버가 꺼져 있으면 workspace를 닫지 않는다. 일반 `node --test` 실행과 `SAMSARA_DISABLE_HERDR=1` 환경에서는 서버 상태도 조회하지 않는다. 워크트리 벤치마크는 자체 실행 환경에 `SAMSARA_DISABLE_HERDR=1` 을 설정한다.


### 워크트리 안에서 다시 부를 때

herdr-orch·issue-create 는 tab 을 열기 전에 워크트리를 만들고, tab 안의 `/issue-start` 는 그 워크트리를 작업 폴더로 시작한다(#590).
이 이슈 번호의 브랜치가 체크아웃된 링크된 워크트리 안에서 `--branch`·`--path` 없이 `worktree <n>` 을 부르면 새로 만들지 않는다. 주 체크아웃 기준으로 현재 브랜치를 넘겨 기존 워크트리 재사용으로 처리하고 `! 이슈 #<n> 의 워크트리 안에서 실행했다. …재사용한다.` 를 stderr 에 낸다. `--slug` 가 달라도 브랜치·경로는 바뀌지 않는다. 출력 키(`WORKTREE_PATH=` 등)와 진행 상태 이동, 환경 준비는 메인 체크아웃에서 부른 재사용과 같다.
## 환경 준비

기본은 꺼져 있다. 두 설정은 따로 켠다. 켜는 값(`true`)은 사용자 설정(`~/.issue/settings.json`)에서만 받는다. 저장소 `.issue/settings.json` 은 커밋으로 들어오므로 끄는 값(`false`)만 반영된다. 저장소 설정에만 `true` 가 있으면 명령마다 한 번 `! <저장소 설정> 의 git.worktrunk.<키> = true 는 반영하지 않는다` 를 stderr 에 낸다. 한 곳이라도 false 면 false 다. `autoSetup` 만 켜면 승인된 cache 복사만 하고 hook 은 실행하지 않는다.

| 설정 | 뜻 |
| --- | --- |
| `git.worktrunk.autoSetup` | `worktree` 가 메타데이터 복사 뒤 환경 준비를 끝까지 기다린다. 끝나기 전에는 before 캡처와 무확인 커밋이 막힌다 |
| `git.worktrunk.hooksEnabled` | 워크트리의 `.config/wt.toml` 중 `pre-start` hook 을 SAMSARA 가 직접 실행한다. Worktrunk 에게는 계속 `--no-hooks` 를 준다 |

순서는 워크트리 생성 → `.issue/<n>/` 복사 → 승인된 cache 복사 → 승인된 hook → hook 프로세스 그룹 종료 확인 → 소스 트리 무결성 확인 → before 증거다.
hook 이 백그라운드로 띄운 프로세스가 남으면 완료가 아니다. 그 그룹만 정리하고 실패로 남긴다.

승인은 SAMSARA 승인 기록(`<git-common-dir>/samsara/environment-approvals.json`)에만 있다. Worktrunk 의 승인(`approvals.toml`, `--yes`)은 보지 않는다.
명령이 한 글자라도 바뀌면 승인이 무효다. 승인은 사용자가 명령을 본 뒤에만 한다.

```bash
node <skill>/scripts/issue-start.mjs environment <n> --approve-hook pre-start [--timeout 600]   # 워크트리 안에서
node <skill>/scripts/issue-start.mjs environment <n> --approve-cache node_modules              # 주 체크아웃에 있는 무시 대상 경로만
node <skill>/scripts/issue-start.mjs environment <n> --revoke-hook pre-start      # hook 승인 철회
node <skill>/scripts/issue-start.mjs environment <n> --revoke-cache README.md     # cache 승인 철회
node <skill>/scripts/issue-start.mjs environment <n>             # 다시 준비 (completed 면 아무것도 하지 않는다)
node <skill>/scripts/issue-start.mjs environment <n> --check     # BEFORE_GATE=ok | <코드> · exit 9
node <skill>/scripts/issue-start.mjs environment <n> --teardown  # 이 준비가 복사한 cache·포트 기록만 되돌린다
```

`--approve-cache` 는 주 체크아웃에 없는 경로(`missing`), 추적 파일이거나 무시 대상이 아닌 경로(`tracked-or-not-ignored`), 주 체크아웃 밖을 가리키는 경로(`outside`)를 기록하지 않고 exit 1 로 끝난다.
승인은 저장소 전체에 걸린다. 잘못 승인한 cache·hook 은 `--revoke-cache <경로>`·`--revoke-hook <종류[:이름]>` 로 지운다. 주 체크아웃에서도 되고, 지금 규칙으로는 승인할 수 없는 예전 기록도 지운다. 출력은 `REVOKED_CACHE=<경로> removed=<지운 개수>`·`REVOKED_HOOK=<종류[:이름]> removed=<지운 개수>` 다. 기록에 없으면 `removed=0` 과 함께 `해당 승인 없음: <대상> (지금 승인된 것: …)` 을 내고 exit 1 이다. 이름 있는 hook 은 `pre-start:<이름>` 으로 적는다. `--teardown` 은 승인을 지우지 않는다.

옵션은 한 번에 하나만 쓴다. `--approve-hook`·`--approve-cache`·`--revoke-hook`·`--revoke-cache`·`--teardown`·`--check` 를 함께 주거나 `--timeout` 을 `--approve-hook` 없이 주면 충돌하는 옵션과 사용법을 알리고 exit 2 로 아무것도 하지 않는다. 값이 빠진 옵션도 같다.
`environment.json` 을 읽을 수 없으면 guard 는 `environmentReady=false`(`SETUP_UNKNOWN`)로, `capture.mjs` 는 `BEFORE_BLOCKED=SETUP_UNKNOWN` 으로 막는다.

| `ENVIRONMENT_HOLD=` | 뜻 |
| --- | --- |
| `HOOK_NOT_APPROVED` | 승인 기록이 없거나 명령이 바뀐 hook 이 있다. 아무 hook 도 실행하지 않았다 |
| `HOOK_FAILED` | 승인된 hook 이 0 이 아닌 exit·시간 초과·백그라운드 잔류로 끝났다. 로그는 `.issue/<n>/environment/*.log` (secret 가림) |
| `HOOK_CONFIG_UNSUPPORTED` | `pre-start` 를 해석할 수 없다(배열, 여러 줄 문자열, `{{ }}` 템플릿) |
| `CACHE_DENIED` | 승인된 cache 경로가 추적 파일이거나 무시 대상이 아니다. 출력이 가리키는 `--revoke-cache <경로>` 로 철회한 뒤 다시 준비한다 |
| `CACHE_FAILED` | cache 복사가 중간에 실패했다(권한·공간 등). 반쯤 복사한 경로는 지웠다 |
| `SETUP_ERROR` | 준비 중 예상하지 못한 오류(깨진 승인 기록 등). `environment.json` 의 `errorSummary` 를 본다 |
| `SOURCE_TREE_CHANGED` | 준비 전후로 추적 소스 트리가 깨끗하지 않다(native git hook·filter 가 바꾼 경우 포함) |

`environment --check` 와 `capture.mjs` 는 before 증거를 막을 때 아래 코드를 낸다(`BEFORE_GATE=<코드>`·`BEFORE_BLOCKED=<코드>` · exit 9). 준비가 실패했으면 위 표의 `ENVIRONMENT_HOLD` 코드를 그대로 낸다.

| `BEFORE_GATE=` | 뜻 | 다음 행동 |
| --- | --- | --- |
| `ok` | 준비가 completed 다. 또는 기록이 없고 `autoSetup` 이 꺼져 있다 | before 캡처 |
| `SETUP_NOT_RUN` | `autoSetup` 이 켜져 있는데 이 이슈의 환경 기록(`.issue/<n>/environment.json`)이 없다 | `environment <n>` 실행 |
| `SETUP_RUNNING` | 다른 프로세스가 준비를 돌리고 있다(기록의 pid 가 살아 있다) | 끝난 뒤 다시 확인 |
| `SETUP_INTERRUPTED` | 준비가 running 으로 남았는데 그 pid 가 죽었다(신호·강제 종료) | `environment <n>` 이 처음부터 다시 준비 |
| `SETUP_TORN_DOWN` | `--teardown` 으로 정리한 환경이다 | `environment <n>` 로 다시 준비 |
| `SETUP_UNKNOWN` | 환경 기록이나 설정을 읽지 못했다. `capture.mjs` 의 `BEFORE_BLOCKED` 와 guard 만 낸다. `--check` 는 같은 경우 오류 한 줄과 exit 1 이다 | `environment.json` 확인 |

exit 9 이면 AskUserQuestion 으로 묻는다. `HOOK_NOT_APPROVED` 면 hook 명령을 그대로 보여 준다.

```text
질문   issue-start 5단계(워크트리 생성)입니다. 환경 준비가 끝나지 않았습니다(<ENVIRONMENT_HOLD 값>).
       워크트리는 있고, before 캡처와 구현은 시작하지 않았습니다. 어떻게 할까요?

1. 명령을 승인하고 다시 준비 (HOOK_NOT_APPROVED 일 때)   보여 준 명령 그대로 승인합니다.
2. 원인을 고치고 다시 준비                               로그를 보고 고친 뒤 environment <n> 을 다시 실행합니다.
3. 이 저장소는 환경 준비를 끄기                           git.worktrunk.autoSetup 을 false 로 둡니다.
```

신뢰 경계(native git hook, `core.hooksPath`, filter, LFS, submodule, credential helper)는 `docs/architecture/0.4.0/15-environment-trust-boundary.md` 에 있다.

## 주의

- 같은 이슈의 워크트리가 이미 있으면 새로 만들지 않고 그 경로를 쓴다. 스크립트가 알아서 재사용한다.
- 로컬에 같은 이름 브랜치가 있으면 `-b` 없이 `git worktree add <경로> <브랜치>`.
- 경로가 이미 존재하는데 워크트리가 아니면 중단한다. 덮어쓰지 않는다.
- **현재 워크트리에서 브랜치를 갈아타지 않는다.** 다른 이슈 작업이 진행 중일 수 있다.

## 인계

워크트리를 만든 **직후, 파일을 하나도 고치기 전에** before 캡처를 찍는다. 이 순간의 워크트리는 정의상 pure 하다. 이 순서를 놓치면 `issue-end` 가 `pure-tree` 로 되돌려 다시 찍어야 한다.

```text
cd <워크트리 경로>   # 이후 모든 작업은 여기서
```

정리는 `issue-merge` 가 통합 후에 한다. `issue-start` 와 `issue-end` 는 워크트리를 지우지 않는다.
`evidence/issue-<번호>` 브랜치는 증거 URL 이 의존하므로 어느 단계에서도 삭제 대상이 아니다.
