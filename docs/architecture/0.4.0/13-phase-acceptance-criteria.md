# 13. Phase별 Acceptance Criteria

설계 27장의 Phase Gate 와 32장의 DoD 를 현재 저장소에서 확인할 수 있는 조건으로 바꿨다. 각 조건에는 확인 방법을 붙였다. 조건을 판단하는 기준선은 [08 Baseline](08-baseline-test-report.md) 이다. 테스트 212건, `check-shared.sh` exit 0, `build-phase-capability-bundle.mjs --check` exit 0 이다. Phase 와 이슈의 대응은 [12 Backlog](12-backlog.md) 를 따른다.

## 모든 Phase 공통 (설계 32.4)

| 조건 | 확인 방법 |
| --- | --- |
| 기준선 회귀 없음 | 08 의 러너(`.issue/194/evidence/after/baseline.sh`)를 다시 돌려 파일별 exit 0. ontology 테스트는 `ajv` 를 설치한 상태에서 7/7 |
| 계약 유지 | [02 계약](02-existing-contract-inventory.md) 1절의 stdout 키·exit code 가 바뀌지 않았다. 바꿨다면 ADR 과 SKILL.md 를 함께 고쳤다 |
| 번들·drift | `node scripts/build-phase-capability-bundle.mjs --check` exit 0, `sh scripts/check-shared.sh` exit 0 |
| 기록 | 변경 파일, 변경 이유, 실행한 테스트 명령과 결과, 확인된 위험, 미검증 항목을 이슈 리포트(`comment.md`)에 적었다 |
| 호환·이관 | 기존 `~/.issue/settings.json`, `.issue/settings.json` 을 가진 환경에서 동작한다. 이관이 필요하면 이관 경로와 되돌리기 방법을 적었다 |
| 복구 | 변경이 원격 상태를 바꾸면 중간 실패 시 재실행으로 같은 상태에 수렴하는지 확인했다 |
| 문서 | 사용자에게 보이는 동작이 바뀌면 해당 SKILL.md, references 를 고쳤다 |
| 복잡도 | 새 추상화마다 실제 구현이 둘 이상이거나 실제 문제를 해결한다는 근거가 있다(설계 5.6) |

## Phase 0 Architecture Discovery (#194)

| 조건 | 확인 방법 | 상태 |
| --- | --- | --- |
| 7.6 산출물 13종이 `docs/architecture/0.4.0/` 에 있다 | [README](README.md) 의 산출물 표 | 이 문서 묶음 |
| 7.3 A~H 각각에 구현 파일, 함수, 현재 계약, 분류, 검증 방법이 있다 | [07](07-gap-analysis.md) A~H 표 | 이 문서 묶음 |
| 기준선 테스트를 실제로 돌리고 명령, exit code, 미실행을 적었다 | [08](08-baseline-test-report.md) | 이 문서 묶음 |
| 백로그 의존 관계에 cycle 이 없다 | `node .issue/194/evidence/after/backlog-dag-check.mjs docs/architecture/0.4.0/12-backlog.md` exit 0 | 이 문서 묶음 |
| 코드·설정·원격 상태를 바꾸지 않았다 | `git diff --name-only origin/main...HEAD` 가 `docs/architecture/0.4.0/` 와 `.issue/194/evidence/` 만 보인다 | 이 문서 묶음 |

## Phase 1A Native Git Foundation (#195, #196, #198, #199, #260)

Gate: Worktrunk 없이 기존 SAMSARA 가 정상 동작한다.

| 조건 | 확인 방법 | 관련 |
| --- | --- | --- |
| 공통 모듈 8종 전체를 drift 검사한다 | 한 사본의 1-465줄 구역에 한 줄을 넣으면 검사가 실패하는 테스트, `issue-tracker.mjs` 사본 변조 테스트 | #196, 07 C |
| 스킬 하나만 설치해도 동작한다 | 각 스킬 디렉터리만 복사한 임시 폴더에서 `node <skill>.mjs --help` 또는 대표 하위 명령 실행. `issue-version.mjs:7` 의 스킬 간 import 제거 | #196, R-27 |
| dry-run 이 아무 파일도 바꾸지 않는다 | 07 B 의 다섯 시나리오에서 `git status --porcelain --ignored`, HOME 파일 목록이 실행 전후로 같다 | #198, R-09 |
| dry-run 계획과 실제 실행이 같다 | 같은 입력으로 `planWorktree()` 결과와 실제 생성 결과(경로, 브랜치, 생성 모드)를 비교하는 테스트 | #199 |
| Native Provider 가 기존 계약을 지킨다 | `WORKTREE_PATH`, `WORKTREE_DISPLAY`, `BRANCH`, exit 2/5 를 고정하는 회귀 테스트 통과. `issue-start-base.test.mjs` 8건 통과 | #199, R-20 |
| 이슈 번호 추론 정규식이 하나다 | `guard`, `inferIssue`, `merge-candidates.py` 가 같은 브랜치 목록에서 같은 결과를 낸다(07 7.2 반례 `worktree-cc-20260726-044434` 포함) | #260, R-13 |
| 필수 CLI 점검이 버전과 누락을 보고한다 | git, node, gh 가 없거나 낮은 버전일 때 점검 결과가 실패를 보고한다 | #195 |

## Phase 1B Safe Execution Foundation (#202, #203, #204, #205, #206, #261, #262)

Gate: 부분 실행 실패, 중복 실행, 프로세스 중단에서 사용자 데이터가 보존된다.

| 조건 | 확인 방법 | 관련 |
| --- | --- | --- |
| 같은 이슈에 대한 동시 `worktree` 실행 중 하나만 진행된다 | 두 프로세스를 동시에 띄우는 테스트 | #202, ADR-007 |
| 설정 쓰기가 원자적이고 중첩 키를 보존한다 | 병렬 쓰기 N회 뒤 모든 키가 남는다. 쓰기 도중 읽어도 잘린 JSON 이 보이지 않는다. `gh-env.sh` 폴백 뒤에도 `worktree.layout` 이 남는다 | #204, R-07, R-08 |
| 저장소 설정 위치가 한 방식으로 계산된다 | 주 체크아웃, 링크된 워크트리, 하위 디렉터리에서 같은 경로가 나온다 | #204, ADR-006, R-14 |
| journal 이 작업 의도와 단계를 기록하고 정본을 대신하지 않는다 | journal 을 지워도 재실행이 같은 결과를 낸다 | #203, ADR-005 |
| 중단된 작업이 재조정된다 | `worktree`, `evidence-mirror --push`, `close`, `cleanup` 중간에 프로세스를 죽이고 재실행하면 같은 최종 상태가 된다. 라벨만 `status:close` 인 열린 이슈를 재조정이 잡는다 | #205, R-16 |
| 실행 명령이 실행 시점에 승인과 상태를 재검증한다 | phase 없이 `merge`, `close`, `cleanup`, `resolve --push` 를 직접 호출하면 held 된다. 승인 뒤 head 가 바뀌면 held 된다 | #206, R-02, ADR-008 |
| ontology guard 가 꺼져 있으면 그 사실이 드러난다 | `ajv` 없이 `gateAction` 을 부르면 실패하거나 skip 사실이 출력과 phase observedFacts 에 나온다. 설치된 플러그인에 검증기가 포함된다 | #261, #206, R-01 |
| 설정 스키마와 우선순위가 정해진다 | provider mode(`native`/`worktrunk`/`auto`) 와 0.3.x 설정 키(`merge.autoProceed`, `merge.noCi`)가 같은 스키마로 검증되고 기존 파일이 그대로 읽힌다 | #262 |

## Phase 1C Worktrunk Integration (#207, #208, #210, #263)

Gate: Native/Worktrunk Provider 가 기존 SAMSARA 계약을 똑같이 만족한다.

| 조건 | 확인 방법 | 관련 |
| --- | --- | --- |
| capability 판정이 실제 CLI 로 최소 지원 버전을 확정한다 | `wt --version`, `wt switch --format json`, `wt remove --no-delete-branch --foreground --format json` 을 임시 저장소에서 실행한 결과를 증거로 남긴다 | #207, [04](04-worktrunk-capability-matrix.md) |
| Provider 계약 테스트가 native·worktrunk 에서 같은 기대값으로 통과한다 | 생성, 재사용, 조회, 브랜치 보존 제거 | #210, ADR-002 |
| 판정 실패 시 native 로 되돌아가고 그 사실을 출력한다(`git.provider=auto`. `worktrunk` 는 HOLD, exit 8) | `wt` 없는 PATH, 플래그 없는 가짜 `wt` | #210, ADR-010 |
| 실행 뒤 postcondition 을 git 으로 다시 확인한다 | `wt remove` 반환 직후 `git worktree list --porcelain` 으로 제거를 확인한다 | #210, R-23 |
| cleanup 이 실제 실행 전에 `cleanupFacts` 를 다시 평가하고 증거를 보존한다 | 열린 이슈, 현재 워크트리, SHA URL 참조에서 실제 cleanup 이 멈춘다. `evidence/issue-*` 는 남는다 | #208, R-05, R-06 |
| Worktrunk 가 없어도 Phase 1A 조건이 그대로 통과한다 | Phase 1A 표 재실행 | ADR-001 |
| 병렬 워크트리 10개와 중단 복구를 통합 검증한다(설계 32.1) | 같은 저장소에서 워크트리 10개를 동시에 만들고 지운다. 중간 종료 뒤 재조정이 같은 상태로 수렴한다. `node --test scripts/parallel-worktree-recovery.test.mjs` (native 5라운드 통과, worktrunk 는 `wt` 가 없으면 not-run). 결과는 [16 T 상태 보고서](16-test-status-report.md) | #263, ADR-005·#202 Lock 계약, R-29 |

## Phase 2 Workflow Intelligence (#209, #211~#217, #256, #257, #259)

Gate: 기존 거버넌스를 우회하지 않으며 실제 운영 효용이 확인된다.

| 조건 | 확인 방법 | 관련 |
| --- | --- | --- |
| 커밋 전 범위 대조와 secret 검사가 결과를 확정·추정·미검사로 구분한다 | 이슈 영향 범위 밖 파일, 알려진 secret 패턴을 넣은 커밋에서 보고가 나온다 | #209 |
| 환경 setup 은 승인된 것만 실행하고, 완료·소스 트리 무결성을 확인한 뒤에야 before 캡처가 열린다(설계 15.4. #211 에서 "before 캡처 뒤에 돈다" 를 바로잡음, ADR-011) | `--no-hooks` 기본, 승인 기록 없는 setup 은 실행하지 않는다(`HOOK_NOT_APPROVED`). 실행 중·실패면 `capture.mjs` 가 `BEFORE_BLOCKED` | #211, ADR-011, R-24, [15](15-environment-trust-boundary.md) |
| history rewrite 를 감지하고 force push 를 막거나 승인받는다 | rebase 뒤 push 시도가 held 된다 | #212 |
| review·evidence·approval 이 변경 유형별로 무효화된다 | 코드 커밋은 리뷰를 무효화하고, 증거 커밋은 무효화하지 않는다. merge 단계가 `issue-review check` 결과를 본다 | #213, ADR-009, R-11 |
| 충돌 보고가 확정과 추정을 구분한다 | resolver 출력 스키마 테스트 | #214 |
| merge 후보 판정이 조회 실패를 HOLD 로 보낸다 | 실패 stub 테스트에서 MERGE 가 나오지 않는다. 판정 규칙이 한 곳에 있다 | #215, R-03, R-04 |
| 원격 merge 경쟁을 재검증하고 자동 종료 문구를 막는다 | 승인 뒤 base 가 바뀌면 held. squash 메시지에 `Closes #N` 이 없다 | #216 |
| 작업·lock·복구 상태를 조회할 수 있다 | `doctor` 가 남은 lock, 중단된 journal, 라벨·state 불일치를 보고한다 | #217 |
| cleanup 의 로컬·원격 작업 브랜치 삭제 계약이 Provider 제거와 cleanup 검증에 통합된다 | `issue-merge-cleanup.test.mjs` 13건 유지. native·worktrunk Provider 양쪽에서 원격 삭제 조건(`remoteBranchFacts`)과 증거 URL 보호가 같다. 직접 실행도 dry-run 판정을 다시 평가한다 | #256, R-05 |
| watchdog·herdr 착수 연동이 상태 조회·scheduler·lock 과 같은 상태를 읽는다 | `watchdog.test.mjs` 8건 유지. watchdog 의 진척 판정과 `doctor`·scheduler 의 상태가 같은 이슈 집합에서 일치한다 | #257 |
| 일괄 승인·`merge.autoProceed`·`merge.noCi`·attribution 계약이 guard·승인 레코드·설정 저장 뒤에도 유지된다 | `issue-merge-phase-ci.test.mjs` 8건, `issue-merge-phase-auto.test.mjs` 10건, `issue-merge-ci.test.mjs` 5건, `scripts/attribution.test.mjs` 9건 유지. 원자적 설정 저장 뒤에도 `merge.autoProceed`, `merge.noCi` 가 남는다 | #259, R-28 |

## Phase 3 Optional Advanced Workflow (#221, #222, #223)

Gate: 실제 사용자 요구와 운영상 필요가 확인된다. 별도 승인 없이는 착수하지 않는다(설계 32.3).

| 조건 | 확인 방법 | 관련 |
| --- | --- | --- |
| 의존 그래프 계산이 순환을 보고한다 | 순환 입력에서 실패. 12 의 검사 도구와 같은 결과 | #221, ADR-012 |
| stacked branch 는 기본 비활성이고 미리보기만 한다 | 설정 없이 실행하면 아무것도 바꾸지 않는다 | #222, ADR-015 |
| 통합 status 가 의존 관계를 포함한다 | 선행 미완료 이슈가 blocked 로 보인다 | #223 |

## Phase 4 Hardening (#218, #219, #220, #264)

| 조건 | 확인 방법 | 관련 |
| --- | --- | --- |
| Worktrunk 도입 효과를 수치로 설명한다 | native 대비 생성·제거 시간, 같은 기계, 반복 측정, 한계 요인 설명(설계 29장). 결과는 [18](18-worktree-benchmark.md) | #218 |
| 0.4.0 이 늘린 복잡도를 점검했다 | 새 모듈·옵션마다 사용처와 삭제 가능성 검토. 정책 중복 제거 확인([10](10-to-be-architecture.md) 마지막 표). 감시 계층과 0.4.0 모듈의 정본 비중복은 [21](21-watch-integration.md) 의 #219 점검 항목 | #219 |
| 사용자 문서와 이관 가이드가 있다 | 설정 위치 변경, provider 설정, 승인 흐름 변경을 문서로 설명 | #220 |
| 배포 형태와 보안을 통합 검증한다(설계 32.1 Security Test) | 스킬 단독 설치, 설치된 플러그인에서 ontology guard 동작, 명령 주입·경로 검사 테스트. `node scripts/verify-distribution.mjs` exit 0, 결과와 T 번호는 [14](14-security-packaging-validation.md) | #264 |
