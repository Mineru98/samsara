# SAMSARA 0.4.0 Architecture Discovery

0.4.0 Git Workflow Infrastructure 고도화에 앞서 현재 저장소를 읽기 전용으로 분석한 결과다(이슈 #194, 설계 요구 문서 7장 Phase 0, GIT-00). 후속 이슈는 범위와 근거를 정할 때 이 문서들을 인용한다.

## 분석 기준 정보

모든 문서는 아래 커밋과 환경을 기준으로 한다. 확인하지 못한 값은 `unknown` 이다.

| 항목 | 값 | 확인 방법 |
| --- | --- | --- |
| Repository URL | https://github.com/Mineru98/samsara | `gh repo view --json url` |
| Default Branch | `main` | `gh repo view --json defaultBranchRef` |
| Commit SHA | `58c9350864219b75b3adfbfc44cc454fbdf11266` (`main`). 코드가 마지막으로 바뀐 커밋은 `d874fe8` (#253) 이다. 처음 분석은 `c76d83a47743eadb9192300bb06791cdf09788d0` (v0.3.15) 에서 했고, 그 뒤 들어온 #251·#253 을 반영해 다시 확인했다 | `git rev-parse origin/main`, `git log c76d83a..origin/main` |
| Release Version | v0.3.15 (2026-11-30 릴리즈, Latest) | `gh release list`, `VERSION` |
| Installed Version | samsara 플러그인 0.3.15 (`~/.claude/plugins/cache/samsara/samsara/0.3.15`) | 캐시 디렉터리 |
| Git | 2.43.0 | `git --version` |
| Node.js | v24.22.1 | `node --version` |
| GitHub CLI | 2.102.0 (2026-09-30) | `gh --version` |
| Worktrunk | 이 기계에는 설치되지 않음(`unknown`). 분석 대상 최신 릴리즈는 v0.83.0 (2026-11-21) | `which wt`, `gh release view -R max-sixty/worktrunk` |
| herdr | 0.9.3 | `herdr --version` |
| open-code-review (`ocr`) | v1.14.5 | `ocr --version` |
| Python | 3.14.7 | `python3 --version` |
| GitButler (참고 대상) | release/0.23.5 (2026-11-20) | `gh release list -R gitbutlerapp/gitbutler` |
| Operating System | Ubuntu 24.04.5 LTS, Linux 7.0.0-1019-nvidia aarch64 | `/etc/os-release`, `uname -srm` |
| License | MIT (`LICENSE`, `.claude-plugin/plugin.json`). GitHub `licenseInfo` 는 빈 값 | 파일, `gh repo view --json licenseInfo` |
| 분석 일자 | 2026-11-30 (UTC) | - |

저장소 개발 브랜치(`main`)는 설치된 릴리즈 v0.3.15 보다 #251(문서), #253(issue-merge phase) 만큼 앞서 있다. 0.3.11~0.3.15 에서 들어온 계약(merge 일괄 승인, `merge.autoProceed`, `merge.noCi`/`ciGate`, attribution 금지, issue-watch watchdog, herdr 착수 연동, cleanup 의 로컬·원격 작업 브랜치 삭제)은 모두 이 기준에 포함되어 있고, [02 계약](02-existing-contract-inventory.md) 7절에 정리했다.

## 산출물 (설계 7.6)

| # | 7.6 산출물 | 문서 |
| --- | --- | --- |
| 1 | AS-IS Architecture | [01-as-is-architecture.md](01-as-is-architecture.md) |
| 2 | Existing Contract Inventory | [02-existing-contract-inventory.md](02-existing-contract-inventory.md) |
| 3 | Git Workflow Execution Map | [03-git-workflow-execution-map.md](03-git-workflow-execution-map.md) |
| 4 | Worktrunk Capability Matrix | [04-worktrunk-capability-matrix.md](04-worktrunk-capability-matrix.md) |
| 5 | GitButler Reference Analysis | [05-gitbutler-reference-analysis.md](05-gitbutler-reference-analysis.md) |
| 6 | License Analysis | [06-license-analysis.md](06-license-analysis.md) |
| 7 | Gap Analysis (7.3 A~H 포함) | [07-gap-analysis.md](07-gap-analysis.md) |
| 8 | Baseline Test Report | [08-baseline-test-report.md](08-baseline-test-report.md) |
| 9 | Risk Register | [09-risk-register.md](09-risk-register.md) |
| 10 | TO-BE Architecture | [10-to-be-architecture.md](10-to-be-architecture.md) |
| 11 | ADR (001~014 검토, 015~017 상태. #219 에서 구현과 대조해 갱신) | [11-adr.md](11-adr.md) |
| 12 | Dependency-aware Backlog | [12-backlog.md](12-backlog.md) |
| 13 | Phase별 Acceptance Criteria | [13-phase-acceptance-criteria.md](13-phase-acceptance-criteria.md) |
| - | Environment Setup Trust Boundary (#211, 설계 15장) | [15-environment-trust-boundary.md](15-environment-trust-boundary.md) |
| 18 | Native Git 대비 Worktrunk 벤치마크 (#218, 설계 29장) | [18-worktree-benchmark.md](18-worktree-benchmark.md), 원본 [benchmark/](benchmark/) |
| 19 | 내부 오류 코드와 exit code 대응표 (#217, 설계 25장) | [19-error-code-map.md](19-error-code-map.md) |
| 20 | 통합 상태 조회 필요성 검토와 도입 결론 (#223, 설계 21장) | [20-unified-status-necessity.md](20-unified-status-necessity.md) |
| 21 | issue-watch 와 0.4.0 상태 조회·scheduler·lock 의 관계 (#257, 설계 5.3·13장·19장·21장) | [21-watch-integration.md](21-watch-integration.md) |
| 22 | 0.4.0 복잡도 점검 (#219, 설계 5.6·22.3·29.4) | [22-complexity-review.md](22-complexity-review.md) |

Phase 4 의 배포·보안 통합 검증 결과(#264, 설계 32.1)는 [14-security-packaging-validation.md](14-security-packaging-validation.md) 에 있다. 설계 26.4 형식의 T01~T70 상태 보고서(#219)는 [16-test-status-report.md](16-test-status-report.md) 에 있다.

설계 33장의 Phase 0 목록에는 "Worktrunk Integration Analysis" 와 "Provider Capability Matrix" 가 따로 있다. 이 묶음에서는 04 하나로 합쳤다.

## 핵심 발견

1. 0.4.0 이 새로 만들 것보다 이미 있는 것을 정리할 것이 많다. 7.3 A~H 중 new-feature 로 분류된 항목은 없다. 워크트리 수명주기는 기능이 모두 있고, 정책과 실행을 나누는 경계만 없다([07 A](07-gap-analysis.md#a-worktree-lifecycle)).
2. 가장 큰 위험은 실행 경계다. 설치된 플러그인 v0.3.15 에서 ontology guard 는 `ajv` 가 없어 꺼진 상태로 동작한다(실측). 실행 하위 명령은 phase 의 승인 검사를 거치지 않는다([09 R-01, R-02](09-risk-register.md)).
3. 기존 테스트 212건은 `ajv` 를 설치하고 git 저장소에서 실행하면 모두 통과한다. 새 워크트리 그대로면 ontology 테스트 3건이 실패한다([08](08-baseline-test-report.md)).
4. `version:0.4.0` 의 열린 이슈 38개의 의존 관계에는 cycle 이 없다. 구성은 설계 백로그 대응 30개(#262~#264 포함), 0.3.x 계약 수용 #256·#257·#259, 이 분석의 후속 #260·#261, 0.3.x 후속 정리 3개다. 설계 백로그 중 독립 이슈가 없는 것은 GIT-30, GIT-32 뿐이다([12](12-backlog.md)).
5. 0.3.11~0.3.15 에서 들어온 계약은 대부분 phase 판정과 설정에 얹혀 있다. 실행 경계와 설정 저장을 바꾸는 0.4.0 작업(#204, #206, #208)이 이 계약을 깨지 않도록 #256·#257·#259 가 회귀 기준을 맡는다([02](02-existing-contract-inventory.md) 7절, [09 R-28](09-risk-register.md)).

## 근거 원본

이슈 증거 디렉터리 `.issue/194/evidence/` 에 실행 원본을 커밋했다.

| 파일 | 내용 |
| --- | --- |
| `before/state.txt` | 워크트리 생성 직후 상태(문서 디렉터리 없음) |
| `after/baseline.sh` | 기준선 테스트 러너 |
| `after/baseline-tests.txt` | 기준선 실행 로그(파일별 TAP 요약, exit code). 처음 기준 로그는 `after/baseline-tests-c76d83a.txt` |
| `after/baseline-ontology-with-deps.txt` | 의존성을 갖춘 사본에서 ontology 재실행 로그. 처음 기준 로그는 `after/baseline-ontology-with-deps-c76d83a.txt` |
| `after/backlog-dag-check.mjs`, `after/backlog-dag-check.txt` | 백로그 DAG 검사 도구와 결과 |

설계 요구 문서(`.omc/architectures/0.4.0.md`)는 git 무시 대상이라 저장소에 없다. 이 문서들은 그 문서의 장·절 번호를 인용한다.
