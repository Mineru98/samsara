# 08. Baseline Test Report

설계 문서 7.5 의 기준선 테스트 보고다. 코드를 고치기 전에 기존 테스트를 실제로 실행한 결과이며, 실행하지 않은 것은 미실행으로 적는다.

## 실행 환경

| 항목 | 값 |
| --- | --- |
| Baseline Commit SHA | `7d6b1b818a657cbf4ee03ad164ed7ecfe332a349`. 작업 브랜치에 `origin/main` `58c9350` 을 merge 한 커밋이다. 문서·증거 외 파일은 `58c9350` 과 같다. 코드가 마지막으로 바뀐 커밋은 `d874fe8` (#253) 이다 |
| 실행 위치 | 링크된 워크트리 `samsara-issue-194` (브랜치 `docs/194-architecture-discovery-baseline`) |
| OS | Ubuntu 24.04.5 LTS, Linux 7.0.0-1019-nvidia aarch64 |
| Node.js | v24.22.1 |
| Git | 2.43.0 |
| 실행 일시 | 2026-11-30 (UTC) |
| 러너 | 파일 단위 `node --test --test-reporter=tap <file>` 를 순서대로 실행하고 TAP 요약과 exit code 를 기록 |

러너 스크립트와 원본 로그는 이슈 증거로 커밋된다: `.issue/194/evidence/after/baseline.sh`, `baseline-tests.txt`, `baseline-ontology-with-deps.txt`. 처음 기준(`c76d83a`, v0.3.15)에서 돌린 로그는 `baseline-tests-c76d83a.txt`, `baseline-ontology-with-deps-c76d83a.txt` 로 남겼다.

저장소에는 루트 `package.json` 이나 CI 워크플로(`.github/`)가 없다. 그래서 "전체 테스트 명령"이 따로 없고, 추적되는 `*.test.mjs` 21개(`git ls-files '*.test.mjs'`)와 검사 스크립트 2개를 개별 실행했다.

## 워크트리 그대로 실행한 결과 (의존성 설치 없음)

| 명령 | tests | pass | fail | skipped | exit |
| --- | ---: | ---: | ---: | ---: | ---: |
| `node --test scripts/attribution.test.mjs` | 9 | 9 | 0 | 0 | 0 |
| `node --test scripts/build-phase-capability-bundle.test.mjs` | 7 | 7 | 0 | 0 | 0 |
| `node --test scripts/check-shared.test.mjs` | 3 | 3 | 0 | 0 | 0 |
| `node --test skills/herdr-orch/scripts/watch-tab.test.mjs` | 6 | 6 | 0 | 0 | 0 |
| `node --test skills/issue-create/scripts/attribution-cleanup.test.mjs` | 3 | 3 | 0 | 0 | 0 |
| `node --test skills/issue-create/scripts/issue-create.test.mjs` | 10 | 10 | 0 | 0 | 0 |
| `node --test skills/issue-merge/scripts/issue-merge-args.test.mjs` | 4 | 4 | 0 | 0 | 0 |
| `node --test skills/issue-merge/scripts/issue-merge-ci.test.mjs` | 5 | 5 | 0 | 0 | 0 |
| `node --test skills/issue-merge/scripts/issue-merge-cleanup.test.mjs` | 13 | 13 | 0 | 0 | 0 |
| `node --test skills/issue-merge/scripts/issue-merge-head.test.mjs` | 7 | 7 | 0 | 0 | 0 |
| `node --test skills/issue-merge/scripts/issue-merge-phase-auto.test.mjs` | 10 | 10 | 0 | 0 | 0 |
| `node --test skills/issue-merge/scripts/issue-merge-phase-ci.test.mjs` | 8 | 8 | 0 | 0 | 0 |
| `node --test skills/issue-merge/scripts/issue-merge-resolver.test.mjs` | 19 | 19 | 0 | 0 | 0 |
| `node --test skills/issue-merge/scripts/issue-merge-resolve.test.mjs` | 4 | 4 | 0 | 0 | 0 |
| `node --test skills/issue-merge/scripts/issue-unblocked.test.mjs` | 6 | 6 | 0 | 0 | 0 |
| `node --test skills/issue-review/scripts/issue-review.test.mjs` | 10 | 10 | 0 | 0 | 0 |
| `node --test skills/issue-start/scripts/issue-start-base.test.mjs` | 8 | 8 | 0 | 0 | 0 |
| `node --test skills/issue-start/scripts/issue-start.test.mjs` | 8 | 8 | 0 | 0 | 0 |
| `node --test skills/issue-version/scripts/issue-version.test.mjs` | 57 | 57 | 0 | 0 | 0 |
| `node --test skills/issue-watch/scripts/watchdog.test.mjs` | 8 | 8 | 0 | 0 | 0 |
| `node --test tools/issue-ontology/ontology.test.mjs` | 7 | 4 | **3** | 0 | **1** |
| `sh scripts/check-shared.sh` | - | - | - | - | 0 |
| `node scripts/build-phase-capability-bundle.mjs --check` | - | - | - | - | 0 |

합계: 테스트 파일 21개 중 20개 exit 0, 테스트 212건 중 209건 통과·3건 실패. 검사 스크립트 2개 exit 0.

### 실패 3건의 원인은 환경 의존성

```text
not ok 1 - start requires an open tracker issue and a ready result when checked
not ok 2 - create has only git and tracker preconditions
not ok 3 - end and merge require complete before and after evidence
Error: Ajv를 불러오지 못했습니다. tools/issue-ontology에서 npm ci를 실행하세요.
  [cause]: ERR_MODULE_NOT_FOUND: Cannot find package 'ajv'
```

`tools/issue-ontology/node_modules` 는 `.gitignore` 대상이다. 새로 만든 워크트리에는 없고, `issue-start worktree` 도 설치하지 않는다. 신규 구현의 실패가 아니라 기존 환경 의존성이다. 분류는 [Risk Register](09-risk-register.md) R-12.

## 의존성을 갖춘 사본에서 ontology 를 다시 실행한 결과

워크트리를 바꾸지 않으려고 같은 커밋을 `git archive` 로 scratch 디렉터리에 풀어 실행했다. 아래 세 단계는 처음 기준 `c76d83a` 에서 밟은 과정이다(`baseline-ontology-with-deps-c76d83a.txt`). 새 기준 `7d6b1b8` 에서는 처음부터 `npm ci` 와 `git init` 을 한 사본으로 실행해 7/7, exit 0 이었다(`baseline-ontology-with-deps.txt`).

| 단계 | 명령 | 결과 | exit |
| --- | --- | --- | ---: |
| 1 | `npm ci --no-audit --no-fund` (tools/issue-ontology) | added 5 packages | 0 |
| 2 | `node --test tools/issue-ontology/ontology.test.mjs` (사본에 `.git` 없음) | tests 7 / pass 6 / fail 1 | 1 |
| 3 | 사본을 `git init` 후 한 커밋으로 만들고 같은 명령 재실행 | tests 7 / pass 7 / fail 0 | 0 |

2단계의 실패(`missing island is an explicit skip for the human end guard`)는 `issue-end.mjs ontology-guard` 가 `ERROR: git 저장소가 아닙니다` 로 exit 1 한 것이다. 사본에 `.git` 이 없어서 생긴 측정 환경 문제다. 3단계에서 사라졌으므로 코드 결함이 아니다.

## 처음 기준(`c76d83a`)과의 차이

분석을 시작한 뒤 `main` 에 #251(문서)과 #253(issue-merge phase 원격 효과 분류, 자동 정리를 dry-run 판정에 묶기)이 들어왔다. 같은 러너로 두 기준을 모두 돌렸다.

| 기준 | tests | pass | fail | 차이 |
| --- | ---: | ---: | ---: | --- |
| `c76d83a` (v0.3.15) | 209 | 206 | 3 | - |
| `7d6b1b8` (`main` `58c9350` 반영) | 212 | 209 | 3 | `issue-merge-phase-auto.test.mjs` 7 → 10 (#253 이 추가한 3건) |

실패 3건은 두 기준 모두 `ajv` 미설치로 생긴 같은 ontology 테스트다.

## 결론

- `ajv` 를 설치하고 git 저장소 안에서 실행하면 기존 테스트 212건이 모두 통과한다. 근거는 위 두 표다.
- 기준선에서 확인된 기존 결함은 테스트 실패로 드러나지 않았다. 코드 읽기로 확인한 결함은 [Gap Analysis](07-gap-analysis.md) 에 있다.
- 기존 실패와 신규 구현의 실패를 가르는 기준은 다음과 같다. ontology 테스트 3건은 `ajv` 없이 실행하면 실패하는 것이 기준 상태다.

## 실행하지 않은 검증 (미실행)

| 대상 | 미실행 사유 |
| --- | --- |
| `skills/herdr-orch/scripts/merge-candidates.py` | 테스트 파일이 없다. herdr 와 GitHub 실제 상태가 필요하다 |
| `skills/herdr-orch/scripts/*.sh` (`start-tab.sh`, `watch.sh`, `merge-launch.sh` 등) | 테스트 파일이 없다(`watch-tab.test.mjs` 제외). 실행하면 herdr tab 을 연다 |
| `skills/gh-setup/scripts/gh-env.{sh,ps1,py,mjs}` | 테스트 파일이 없다. 실행하면 `~/.issue/settings.json` 을 쓴다 |
| `skills/github-issue-pr-convention/scripts/convention.mjs` | 테스트 파일이 없다 |
| `skills/issue-end/scripts/issue-end.mjs` 전용 테스트 | 테스트 파일이 없다. ontology 테스트가 `ontology-guard` 한 경로만 간접 실행한다 |
| `capture.mjs` (브라우저 캡처) | 테스트 파일이 없다. Playwright 브라우저가 필요하다 |
| 원격 GitHub 상호작용 (PR 생성, merge, 라벨 변경) | Phase 0 은 원격 상태를 바꾸지 않는다(7.6) |
| Worktrunk 연동 | 저장소에 구현이 없고 `wt` 가 설치되어 있지 않다 |
| 병렬 워크트리 10개, 장애 주입, 동시성 | 기존 테스트에 해당 시나리오가 없다. Phase 1B 범위다 |
