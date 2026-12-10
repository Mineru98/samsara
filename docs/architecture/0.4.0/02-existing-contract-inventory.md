# 02. Existing Contract Inventory

0.4.0 변경이 깨뜨리면 안 되는 기존 계약을 모았다. 각 행의 "분류" 는 설계 3장의 분류다. `intentional-contract` 는 의도된 계약, `implementation-detail` 은 구현 세부, `undocumented-behavior` 는 문서화되지 않은 동작, `existing-defect` 는 기존 결함이다. 줄 번호는 `main` `58c9350` 기준이다(코드 마지막 변경 `d874fe8`, #253). 처음 분석한 `c76d83a`(v0.3.15) 이후 바뀐 코드는 #253 하나다.

## 1. 하위 명령과 출력 계약

| 스킬 | 진입 | 하위 명령 | 출력 | exit code |
| --- | --- | --- | --- | --- |
| issue-create | `scripts/issue-create.mjs` | mode, gate, search, labels, create, unlabeled, label, ensure-label, status, version-label | KEY=VALUE (`MODE`, `VERDICT`, `MATCH_NUMBERS`, `ISSUE_NUMBER`, `ISSUE_URL`, `VERSION_LABEL`, `NEXT`, `STATUS_FAILED=1`) | 2 라벨·중복 검토 누락, ontology 실패, 잘못된 bump / 4 Jira 인증 / 1 생성 실패 |
| issue-start | `scripts/issue-start.mjs` | fetch, worktree, guard, evidence-init, evidence-commit, evidence-mirror, evidence-urls, report-check, migrate, sync-base, status, base, environment(#211), phase | KEY=VALUE (`SUGGESTED_PREFIX`, `ISSUE_DIR`, `IMAGE_FILES`, `WORKTREE_PATH`, `WORKTREE_DISPLAY`, `BRANCH`, `BASE`, `SOURCE`, `DETECTED_AT`, `BASE_PATHS_MISSING`, `BASE_CANDIDATE`, `WORKTREE_LAYOUT_UNSET`, `STATUS`. #210 부터 `git.provider` 가 native 가 아니면 `PROVIDER`, `PROVIDER_HOLD`. #211 부터 `git.worktrunk.autoSetup` 이 켜져 있거나 `environment` 를 부르면 `CACHE`, `HOOK`, `ENVIRONMENT`, `ENVIRONMENT_PORT`, `ENVIRONMENT_HOLD`, `BEFORE_GATE`, `APPROVED_HOOK`, `APPROVED_CACHE`, `REMOVED`. #351 부터 `REVOKED_HOOK`, `REVOKED_CACHE`). 나머지는 JSON | 2 layout 미정·ontology 실패·status 실패 / 3 guard 실패 / 4 트래커 인증 / 5 영향 경로 없음·report-check 형식 오류 / 6 수동 업로드 필요 / 7 재조정 보류(#205) / 8 Provider 보류(#210) / 9 환경 준비 보류(#211, `ENVIRONMENT_HOLD`·`BEFORE_GATE`. 기능을 켠 저장소만) / 1 `fail()` |
| issue-review | `scripts/issue-review.mjs` | target, record, skip, check | KEY=VALUE (`BASE`, `MERGE_BASE`, `REVIEW_TARGET`, `OCR`, `STATUS`, `REVIEWED_SHA`, `FINDINGS`, `BLOCKING`). 실행별 `record`의 finding 검증 실패는 stdout에 `REVIEW_RECORD_ERROR=<사유>` | 0 성공 / 2 인자·입력 오류 / 3 `record`: finding 위치의 Git 조회 실패(`git_lookup_failed`) 또는 시간 초과(`git_timeout`), `check`: 리뷰 없음·손상·불완전 / 4 리뷰 뒤 코드 변경 |
| issue-end | `scripts/issue-end.mjs` | context, init, commit, mirror, urls, report-check, pr-body-check, ontology-guard, sync-base, status, pure-tree, phase | 대부분 JSON | 5·6 report-check / 2 ontology·status·잘못된 phase 요청 / 3 phase held / 1 알 수 없는 명령 |
| issue-merge | `scripts/issue-merge.mjs` | phase, inventory, base-tree, plan-dir, preflight, resolve, resolver(runner, ladder, run), ci, merge, close, unblocked, status, cleanup | JSON | 1 preflight 충돌·resolve 진행 중·merge 실패 / 2 unblocked 조회 실패 / phase 0·2·3. 되돌리기 어려운 명령은 `ALLOWED_OPTIONS`(`:791-805`) 밖의 옵션을 받으면 exit 1 |
| issue-version | `scripts/issue-version.mjs` | current, plan, bump, set, notes, pr, release | KEY=VALUE (`NEXT_VERSION`, `VERSION_DRIFT`, `RELEASE_READY`, `PR_URL`, `RELEASE_TAG`, `RELEASE_ROLLED_BACK`) | 3 git·상태 오류 / 2 인자 오류 |
| gh-setup | `scripts/gh-env.sh` → node/python 구현, 폴백 sh/ps1 | detect, status, plan, install, login, config get/set | KEY=VALUE (`PLAN_STEPS`, `AUTO_STEPS`, `NEEDS_SUDO`, `INSTALLED`) | - |
| github-issue-pr-convention | `scripts/convention.mjs` | 단일 (`--flavor`, `--cwd`) | JSON, `CLAUDE.local.md`/`AGENTS.local.md` 블록 | - |
| herdr-orch | `scripts/*.sh`, `merge-candidates.py`, `codex-usage.py` | 스크립트별 | `merge-candidates.py` 는 rows JSON(`verdict` MERGE/HOLD/EXCLUDE) | `start-tab.sh` 0 working / 2 신뢰·훅·업데이트 화면 / 3 시작 안 됨 |
| issue-watch | `scripts/watchdog.sh` | 단일 루프 | `.issue/watchdog/{status.txt, watchdog.log, DONE}` | 0 완료 / 2 경로 오류 |

분류: intentional-contract. SKILL.md 가 이 키와 exit code 로 분기한다. 0.4.0 Provider 추출(#199)은 `WORKTREE_PATH`, `WORKTREE_DISPLAY`, `BRANCH`, exit 2/5 를 그대로 유지해야 한다.

## 2. 이름·경로 규칙

| 계약 | 정의 위치 | 분류 | 비고 |
| --- | --- | --- | --- |
| 브랜치 `<prefix>/<n>-<slug>`, prefix 는 라벨에서 추론 | `prefixFromLabels`, `LABEL_PREFIX` (`issue-common.mjs:56-61, 445-452`), `references/worktree.md` | intentional-contract | issue-end·issue-merge 가 브랜치 이름으로 이슈 번호를 역추론한다 |
| 이슈 번호 추론 | `inferIssue` (`issue-common.mjs:543-547`) | intentional-contract | `guard` (`issue-start.mjs:447`)와 `merge-candidates.py:19` 의 정규식이 다르다. existing-defect |
| 워크트리 layout `sibling` = `<repo 부모>/<repo>-issue-<n>`, `children` = `<repo>/.issue/worktrees/<n>-<slug>` | `resolveWorktreePath` (`issue-common.mjs:809-818`) | intentional-contract | `nested` 값은 알 수 없는 값으로 처리하고 다시 묻는다 |
| 증거 경로 `.issue/<n>/evidence/{before,after,comment.md,review.json}` | `issue-common.mjs` `evidenceDir`, `.gitignore` 블록 | intentional-contract | `.issue/**` 무시, `evidence/**` 만 예외 |
| 증거 폴백 브랜치 `evidence/issue-<n>` | `mirrorEvidence` (`issue-common.mjs:875-884`) | intentional-contract | 어느 단계에서도 지우지 않는다 |
| 프로젝트 설정 위치는 주 체크아웃 | `projectSettingsRoot` (`issue-common.mjs:727-731`) | intentional-contract | issue-review(common dir 기준)와 issue-version(toplevel 기준)은 위치를 다르게 계산한다 |
| 기본 브랜치 판별 순서 `--base` → 저장소 기록 → origin/HEAD → main → master → 사용자 기본값 → `main` | `detectBase` (`issue-common.mjs:274-298`) | intentional-contract | 판별 결과를 기록하는 부작용이 있다(07 B) |

## 3. Phase 계약과 번들

| 파일 | 식별자 | 고정하는 것 |
| --- | --- | --- |
| `skills/issue-start/contracts/issue-start-phase-api-v1.json` | `issue-start-phase-api-v1`, `issue-phase/v1` | 요청 13종(intake…handback), checkpoint(owner=issue-start), state·input·effectResult 키 |
| `skills/issue-end/contracts/issue-end-phase-api-v1.json` | `issue-end-phase-api-v1` | phase 11개, 효과, 승인 경계(branch-push, tracker-comment, review-approval, pr-create), `uncertainPrOutcome: reconcile-only` |
| `skills/issue-merge/contracts/issue-merge-phase-api-v1.json` | `issue-merge-phase-api-v1` | merge phase 9종과 `data` 허용 키 |
| `schemas/issue-phase/phase-envelope-v1.schema.json` | `issue-phase-api-v1` | 응답 envelope(ok, data, observedFacts, proposedEffect, handback, error), phaseId 33종 |
| `schemas/issue-phase/phase-protocol-v1.json` | `issue-phase/v1` | RFC 8785 정규화, exit 0 완료·1 내부 오류·2 잘못된 요청·3 held, 효과 분류 4종(`local-idempotent`, `remote-idempotent`, `approval-required`, `uncertain-non-idempotent`. `remote-idempotent` 는 #253 에서 추가), checkpoint 소유권, handback 규칙 |
| `schemas/issue-phase/capability-bundle-v1.schema.json` | `issue-phase-capability-bundle-v1` | `repositoryOrigin` 고정, mirrors 2개(claude, codex), phases 33개 |
| `contracts/issue-phase-capability-bundle-v1.json` (3사본, 동일) | 생성물 | phase 33개의 invocation·effects·approvalClasses, closure 43개 파일 sha256 |
| `scripts/build-phase-capability-bundle.mjs --check` | - | 번들 세 사본이 같은지, closure 가 최신인지. 기준선 exit 0 |

분류: intentional-contract. 0.4.0 은 이 계약을 유지하거나 버전을 올려야 한다(설계 32.1 "기존 Phase Contract 유지", "기존 Capability Bundle 검증 통과").

## 4. Ontology 계약

| 스키마 | 요구하는 observed 사실 |
| --- | --- |
| `tools/issue-ontology/schemas/actions/create.schema.json` | gitRepo, trackerAuth |
| `start.schema.json` | gitRepo, trackerAuth, issueExists, trackerStateOpen, readyChecked (true 면 ready 도 true) |
| `end.schema.json`, `merge.schema.json` | issueExists, evidenceComplete 포함 |

실행 계약: `gateAction` 은 Ajv 나 island 를 찾지 못하면 `{ok:true, skipped:true}` 를 돌려준다(`issue-ontology.mjs:40-63`). 분류: undocumented-behavior. 사용자 입장에서는 security-risk 다. 설치된 플러그인 v0.3.15 에서 실측했다([07 D](07-gap-analysis.md#d-phase-guard와-execution-boundary)).

## 5. 증거·리뷰·merge 거버넌스 계약

| 계약 | 정의 위치 | 분류 |
| --- | --- | --- |
| before 캡처는 워크트리 생성 직후, 파일 수정 전 | issue-start SKILL.md hard-rules, phase `BEFORE_REQUIRED` (`issue-start-phase.mjs:428-459`) | intentional-contract |
| 구현 커밋은 `guard` 통과 시에만 확인 없이 한다. `.issue` 는 제외(`':!.issue'`) | issue-start SKILL.md 8단계, `cmdGuard` (`issue-start.mjs:439-474`) | intentional-contract |
| 커밋 메시지에 자동 종료 문구(`Closes #N` 등)와 attribution 줄 금지 | `cmdGuard`, `findClosingKeywords`, `findAttribution` | intentional-contract |
| 리포트 기계 검사(`report-check`) 실패 시 게시 금지. 이미지 링크 형식, attribution | `validateEvidenceReport` (`issue-media.mjs`) | intentional-contract |
| `reviewedSha` = `.issue` 밖 마지막 커밋. 증거만 바꾼 커밋은 리뷰를 낡게 만들지 않는다 | `issue-review.mjs:23, 75-77`, `issue-review.test.mjs:53` | intentional-contract |
| merge 는 `--match-head-commit` 으로 head 를 고정하고 `--delete-branch` 를 쓰지 않는다 | `issue-merge.mjs:587`, `issue-tracker.mjs:110-116` | intentional-contract |
| 이슈 종료는 통합 검증 뒤 issue-merge 가 한다 | issue-start/issue-merge SKILL.md, `references/verify-and-close.md` | intentional-contract (스크립트로 강제하지 않음) |
| cleanup 은 `evidence/issue-*` 를 남기고, 증거 URL 이 참조하는 원격 브랜치를 남긴다 | `issue-merge.mjs:672-697, 745` | intentional-contract |
| cleanup 전 dry-run 으로 `askReasons` 확인 | `references/verify-and-close.md:255-266` | intentional-contract (문서로만 강제) |
| 상태 라벨 전이 `status:open → plan → in-process → review → close` | `resolveStatus`, `setTrackerStatus` | intentional-contract |
| `issue-create` direct 모드(`issue.createMode: direct`)와 저장소 성숙도 판정 | issue-create SKILL.md, `issue-create.mjs` `mode`, `gate` | intentional-contract |
| 리뷰 skip 정책 (ocr 미설치, 리뷰 대상 0개) | `issue-review.mjs` `skip`, issue-start SKILL.md 8.5단계 | intentional-contract |

## 6. 배포 계약

| 계약 | 근거 | 분류 |
| --- | --- | --- |
| 버전이 박힌 곳 8곳(`VERSION`, 매니페스트 4개, ontology `package.json`, `package-lock.json` 2곳)이 같아야 한다 | `issue-version.mjs` `VERSION_SOURCES` | intentional-contract |
| 스킬은 자기 `scripts/` 만 import 한다 | `issue-common.mjs:1-12` | intentional-contract. `issue-version.mjs:7` 이 위반한다(existing-defect) |
| Claude 는 `.md` 에이전트, Codex 는 `.toml` 에이전트 | `.claude-plugin/plugin.json`, `agents/*.toml` | intentional-contract. `yamato-merge-resolver.toml` 에 `model` 이 없다 |
| 저장소 루트에 `package.json` 이 없다. 테스트는 파일 단위 `node --test` | 저장소 구조 | implementation-detail |
| CI 워크플로가 없다(`.github/` 없음) | 저장소 구조 | implementation-detail. drift·번들 검사가 수동이다 |

## 7. 0.3.11~0.3.15 에서 들어온 계약

0.4.0 설계 문서와 첫 이슈 묶음은 2026-11-30 01시(KST) 기준으로 작성됐다. 그 뒤 0.3.11~0.3.15 에 아래 계약이 들어왔다. #251(c98a207)과 #253(d874fe8)은 v0.3.15 릴리즈 뒤 `main` 에 들어온 커밋이라 다음 릴리즈에 포함된다. 모두 분석 기준 커밋에 포함돼 있고(`git merge-base --is-ancestor` 로 PR 커밋을 확인), 0.4.0 변경이 보존해야 할 intentional-contract 다. 0.4.0 쪽 수용 이슈는 #256, #257, #259 다([12 Backlog](12-backlog.md)).

| 계약 | 이슈 → PR | 코드 위치 | 현재 동작 | 0.4.0 수용 |
| --- | --- | --- | --- | --- |
| merge 일괄 승인 | #184 → #189. herdr-orch 문서는 #190 → #225, #229 → #251 | `issue-merge-phase.mjs:455` (`MERGE_APPROVAL_REQUIRED`), `:570`. 테스트 `issue-merge-phase-ci.test.mjs:41` "one approval result can authorize multiple PR heads and leave others blocked" | issue-merge 6단계 merge 승인을 후보 전체에 대해 한 번 받는다. 승인 결과 하나가 여러 PR head 를 허가하고, 승인 뒤 head 가 바뀐 PR 은 막힌다 | #259 (승인 레코드 #206) |
| `merge.autoProceed` | #185 → #192, #191 → #228 | 사용자 설정 `~/.issue/settings.json` `merge.autoProceed`. `autoProceed()` (`issue-merge.mjs:664`), `cleanupFacts` 의 `askReasons` (`:711`), phase resolve-review (`issue-merge-phase.mjs:415`), close-cleanup (`:607`) | 위험이 낮은 정리와 critic PASS 해소 push 는 묻지 않고 진행한 뒤 보고한다. phase 도 같은 조건이면 승인 없이 효과를 제안한다 | #259 (설정 #204, 승인 #206). 묻지 않는 진행도 실행 경계의 승인 레코드·dry-run 재판정을 거친다 |
| 자동 정리를 dry-run 판정과 HEAD 에 묶기, `remote-idempotent` 효과 분류 | #230 → #253 | `cleanupVerdictMatches` (`issue-merge-phase.mjs:287`), `cleanupFacts` 의 `headSha` (`issue-merge.mjs:706-707`), `EFFECT_CLASSIFICATIONS` (`issue-phase-contract.mjs:38`) | phase 의 자동 cleanup 은 `cleanup --dry-run` 이 같은 워크트리·같은 HEAD 에서 `auto: true` 를 낸 경우에만 제안된다. 원격 브랜치 삭제가 걸린 효과는 `remote-idempotent` 로 분류한다 | #256 |
| `merge.noCi` 와 `ciGate` | #186 → #200, #193 → #226 | 저장소 설정 `<main checkout>/.issue/settings.json` `merge.noCi`. `ciGate` (`issue-merge-ci.mjs:21-27`), `readNoCi` (`:29`), `ci` 하위 명령 (`issue-merge.mjs:815`). merge-analyst 출력 형식(`agents/shikamaru-merge-analyst.toml`) | check 가 0개인 PR 은 `noCi === true` 면 검사 없음으로 통과하고, `false` 면 hold, 설정이 없으면 묻는다 | #259 (설정 #204, 원격 merge #216). 후보 판정·guard 도 `ciGate` 하나를 쓰고 조회 실패는 보류다 |
| attribution 금지 | #187 → #197, #201 → #227 | `findAttribution`/`stripAttribution` (`issue-media.mjs:359, 394`), `guard` `noAttribution`, `report-check`, `cmdMerge` (`issue-merge.mjs:614-617`), `cmdClose` (`:627-630`), `issue-create/scripts/attribution-cleanup.mjs`. 테스트 `scripts/attribution.test.mjs` | 커밋 메시지, 리포트, PR 제목·본문, merge 커밋 메시지, 이슈 코멘트의 attribution 줄을 막거나 지운다. 기존 글은 정리 명령으로 찾는다 | #259 (guard #206). Journal·승인 레코드·0.4.0 문서·릴리즈 노트 출력에도 적용 |
| issue-watch watchdog | #233 → #236, #239 → #246 | `skills/issue-watch/scripts/watchdog.sh` (359줄), 상태 `<repo>/.issue/watchdog/` | 30초마다 herdr 에이전트·이슈·PR·체크·릴리즈를 확인해 오케스트레이터를 깨우거나 교체한다. 없는 이슈 번호는 not found 로 표시하고 완료 판정에서 뺀다 | #257 (상태 조회 #217, scheduler #215, lock #202) |
| herdr 착수 연동 | #234 → #241, #235 → #242 | `skills/herdr-orch/scripts/watch-tab.sh` (27줄), `watchdog.sh` 추적 목록 | herdr-orch 배치 시작 시 감시 tab 을 띄운다. issue-create 가 herdr 안에서 바로 착수하면 새 tab 을 열고 watchdog 추적 목록에 이슈를 넣는다 | #257 |
| cleanup 의 원격 작업 브랜치 삭제 (로컬 `git branch -d` 는 v0.3.10 이전부터 있음) | #237 → #240, #238 → #245, #244 → #248 | `cmdCleanup` (`issue-merge.mjs:731-776`), `remoteBranchFacts` (`:672-697`) | 워크트리를 지운 뒤 로컬 브랜치를 `git branch -d` 로 지운다(브랜치 이름은 `--branch` 가 없으면 워크트리에서 읽음, #244). 원격 작업 브랜치는 PR MERGED, 증거 URL 참조 없음(브랜치명 뒤 마침표 경계 포함, #244), 원격 HEAD 일치를 모두 만족할 때 `--force-with-lease` 로 지운다 | #256 (cleanup #208, Provider 제거 #210, force push 거버넌스 #212) |

