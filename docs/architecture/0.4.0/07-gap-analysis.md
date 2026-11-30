# 07. Gap Analysis

설계 문서 7.3 의 조사 후보 A~H 를 현재 커밋 `main` `58c9350` (코드 마지막 변경 `d874fe8`, #253) 에서 다시 확인하고, 7.4 의 분류로 판정한다. 처음에는 `c76d83a`(v0.3.15)에서 분석했고, 그 뒤 들어온 #253 을 반영해 다시 확인했다. 0.3.11~0.3.15 의 merge 일괄 승인·`merge.autoProceed`·`merge.noCi`/`ciGate`·attribution 금지, issue-watch watchdog·herdr 착수 연동, cleanup 의 로컬·원격 작업 브랜치 삭제는 모두 이 기준에 포함돼 있다. 해당 계약은 [02 계약](02-existing-contract-inventory.md) 7절에 모았다. 7.2 의 조사 기능 전체에 대한 요약 판정은 뒤쪽 표에 있다.

## 읽는 법

- 경로는 저장소 루트 기준이고 줄 번호는 `main` `58c9350` (코드 마지막 변경 `d874fe8`, #253) 기준이다. 공통 모듈은 네 스킬에 같은 사본이 있다. 그래서 `issue-common.mjs:N` 은 `skills/issue-start/scripts/issue-common.mjs` 를 대표로 적었다.
- 근거 표시는 세 가지다. **확인(코드)** 은 코드를 읽어 확인한 것이고, **확인(실행)** 은 임시 저장소나 실제 명령으로 재현한 것이며, **추정** 은 확인하지 못한 추론이다.
- 분류는 7.4 의 9종을 쓴다. implemented, partially-implemented, requires-hardening, requires-refactoring, new-feature, external-delegation, deprecated-or-unnecessary, incompatible, unknown.

## A~H 요약

| 항목 | 분류 | 한 줄 판정 | 후속 이슈 |
| --- | --- | --- | --- |
| A. Worktree Lifecycle | requires-refactoring | 기능은 전부 있다. 정책 계산과 실행이 한 함수(`cmdWorktree`)에 섞여 있다 | #199 |
| B. Dry-run Side Effects | requires-hardening | dry-run 이 `.issue/settings.json`, `.gitignore`, `~/.issue/settings.json` 을 쓴다 | #198 |
| C. Shared Module Drift | requires-hardening | 사본 8종은 지금 모두 같다. 검사는 `issue-common.mjs` 한 파일의 일부 블록만 본다 | #196 |
| D. Phase Guard와 Execution Boundary | requires-refactoring | phase API 는 판정만 한다. 실행 하위 명령을 직접 부르면 승인·checkpoint 검사가 빠진다 | #206, #259 |
| E. Review Target Semantics | partially-implemented | `reviewedSha` 는 `.issue` 밖 마지막 커밋이고 테스트로 보장된다. issue-end·issue-merge 스크립트는 이 값을 검사하지 않는다 | #213 |
| F. Shared Settings | requires-hardening | 얕은 병합, 직접 `writeFileSync`, lock 없음. `gh-env.sh`/`gh-env.ps1` 폴백은 파일 전체를 덮어쓴다 | #204, #259 |
| G. Merge Candidate Classification | requires-hardening | 로컬 git 조회 실패가 검사 생략으로 바뀐다. check 0개와 증거 존재 판정은 정책이 약하다 | #215, #257 |
| H. Evidence Protection | partially-implemented | `evidence/issue-*` 와 브랜치명 URL 은 보호된다. 실제 cleanup 은 dry-run 판정을 다시 보지 않는다 | #208, #256 |

---

## A. Worktree Lifecycle

| 필드 | 내용 |
| --- | --- |
| 구현 파일 | `skills/issue-start/scripts/issue-start.mjs`, `skills/issue-start/scripts/issue-common.mjs` |
| 함수·실행 경로 | `cmdWorktree` (`issue-start.mjs:299-388`) → `detectRemote` (`issue-common.mjs:258`), `detectBase` (`:274-298`), `prefixFromLabels` (`:445`), `slugify` (`:437`), `getWorktreeLayout` (`:782`), `resolveWorktreePath` (`:809`), `existingWorktreeFor` (`:331`), `checkBasePaths` (`issue-start.mjs:268`), `carryIssueDir` (`issue-start.mjs:396`). 상태 라벨 `status:in-process` 는 디스패치(`issue-start.mjs:722`)에서 바뀐다 |
| 현재 계약 | 브랜치는 `--branch`, 아니면 `<prefix>/<n>-<slug>` 다. prefix 는 라벨에서 추론한다. 경로는 `--path` 가 있으면 그 값을 쓰고, 없으면 layout(`sibling`/`children`)으로 정한다. layout 이 정해져 있지 않으면 `WORKTREE_LAYOUT_UNSET=1` 을 출력하고 exit 2 한다. 같은 브랜치의 워크트리가 있으면 재사용한다. 생성 순서는 로컬 브랜치, 원격 추적 브랜치, `<remote>/<base>` 에서 새 브랜치다. 새 브랜치일 때 `## 영향 범위` 경로가 base 에 없으면 exit 5 한다. children 은 `check-ignore` 를 통과해야 만든다. stdout 키는 `WORKTREE_PATH`, `WORKTREE_DISPLAY`, `BRANCH` 다 |
| 신규 요구사항 | 설계 9.4, 10장: 정책 계획(무엇을 만들지)과 Provider 실행(git worktree add)을 나누고, Native/Worktrunk Provider 가 같은 입력·결과 계약을 갖는다 |
| 분류 | **requires-refactoring**. 기능 8개(브랜치 이름, layout, custom path, 기존 워크트리 재사용, 로컬 브랜치 재사용, 원격 브랜치 재사용, base 기반 생성, 메타데이터 복사)는 모두 있다. 새로 구현할 것은 없다 |
| 근거 | 확인(코드). 한 함수 안에서 이런 순서로 일이 일어난다. 정책 결정(`:300-337`), children 일 때 `.gitignore` 쓰기(`:328`), dry-run 분기(`:345`), 재사용 판정(`:353`), `git fetch`(`:365`), 영향 경로 검사와 `process.exit(5)`(`:367`), `mkdir`(`:368`), 생성 모드 재판정(`:371-377`), 메타데이터 복사(`:381`). 생성 모드는 dry-run 출력용(`:341`)과 실행용(`:371`)으로 두 번 계산된다 |
| 변경 필요성 | 높음. 이 경계가 없으면 Worktrunk Provider(#210)가 들어갈 자리가 없다 |
| 재사용 가능성 | 높음. `resolveWorktreePath`, `existingWorktreeFor`, `affectedPaths`, `slugify`, `prefixFromLabels` 는 이미 순수 함수이거나 읽기 전용이다 |
| 예상 영향 범위 | `issue-start.mjs` `cmdWorktree`, `issue-start-phase.mjs:255-259` (`create-issue-worktree` effect), 공통 모듈 4개 사본 |
| 회귀 위험 | 중간. stdout 키와 exit 2/5/1 을 SKILL.md 와 phase 계약이 소비한다 |
| 부수 발견 | `--path` 분기는 children 안전장치(`ensureIgnoreBlock`, `check-ignore`)를 건너뛴다(`:308-313`). issue-start phase 의 worktree effect 는 항상 `--branch` 와 `--path` 를 넘기므로(`issue-start-phase.mjs:255-261`) 자동 오케스트레이션 경로에서는 이 안전장치가 늘 빠진다. 기존 워크트리를 재사용할 때는 `.issue/<n>/` 을 복사하지 않는다(`:353-359`). 로컬 브랜치를 재사용할 때도 `git fetch` 를 `must` 로 실행해서 오프라인이면 실패한다(`:365`) |
| 0.3.11~0.3.15 영향 | 영향 없음. `git log v0.3.10..origin/main -L '/^function cmdWorktree/,/^}/:skills/issue-start/scripts/issue-start.mjs'` 결과가 0건이다 |
| 검증 방법 | `node --test skills/issue-start/scripts/issue-start-base.test.mjs skills/issue-start/scripts/issue-start.test.mjs` (기준선 16건 통과). 분리 후에는 `planWorktree()` 결과가 dry-run 출력과 실제 실행에서 같은지 비교하는 테스트를 추가한다 |

## B. Dry-run Side Effects

| 필드 | 내용 |
| --- | --- |
| 구현 파일 | `skills/issue-start/scripts/issue-start.mjs`, `skills/issue-start/scripts/issue-common.mjs` |
| 함수·실행 경로 | `worktree --dry-run`: `cmdWorktree` → `detectBase` → `recordBaseBranch` (`issue-common.mjs:307-316`) → `writeProjectSettings` (`:752-767`). children 이면 `ensureIgnoreBlock` (`:654-672`). `getWorktreeLayout` → `readIssueSettings` (`:681-697`, 레거시 `~/.issue-plugin` 이 있으면 복사) |
| 현재 계약 | 출력 문구는 "(dry-run) 아무것도 생성하지 않았다."(`issue-start.mjs:346`)다. 실제로 지키는 것은 git ref, 워크트리, 원격, 라벨을 바꾸지 않는 것까지다. `git fetch`(`:365`, `:278`)와 라벨 변경(`:722`, `!opts.dryRun`)은 dry-run 분기 뒤에 있어서 실행되지 않는다 |
| 신규 요구사항 | 설계 10.9: dry-run 은 파일, 설정, ref, 원격을 바꾸지 않는다 |
| 분류 | **requires-hardening** (existing-defect) |
| 근거 | 확인(실행). 임시 bare 원격, clone, 가짜 HOME 으로 다섯 시나리오를 돌렸다. ① sibling 이고 무시 블록이 커밋돼 있으면 `.issue/settings.json` 이 새로 생긴다. ② children 이고 무시 블록이 없으면 `.gitignore` 가 생긴다. ③ ②를 한 번 더 돌리면 `.issue/settings.json` 도 생긴다. 첫 dry-run 이 만든 무시 블록이 두 번째 dry-run 의 설정 기록을 열어 주기 때문이다. ④ `~/.issue-plugin/settings.json` 만 있으면 `~/.issue/settings.json` 이 생긴다. ⑤ layout 이 정해져 있지 않으면 exit 2 이고 변화가 없다. 모든 시나리오에서 ref 와 워크트리 디렉터리는 바뀌지 않았다. 코드 근거는 `recordBaseBranch` 주석(`issue-common.mjs:303-305`)이다. 주석은 ".gitignore 를 건드리지 않는다" 고 하지만 settings 는 쓴다 |
| 변경 필요성 | 높음. Provider 계약(10.9)과 lock·journal(#202, #203)은 dry-run 이 순수하다는 전제를 쓴다 |
| 재사용 가능성 | 높음. 두 방법이 있다. `detectBase` 와 `readIssueSettings` 에 기록·이관을 끄는 옵션을 두거나, 읽기 함수와 기록 함수를 나눈다. children 의 `ensureIgnoreBlock` 은 dry-run 에서 `isIgnored` 결과만 보고하면 된다 |
| 예상 영향 범위 | `issue-common.mjs` 4개 사본의 `detectBase`, `readIssueSettings`. 호출하는 쪽은 issue-start, issue-end, issue-merge, issue-create 전부다 |
| 회귀 위험 | 낮음~중간. 실제 실행의 첫 호출이 같은 기록을 하므로 dry-run 에서만 막으면 동작 차이는 작다(추정) |
| 0.3.11~0.3.15 영향 | 영향 없음. `v0.3.10..origin/main` 에서 `detectBase`, `recordBaseBranch`, `readIssueSettings`, `ensureIgnoreBlock`, `writeIssueSettings`, `writeProjectSettings` 를 바꾼 커밋이 0건이다(`git log -L` 로 함수별 확인) |
| 검증 방법 | 임시 저장소에서 `git status --porcelain --ignored` 와 HOME 파일 목록을 dry-run 전후로 비교한다. 재현 명령은 다음과 같다. `git init --bare` 로 원격을 만들고 clone 한 뒤, `IGNORE_BLOCK` 을 `.gitignore` 로 커밋하고, `HOME=<tmp> node skills/issue-start/scripts/issue-start.mjs worktree 902 --slug x --dry-run` 을 실행한다. 수정 전에는 `.issue/settings.json` 이 생긴다. 수정 후에는 전후 출력이 같아야 한다 |

## C. Shared Module Drift

| 필드 | 내용 |
| --- | --- |
| 구현 파일 | `scripts/check-shared.sh`, `scripts/check-shared.test.mjs`, `scripts/build-phase-capability-bundle.mjs`, 각 스킬 `scripts/` 의 복제 모듈 |
| 함수·실행 경로 | `check-shared.sh:8-13` 이 대상 4개(`issue-{create,end,merge,start}/scripts/issue-common.mjs`)를 고르고, `:24-27` 의 awk 가 `^export function resolveStatus(raw) {` 줄부터 파일 끝까지 잘라 `cmp -s` 로 비교한다 |
| 현재 계약 | `issue-common.mjs` 의 `resolveStatus` 이후 블록(`:466-1059`)이 네 사본에서 같으면 통과한다. 1-465줄은 스킬별 차이를 허용하는 구역이라 검사하지 않는다. 다른 공통 파일은 검사하지 않는다. 사본을 만드는 스크립트는 없다. 손으로 복사한 뒤 검사한다 |
| 신규 요구사항 | 설계 9.1~9.3: 공통 모듈을 단일 원본으로 두고 배포 단위마다 drift 를 검증한다 |
| 분류 | **requires-hardening** |
| 근거 | 확인(실행). 2026-11-30 의 sha256 앞 8자는 아래 표와 같다. 지금은 모든 사본이 같다 |
| 변경 필요성 | 높음. #199 이후 Provider 코드가 공통 모듈에 들어가면 사본이 늘어난다 |
| 재사용 가능성 | 높음. 사본이 지금 모두 같으므로 블록 비교를 파일 전체 sha256 비교로 넓히기만 하면 된다 |
| 예상 영향 범위 | `scripts/check-shared.sh`, 테스트, 복제 파일 8종 |
| 회귀 위험 | 낮음. 1-465줄 "스킬별 차이 허용" 구역에 실제로 차이가 없으므로 전체 비교로 바꿔도 지금은 깨지지 않는다 |
| 부수 발견 | `issue-tracker.mjs:2-7` 의 머리 주석은 정본이 `tools/issue-tracker.mjs` 이고 `scripts/sync-shared.sh` 가 사본을 만든다고 적는다. 두 파일 모두 저장소에 없다. `skills/issue-create/references/provider-settings.md:134-135` 도 없는 파일을 가리킨다. `evidenceUrls` 는 `issue-common.mjs:1029` 와 `issue-tracker.mjs:633` 두 곳에 구현돼 있고, issue-start 는 tracker 쪽(gh-attach 자동 업로드 포함)을 import 한다(`issue-start.mjs:50`). 쓰이지 않던 `issue-common.mjs` 쪽은 #316 에서 지웠다. `issue-version.mjs:7` 은 `../../issue-create/scripts/issue-media.mjs` 를 import 해서 스킬 간 import 금지 원칙(`issue-common.mjs:1-12` 주석)을 어긴다 |
| 0.3.11~0.3.15 영향 | #253 이 `issue-phase-contract.mjs` 세 사본을 함께 바꿨다(해시 `fe2a17bb` → `9f07c60e`). 사본끼리는 여전히 같다. 이 파일은 `check-shared.sh` 대상이 아니라서 같은지 여부를 손으로 맞췄다. 범위 확대가 필요하다는 판정을 뒷받침한다 |
| 검증 방법 | `sh scripts/check-shared.sh && node --test scripts/check-shared.test.mjs` (기준선 exit 0, 3/3). 전체 사본 비교는 다음 명령으로 한다. `for f in issue-common.mjs issue-tracker.mjs issue-docs.mjs issue-media.mjs issue-ontology.mjs issue-phase-contract.mjs capture.mjs prototype-serve.sh; do echo "$f $(sha256sum skills/*/scripts/$f \| cut -d' ' -f1 \| sort -u \| wc -l)"; done`. 모든 줄이 1 이어야 한다 |

복제 모듈 현황(sha256 앞 8자, 2026-11-30, `58c9350`)

| 파일 | issue-create | issue-end | issue-merge | issue-start | 같은가 | check-shared 대상 |
| --- | --- | --- | --- | --- | --- | --- |
| `issue-common.mjs` | a11d2dda | a11d2dda | a11d2dda | a11d2dda | 같음 | `resolveStatus` 이후 블록만 |
| `issue-tracker.mjs` | e5901b87 | e5901b87 | e5901b87 | e5901b87 | 같음 | 아님 |
| `issue-docs.mjs` | 77e754b6 | 77e754b6 | 77e754b6 | 77e754b6 | 같음 | 아님 |
| `issue-media.mjs` | ebf9ea60 | ebf9ea60 | ebf9ea60 | ebf9ea60 | 같음 | 아님 |
| `issue-ontology.mjs` | 8699f9f3 | 8699f9f3 | 8699f9f3 | 8699f9f3 | 같음 | 아님 |
| `issue-phase-contract.mjs` | - | 9f07c60e | 9f07c60e | 9f07c60e | 같음 | 아님 |
| `capture.mjs` | - | 3fb71903 | - | 3fb71903 | 같음 | 아님 |
| `prototype-serve.sh` | 1b27229a | 1b27229a | 1b27229a | 1b27229a | 같음 | 아님 |

간접 보호가 하나 있다. `build-phase-capability-bundle.mjs --check` 는 closure 43개(start/end/merge 의 테스트가 아닌 `.mjs`, `SKILL.md`, phase 계약 JSON, `schemas/issue-phase/*`, 생성기 자신)를 sha256 으로 묶는다. 그래서 파일이 바뀐 것은 잡지만, 사본끼리 같은지는 보지 않는다. 번들을 다시 만들면 통과한다. `issue-create` 사본과 `.sh` 파일도 이 범위 밖이다.

## D. Phase Guard와 Execution Boundary

| 필드 | 내용 |
| --- | --- |
| 구현 파일 | `skills/issue-merge/scripts/issue-merge-phase.mjs`, `skills/issue-merge/scripts/issue-merge.mjs`, `skills/*/scripts/issue-phase-contract.mjs`, `skills/issue-start/scripts/issue-start-phase.mjs`, `skills/issue-end/scripts/issue-end.mjs`, `skills/*/scripts/issue-ontology.mjs` |
| 함수·실행 경로 | phase 경로는 `issue-merge.mjs:808` `case 'phase'` → `cmdPhase` (`issue-merge-phase.mjs:659`) → `parseRequest` (`:73-133`) → 단계별 판정(candidate `:357`, preflight-plan `:374`, resolve-review `:398`, merge `staleMergeCode` `:445`, close-cleanup `:576-639`) → envelope 검증(`issue-phase-contract.mjs:292-360`) 순이다. 실행 경로는 `issue-merge.mjs` 의 `merge`(`cmdMerge` `:577`), `close`(`cmdClose` `:625`), `cleanup`(`cmdCleanup` `:731`), `resolve --continue --push` 다 |
| 현재 계약 | phase 는 순수 판정기다. `proposedEffect.request.argv`(예: `['merge','--pr',…,'--head',…]`)를 제안하고 held 면 exit 3 한다. 실제 실행은 호출자가 같은 스크립트의 하위 명령을 따로 불러서 한다. 승인 근거(`mergeApproved`, `cleanupApproved`, `integrationPassed`, `issueClosed`, `ci`, `criticVerdict`)는 호출자가 넣는 값이다. `phaseApprovalId` (`issue-phase-contract.mjs:250`)는 checkpoint, effect, immutableState 의 sha256 이라서 인증이 아니라 결속이다 |
| 신규 요구사항 | 설계 11장: 승인과 상태를 **실행 시점에** 다시 검증하는 Guarded Execution Gateway. 기존 Effect Request·Approval 구조가 그 역할을 하면 재사용한다(8장) |
| 분류 | **requires-refactoring**. 판정 로직(envelope, 정규 JSON, `staleMergeCode`, `verifiedCleanupTarget`)은 implemented 이고 재사용할 수 있다. 실행 결합이 없다 |
| 근거 | 확인(코드). 하위 명령을 직접 호출하면 아래 검사만 남는다. **확인(실행)**: 설치된 플러그인 v0.3.15(`~/.claude/plugins/cache/samsara/samsara/0.3.15/tools/issue-ontology`)에는 `node_modules` 가 없다. 같은 조건에서 `gateAction('end', {gitRepo:true})` 는 `ok: true, skipped: true, reason: "Ajv missing"` 을 담은 객체(`document` 키 포함)를 돌려준다. 즉 실제 설치 환경에서 ontology guard(증거 완결성 포함)는 꺼진 상태로 동작한다 |
| 변경 필요성 | 높음. 0.4.0 의 핵심 목표(Guarded Execution)와 직결된다 |
| 재사용 가능성 | 높음. `parseRequest`, `staleMergeCode`, `verifiedCleanupTarget` 을 실행 명령의 사전 검사로 옮겨 쓸 수 있다 |
| 예상 영향 범위 | `issue-merge.mjs` 실행 명령 4종, `issue-start.mjs` 의 `worktree`/`evidence-mirror --push`/`sync-base`, `issue-ontology.mjs` 의 `gateAction` |
| 회귀 위험 | 중간~높음. 실행 명령에 승인 레코드를 필수로 넣으면 현재 SKILL.md 흐름(직접 `merge --pr --head` 호출)과 `issue-merge-head.test.mjs`, `issue-merge-cleanup.test.mjs` 가 깨진다. 단계적 도입(5.5)이 필요하다 |
| 0.3.11~0.3.15 영향 | phase 에 승인 없는 효과가 늘었다. `merge.autoProceed` 가 켜져 있으면 critic PASS 해소 push(`issue-merge-phase.mjs:415`)와 dry-run 이 `auto: true` 를 낸 cleanup(`:607`)은 승인 없이 제안된다(#185, #191). #253 은 이 자동 cleanup 을 같은 워크트리·같은 HEAD 의 dry-run 판정에 묶었고(`cleanupVerdictMatches` `:287`), 원격 브랜치 삭제가 걸린 효과를 `remote-idempotent` 로 분류했다. merge 승인은 후보 전체 일괄 승인 1회다(#184, `issue-merge-phase-ci.test.mjs:41`). 이 결속은 모두 phase 판정 안에만 있다. 실행 하위 명령을 직접 부르면 여전히 적용되지 않으므로 분류는 그대로다. 이 계약의 보존은 #259 가 맡는다 |
| 검증 방법 | `node --test skills/issue-merge/scripts/issue-merge-phase-auto.test.mjs skills/issue-merge/scripts/issue-merge-phase-ci.test.mjs skills/issue-merge/scripts/issue-merge-head.test.mjs skills/issue-merge/scripts/issue-merge-cleanup.test.mjs` (기준선 38/38). 우회 재현은 `issue-merge-cleanup.test.mjs` 의 PATH stub 패턴으로 `node skills/issue-merge/scripts/issue-merge.mjs close --issue 1` 을 phase 없이 실행해서 성공하는지 본다. fail-open 재현은 `node -e "import('./skills/issue-end/scripts/issue-ontology.mjs').then(m=>console.log(JSON.stringify(m.gateAction('end',{gitRepo:true}))))"` 를 `node_modules` 없이 실행한다 |

하위 명령을 직접 호출할 때 남는 검사

| 명령 | 남는 검사 (근거) | 빠지는 검사 |
| --- | --- | --- |
| 공통 | 허용 외 옵션 거부 `issue-merge.mjs:799-805` | approvalId, checkpoint |
| `merge` | `--pr`·`--head` 필수 `:578-580`, 증거 완결성과 ontology `gateAction` `:591-608` (ontology 는 fail-open), PR head 불일치 시 `head-changed` 로 실패 `:610-613`, attribution 차단 `:614-617`, `gh pr merge --match-head-commit` `:618` | 승인, review 최신성, CI 상태(브랜치 보호에 맡김), preflight 결과 |
| `close` | 코멘트 attribution 차단 `:627-630` | merge 여부, 통합 검증(`integrationPassed`), 승인 |
| `cleanup` (dry-run 아님) | `git worktree remove` (`--force` 를 주지 않으면 dirty 면 git 이 거부), `evidence/issue-*` 로컬 브랜치 보존 `:745`, 원격 삭제는 `remoteBranchFacts` 와 `--force-with-lease` | 이슈 닫힘, 현재 작업 중인 워크트리, `autoProceed`. 이 검사들(`askReasons`, `:711-720`)은 `--dry-run` 에서만 계산된다. worktreeRoot 포함·symlink 검사는 phase 에만 있다 |
| `resolve --continue --push` | 충돌 마커와 한쪽에만 있는 경로 검사 `:429-438`, force 없는 push `:449` | critic 결과, 승인 |
| issue-start `worktree`, `evidence-mirror --push`, `sync-base` | 각 명령 자체의 안전 검사. `guard` (`:439-474`)는 커밋 명령과 묶여 있지 않아서 호출자가 따로 불러야 한다 | phase 순서(`PHASE_SEQUENCE`), approvalId |

## E. Review Target Semantics

| 필드 | 내용 |
| --- | --- |
| 구현 파일 | `skills/issue-review/scripts/issue-review.mjs`, `skills/issue-end/scripts/issue-end.mjs`, `skills/issue-merge/scripts/issue-merge.mjs` |
| 함수·실행 경로 | `CODE_PATHS = [':/', ':(top,exclude).issue']` (`issue-review.mjs:23`) → `reviewTarget()` = `git rev-list -1 HEAD -- :/ ':(top,exclude).issue'` (`:75-77`) → `scope()` (`:97-100`) → `write` (`:102-107`)가 `.issue/<n>/evidence/review.json` 에 `{base, mergeBase, reviewedSha}` 를 쓴다. 검사는 `cmdCheck` (`:175-201`) |
| 현재 계약 | `reviewedSha` 는 HEAD 가 아니라 `.issue/` 밖을 바꾼 마지막 커밋이다. `check` 는 다음처럼 판정한다. 파일이 없거나 손상됐으면 exit 3, `reviewedSha` 가 현재 대상과 다르거나 `.issue` 밖에 커밋 안 한 변경이 있으면 `STATUS=stale` 로 exit 4 다. 증거만 바꾼 커밋은 stale 로 판정하지 않는다 |
| 신규 요구사항 | 설계 17.2~17.3: review target, evidence, approval, PR head 를 구분해서 기록하고, 변경 유형별로 무효화한다 |
| 분류 | **partially-implemented**. issue-review 의 의미론은 implemented 다. issue-end 는 문서 지시로만 `issue-review check` 를 부른다(`skills/issue-end/SKILL.md:342-348`, `references/evidence-recheck.md:9-18`). `issue-end.mjs` 와 `issue-merge.mjs` 에는 `review.json` 참조가 없다. PR head 와 `reviewedSha` 를 대조하는 코드도 없다(new-feature) |
| 근거 | 확인(코드 + 테스트 이름). `issue-review.test.mjs:53` "증거 커밋(.issue 만 변경)은 리뷰를 낡게 만들지 않는다", `:95` 리뷰 뒤 코드 커밋은 stale. 확인(코드): `phaseReviewApproval` (`issue-end.mjs:683-699`)의 `reviewApproved` 는 사람의 보고서 승인을 뜻하는 값이고 `reviewedSha` 와 연결돼 있지 않다 |
| 변경 필요성 | 중간. merge 단계에 review 최신성 검사가 없어서, 리뷰 뒤에 코드 커밋을 추가해도 merge 가 막히지 않는다 |
| 재사용 가능성 | 높음. `reviewTarget()` 과 `cmdCheck` 를 그대로 merge 사전 검사에 쓸 수 있다 |
| 예상 영향 범위 | `issue-merge.mjs` `cmdMerge`, `issue-merge-phase.mjs` merge 판정, `issue-end.mjs` phase |
| 회귀 위험 | 중간. `resolve` 가 만드는 merge 커밋도 `.issue` 밖을 바꾸므로 `reviewTarget` 이 된다. 그대로 merge 에 review 검사를 넣으면 충돌을 해소할 때마다 재리뷰가 필요해진다(추정). `stageEvidence` (`issue-common.mjs:642`)는 `.gitignore` 도 스테이징한다. 증거 커밋 시점에 `.gitignore` 가 바뀌면 그 커밋이 코드 커밋으로 계산된다(추정) |
| 0.3.11~0.3.15 영향 | 영향 없음. `issue-review.mjs` 와 merge 단계의 review 검사 부재는 그대로다 |
| 검증 방법 | `node --test skills/issue-review/scripts/issue-review.test.mjs` (기준선 10/10). 부재 확인은 `grep -n "review.json\|reviewedSha" skills/issue-merge/scripts/issue-merge.mjs skills/issue-end/scripts/issue-end.mjs` 의 결과가 0건인지 본다 |

## F. Shared Settings

| 필드 | 내용 |
| --- | --- |
| 구현 파일 | `skills/*/scripts/issue-common.mjs`, `skills/gh-setup/scripts/gh-env.{mjs,sh,ps1}`, `skills/gh-setup/scripts/gh_env.py`, `skills/issue-review/scripts/issue-review.mjs`, `skills/issue-version/scripts/issue-version.mjs`, `skills/issue-merge/scripts/issue-merge-ci.mjs`, `issue-merge-resolver.mjs` |
| 함수·실행 경로 | 사용자 설정 `~/.issue/settings.json` 은 `readIssueSettings` (`issue-common.mjs:681-697`)와 `writeIssueSettings` (`:703-709`)가 다룬다. 이를 부르는 쪽은 `setDefaultBaseBranch` (`:775`), `setWorktreeLayout` (`:787`), `issue-merge-resolver.mjs:106` 이다. 저장소 설정 `<main checkout>/.issue/settings.json` 은 `projectSettingsRoot` (`:727-731`, `git worktree list` 첫 항목), `readProjectSettings` (`:733`), `writeProjectSettings` (`:752-767`)가 다룬다 |
| 현재 계약 | 읽기는 JSON 이 깨져 있으면 `{}` 를 돌려준다. 쓰기는 `{...prev, ...patch}` 최상위 얕은 병합 뒤 `writeFileSync` 로 바로 덮어쓴다. temp+rename, lock 이 없다. 레거시 이관(`~/.issue-plugin` → `~/.issue`)은 복사만 한다. `nested` → `children` 은 자동 이관하지 않고 다시 묻는다(`references/worktree.md:126-129`) |
| 신규 요구사항 | 설계 13장·22장, GIT-12: 원자적 쓰기, 중첩 키 보존, 동시 갱신 보호, 단일 위치 해석 |
| 분류 | **requires-hardening**. 셸·PowerShell 폴백의 전체 덮어쓰기는 existing-defect 다. 저장소 설정 위치를 세 가지 방식으로 해석하는 것은 requires-refactoring 이다 |
| 근거 | 확인(코드). `gh-env.sh` `write_settings` (`:117-140`)는 heredoc `cat > "$SETTINGS_PATH"` 로 파일 전체를 쓰고 기존 키를 읽지 않는다. `gh-env.ps1` `Write-Settings` (`:77-96`)도 같다. 이 코드대로라면 이 경로가 돌 때 `worktree.layout`, `provider`, `merge.*`, `git.defaultBaseBranch` 가 사라진다(코드 근거, 실행 재현은 하지 않음). `issue-common.mjs:700-701` 주석의 "통째로 덮어쓰면 안 된다" 를 어긴다. 반면 `gh-env.mjs` 와 `gh_env.py` 는 기존 키를 보존한다. 저장소 설정 위치는 세 방식으로 해석된다. `projectSettingsRoot` 는 첫 worktree 를, `issue-review.mjs:52-61` `recordedBase` 는 `--git-common-dir` 의 부모를, `issue-version.mjs:93-99` `baseBranch` 는 `--show-toplevel` 을 쓴다. 마지막 방식은 워크트리 안에서 실행하면 워크트리 쪽 경로를 읽는다 |
| 변경 필요성 | 중간~높음. herdr-orch 병렬 tab 에서 `recordBaseBranch` 와 `merge-ci --set` 이 겹칠 수 있다. 쓰는 중에 다른 프로세스가 읽으면 잘린 JSON 을 `{}` 로 받고, 바로 이어서 쓰면 설정이 지워진다(추정, 재현 테스트 없음) |
| 재사용 가능성 | 높음. 읽기·쓰기 API 모양은 그대로 두고, 내부만 temp+rename 과 lockfile 로 바꾸면 된다 |
| 예상 영향 범위 | 공통 모듈 4개 사본, gh-setup 구현 4종, issue-review, issue-version |
| 회귀 위험 | 중간. 파싱 실패를 `{}` 로 숨기던 동작을 바꾸면 깨진 파일을 가진 사용자 환경에서 오류가 드러난다 |
| 0.3.11~0.3.15 영향 | 설정 키가 늘었다. 사용자 설정에 `merge.autoProceed`(#185), 저장소 설정에 `merge.noCi`(#186, `issue-merge-ci.mjs:6, 30`)가 들어왔다. 둘 다 이 절의 얕은 병합·직접 쓰기·lock 없음 경로를 쓴다. `gh-env.sh` 폴백이 사용자 설정을 덮어쓰면 `merge.autoProceed` 도 사라진다(코드 근거). 보존은 #259 와 #204 가 맡는다 |
| 검증 방법 | `node --test skills/issue-start/scripts/issue-start-base.test.mjs skills/issue-merge/scripts/issue-merge-ci.test.mjs skills/issue-merge/scripts/issue-merge-resolver.test.mjs` (기준선 32/32). 폴백 덮어쓰기 재현은 다음과 같다. `T=$(mktemp -d); mkdir -p $T/.issue; echo '{"worktree":{"layout":"sibling"}}' > $T/.issue/settings.json; HOME=$T sh skills/gh-setup/scripts/gh-env.sh detect`. 실행 뒤 `worktree` 키가 사라지면 결함이다. 이 재현은 node/python 이 PATH 에 없을 때만 폴백을 타므로 PATH 를 좁혀야 한다. 이번에는 실행하지 않았다 |

## G. Merge Candidate Classification

| 필드 | 내용 |
| --- | --- |
| 구현 파일 | `skills/herdr-orch/scripts/merge-candidates.py` (테스트 없음), 비교 대상 `skills/issue-merge/scripts/issue-merge.mjs` `cmdInventory` (`:65-178`), `skills/issue-merge/scripts/issue-merge-ci.mjs` `ciGate` (`:21-27`) |
| 함수·실행 경로 | `run()` (`merge-candidates.py:13-15`)은 exit 가 0 이 아니면 `None` 을 돌려주고 예외는 잡지 않는다. PR 조회(`:34-38`), 이슈 조회(`:39-40`), 워크트리 조회(`:42-47`) 뒤에 판정식 `verdict = "EXCLUDE" if why_excl else "HOLD" if why_hold else "MERGE"` (`:99`)를 쓴다 |
| 현재 계약 | EXCLUDE 조건은 이슈 번호 없음, `--owned` 밖, base 불일치, 이슈가 OPEN 이 아님, PR 없는 워크트리다. HOLD 조건은 live, draft, mergeable 이 아님, mergeState 가 CLEAN/HAS_HOOKS/UNSTABLE 이 아님, 실패한 check, `status:review` 아님, 증거 파일 없음, 워크트리 HEAD≠PR head, dirty 다. 문서 계약은 `skills/herdr-orch/SKILL.md:168-195` 에 있다 |
| 신규 요구사항 | 설계 7.3 G, 19장: 외부 상태 조회 실패를 빈 목록이나 정상 상태로 처리하지 않는다. 영속 scheduler |
| 분류 | **requires-hardening** (existing-defect) |
| 근거 | 확인(코드). MERGE 로 잘못 갈 수 있는 경로가 셋이다. 조회 실패는 ① 하나이고, ②③은 판정 정책이 약한 경우다. ① `git worktree list` 가 실패하면 `worktrees={}` 가 되고, `:87` `if wt:` 가 거짓이라 미push 커밋 검사와 dirty 검사가 통째로 빠진다. 같은 방식으로 `rev-parse` 가 실패하면 `head=None` 이라 비교를 건너뛰고(`:89-90`), `git status` 가 실패하면 `""` 라서 깨끗한 것으로 처리된다(`:92`). ② (정책) `statusCheckRollup` 이 비어 있으면(`:74` `or []`) HOLD 사유가 붙지 않는다. `ciGate` 는 `none` 을 `noCi===true` 일 때만 통과시켜서 두 스크립트의 정책이 다르다. ③ (정책) 증거 판정(`:85`)은 PR 파일 목록에 `.issue/<n>/evidence/` 아래 파일이 하나만 있어도 통과다. before/after 완결성은 보지 않는다. 반대로 안전 쪽으로 실패하는 경로도 있다. `gh pr list` 가 실패하면 후보 0 이 된다. 다만 "후보 없음" 과 "조회 실패" 가 구분되지 않는다. `gh issue list` 가 실패하면 모든 PR 이 EXCLUDE 된다 |
| 변경 필요성 | 높음. herdr-orch 가 이 결과로 `/issue-merge` 대상 집합을 정한다(`SKILL.md:165`) |
| 재사용 가능성 | 높음. 규칙 구조는 그대로 두고, 조회 실패를 `unknown` 으로 바꿔 HOLD 로 보내면 된다 |
| 예상 영향 범위 | `merge-candidates.py`, herdr-orch SKILL.md 의 후보 판정 절, #215 scheduler |
| 회귀 위험 | 낮음~중간. HOLD 가 늘어 자동 merge 가 덜 진행된다 |
| 0.3.11~0.3.15 영향 | issue-merge 쪽에는 `merge.noCi` 와 `ciGate` 가 들어왔다(#186, #193). 그래서 check 0개 PR 은 설정이 없으면 묻고, `false` 면 hold 한다. `merge-candidates.py` 는 이 설정을 읽지 않아서 두 판정기의 차이가 0.3.11 이후 더 분명해졌다. #257 은 watchdog·herdr 착수 연동을 scheduler(#215)와 합치는 범위다 |
| 검증 방법 | 지금은 테스트가 없다. 다음 절차로 회귀 테스트를 만든다. 실패하는 `git`/`gh` stub 을 PATH 앞에 두고 `python3 skills/herdr-orch/scripts/merge-candidates.py --base main --owned <N>` 을 실행한 뒤, `rows[].verdict` 에 MERGE 가 나오지 않는지 본다. 이번에는 실행하지 않았다 |

## H. Evidence Protection

| 필드 | 내용 |
| --- | --- |
| 구현 파일 | `skills/*/scripts/issue-common.mjs` (`mirrorEvidence`), `skills/*/scripts/issue-tracker.mjs` (`evidenceUrls`), `skills/issue-end/scripts/issue-end.mjs` (`evidencePublication`), `skills/issue-merge/scripts/issue-merge.mjs` (`cmdMerge`, `cleanupFacts`, `cmdCleanup`, `remoteBranchFacts`) |
| 함수·실행 경로 | 미러는 `mirrorEvidence` (`issue-common.mjs:829-898`)가 한다. 임시 detached 워크트리에서 `HEAD:<base>` 로 push 하고, 거부되면 `--force-with-lease` 로 `evidence/issue-<n>` 에 push 한다. 게시 확인은 `evidencePublication` (`issue-end.mjs:80-117`)이 로컬 blob 과 `origin/<base>` 또는 `origin/evidence/issue-<n>` 의 blob 을 비교한다. merge 는 `gh pr merge --squash --match-head-commit` 이고 `--delete-branch` 는 붙이지 않는다(`issue-merge.mjs:587`). cleanup 은 `issue-merge.mjs:668-776` 이다 |
| 현재 계약 | 이미지 URL 은 기본 브랜치(또는 `evidence/issue-<n>`)에 직접 올린 미러 커밋을 가리킨다. 그래서 작업 브랜치를 지우거나 squash merge 를 해도 URL 이 유지된다. cleanup 은 `evidence/issue-*` 브랜치를 로컬(`:745`)과 원격(`remoteBranchFacts` `:674`) 모두 지우지 않는다. 원격 작업 브랜치는 PR `MERGED`, PR·이슈 본문·이슈 코멘트에 브랜치명 URL 없음, 원격 HEAD 가 merge 된 head 와 같음을 모두 만족할 때만 지운다. 조회가 실패하면 지우지 않는다 |
| 신규 요구사항 | 설계 7.3 H, 14.7, GIT-17: 워크트리 제거, 브랜치 제거, PR merge 에서 증거 URL 과 증거 브랜치를 보존한다. 제거 전 검증 |
| 분류 | **partially-implemented**. `evidence/issue-*` 보존과 브랜치명 URL 보호는 implemented 다. 아래 네 가지 틈은 requires-hardening 이다 |
| 근거 | 확인(코드). ① 실제 cleanup(`--dry-run` 없음, `:740` 이후)은 `askReasons` 를 계산하지 않는다. 이슈가 열려 있거나 `autoProceed=false` 여도 워크트리를 지우고 `git branch -d` 로 로컬 브랜치 삭제를 시도한다(`:740-746`). `-d` 라서 merge 되지 않은 브랜치는 git 이 거부한다. dry-run 을 먼저 돌리는 것은 문서 계약(`references/verify-and-close.md:255-266`)뿐이다. ② URL 참조 검사는 브랜치 이름만 본다. `blob/<sha>/…` 같은 SHA URL 과 PR 코멘트는 검사하지 않는다. ③ `evidenceUrls` 는 `mirrorRef` 가 원격에 실제로 있는지 확인하지 않는다. `push=false` 면 `mirrorRef` 가 `issue-mirror/<key> (local only)` 가 된다(`issue-common.mjs:888`). ④ `evidenceUrls` 는 작업 브랜치 기준 `branchUrl` 도 함께 낸다(`issue-tracker.mjs` 의 `evidenceUrls`, issue-start·issue-end 가 import 하는 쪽. `issue-common.mjs` 의 같은 이름 함수는 쓰이지 않아 #316 에서 지웠다). 어느 문서에서도 쓰지 않지만 에이전트가 쓰면 브랜치 삭제 뒤 깨진다. 확인 못 한 것은 두 가지다. squash 뒤 도달할 수 없게 된 SHA 의 raw URL 이 얼마나 유지되는지는 `unknown` 이다(GitHub GC 정책). base 브랜치 자체를 지우는 것을 막는 코드는 없다 |
| 변경 필요성 | 중간. 주 경로(미러 커밋)는 안전하다. 틈은 비정상 경로에 있다 |
| 재사용 가능성 | 높음. `remoteBranchFacts`, `evidencePublication`, `cleanupFacts` 를 실제 cleanup 의 사전 검사로 그대로 부를 수 있다 |
| 예상 영향 범위 | `issue-merge.mjs` `cmdCleanup`, `issue-tracker.mjs` `evidenceUrls`, issue-merge `references/verify-and-close.md` |
| 회귀 위험 | 낮음. 막는 조건이 늘면 남는 브랜치가 늘고 수동 정리가 늘어난다 |
| 0.3.11~0.3.15 영향 | 0.3.13~0.3.15 에 cleanup 이 원격 작업 브랜치도 지우게 됐다(#237 → #240). 이어서 원격 판정 보강(#238 → #245), 로컬 브랜치 이름을 워크트리에서 읽는 기준과 증거 URL 의 마침표 경계(#244 → #248)가 들어왔다. #253 은 phase 의 자동 cleanup 을 dry-run 판정과 HEAD 에 묶었다. 다만 `cmdCleanup` 을 직접 실행하면 `askReasons` 를 다시 보지 않는다는 ① 은 그대로다. 원격 삭제가 생기면서 ① 의 영향 범위가 로컬에서 원격 작업 브랜치까지 넓어졌다. 원격 삭제 자체는 `remoteBranchFacts` 차단 조건을 다시 거친다. 통합은 #256 이 맡는다 |
| 검증 방법 | `node --test skills/issue-merge/scripts/issue-merge-cleanup.test.mjs` (기준선 13/13). 추가로 두 가지를 확인한다. `node skills/issue-merge/scripts/issue-merge.mjs cleanup --worktree <wt> --branch <br> --dry-run` 의 `askReasons` 와 실제 실행 결과를 비교한다. `grep -rn branchUrl skills` 로 사용처가 없는지 확인한다 |

---

## 7.2 조사 기능별 요약 판정

| 기능 | 현재 구현 (근거) | 분류 | 비고·후속 |
| --- | --- | --- | --- |
| Git 명령 실행 | `run`/`git`/`must`/`fail` (`issue-common.mjs:110-129`, `spawnSync`, 예외 없이 `{code,out,err}`). 별도 래퍼가 issue-review(`execFileSync`), issue-version, convention, issue-create 에 있다 | requires-refactoring | #196 |
| CLI Error Handling | 실패하면 `fail()` 이 exit 1 한다. 명령별 exit 2~6 계약이 있다([02 계약](02-existing-contract-inventory.md)) | implemented | - |
| Base Branch Detection | `detectBase` (`issue-common.mjs:274`). 독립 구현이 3개 더 있고 순서가 다르다: issue-review `resolveBase`, issue-version `baseBranch`(로컬 main/master 폴백), convention(`gh repo view`) | requires-hardening | #196, #204 |
| Remote Detection | `detectRemote` (`:258`)는 origin 을 우선하고 없으면 첫 원격을 쓴다. 이 함수를 쓰는 곳은 issue-start `worktree`/`base` 뿐이다. 나머지(mirror, sync-base, issue-end, issue-merge, `repoSlugFromRemote`)는 `'origin'` 을 하드코딩한다 | partially-implemented | #199 |
| Repository Identity | `repoSlugFromRemote` (origin URL 정규식), `gitHost.repoInfo` (`gh repo view`). git common dir 기반 identity 키는 없다 | new-feature | #202 (lock 키), ADR-006 |
| Worktree 생성 및 재사용 | A 참고 | requires-refactoring | #199 |
| Worktree Layout / 경로 결정 | `resolveWorktreePath`, `getWorktreeLayout` | implemented | - |
| Branch Naming | `<prefix>/<n>-<slug>` | implemented | - |
| Issue Number Inference | 정규식이 세 개다. `inferIssue` `/(?:^|[/_])(\d{1,6})(?:[-_/]|$)/` (`issue-common.mjs:545`), `guard` `branchHasIssueNumber` `/(?:^|[/_-])\d{1,6}(?:[/_-]|$)/` (`issue-start.mjs:447`), `merge-candidates.py:19` `[a-z]+/(\d+)-`. `guard` 는 `-` 앞자리를 허용해서 `worktree-cc-20260726-044434` 같은 이름을 통과시킨다. `inferIssue` 는 같은 이름에서 번호를 찾지 못한다 | requires-hardening (existing-defect) | #260 |
| Issue Dependency | `predecessorNumbers` (`issue-common.mjs:475`), `isIssueDone`. `watchdog.sh:172-181` 은 awk/grep 으로 다른 형식 규칙을 쓴다 | partially-implemented | #221 |
| 작업 착수 제한 | `readyFact` (`issue-start.mjs:112`) → `gateAction('start')`. 선행 이슈 조회에 실패하면 판정을 생략하고(`readyChecked:false`), ontology 를 쓸 수 없으면 통과한다(D 참고) | requires-hardening | #206 |
| Settings 저장 및 Migration | F 참고 | requires-hardening | #204 |
| Evidence 저장 / Commit / Mirroring | `evidence-init` (`cmdEvidenceInit`, `issue-start.mjs:477`), `evidence-commit` (`cmdEvidenceCommit`, `:504-529`), `mirrorEvidence` | implemented | H 의 틈은 #208 |
| Review Target SHA / Review Skip Policy | E 참고. `skip` 도 `reviewedSha` 를 기록한다(`issue-review.mjs:169-173`) | partially-implemented | #213 |
| PR 생성 | 스크립트 없음. SKILL 문서의 `gh pr create` 지시(`skills/issue-end/references/report-and-pr.md:362`)를 따른다. phase 는 승인 경계로 판정만 한다 | partially-implemented | #206 |
| PR Head 검증 | `cmdMerge` 의 `head-changed`, `--match-head-commit`. issue-end `phasePr` 의 `stale-head`/`stale-pr-head` | implemented | - |
| Merge Preflight / 누적 Merge Simulation | `preflight` (`git merge-tree --write-tree`, `commit-tree` 로 누적) | implemented | - |
| Conflict Resolution | `resolve`, `resolver run`, yamato-merge-resolver | implemented | 분류 개선은 #214 |
| Merge Approval | phase `mergeApproved`. 호출자가 넣는 값이고 실행 명령과 묶여 있지 않다 | requires-refactoring | #206 |
| Integration Verification | 문서 지시(`references/verify-and-close.md`). `close` 는 검증 결과를 검사하지 않는다 | partially-implemented | #206, #216 |
| Issue Close | `cmdClose`. 문구 검사만 한다. 커밋 메시지 자동 종료 문구는 `guard` 가 막는다 | requires-hardening | #216 |
| Worktree Cleanup | H 참고 | partially-implemented | #208 |
| Agent Lifecycle | herdr-orch `start-tab.sh`, `end-tab.sh`, `watch.sh`, issue-watch `watchdog.sh` 가 herdr CLI 를 쓴다. 테스트는 `watch-tab.test.mjs`, `watchdog.test.mjs` 뿐이다 | implemented | 0.4.0 범위 밖. herdr 는 대체하지 않는다(2.4) |
| Shared Module 배포 | C 참고. 스킬 단독 설치 원칙을 `issue-version.mjs:7` 이 어긴다 | requires-hardening | #196 |
| Capability Bundle | `build-phase-capability-bundle.mjs --check` (closure 43개 sha256). 런타임에서 검증하는 코드는 없고, 테스트와 수동 실행으로만 강제된다 | partially-implemented | #196 |
| Phase Contract Validation | `issue-phase-contract.mjs` 의 envelope 불변식, 정규 JSON | implemented | - |
| Ontology guard | `gateAction` 은 Ajv 나 island 가 없으면 `ok:true, skipped:true` 를 돌려준다(fail-open). 설치된 플러그인 v0.3.15 에는 `node_modules` 가 없다 | security-risk → requires-hardening | #261, #206 |
| Operation Journal / Lock / Recovery | 없다 | new-feature | #203, #202, #205 |
| Worktrunk Provider | 없다 | external-delegation | #207, #210 |
| Parallel Branch Workspace | 없다. 설계 6장 제외 대상이다 | deprecated-or-unnecessary | - |

## 완료 기준과 무관해서 후속으로 남길 개선

아래는 A~H 조사 중에 나온 발견 중 처음 분석 때 기존 0.4.0 이슈가 덮지 않던 것이다. Phase 0 은 원격 이슈를 만들지 않으므로 목록으로 남겼고, 그 뒤 1~4 는 #260·#261 로 등록됐다. 5 는 아직 등록되지 않았다.

1. 이슈 번호 추론 정규식 세 개의 불일치(`guard` 가 `-` 앞자리 허용). → #260
2. `issue-tracker.mjs` 머리 주석과 `provider-settings.md` 가 없는 파일(`tools/issue-tracker.mjs`, `scripts/sync-shared.sh`, `scripts/test-tracker.mjs`)을 가리킨다. → #260
3. `agents/yamato-merge-resolver.toml` 에 `model` 줄이 없다(다른 toml 3개는 있다). → #260
4. ontology guard 의 fail-open 과 설치된 플러그인의 `node_modules` 부재. #206 의 범위에 넣거나 별도로 등록한다. → #261
5. `merge-candidates.py` 와 `gh-env.{sh,ps1,py,mjs}` 에 테스트가 없다.
