# 충돌 사전 감지 · 계획 수립 · 해소 · 비판 검토

## agy 역할 실행

agy에서는 역할 지침 원본의 본문과 이번 작업을 기본 에이전트의 프롬프트로 전달하고, 호출한 스킬에 명시된 역할별 모델을 `agy --model <모델> --mode accept-edits --settings <권한 JSON> -p <프롬프트>`로 명시한다. 가져온 역할 정의에 명령 도구가 없을 수 있으므로 `--agent`만으로 역할을 실행하지 않는다. 비대화 실행에 필요한 단일 명령만 `permissions.allow`에 지정한다. Git 조회는 명령마다 따로 실행하고 `&&`, 파이프 등으로 결합하지 않는다. `--output-format stream-json`의 도구 `ERROR`, 최종 `denied_actions`, 빈 응답이나 `SUCCESS`가 아닌 상태는 실패로 판정하고 사유를 보고한다. 모든 권한을 허용하는 옵션은 쓰지 않는다. 모델 실행이나 도구 권한이 실패하면 다른 모델로 대체하지 않고 오류를 보고한다.

## 1. 계획 디렉터리

```bash
node <skill>/scripts/issue-merge.mjs plan-dir 16 21 53 64
```

번호는 정렬돼 `.issue/merge/16-21-53-64/` 가 된다. 여기에 `plan.md` 와 `review.md` 를 쓴다.
`.issue/merge/**` 는 무시되는 경로다. 계획 문서는 커밋되지 않는다.

## 2. 충돌 사전 감지 — 계획을 세우기 전에

**merge 를 시도해 보고 나서 충돌을 아는 방식은 쓰지 않는다.** 먼저 확정한다.

```bash
node <skill>/scripts/issue-merge.mjs preflight --branch fix/16-login-redirect
```

`git merge-tree` 로 합친 결과를 만들어만 본다. 워킹트리도, 인덱스도, base 브랜치도 바뀌지 않는다.

```json
{ "branch": "...", "clean": false, "commit": null,
  "conflicts": [{ "path": "src/shared/api.ts", "kind": "content" },
                { "path": "yarn.lock", "kind": "generated" }] }
```

```text
clean       충돌 없이 합쳐지는가
commit      다음 회차가 이어 볼 수 있는 커밋. clean 일 때만 나온다
conflicts   실제로 충돌하는 파일. inventory 의 overlapsWith 와 달리 추측이 아니다
kind        content = 사람이 합쳐야 함 / generated = lockfile·빌드 산출물, 다시 만들어야 함
report      충돌 보고. 아래 "충돌 보고와 분류"
```

후보 전부를 base 대비로 한 번씩 돌린다. 이것이 1차 재료다.

### 충돌 보고와 분류

`report` 는 설계 18.3 의 네 단계를 `findings` 항목으로 낸다. 항목 모양은 분석·해소·비평 에이전트가 쓰는 것과 같다.

```json
{ "baseSha": "<merge-base>", "ontoSha": "<onto 커밋>", "headSha": "<브랜치 커밋>", "cumulative": false,
  "changedFiles": ["src/shared/api.ts"], "overlappingFiles": ["src/shared/api.ts"],
  "findings": [
    { "level": "git-conflict", "path": "src/shared/api.ts", "conflictType": "content",
      "classification": "confirmed", "confidence": "high", "source": "git",
      "supportingEvidence": ["git merge-tree <onto> <branch>: 충돌"], "requiredTests": [] },
    { "level": "semantic", "path": null, "conflictType": null, "classification": "unknown",
      "confidence": null, "source": "not-analyzed",
      "supportingEvidence": ["preflight 는 의미 분석을 하지 않는다"], "requiredTests": [] }
  ],
  "classification": "confirmed" }
```

```text
level           file-overlap  양쪽이 merge-base 이후 함께 바꾼 파일
                git-conflict  merge-tree(또는 폴백 시험 merge)가 낸 충돌
                semantic      시그니처·API 계약·타입·스키마·의존성 버전·설정·동작 변화
                verification  정적 분석·빌드·테스트
classification  confirmed     사실로 확인한 충돌. source 가 git 이거나, neji 충돌 검증 표가 confirmed 로 판정한 check 실패일 때만
                potential     근거는 있지만 확인하지 못함. 겹친 파일, 에이전트의 추정
                unknown       그 단계를 분석하지 못했거나 원인을 가리지 못함. source 는 not-analyzed, neji 표가 unknown 으로 본 검사 실패(기존 실패·브랜치 회귀·비교 불가)면 check
                none-detected 분석했고 찾지 못함. 없다는 증명이 아니다
source          git · check · inference(에이전트 추정) · not-analyzed
cumulative      onto 가 origin/<base> 가 아니면 true. 누적 시뮬레이션 결과라는 뜻
```

- 겹친 파일은 충돌로 확정되지 않으면 `potential` 이다. `confirmed` 로 올리지 않는다.
- 시험 merge 가 충돌 파일 없이 실패했거나(공통 조상 없음 등) merge-base 를 못 찾으면 그 단계는 `unknown` 이다. 비교하지 못한 것을 `none-detected` 로 적지 않는다.
- preflight 는 의미·검증 단계를 분석하지 않는다. 그래서 merge 가 깨끗해도 보고 전체 `classification` 은 `none-detected` 가 아니라 `unknown` 이다. 이 값은 분석 에이전트와 통합 테스트가 채운다.
- 에이전트의 추정(`source: "inference"`)은 `potential`·`none-detected` 까지만 쓴다. 확정은 Git 과 실제로 돌린 검사만 한다.
- 검사 실패가 merge 때문인지는 merge 결과·merge 전·브랜치 단독 세 곳을 대조해 정한다. 판정 표는 `neji-verifier` 정의 한 곳에만 있고, 다른 문서와 에이전트는 그 표의 결과를 따른다. merge 전에 이미 실패하던 검사(`pre-existing`), 브랜치 단독에서만 실패하는 검사(`branch-regression`), 대조하지 못한 검사(`비교 불가`)는 `confirmed` 가 아니라 `unknown` 이다.
- 보고 전체 `classification` 은 `confirmed` > `potential` > `unknown` > `none-detected` 순으로 가장 무거운 항목 값이다.
- merge 진행 판정은 지금처럼 `clean` 과 phase 의 `preflightClean` 이 한다. `report` 는 계획과 비평의 재료다.

### 순서를 정한다

**merge 순서 근거는 확정된 충돌 관계다.** 변경 파일 수가 아니다 — 2파일이 핵심 파일 하나를 건드리면 9파일보다 위험하다.

```text
1. base 대비 clean 한 것을 먼저 넣는다. 실패할 여지가 없다.
2. 충돌하는 것끼리는 변경 범위가 좁은 쪽을 먼저 넣어 기준을 만든다.
3. 같은 파일을 건드리는 묶음은 서로 붙여 둔다. 사이에 다른 것을 끼우면 원인 추적이 어려워진다.
```

후보끼리 `## 선행 이슈` 로 묶여 있으면 선행을 먼저 넣는다. 위 규칙보다 앞선다. 의존 순서는 그래프에서 얻는다.

```bash
node <skill>/scripts/issue-merge.mjs deps <N> <M> ...   # order: 선행(본문 ∪ Blocked by)이 앞에 오는 위상 정렬
```

`order` 에서 후보만 남긴 순서가 의존 제약이다. exit 2 면 `cycles`(순환), `missing`(없는 번호), `notIssue`(이슈가 아닌 PR 번호), `unknown`(조회 실패) 중 무엇이 걸렸는지 계획의 `## 예외` 에 적고 사용자에게 묻는다. 조회 실패한 선행을 끝난 것으로 보지 않는다. 최종 순서는 여전히 이 계획과 6단계 일괄 승인이 정한다.

### 누적 시뮬레이션 — 순서 효과를 본다

정한 순서대로 앞 회차의 `commit` 을 다음 회차의 `--onto` 로 넘긴다.

```bash
node <skill>/scripts/issue-merge.mjs preflight --branch fix/53-n-plus-one          # → commit A
node <skill>/scripts/issue-merge.mjs preflight --branch fix/16-login-redirect --onto <A>   # → commit B
node <skill>/scripts/issue-merge.mjs preflight --branch feat/21-search-filter --onto <B>
```

**이 단계를 건너뛰면 "혼자서는 통과하는데 순서 때문에 깨지는" 경우를 놓친다.**
base 대비로는 셋 다 clean 인데 누적하면 마지막이 충돌하는 상황이 흔하다. 앞의 merge 가 뒤의 기준선을 바꾸기 때문이다.

- `--onto` 에는 **커밋**을 넘긴다. `tree` 값을 넘기면 실패한다(공통 조상을 찾을 수 없다).
- 충돌이 나면 그 회차에서 체인이 끊긴다. 5절에서 해소한 뒤 그 지점부터 다시 잇는다.

## 3. 분석 서브에이전트 팬아웃

**워크트리 개수만큼** `shikamaru-merge-analyst` 를 병렬로 띄운다. 각 에이전트에는 하나만 배정한다.

각 프롬프트에 넣을 것:

```text
- 배정된 워크트리 경로와 브랜치
- 기본 브랜치 이름
- inventory 가 뽑은 그 워크트리의 항목 전체
- 그 브랜치의 preflight 결과 (단독 · 누적 둘 다)  ← 확정된 충돌. 추측을 넘기지 않는다
- 다른 워크트리들의 { branch, changedFiles } 목록
- 연결된 이슈의 완료 기준 (본문에서 뽑아낸 것)
```

각 에이전트는 JSON 하나를 돌려준다. `resolved` 와 `recommendation` 이 핵심이다.
`conflictReport` 는 preflight `report` 의 Git 항목을 그대로 옮기고, 의미적 위험을 추정(`source: "inference"`)으로 덧붙인 설계 18.5 의 충돌 보고다. `conflictsWith` 는 겹침일 뿐 확정 충돌이 아니다.

에이전트가 `null` 을 돌려주거나 죽으면 그 워크트리는 **보류**로 처리한다. 빈 결과를 성공으로 취급하지 않는다.

`ciGate: ask` 인 워크트리는 에이전트가 `recommendation: "hold"` 를 내고 `risks` 첫 줄에 `ciGate ask — CI 없음이면 <추천>` 을 적는다. `inventory.md` 의 `CI 판정` 질문에 답을 받은 뒤 `ask` 를 `no-checks` 로 읽으면 그 줄의 `<추천>` 을, `hold` 로 읽으면 `hold` 를 판정으로 쓴다. 에이전트를 다시 띄우지 않는다.

## 4. plan.md 작성

분석 결과를 모아 계획을 쓴다. **각 단계는 판정 기준이 있어야 한다.** "확인 후 진행" 같은 문장은 비판 단계에서 걸린다.

```markdown
# 통합 계획 — #16 #21 #53 #64

## 대상

| 이슈 | 브랜치 | PR | 변경 파일 | 판정 |
| --- | --- | --- | ---: | --- |
| #16 | fix/16-login-redirect | #101 | 3 | merge |
| #21 | feat/21-search-filter | #102 | 7 | merge |
| #53 | fix/53-n-plus-one | #103 | 2 | merge |
| #64 | feat/64-export-csv | #104 | 9 | 보류 (before 증거 없음) |

## 충돌 현황 (preflight 확정)

| 브랜치 | base 대비 | 누적 대비 | 파일 | 종류 | 분류 (출처) | 해소·필요한 검사 |
| --- | --- | --- | --- | --- | --- | --- |
| fix/53-n-plus-one | clean | clean | — | — | unknown (의미 미분석) | 통합 테스트 |
| fix/16-login-redirect | clean | clean | `src/shared/api.ts` | overlap | potential (git 겹침) | `npm test -- api` |
| feat/21-search-filter | clean | **충돌** | `src/shared/api.ts` | content | confirmed (git, 누적) | resolver |
| feat/21-search-filter | | | `yarn.lock` | generated | confirmed (git, 누적) | 재생성 |
| feat/21-search-filter | | | `src/search.ts` | signature | potential (inference) | `npm run typecheck` |

#21 은 **혼자서는 깨끗하게 들어간다.** #16 을 먼저 넣은 뒤에만 충돌한다.
누적 시뮬레이션을 돌리지 않았으면 merge 직전까지 몰랐을 항목이다.
분류는 preflight `report` 와 분석 에이전트 `conflictReport` 에서 옮긴다. 추정(`inference`)은 확정과 섞지 않고 출처를 적는다. `potential`·`unknown` 행에는 그 위험을 가릴 검사를 적고, 통합 테스트 단계에서 돌린다.

## merge 순서와 근거

1. **#53** — base 대비 clean, 다른 후보와 충돌 없음. 기준선을 세운다.
2. **#16** — #53 위에서도 clean. `src/shared/api.ts` 를 #21 과 공유하므로 먼저 넣어 기준을 만든다.
3. **#21** — #16 의 `api.ts` 변경 위에서 충돌. 5절에서 브랜치 쪽에서 해소한 뒤 넣는다.

순서 근거는 **preflight 로 확정된 충돌 관계**다. 변경 파일 수로 정하지 않는다.

## 단계별 판정 기준

| # | 단계 | 통과 조건 |
| --- | --- | --- |
| 1 | `preflight --branch feat/21-search-filter --onto <B>` | `clean: true`. 아니면 resolve 로 간다 |
| 2 | `gh pr checks 103` | 모든 체크 SUCCESS, 또는 check 0개이고 `ciGate: no-checks`(또는 `ask` 에 "CI 없음 · 이번만" 으로 답함, `inventory.md` 의 `CI 판정`). 하나라도 FAILURE 면 중단 |
| 3 | `merge --pr 103 --head <검사한 sha>` | `merged: true` |
| 4 | base-tree 에서 `git pull` | 충돌 0 |
| 5 | #53 통합 테스트 | 아래 재현 조건 참조 |
| ... | | |

## 통합 테스트 재현 조건

각 이슈의 증거를 만들 때 쓴 조건을 그대로 옮긴다.

- **#53** `oha -n 200 -c 10 http://localhost:8080/api/orders` → p95 ≤ 200ms (증거상 180ms)
- **#16** `http://localhost:3000/login` 1440x900 → 리디렉트 후 `/dashboard` 도달
- **#21** `http://localhost:3000/search?q=주문` 1440x900 → 필터 칩 3개 렌더

## 되돌리기

merge 후 통합 테스트가 실패하면:
- squash merge 이므로 `git revert <merge commit>` 한 번으로 되돌린다.
- 되돌린 뒤 해당 이슈는 close 하지 않고 실패 내용을 코멘트로 남긴다.

## 예외

- #64 는 증거 부족으로 제외. issue-end 로 before 를 만든 뒤 다음 회차에 포함한다.
```

## 5. 충돌 해소

**충돌이 0건이면 이 절을 통째로 건너뛰고 6절로 간다.** 없는 충돌을 위해 에이전트를 띄우지 않는다.

### 판을 깐다

해소는 **작업 브랜치 쪽에서** 한다. base 에서 합치면 PR 은 여전히 더러운 채로 남고, base-tree 를 오염시킨다.

```bash
node <skill>/scripts/issue-merge.mjs resolve --worktree /Users/me/work/repo-issue-21
```

그 워크트리에서 `origin/<base>` 를 merge 해 **진행 중 상태로 멈춘다.** 충돌 파일과 각 헌크의 줄 번호가 나온다.

```json
{ "started": true, "clean": false,
  "conflicts": [
    { "path": "src/shared/api.ts", "kind": "content", "hunks": [42, 96],
      "incoming": ["a1b2c3d feat(#16): 검색 API 에 페이지네이션"] },
    { "path": "src/legacy.ts", "kind": "deleted-by-us", "hunks": [],
      "incoming": ["e4f5a6b fix(#16): legacy 리디렉트 유지"] }
  ] }
```

마커는 zdiff3 형식이라 `|||||||` 아래에 공통 조상이 찍힌다. `kind` 는 index stage 로 정한다.

| kind | 뜻 | 처리 |
| --- | --- | --- |
| `content` | 양쪽이 수정 | resolver 가 합친다 |
| `both-added` | 양쪽이 같은 경로를 새로 만듦 | resolver 가 합친다 |
| `deleted-by-us` | 이 브랜치가 지웠고 base 가 수정 | 마커가 없다. 사용자에게 묻고 `git add`(남김) 또는 `git rm`(지움). 적용 시점은 아래 "결과를 보여주고 승인받는다" |
| `deleted-by-them` | base 가 지웠고 이 브랜치가 수정 | 위와 같다 |
| `both-deleted` · `added-by-us` · `added-by-them` | 한쪽에만 남은 경로 (이름 변경, 디렉터리/파일 충돌) | 위와 같다 |
| `generated` | lockfile·빌드 산출물 | 손으로 합치지 않고 `regenerate` 명령으로 다시 만든다. 한쪽이 지운 생성물은 삭제형으로 와서 사용자에게 묻는다 |

- 저장 안 된 변경이 있으면 시작하지 않는다. 먼저 커밋하거나 치운다.
- base 워크트리를 지정하면 거부된다.
- 되돌리려면 `resolve --worktree <경로> --abort`.
- 병합 중 편집 예외는 현재 미해소 경로와 이번 `resolve`가 기록한 최초 충돌 경로 중 stage 0인 경로에만 적용된다. 자동 병합 파일이나 충돌 목록 밖의 깨진 호출을 편집하기 전에는 해당 워크트리에서 `issue-start.mjs gate <이슈번호>`를 실행한다. gate가 준비되지 않으면 필요한 수정을 인계하고 통합을 보류한다.
- 병합 커밋 뒤 리뷰 지적으로 보정 편집하기 전에도 같은 gate를 실행한다.

### 해소 서브에이전트

충돌이 있는 워크트리마다 `yamato-merge-resolver` 를 띄운다. 여러 개면 병렬.
먼저 `resolver runner` 로 실행 계열을 정한다(`SKILL.md` 의 `resolver 실행 계열과 사다리`). 정해지면 사다리 1단계로 돌린다.

```bash
node <skill>/scripts/issue-merge.mjs resolver run --worktree <경로> --step 1 \
  --prompt-file <plan-dir>/resolve-<번호>-step1.md --out <plan-dir>/resolve-<번호>-step1.json
```

agy에서 검사가 필요하면 위 명령에 `--checks-file <plan-dir>/checks.json`을 추가한다. `--checks-file`은 agy에서만 쓴다. 호출자가 제공한 검사 객체의 JSON 배열이다. 각 객체는 `command`, `baseExit`, `branchExit`를 담는다. 예를 들어 `[{"command":"node --test test.mjs","baseExit":0,"branchExit":0}]`다. 기준선을 모르면 해당 값은 null이다. agy에는 검사 실행 권한을 주지 않으며 편집 이후 호출자가 셸 없이 직접 검사를 실행하고 기준선과 비교한다. 셸 연산자와 복합 명령은 허용하지 않는다. 검사할 명령이 없으면 옵션을 생략한다.

agy에 넘기기 전에 호출자는 인덱스에서 공통 조상 내용을 읽어 프롬프트에 제공한다. 이미 편집한 충돌 파일은 덮어쓰지 않는다.

`run`은 해당 모델로 `codex exec`, `claude -p` 또는 `agy -p`를 워크트리에서 부른다.

Codex resolver 의 권한과 지원 범위(#573). 확인하지 못한 것은 통과가 아니다.

- **지원 범위**: Linux·macOS, 연결 워크트리의 루트, git 2.42 이상. Windows 와 main 체크아웃(`.git` 이 모델 쓰기 범위 안)은 `CODEX_AUTH_PROTECTION_UNSUPPORTED` 로 멈춘다.
- **권한**: named permission profile `samsara_resolver`(`:workspace` 확장)를 `-c` 로 넘기고 `--ignore-user-config` 로 실행한다. `-s`·`--add-dir` 는 쓰지 않는다. `-s workspace-write` 를 함께 주면 profile 의 deny 가 무효가 된다. 사용자 `config.toml` 의 MCP 서버·model provider·proxy 설정은 적용되지 않는다.
- **인증 파일**: `CODEX_HOME` 과 `~/.codex` 의 `auth.json`·`.credentials.json`·`config.toml` 은 모델 명령이 읽지도 쓰지도 못한다. 그 밖의 파일과 환경 변수로 준 키는 이 보호의 대상이 아니다. 심볼릭 링크면 실제 대상을 막는다. 하드 링크가 있으면 `CODEX_AUTH_PROTECTION_UNVERIFIED` 로 멈춘다.
- **모델의 쓰기 범위**: 워크트리 파일과 `/tmp`·`$TMPDIR` 이다(`:workspace`). 워크트리의 `.git` 파일, git 디렉터리, 공통 git 디렉터리는 쓰지 못한다. 워크트리의 `.codex`·`.agents` 도 Codex 가 읽기 전용으로 두므로, 그 안의 충돌은 Codex resolver 로 풀 수 없다. 인덱스의 미해결 항목은 호스트의 `resolve --continue` 가 `git add -u` 로 지운다.
- **보호 대상은 고정 목록**이다. 설정 조회 결과로 정하지 않으므로 비었거나 주석뿐이거나 아직 없는 파일도 들어간다: 워크트리의 `.git` 파일, git 디렉터리의 `commondir`·`config.worktree`, 공통 git 디렉터리의 `config`·`hooks`, 전역 설정(`GIT_CONFIG_GLOBAL`, 없으면 `$XDG_CONFIG_HOME/git/config` 와 `~/.gitconfig`), 시스템 설정, PATH 각 디렉터리의 `git`. 여기에 설정이 읽힌 파일, include 대상, 설정·환경 변수에 적힌 절대 경로 프로그램을 더한다.
- **경로는 추정하지 않는다**: git 디렉터리와 공통 디렉터리는 `.git` 파일·`commondir` 를 따라 정하고 `git rev-parse` 출력과 같은 곳일 때만 진행한다. 전역 설정 경로는 `git var GIT_CONFIG_GLOBAL` 출력이 위 규칙과 바이트 단위로 같아야 하고, 시스템 설정 경로는 `git var GIT_CONFIG_SYSTEM` 출력이 절대 경로 하나여야 한다. 출력이 여러 줄이거나 앞뒤 공백·제어 문자가 있거나 조회가 실패하면 기본 경로로 대신하지 않고 `CODEX_AUTH_PROTECTION_UNSUPPORTED` 로 멈춘다. 경로 안쪽의 공백은 그대로 쓴다. `GIT_CONFIG_NOSYSTEM` 이 참이면 시스템 설정을 대상에서 빼고 그 상태를 기록한다. `~user/`·`%(prefix)/` include, `GIT_DIR`·`GIT_WORK_TREE`·`GIT_COMMON_DIR`·`GIT_INDEX_FILE`·`GIT_OBJECT_DIRECTORY`·`GIT_ALTERNATE_OBJECT_DIRECTORIES`·`GIT_EXEC_PATH`, 빈 `GIT_CONFIG_GLOBAL`(끄려면 `/dev/null`), 상대 경로 `CODEX_HOME` 도 같은 코드로 멈춘다.
- **호스트 git 콜백**: 모델이 고친 워크트리에서 호스트 git 이 외부 프로그램을 부를 수 있는 구성은 `CODEX_GIT_CALLBACK_REFUSED` 로 거부한다: `core.hooksPath`, `hook.*`, `gc.recentObjectsHook`, 공통 git 디렉터리의 `.sample` 아닌 hook, 끄지 않은 `core.fsmonitor`, `filter.*.clean|smudge|process`(git-lfs 표준 값 제외), `diff.external`·`GIT_EXTERNAL_DIFF`, `diff.*.textconv|command`, `merge.*.driver`, `remote.*.receivepack|uploadpack`, `core.alternateRefsCommand`, 인자 없는 절대 경로가 아닌 `gpg.program`·`gpg.*.program`·`gpg.*.defaultKeyCommand`·`core.sshCommand`·`core.askPass`·`core.gitProxy` 와 `GIT_SSH`·`GIT_SSH_COMMAND`·`GIT_ASKPASS`·`SSH_ASKPASS`·`GIT_PROXY_COMMAND`, 내장 helper·인자 없는 절대 경로·`!<절대 경로>/gh|glab auth git-credential` 이 아닌 `credential.helper`, 인덱스의 서브모듈, 추적 경로나 그 상위 디렉터리 자리의 중첩 git 저장소(`<경로>/.git`), PATH 의 빈 항목·상대 경로.
- **사전 점검**: 모델 호출 전에 같은 profile 의 `codex sandbox`(빈 `CODEX_HOME`)에서 인증 파일 읽기·쓰기, 보호 파일 쓰기, 보호 파일을 워크트리로 하드 링크하기, 보호 디렉터리(인증 홈, git 디렉터리, hooks, 아직 없는 보호 파일의 상위, PATH 의 각 디렉터리)에 파일 만들기가 모두 막히는지 확인한다. 하나라도 열리면 `CODEX_AUTH_PROTECTION_UNVERIFIED`, 샌드박스를 띄우지 못하거나 확인 표지가 없으면 `SANDBOX_UNAVAILABLE` 이다.
- **사후 확인(exit 4)**: 모델 호출 직전에 보호 대상의 지문(내용 해시·권한·소유자·실제 경로, 없으면 "없음")을 git 없이 기록한다. 모델 실행 뒤에는 git 을 부르기 전에 같은 지문을 git 없이 비교하고, 다르거나 읽지 못하면 git 을 한 번도 부르지 않고 exit 4 와 `CODEX_AUTH_PROTECTION_UNVERIFIED` 로 멈춘다. 모델이 추적 경로나 그 상위 디렉터리 자리에 중첩 git 저장소를 만들었는지도 git 없이 확인해, 있으면 같은 방식으로 exit 4 와 `CODEX_GIT_CALLBACK_REFUSED` 로 멈춘다. 호스트의 `git add -u` 가 그것을 gitlink 로 기록하면 이후 git 이 그 저장소의 설정을 실행하기 때문이다. 둘 다 통과했을 때만 위 조건을 git 으로 다시 보고 HEAD·merge 상태를 읽는다. 다시 본 조건이 깨졌어도 exit 4 다. 다른 세션이 실행 중에 공통 `config` 를 바꿔도(`git push -u` 등) exit 4 가 된다.
- **실행 기록과 후속 진입점**: resolver 실행의 결과는 기존 Operation Journal(`<git-common-dir>/samsara/journal`, 승인 레코드와 같은 저장소)에 `conflict-resolver` 작업으로 남는다. 표지 파일은 따로 만들지 않는다. 실행 계열(codex·claude·agy)과 무관하다. `resolver run` 은 모델을 부르기 직전에 기록을 `running` 으로 열고(열 수 없으면 모델을 부르지 않는다), 끝나면 아래 중 하나로 닫는다. 그래서 사후 확인을 거치지 않고 끝난 실행은 통과로 남지 않는다. 실행(기록 열기 → 모델 → 사후 확인 → 기록 닫기)과 아래 후속 명령은 모두 그 워크트리의 worktree lock(`issue-lock.mjs`, `<git-common-dir>/samsara/locks`)을 쥐고 돈다. 한 워크트리에서 둘이 겹치지 않는다.

  | 기록 | 뜻 | 이 워크트리의 후속 명령 |
  | --- | --- | --- |
  | `completed`, `postCheck: passed`, runner, 그때의 HEAD·`MERGE_HEAD`·인덱스의 미해결 항목 | 사후 확인을 통과했고 해소가 끝났다(exit 0) | 지금 HEAD·`MERGE_HEAD` 가 기록과 같고 인덱스에 그때 없던 미해결 항목이 없으면 진행 |
  | `failed` | 보호는 확인했지만 해소가 실패했다(exit 3) | `--continue` 계열만 거부. `--abort`·`resolve`·다음 단계는 된다 |
  | `recovery-required` | 사후 보호 확인이 실패했다(exit 4) | 전부 거부 |
  | `running`·`interrupted` 등 끝나지 않은 기록, 읽지 못한 기록 | 끝을 확인하지 못했다(프로세스가 죽음, 파일 손상, journal 폴더가 symlink 등) | 전부 거부. 최근 기록이 아니어도 하나라도 있으면 같다 |
  | 기록 없음 | 이 워크트리에서 resolver 가 돈 적이 없다 | `--continue` 계열만 거부 |

  - **직렬화**: `resolve` 의 모든 형태(판 깔기, 진행 중인 merge 보고, `--continue`, `--continue --push`, 보정 커밋, `--abort`), `resolver run`, `approve --operation conflict-push` 는 `--worktree` 에서 git 을 부르기 전에 그 워크트리의 worktree lock 을 git 없이 잡고, 쥔 채로 기록을 확인하고 호스트 git 을 돌린다. `resolver run` 은 모델이 도는 동안에도 쥐고 있다가 기록을 닫은 뒤 놓고, `resolve` 는 명령이 끝날 때 놓는다. `--continue --push` 는 브랜치 이름에서 이슈 번호를 읽을 수 있으면 issue lock 도 처음부터 함께 쥔다. lock 키·기한(10초)·죽은 소유자 회수는 `issue-lock.mjs` 의 규칙 그대로다. 잡지 못하면(다른 실행이 쥐고 있음, 소유자를 확인할 수 없음, lock 폴더가 안전하지 않음) 기록을 보지 않고 호스트 git 호출 0회로 멈춘다. `resolve` 는 exit 1 과 `같은 워크트리의 다른 실행이 끝났는지 확인하지 못해 진행하지 않았다`, `resolver run` 은 exit 2 와 `RESOLVER_HANDOFF_BLOCKED`, `approve` 는 exit 3 과 `RESOLVER_HANDOFF_REQUIRED` 이고 사유에 `LOCK_TIMEOUT` 같은 lock 코드가 들어간다. 그 실행이 끝난 뒤 다시 실행한다.
  - lock 을 쥔 명령은 이 워크트리의 기록을 최근 하나가 아니라 전부(아래 "버려진 워크트리" 경계까지) git 없이 읽는다(`--runner` 를 생략한 `resolver run` 이 실행 계열을 정하려고 현재 디렉터리에서 하는 조회는 그 전에 돈다). 끝나지 않은 기록이 하나라도 있으면 최근 기록이 통과여도 "전부 거부"다. lock 을 쥔 쪽이 보는 끝나지 않은 기록은 실행 중인 것이 아니라 끝을 남기지 못하고 죽은 실행의 것이다. 죽은 실행의 lock 은 `issue-lock.mjs` 규칙대로 처리되지만(Linux 는 회수, 그 밖의 플랫폼은 `LOCK_OWNER_UNKNOWN` 으로 멈추고 lock 파일을 지우라고 안내) 그 기록은 자동으로 통과나 실패로 바꾸지 않는다. "전부 거부"면 그 워크트리의 호스트 git 호출 0회로 멈춘다. `--worktree` 가 워크트리의 루트가 아니어서 기록 위치를 정할 수 없을 때도 같다. `resolve` 는 exit 1 과 `resolver 의 사후 보호 확인이 통과로 기록되지 않아 진행하지 않았다`, `resolver run` 은 exit 2 와 `RESOLVER_HANDOFF_BLOCKED` 다. 아래 재검증을 새로 통과하는지, 지금 실행 계열이 무엇으로 정해지는지는 이 판정을 바꾸지 못한다.
  - 해소를 이어받는 명령(`--continue`, `--continue --push`, 보정 커밋, `approve --operation conflict-push`)은 끝나지 않은 기록이 없고, 최근 기록이 통과이고, 지금 HEAD 커밋과 `MERGE_HEAD` 가 기록과 같고, 인덱스에 기록 때 없던 미해결 항목이 없을 때만 진행한다. 아니면 호스트 git 호출 0회, exit 1 과 `통과로 기록된 resolver 실행을 확인하지 못해 진행하지 않았다` 로 멈춘다. `approve` 는 기록하지 않고 exit 3, `refused` 의 `RESOLVER_HANDOFF_REQUIRED` 다. 그때는 진행 중인 merge 를 `resolve --abort` 로 되돌리고 `resolve` 와 `resolver run` 으로 다시 시작한다. 커밋 직전에 한 번 더 본다.
  - **인덱스**: 통과 기록에는 그때 인덱스의 미해결 항목(단계·모드·객체·경로) 목록을 항목별 sha256 으로 적는다. 후속 명령은 지금 인덱스의 미해결 항목이 모두 그 목록에 있는지 본다. 한쪽 경로 결정(`git add`·`git rm`)과 재생성 파일의 `git add` 는 미해결 항목을 지우거나 그대로 두므로 통과하고, 목록에 없던 미해결 항목이 있으면 다른 merge 상태로 보고 멈춘다. 목록이 없는 기록(이 확인이 들어가기 전의 기록)과 git 없이 읽을 수 없는 인덱스(split index·sparse index, 형식·체크섬 불일치)는 대조할 수 없으므로 멈춘다. 미해결이 아닌 항목의 내용과 인덱스 파일의 stat 정보는 묶지 않는다. 위 `git add` 와 `git status`·`git diff` 가 그것을 바꾸기 때문이다. 해소 내용은 push 때 `conflict-push` 승인의 diff 지문이 묶는다.
  - `resolve --continue` 가 커밋해 HEAD 를 옮기면 새 상태를 같은 방식으로 통과 기록에 잇는다. 그래서 뒤따르는 `--continue --push` 와 보정 커밋이 진행된다.
  - 상태는 `.git`·`commondir`·`HEAD`·브랜치 ref(loose 파일이나 `packed-refs`)·`MERGE_HEAD`·`index` 파일로 읽는다. reftable 이나 split index·sparse index 처럼 파일로 읽을 수 없는 저장소에서는 `resolver run` 이 모델을 부르기 전에 exit 2 로 멈춘다.
  - 읽지 못한 Journal 파일이 "버려진 워크트리" 경계보다 뒤에 있으면 어느 워크트리의 것인지 알 수 없어 막는다. 이 워크트리의 resolver 실행이 어떻게 끝났는지 사람이 확인하고 그 파일을 옮긴 뒤 다시 실행한다.
  - 그 밖의 "전부 거부"인 워크트리는 사람에게 넘기고, 버린 뒤 다시 만든다. 그 경로를 지우거나(`worktree-cleanup`) 새로 만든(`worktree-create`) 완료 기록이 있으면 그보다 앞선 기록은 버려진 워크트리의 것으로 보고 막지 않는다. Journal 을 거치지 않고 손으로 같은 경로에 다시 만들면 계속 막힌다.
  - **한계**: 기록과 lock 은 워크트리 경로에 묶인다. 사람이 `git worktree move` 로 옮기면 옮긴 경로에는 기록이 없다(`--continue` 계열만 거부). lock 은 같은 기계의 이 명령들끼리만 막는다(`issue-lock.mjs`). 문서가 직접 돌리라고 한 git(`git -C <워크트리> diff`, exit 3 뒤 `git reset --hard`)과 사람이 손으로 돌리는 git 은 lock 을 잡지 않고 명령이 막지도 못하므로, resolver 가 도는 동안과 exit 4 뒤에는 돌리지 않는다. `resolver run` 이 lock 을 놓지 못하고 죽었는데 모델이 띄운 프로세스가 남아 있으면 그 프로세스가 끝날 때까지 lock 이 회수되지 않는다. 모델이 도는 동안에는 그 워크트리의 cleanup 도 lock 을 기다리다 멈춘다. `resolve` 가 판별한 기준 브랜치는 설정에 기록하지 않는다(inventory·preflight 가 기록한다). 같은 `HEAD`·`MERGE_HEAD` 로 merge 를 되돌렸다가 다시 깐 상태는 미해결 항목이 같아 기록으로 구분하지 못한다. 그때는 `--continue` 의 마커 확인이 남은 충돌을 잡는다. 끝나지 않은 기록은 issue-start doctor 의 복구 대기 목록에 보인다.
  - **신뢰 경계**: 기록은 checksum 으로 손상을 잡을 뿐 서명하지 않는다. codex 모델은 공통 git 디렉터리에 쓰지 못한다(위 "모델의 쓰기 범위"). 샌드박스 없이 도는 claude·agy 모델이 기록을 고쳐 쓰는 것은 막지 못한다. 끝난 기록은 30일 또는 200개를 넘으면 정리되고, 통과 기록이 정리된 워크트리는 "기록 없음"이 된다.
- **resolver 뒤의 재검증(이중 방어)**: 위 기록 확인과 별개로, resolver 가 codex 로 정해지는 환경에서는 `resolve` 의 모든 형태(판 깔기, 진행 중인 merge 보고, `--continue`, `--continue --push`, 보정 커밋, `--abort`)가 첫 git 호출 전에 위 점검(지원 범위·고정 목록·호스트 git 콜백)을 처음부터 다시 하고, 통과하지 못하면 exit 1 과 `호스트 git 보호 점검을 통과하지 못해 진행하지 않았다(<errorCode>)` 로 멈춘다. `resolver run` 의 다음 단계도 같은 점검으로 exit 2 다(`--runner` 를 생략하면 그 전에 실행 계열을 정하는 `git rev-parse`·`git worktree list` 조회가 현재 디렉터리에서 돈다). 기록 확인을 통과한 명령도 이 점검을 통과해야만 진행된다. hook 이나 위 콜백 구성이 원래 있던 저장소에서는 이 환경의 `resolve` 가 처음부터 거부된다.
  - 점검은 git 을 부르기 전에 전역 설정, 공통 `config`, `config.worktree` 와 그 include 대상, 공통 hooks, 인덱스(서브모듈, 추적 경로 자리의 중첩 저장소)를 git 없이 읽는다. 조건부 include 는 조건을 따지지 않고 모두 읽는다. 여기서 막히거나 파일을 해석하지 못하면(split index·sparse index 포함) git 호출은 0회다. 시스템 설정(`GIT_CONFIG_SYSTEM` 으로 정하지 않은 경우)과 환경 변수로 준 설정은 그 뒤에 git 조회(`rev-parse`·`var`·`config --list`·`ls-files`)로 본다.
  - "codex 로 정해지는 환경"은 `resolver runner` 와 같은 규칙(설정 → 설치 상태)을 git 없이 적용한 결과다. codex 가 아니라는 판정은 사용자 설정과 설치 상태로만 내린다. 저장소 설정은 주 체크아웃의 `.issue/settings.json` 만 읽어 codex 로 올리는 데만 쓰고, 주 체크아웃을 정할 수 없거나 설정을 읽지 못하면 codex 로 본다. 그래서 저장소 설정만 claude·agy 인 환경에도 재검증이 걸린다. runner 가 claude·agy 로 정해지는 환경에서는 `resolve --continue` 와 보정 커밋이 워크트리 파일을 읽기 전에 추적 경로 자리의 중첩 git 저장소만 확인하고, 있으면 커밋하지 않고 멈춘다. 추적 경로와 무관한 저장소(무시된 `node_modules` 등)는 막지 않는다. 그런 환경에서 `--runner codex` 를 직접 줘서 돌린 뒤에는 재검증이 걸리지 않고 위 기록 확인만 걸린다.
  - **한계**: 이전 실행의 기준 지문은 프로세스를 넘어 보존하지 않는다. 그 실행의 판정은 위 기록으로만 넘어온다. 재검증은 위험한 설정·hook·서브모듈·중첩 저장소처럼 그 자리에서 판정할 수 있는 것만 잡는다. PATH 의 `git` 이나 허용된 프로그램 파일의 내용이 바뀐 것, 위험 키가 없는 설정 변경은 잡지 못한다. 점검이 탐지하지 못하는 변경을 막으려면 워크트리를 버리고 다시 만든다.
- exit 4 면 되돌리기·다음 단계로 가지 않는다. 그 워크트리에서 git 명령(`--continue`·`--abort`·`reset` 포함)을 돌리지 않고 `error` 와 함께 사람에게 넘긴다. `resolve` 와 `resolver run` 은 위 기록 때문에 그 워크트리에서 더 진행하지 않는다. 사람이 원인을 확인한 뒤에도 그 워크트리는 버리고 다시 만든다. 위 `errorCode` 로 멈추면 다른 runner 로 자동 전환하지 않는다.

resolver의 마지막 출력(JSON)은 `--out` 파일에 남는다. exit 3이면 해소 실패로 센다.

| 출력 | 뜻 | 되돌리기 |
| --- | --- | --- |
| `code` ≠ 0 | CLI 자체가 실패했다 | `resolve --abort` |
| `code: 0`과 `error` | agy 도구가 거부되었거나 응답이 비었다 | `resolve --abort`. agy는 단일 단계이므로 PR을 보류하고 사유를 보고한다 |
| `headChanged: true` | resolver 가 커밋해 HEAD 를 옮겼다 | merge 가 이미 끝나 `--abort` 가 듣지 않는다. `error` 에 적힌 `git reset --hard <headBefore>` 로 되돌린다 |
| `mergeLost: true` | resolver 가 merge 상태를 지웠다 (`merge --abort`, `reset --merge` 등) | 위와 같다 |

남은 사다리 단계가 있으면 되돌린 뒤 `resolve`로 다시 깔고 다음 단계로 올린다. agy는 한 단계이므로 재시도하지 않고 보류한다. exit 2 는 실행 전 문제다. `errorCode`가 `SANDBOX_UNAVAILABLE`·`CODEX_AUTH_PROTECTION_UNSUPPORTED`·`CODEX_AUTH_PROTECTION_UNVERIFIED`·`CODEX_GIT_CALLBACK_REFUSED`·`RESOLVER_HANDOFF_BLOCKED`이면 모델을 호출하지 않았으므로 사다리를 올리지 않고 오류를 보고한다. Linux에서 `bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted`가 나오면 커널 감사 로그에서 같은 bwrap PID의 거부 기록을 확인한다. #434 재현에서는 AppArmor의 `unprivileged_userns` 프로필이 bwrap의 `CAP_NET_ADMIN`을 거부해 loopback 주소 설정이 실패했다. 사전 점검에서 같은 오류를 보고하면 호스트 관리자에게 격리 환경을 점검해 달라고 요청한다. 설치된 Claude runner 로 바꿔 다시 시도할지는 사용자에게 묻는다. 격리를 끄는 우회는 하지 않는다.

프롬프트 파일에 넣을 것:

```text
- 워크트리 경로와 브랜치
- resolve 출력의 conflicts 전체
- 이 브랜치가 연결된 이슈의 완료 기준
- 반대쪽(이미 base 에 들어간) 변경이 무엇을 하려던 것인지 — 그쪽 이슈의 완료 기준. incoming 커밋 제목의 이슈 번호로 찾는다
- 워크트리에서 돌릴 수 있는 검사 명령 (타입체크·린트·테스트 스크립트)
- 검사 기준선 — 각 검사를 base-tree(`origin/<base>`)와 이 워크트리에서 돌린 exit code. 이미 실패하던 검사를 해소 실패로 세지 않기 위해서다. 워크트리 쪽은 판을 까는 `resolve` 를 부르기 **전에** 돌린다. 이미 판을 깔았으면 기준선 없이 넘기고, resolver 는 실패 검사를 `비교 불가` 로 적는다
- (2단계부터) 이전 단계의 resolver 출력, 해소 diff, 실패 사유 — 아래 "다시 확인한다" 참고
```

돌아오는 `verdict` 에 따라 갈린다.

| verdict | 행동 |
| --- | --- |
| `resolved` | `regenerate` 의 명령을 실행해 생성물을 다시 만들고 다음으로 |
| `partial` | 남은 것을 `escalate` 로 보고 아래 질문으로 간다 |
| `escalate` | 해당 PR 을 보류한다. 억지로 합치지 않는다 |

resolver 의 `semanticRisks` 는 `plan.md` 충돌 현황에 분류와 출처 그대로 옮긴다. `source: "check"` 항목은 해소 뒤 실패한 검사를 프롬프트의 검사 기준선과 대조한 결과다. `pre-existing`·`branch-regression` 을 포함한 실패 분류는 그대로 기록한다. 실패의 정확한 영향 범위를 입증할 계약이 없으므로 `resolved` 파일은 모두 범위 불명 사유와 함께 `escalate` 한다. 추정 항목은 `requiredTests` 를 통합 테스트 단계에 넣는다.
충돌 보고의 `resolutionStatus` 는 `verdict` 로 채운다. `resolved` 면 `resolved`, `partial`·`escalate` 면 `escalated` 다.

`escalate` 가 하나라도 있으면 `references/ask.md` 3절 형식으로 묻는다.

```text
#21 의 src/router.ts 에서 판단이 필요합니다.
#16 은 /legacy 경로에 리디렉트를 추가했고, #21 은 같은 경로를 제거했습니다.
어느 쪽이 맞는지 코드만으로는 알 수 없습니다.

질문 — issue-merge 5단계(충돌 해소 → 비판 서브에이전트로 모호성 검토)
이 파일을 어떻게 할까요?

1. #21 을 보류 (권장)      나머지만 통합하고 #21 은 다음 회차로 넘깁니다
2. #16 쪽을 남긴다          리디렉트를 유지합니다. #21 의 완료 기준이 깨질 수 있습니다
3. #21 쪽을 남긴다          경로를 제거합니다. #16 의 완료 기준이 깨질 수 있습니다

번호로 답해 주세요.
```

### 결과를 보여주고 승인받는다

**resolver 결과를 검토 없이 밀지 않는다.** push 전에 해소 diff 를 6절의 `itachi-merge-critic` 에 넘긴다.
"해소한 쪽이 스스로 승인하지 않는다"는 원칙은 이 critic 의 PASS 로 지킨다. PASS 는 `verdict: proceed` 이고 `blocking`·`warnings` 가 0건인 것이다.

```bash
git -C <워크트리> diff --stat
git -C <워크트리> diff        # 파일이 적으면 전문, 많으면 파일별로 나눠서
```

| 조건 | 행동 |
| --- | --- |
| critic PASS · 한쪽 경로 결정 없음 · `--continue` 출력의 `autoProceed: true` | 묻지 않고 `--continue --push` 한 뒤 `diff --stat` 요약과 critic 판정을 보고한다 |
| critic 이 `block`·`revise` 이거나 warnings 가 있다 | diff 와 지적을 보여주고 승인받는다 |
| 한쪽에만 있는 경로의 남김/지움 결정이 필요하다 | 아래대로 경로마다 묻는다 |
| push 가 fast-forward 가 아니라 거부됐다(force 가 필요) | force 하지 않고 거부 사유를 보여주고 묻는다 |
| `autoProceed: false` (`~/.issue/settings.json` 의 `merge.autoProceed: false`) | 예전처럼 매번 diff 를 보여주고 승인받는다 |

`--push` 는 `git push origin HEAD:refs/heads/<브랜치>` 라 force 가 아니다. fast-forward 가 아니면 원격이 거부해 `pushed: false` 로 끝난다.

승인 전까지는 커밋만 하고 멈출 수 있다. 한쪽에만 있는 경로가 남아 있으면 결정을 적용하기 전이라 `--continue` 가 거부되므로, 그때는 승인과 결정 적용을 마친 뒤에 돌린다.

```bash
node <skill>/scripts/issue-merge.mjs resolve --worktree <경로> --continue           # 커밋만
node <skill>/scripts/issue-merge.mjs approve --operation conflict-push --worktree <경로> --critic proceed
node <skill>/scripts/issue-merge.mjs resolve --worktree <경로> --continue --push    # 위 approve 뒤에만
```

`--push` 는 승인 레코드가 있어야 실행된다. 레코드는 워크트리·브랜치·HEAD·진행 중인 merge 의 상대 커밋·추적 파일의 해소 내용(`git diff HEAD`)에 묶인다.
위 표에서 묻지 않고 push 하는 경우는 critic PASS 를, 승인받는 경우는 그 승인을 `approve` 로 기록한다. critic 이 `proceed` 가 아니면 `approve` 가 기록하지 않는다.
한쪽 경로 결정은 `approve` **전에** 적용한다. `approve` 도 위 "실행 기록과 후속 진입점"의 확인을 거친다. 기록한 뒤 해소 내용이 한 글자라도 바뀌면 `--push` 는 exit 3(`CONFLICT_PUSH_APPROVAL_REQUIRED`, 사유 `other-content`)으로 멈춘다. 그때는 critic 부터 다시 받는다.
`--continue` 로 merge 를 이미 커밋한 뒤 critic 요구로 추적 파일을 고쳤으면, `--continue` 는 merge 커밋을 고치지 않고 그 위에 `fix(merge): critic 지적에 따라 충돌 해소 보정` 커밋을 만든다. `--push` 는 고친 내용으로 `approve` 를 다시 기록한 뒤에만 그 커밋을 올린다. HEAD 가 해소 merge 커밋이나 보정 커밋이 아니면 충돌 해소와 무관한 변경으로 보고 아무것도 커밋하지 않고 멈춘다. 보정에 새 충돌 마커 줄이 있으면 거부한다. 보정 커밋은 merge 커밋이 아닌 코드 변경이라, PR merge 승인 전에 `issue-review` 를 다시 돌려야 한다(`REVIEW_STALE`).

`--continue` 는 충돌 마커가 하나라도 남았거나, 한쪽에만 있는 경로(`deleted-by-*`, `added-by-*`, `both-deleted`)를 아직 `git add`/`git rm` 으로 정하지 않았으면 커밋하지 않고 거부한다. 남은 파일과 줄 번호를 돌려준다.
커밋에는 추적 중인 파일만 담는다(`git add -u`). resolver 가 고친 의미 충돌과 재생성한 생성물은 들어가고, 검사가 새로 만든 파일은 들어가지 않는다. 재생성으로 새로 생긴 파일이 있으면 승인 전에 직접 `git add` 한다.

한쪽에만 있는 경로의 결정(남김/지움)은 diff 승인을 받을 때 함께 묻는다. 삭제 결정은 diff 에 보이지 않으므로 경로마다 따로 적어 보여준다.
받은 결정은 즉시 적용하지 않는다. 경로별 결정을 `plan.md` 의 충돌 현황에 적어 두고, 해소 diff 를 승인받은 뒤 `--continue` 바로 앞에서 `git add`(남김) 또는 `git rm`(지움)으로 적용한다.
`--abort` 는 index 에 반영된 결정까지 되돌리므로, 결정을 일찍 적용하면 다음 단계로 올라갈 때 지워진다. abort 뒤 `resolve` 로 다시 깔았으면 적어 둔 결정을 같은 시점에 다시 적용한다. 사용자에게 다시 묻지 않는다.

### 다시 확인한다

push 한 뒤 같은 `--onto` 로 `preflight` 를 다시 돌려 `clean: true` 를 확인한다.

해소가 실패하면 resolver 를 다음 단계로 올려 5절을 다시 돈다. 아래 중 하나면 실패다.

```text
- verdict 가 partial 이거나 escalate 인데, 남은 항목이 제품 판단이 아니다
- --continue 가 마커나 생성물이 남아서 커밋을 거부했다 (remaining 에 markers 나 unreadable 이 있는 항목, 또는 한쪽 경로가 아닌 kind 가 있다. git 이 이번 merge 에서 충돌로 기록한 경로(MERGE_MSG 의 Conflicts)는 git add 한 뒤에도 다시 본다. 양쪽 어디에도 없던 `<<<<<<<`·`|||||||`·`=======`·`>>>>>>>` 줄(길이는 conflict-marker-size, 기본 7)이 있거나, 그런 모양 줄이 양쪽 원본이 가진 수보다 많으면 남은 마커로 본다)
- push 뒤 preflight 가 아직 clean: false 다
- 6절 비판 서브에이전트가 해소 결과를 block 했다 (한쪽 변경을 버림, 근거 없는 해소)
```

`escalate` 의 `options` 가 저마다 한쪽 이슈의 완료 기준을 깨는 경우는 제품 판단이다. 더 강한 모델로도 풀리지 않으므로 사다리를 올리지 않고 위 질문으로 바로 묻는다.

사람 결정을 기다리는 상태도 실패로 세지 않는다. `--continue` 의 `remaining` 이 전부 마커 없는 한쪽 경로(`deleted-by-*`, `added-by-*`, `both-deleted`)이고 결정이 아직 없으면, abort 하지 않고 사다리도 그대로 둔 채 `references/ask.md` 3절 형식으로 경로마다 남길지 지울지 묻는다. 이 시점은 diff 승인이 이미 끝났고 abort 도 예정돼 있지 않으므로, 답을 `plan.md` 에 적고 바로 적용한 뒤 `--continue` 를 다시 돌린다.
`remaining` 에 마커와 한쪽 경로가 섞여 있으면 마커 쪽만 실패로 세어 다음 단계로 올린다. 한쪽 경로는 마커가 풀린 뒤 위 순서대로 묻는다.

다음 단계로 올리기 전에 `resolve --worktree <경로> --abort` 로 판을 되돌리고 `resolve` 로 다시 깐다. 이전 단계가 남긴 편집 위에서 이어 붙이지 않는다.
새 resolver 프롬프트에는 위 기본 항목에 더해 아래를 넣는다. 같은 실수를 반복하지 않게 하려는 것이다.

```text
- 이전 단계 번호와 모델·effort
- 이전 resolver 의 JSON 출력 전체
- 이전 해소 diff (git -C <워크트리> diff 를 abort 전에 저장해 둔 것)
- 실패 사유 — 위 네 가지 중 무엇이었는지, --continue 의 remaining, preflight 의 conflicts, critic 의 blocking 항목
```

| 실행 계열 | 상한 | 다 쓴 뒤 |
| --- | --- | --- |
| codex | 사다리 4단계 (sol high → astra low → astra medium → astra high) | 그 PR 을 보류하고 단계별 실패 사유를 계획에 적은 뒤 사용자에게 묻는다 |
| claude | 사다리 2단계 (opus high → fable high) | 위와 같다 |
| agy | 사다리 1단계 (gemini-4-neon-high) | 실패 사유를 계획에 적고 그 PR을 보류한다 |

남은 단계가 있는 경우 abort 후 다시 깔고 위 네 항목을 넘기는 재시도 절차는 실행 계열과 무관하게 같다. agy의 단일 단계가 실패하면 다시 실행하지 않는다. 다음 단계는 `resolver run --step <n+1>` 로 부른다.
한 PR 을 해소하는 동안 실행 계열을 바꾸지 않는다. 처음 정한 계열의 사다리로 끝까지 간다.

단계를 건너뛰지 않는다. 각 단계의 모델·effort·실패 사유는 `plan.md` 의 충돌 현황에 한 줄씩 남긴다.

## 6. 비판 서브에이전트

`plan.md` 를 `itachi-merge-critic` 에 넘긴다. **이 단계를 건너뛰지 않는다.**
해소를 했으면 그 결과도 push 전에 함께 넘긴다 — **해소한 쪽이 스스로 승인하지 않는다.** 이 critic 의 PASS 가 해소 push 의 승인을 대신한다(5절 "결과를 보여주고 승인받는다").

프롬프트에 넣을 것:

```text
- plan.md 전문
- inventory 결과 (계획이 사실과 맞는지 대조할 재료)
- preflight 결과 전부 (단독 · 누적)
- resolver 의 출력과 해소 diff (해소가 있었다면)
- 분석 에이전트들의 conflictReport
- "동의가 아니라 깨뜨리는 것이 역할이다"
```

결과를 `review.md` 에 저장한다. critic 이 낸 `semanticRisks` 는 추정이므로 `plan.md` 충돌 현황에 `potential (inference)` 로 옮기고, `requiredTests` 를 통합 테스트 단계에 넣는다.

| verdict | 행동 |
| --- | --- |
| `block` | `blocking` 항목을 전부 해소하도록 `plan.md` 를 고치고 다시 검토받는다. 항목이 해소 결과를 가리키면 5절 "다시 확인한다" 대로 resolver 를 다음 단계로 올린다 |
| `revise` | `warnings` 를 반영하고 넘어간다. 반영하지 않은 것은 이유를 계획에 적는다 |
| `proceed` | 다음 단계로 |

같은 계획으로 두 번 연속 `block` 이 나오면 자동 수정을 멈추고 사용자에게 판단을 넘긴다. 무한 루프를 돌지 않는다.

### 자주 걸리는 것

- 판정 기준 없는 단계 — "문제 없으면 진행"
- preflight 를 안 돌리고 "충돌 없음"이라고 단정
- 겹친 파일을 확정 충돌로 적거나, merge 가 깨끗하다는 이유로 의미 위험을 `none-detected` 로 적음
- 추정(`inference`)을 `confirmed` 로 적음
- 누적 시뮬레이션 없이 base 대비 결과만 보고 순서를 정함
- 해소가 한쪽 변경을 버렸는데 `resolved` 로 보고됨
- 이슈 close 가 통합 테스트보다 앞에 있음
- 되돌리기 방법이 없음
- `resolved: true` 인데 근거가 커밋 메시지뿐

## 7. 사용자 승인

`plan.md` 와 `review.md` 를 요약해 보여주고 승인받는다. 형식은 `references/ask.md` 3절을 따른다.

```text
순서       #53 → #16 → #21
충돌       1건 해소됨 — #21 의 src/shared/api.ts (양쪽 변경 모두 보존), yarn.lock 재생성
비판 검토   proceed / warnings 2건 반영됨

질문 — issue-merge 6단계(merge · 통합 테스트)
위 순서로 3개를 merge 할까요?

1. 이대로 진행 (권장)   #53 → #16 → #21 순서로 하나씩 merge 합니다
2. 순서 조정            원하는 순서를 직접 알려주세요
3. 일부만 merge         뺄 대상을 직접 알려주세요
4. 중단                 여기서 멈춥니다. 아무것도 merge 되지 않습니다

번호로 답해 주세요.
```

승인 없이 merge 하지 않는다.
