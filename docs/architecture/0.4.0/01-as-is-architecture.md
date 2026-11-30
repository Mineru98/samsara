# 01. AS-IS Architecture

커밋 `main` `58c9350` (코드 마지막 변경 `d874fe8`, #253) 의 SAMSARA 구조를 있는 그대로 적는다. 릴리즈로는 v0.3.15 이후 #251(문서)과 #253 이 더해진 상태다. 0.4.0 목표 구조는 [10 TO-BE](10-to-be-architecture.md) 에 있다.

## 한 줄 요약

SAMSARA 는 Node.js 스크립트 묶음(스킬 10개)과 에이전트 정의 4개로 된 플러그인이다. 상태는 따로 저장하지 않는다. 정본은 Git ref, GitHub 이슈와 라벨, PR, 그리고 저장소 안 `.issue/` 파일이다. 사용자와 에이전트는 SKILL.md 의 절차를 따라 스크립트 하위 명령을 차례로 부른다. 일부 스킬(issue-start, issue-end, issue-merge)에는 같은 절차를 기계가 판정하는 phase API 가 따로 있다.

## 구성 요소

```text
SAMSARA plugin (v0.3.15, MIT)
│
├── 배포 매니페스트
│     .claude-plugin/{plugin.json, marketplace.json}   Claude Code: skills + agents(.md 4개)
│     .codex-plugin/plugin.json                         Codex: skills (agents 필드 없음)
│     .grok-plugin/plugin.json                          Grok: 메타데이터만
│     .agents/plugins/marketplace.json                  범용 마켓플레이스 (버전 필드 없음)
│
├── skills/                      ← 각 스킬은 자기 scripts/ 만 import 한다는 원칙 (예외 1건)
│     issue-create   이슈 등록, 중복 검사, 라벨, 저장소 성숙도 판정
│     issue-start    fetch → worktree → guard → evidence → mirror → report → sync-base
│     issue-review   review target 계산, ocr 위임 결과 기록·검사
│     issue-end      증거 재확인, PR 본문 검사, PR 생성 판정
│     issue-merge    inventory → preflight(누적) → resolve → merge → verify → close → cleanup
│     issue-version  버전 파일 8곳 bump, 태그·릴리즈
│     herdr-orch     herdr tab 으로 이슈별 세션 실행·감시·merge 후보 판정
│     issue-watch    배치 watchdog (herdr + GitHub 상태 폴링)
│     gh-setup       gh·gh-attach 설치, ~/.issue/settings.json 기록
│     github-issue-pr-convention   저장소 규칙 스캔 → *.local.md
│
├── agents/        neji-verifier, shikamaru-merge-analyst, itachi-merge-critic, yamato-merge-resolver
│                  (.md = Claude, .toml = Codex)
│
├── tools/issue-ontology/   Ajv 2020 스키마 검증(action 별 observed 사실). npm 의존성 ajv 8.17.1
│
└── scripts/       check-shared.sh, build-phase-capability-bundle.mjs, attribution 테스트
```

## 계층별로 본 현재 구조

설계 8장의 목표 계층에 비추어 현재 무엇이 어디 있는지 정리한다.

| 목표 계층 (설계 8장) | 현재 대응 | 상태 |
| --- | --- | --- |
| Control Plane / Issue Ontology | `tools/issue-ontology` 스키마, 각 스킬의 `issue-ontology.mjs` `gateAction` | 있음. Ajv 가 없으면 통과(fail-open) |
| Control Plane / Phase Contracts | `skills/{issue-start,issue-end,issue-merge}/contracts/*-phase-api-v1.json`, `schemas/issue-phase/*`, `issue-phase-contract.mjs` | 있음. 판정 전용 |
| Control Plane / Evidence Governance | `issue-media.mjs` (`validateEvidenceReport`), `report-check`, `evidence-commit`, `mirrorEvidence` | 있음 |
| Control Plane / Review Governance | `issue-review.mjs` (`reviewTarget`, `check`) | 있음. merge 단계에서 검사하지 않음 |
| Control Plane / Approval Governance | phase 의 `approvalId` (결정적 sha256), 사용자 AskUserQuestion | 판정만 있음. 실행 명령과 묶이지 않음 |
| Control Plane / Dependency Policy | `predecessorNumbers`, `readyFact`, `unblockedSuccessors` | 있음. 이슈 본문 `## 선행 이슈` 가 정본 |
| Control Plane / Merge Scheduler | `merge-candidates.py` (일회성 분류), issue-merge 의 누적 preflight | 영속 상태 없음 |
| Guarded Execution Gateway | 없음. 실행은 각 하위 명령이 직접 한다 | 없음 |
| Operation Journal / Lock / Recovery | 없음. `mirrorEvidence` 는 실패하면 임시 워크트리를 정리하고, `issue-version release` 는 실패하면 태그를 롤백한다. 작업별 정리만 있다 | 없음 |
| Agent Runtime Adapter (herdr) | herdr-orch `*.sh`, issue-watch `watchdog.sh` | 있음. 셸 스크립트가 herdr CLI 를 직접 호출 |
| Git Engine / Repository State | `issue-common.mjs` `run`/`git`/`must`, `detectBase`, `detectRemote`, `mainCheckout` | 있음. 별도 래퍼가 4개 스킬에 더 있다 |
| Worktree Provider | `cmdWorktree` 안에 정책과 함께 있다 | Provider 경계 없음 |
| Forge Adapter | `issue-tracker.mjs` (`githubTracker`, `jiraTracker`, `gitHost`) | 있음. 일부 스크립트가 `gh` 를 직접 부른다 |
| Observability | `issue-watch` 의 `status.txt`, `watchdog.log` | 배치 watchdog 만 있음 |

## 상태가 사는 곳

| 상태 | 저장 위치 | 쓰는 쪽 |
| --- | --- | --- |
| 이슈 수명주기 | GitHub 이슈 state + 라벨 `status:open → plan → in-process → review → close` | `setTrackerStatus` (issue-create, issue-start, issue-end, issue-merge) |
| 이슈 의존성 | 이슈 본문 `## 선행 이슈` | issue-create 가 작성, issue-start `readyFact` 가 읽음 |
| 작업 브랜치·워크트리 | Git ref, `git worktree list` | issue-start `worktree`, issue-merge `cleanup` |
| 증거 | `.issue/<n>/evidence/**` (작업 브랜치 커밋 + base 또는 `evidence/issue-<n>` 미러 커밋) | issue-start, issue-end |
| 리뷰 | `.issue/<n>/evidence/review.json` (`reviewedSha`) | issue-review |
| 사용자 설정 | `~/.issue/settings.json` (worktree.layout, provider, git.defaultBaseBranch, merge.*, gh 환경) | issue-common, gh-setup |
| 저장소 설정 | `<main checkout>/.issue/settings.json` (git.baseBranch, merge.noCi) | issue-common, issue-merge-ci |
| 이슈 작업 캐시 | `.issue/<n>/{issue.json, issue.md, plan.md, images/}` (git 무시) | issue-start `fetch` |
| merge 작업 공간 | `.issue/merge/{base, .preflight}` 임시 워크트리 | issue-merge |
| 배치 감시 | `<repo>/.issue/watchdog/{status.txt, watchdog.log, DONE}` | issue-watch |

작업 단위 기록(operation journal), lock, 승인 레코드는 저장하는 곳이 없다. 중단된 작업은 다음 실행이 Git·GitHub 실제 상태를 다시 읽어 이어 간다. 예를 들면 `existingWorktreeFor` 로 워크트리를 재사용하고, `evidencePublication` 으로 게시 여부를 확인하고, `prForBranch` 로 PR 이 있는지 본다.

## 실행 모델

1. 사람 또는 오케스트레이터(herdr-orch)가 `/issue-start #N` 같은 스킬을 연다.
2. 에이전트가 SKILL.md 의 순서대로 `node <skill>/scripts/<skill>.mjs <하위 명령>` 을 부른다. 하위 명령은 KEY=VALUE 줄이나 JSON 을 내고, exit code 로 다음 분기를 정한다.
3. 커밋, push, PR 생성, 이슈 코멘트 같은 일부 단계는 스크립트가 아니라 SKILL.md 의 셸 지시로 실행된다.
4. phase API(`<skill>.mjs phase --request <json>`)는 같은 절차를 자동 오케스트레이터가 판정받는 경로다. phase 는 git·gh 를 실행하지 않는다. 예외는 issue-merge phase 의 경로 검증용 `git rev-parse`, `git worktree list` 다. phase 는 다음 효과를 제안하고, 실행은 호출자가 하위 명령으로 한다.

## 0.3.11~0.3.15 에서 달라진 구조

0.4.0 설계 문서는 2026-11-30 01시(KST) 기준으로 작성됐다. 그 뒤 들어온 변경은 구조를 새로 만들지 않았다. 기존 계층 위에 판정 규칙과 설정 키를 얹은 것이다. 계약 단위 목록과 코드 위치는 [02 계약](02-existing-contract-inventory.md) 7절에 있다.

| 영역 | 변경 | 어느 계층에 얹혔나 |
| --- | --- | --- |
| merge 승인 | 후보 전체 일괄 승인 1회(#184), `merge.autoProceed` 로 위험 낮은 정리·해소 push 무확인 진행(#185, #191), 자동 정리를 dry-run 판정·HEAD 에 묶고 `remote-idempotent` 효과 분류 추가(#253) | Control Plane 의 phase 판정(`issue-merge-phase.mjs`)과 사용자 설정 |
| CI 판정 | check 0개 PR 을 `merge.noCi` 로 판정하는 `ciGate`(#186), merge-analyst 출력에 반영(#193) | issue-merge `ci` 하위 명령과 저장소 설정 |
| attribution | 커밋·리포트·PR·merge·코멘트의 attribution 줄 차단과 제거, 기존 글 정리 명령(#187, #201) | Evidence Governance(`issue-media.mjs`)와 각 실행 명령의 사전 검사 |
| 관측·런타임 | issue-watch watchdog(#233, #239), herdr-orch 배치 시작 시 감시 tab(#234), issue-create 의 herdr 안 바로 착수와 추적 목록 연동(#235) | Agent Runtime(herdr)과 Observability(`.issue/watchdog/`) |
| cleanup | 로컬 작업 브랜치에 더해 원격 작업 브랜치도 안전 조건에서 삭제(#237, #238, #244) | issue-merge `cleanup` 실행 명령 |

이 변경들 덕분에 사람이 확인하는 횟수는 줄었다. 대신 승인·설정·원격 삭제에 걸린 판정이 늘었다. 그 판정의 대부분은 phase 안에만 있고 실행 명령과 묶여 있지 않다. 이것이 [07 D](07-gap-analysis.md#d-phase-guard와-execution-boundary) 와 [09 R-28](09-risk-register.md) 의 근거다.

## 공통 모듈 배포 방식

스킬끼리 import 하지 않고 각자 설치될 수 있도록 공통 모듈을 복제한다(`issue-common.mjs:1-12` 머리 주석). 복제 파일은 8종이고 지금은 사본이 모두 같다. 정본 파일이나 동기화 스크립트는 없다. 검사 범위는 [07 C](07-gap-analysis.md#c-shared-module-drift) 에 있다. `issue-version.mjs:7` 이 `../../issue-create/scripts/issue-media.mjs` 를 import 하는 것이 유일한 예외다.

## 외부 의존

| 도구 | 이 환경 버전 | 필수 여부 | 쓰는 스킬 |
| --- | --- | --- | --- |
| git | 2.43.0 | 필수 | 전부 |
| Node.js | v24.22.1 | 필수 | 전부 |
| gh | 2.102.0 | 필수(GitHub) | issue-*, herdr-orch, issue-watch, convention |
| gh-attach 확장 | 확인하지 않음 | 비공개 저장소 증거에만 필요 | issue-start/issue-end `evidence-urls` |
| ocr (open-code-review) | v1.14.5 | 선택(없으면 리뷰 skip) | issue-review |
| herdr | 0.9.3 | herdr-orch, issue-watch 에만 필요 | herdr-orch, issue-watch |
| python3 | 3.14.7 | herdr-orch 에만 필요 | `merge-candidates.py`, `codex-usage.py` |
| Playwright, sharp | 확인하지 않음 | 프론트엔드 증거 캡처에만 필요 | `capture.mjs` |
| ajv | 저장소 사본에는 설치되어 있고, 워크트리와 설치된 플러그인에는 없음 | 선택처럼 동작(fail-open) | `tools/issue-ontology` |
| Worktrunk (`wt`) | 설치 안 됨 | 0.4.0 에서 선택 Provider 로 도입 예정 | 없음 |
