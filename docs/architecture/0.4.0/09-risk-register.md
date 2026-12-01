# 09. Risk Register

기준선 분석에서 확인한 위험이다. "근거" 열은 [07 Gap Analysis](07-gap-analysis.md) 와 [08 Baseline](08-baseline-test-report.md) 의 해당 절을 가리킨다. 가능성과 영향은 높음·중간·낮음 세 단계로 적는다. 0.4.0 작업 자체가 만드는 위험(도입 위험)은 R-20 이후에 따로 적었다.

## 기존 위험 (현재 코드)

| ID | 위험 | 분류 | 가능성 | 영향 | 근거 | 완화 | 담당 이슈 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R-01 | 설치된 플러그인에서 ontology guard 가 꺼져 있다. `ajv` 가 없어서 `gateAction` 이 `ok:true, skipped:true` 를 돌려준다. 증거 완결성, 선행 이슈 완료 같은 착수·merge 조건을 검사하지 않고 통과한다 | security-risk | 높음 (실측: v0.3.15 캐시에 `node_modules` 없음) | 높음 | 07 D, 7.2 표 "Ontology guard" | fail-closed 로 바꾸거나, guard 가 꺼졌다는 사실을 출력과 phase observedFacts 에 드러낸다. 플러그인 배포에 Ajv 를 포함한다 | #261, #206 |
| R-02 | 실행 하위 명령(`merge`, `close`, `cleanup`, `resolve --push`)을 직접 호출하면 phase 의 승인·checkpoint 검사가 빠진다 | security-risk | 중간 (에이전트가 SKILL.md 순서를 벗어날 때) | 높음 (원격 merge, 이슈 종료, 브랜치 삭제) | 07 D | 실행 명령이 승인 레코드를 받아 실행 시점에 재검증한다(설계 11장) | #206 |
| R-03 | `merge-candidates.py` 에서 `git worktree list`·`git status`·`rev-parse` 가 실패하면 로컬 검사가 빠지고 MERGE 로 판정된다. push 안 된 커밋이 빠진 채 merge 될 수 있다 | existing-defect | 낮음 | 높음 | 07 G ① | 조회 실패를 `unknown` → HOLD 로 바꾼다. 회귀 테스트를 추가한다 | #215 |
| R-04 | check 가 0개인 PR 을 `merge-candidates.py` 는 MERGE 로, `ciGate` 는 ask/hold 로 본다. 두 판정기가 다르다 | existing-defect | 중간 | 중간 | 07 G ② | 판정 규칙을 하나로 합친다. 해결됨. #215 가 후보 판정을 `issue-merge-candidates.mjs` 로 옮겨 `ciGate` 를 쓰게 했고, #259 가 guard 까지 `noCi` 세 값에서 같은 판정임을 테스트로 고정했다 | #215, #259 |
| R-05 | 실제 `cleanup` 은 `askReasons`(이슈 열림, 현재 워크트리, autoProceed)를 다시 보지 않는다. phase 의 자동 cleanup 은 #253 으로 dry-run 판정·HEAD 에 묶였지만 직접 실행 경로는 그대로다 | requires-hardening | 낮음 (문서가 dry-run 을 먼저 요구) | 중간 (워크트리 손실. dirty 면 `--force` 없이는 git 이 막고, 로컬 브랜치는 `git branch -d` 라 merge 안 된 것은 남는다) | 07 H ① | 실제 실행 전에 `cleanupFacts` 를 다시 평가한다 | #208, #256 |
| R-06 | 증거 URL 이 작업 브랜치 SHA 나 `branchUrl` 을 가리키면 cleanup 뒤에 깨진다. `evidenceUrls` 는 ref 가 원격에 있는지 확인하지 않는다 | requires-hardening | 낮음 | 중간 | 07 H ②③④ | SHA URL, PR 코멘트까지 검사하고 `mirrorRef` 의 원격 존재를 확인한다 | #208 |
| R-07 | `gh-env.sh`·`gh-env.ps1` 폴백이 `~/.issue/settings.json` 전체를 덮어써서 `worktree.layout`, `provider`, `merge.*` 를 지운다 | existing-defect | 낮음 (node·python 이 없을 때만) | 중간 | 07 F | 기존 키를 보존하도록 고친다 | #204 |
| R-08 | 설정 쓰기에 lock 과 원자적 rename 이 없다. 병렬 tab 에서 lost update 가 생기거나, 잘린 JSON 을 `{}` 로 읽은 뒤 다시 써서 설정이 지워질 수 있다 | requires-hardening | 중간 (herdr-orch 병렬 실행) | 중간 | 07 F | temp+rename, lockfile, 파싱 실패를 드러내기 | #204, #202 |
| R-09 | `worktree --dry-run` 이 설정 파일과 `.gitignore` 를 쓴다 | existing-defect | 높음 (재현됨) | 낮음 | 07 B | 기록·이관을 dry-run 에서 막는다 | #198 |
| R-10 | 공통 모듈 drift 검사가 `issue-common.mjs` 의 일부 블록만 본다. 나머지 7종 사본은 조용히 갈라질 수 있다 | requires-hardening | 중간 | 중간 | 07 C | 전체 파일 비교 또는 단일 원본 | #196 |
| R-11 | merge 단계가 `review.json` 을 검사하지 않는다. 리뷰 뒤에 코드 커밋을 추가해도 merge 가 막히지 않는다 | partially-implemented | 중간 | 중간 | 07 E | merge 사전 검사에 `issue-review check` 를 넣는다. merge 커밋 처리 규칙이 함께 필요하다 | #213 |
| R-12 | 새 워크트리에 `tools/issue-ontology/node_modules` 가 없다. ontology 테스트 3건이 실패하고 guard 가 꺼진다 | compatibility-risk | 높음 (기준선에서 재현) | 낮음 (테스트) / R-01 과 같음 (런타임) | 08 실패 3건 | 워크트리 생성 후 설치를 안내하거나, Ajv 없이 동작하는 검증으로 바꾼다 | #195, #196 |
| R-13 | 이슈 번호 정규식 세 개가 다르다. `guard` 는 `worktree-cc-20260726-044434` 같은 이름을 통과시키고, `inferIssue` 는 번호를 못 찾는다 | existing-defect | 낮음 | 중간 (이슈 없이 커밋 허용, end/merge 에서 이슈 추론 실패) | 7.2 표 "Issue Number Inference" | 정규식을 하나로 합친다 | #260 |
| R-14 | 저장소 설정 위치를 세 방식으로 계산한다(첫 worktree, common dir, toplevel). issue-version 은 워크트리에서 다른 파일을 읽는다 | requires-refactoring | 중간 | 낮음 | 07 F | 위치 해석 함수 하나로 통일 | #204 |
| R-15 | `evidence-mirror` 가 원격 base 브랜치에 직접 push 한다. 보호 규칙이 없는 저장소에서는 리뷰 없이 base 가 바뀐다 | intentional-contract (위험 수용) | 높음 (설계상 매번) | 낮음 (`.issue/<n>/evidence/` 만 바뀜) | 03 실행 지도 | 현재 계약을 유지한다. 증거 외 파일이 섞이지 않는지 검사를 보강할 수 있다 | - |
| R-16 | `close` 는 라벨, 코멘트, close 를 차례로 실행한다. 중간에 멈추면 `status:close` 라벨만 붙은 열린 이슈가 남고, `isIssueDone` 은 이것을 "끝남" 으로 본다. 후속 이슈의 착수가 열린다 | existing-defect | 낮음 | 중간 | 03 원자성 표 | 상태 재조정에서 라벨과 state 불일치를 잡는다 | #205, #216 |
| R-17 | CI 워크플로가 없어서 drift 검사, 번들 검사, 테스트가 사람 손으로만 돈다 | compatibility-risk | 중간 | 중간 | 01, 08 | 0.4.0 Hardening 에서 CI 도입 여부를 결정한다 | #219 |
| R-29 | 같은 저장소에서 SAMSARA 프로세스 여럿이 워크트리를 동시에 만들거나 지우면 Git 공용 디렉터리 변경이 겹쳐 실패한다. `git worktree add` 의 upstream 쓰기·`git branch -d` 가 `.git/config` lock 에서 부딪히고(`could not lock config file`), `git fetch` 가 다른 프로세스가 만드는 중인 워크트리 HEAD 를 읽다 죽는다(`bad object worktrees/<x>/HEAD`). 같은 이슈 동시 요청은 lock 밖에서 세운 계획 때문에 뒤 요청이 `경로가 이미 존재한다` 로 실패했다. cleanup 이 워크트리 제거 뒤 죽으면 재실행이 수렴하지 않고 Journal 이 `running` 으로 남았다 | existing-defect | 높음 (병렬 10개 생성 5회 중 3회, 생성 5·정리 5 동시 6회 중 5회 실측) | 중간 (실패한 생성이 recovery-required 로 남아 사람 확인이 필요) | #263 통합 테스트 `scripts/parallel-worktree-recovery.test.mjs`, `.issue/263/evidence/after/repro-without-fix.txt` | `git-admin` lock 으로 공용 디렉터리 변경 구간만 직렬화, lock 안에서 다시 계획, cleanup 재조정과 `--recover`(ADR #202·#205 보강). 해결됨. evidence-mirror·sync-base·issue-merge 임시 워크트리·issue-end·branch-push 의 받아오기·워크트리 등록과 push 가 바꾸는 원격 추적 ref 는 #320 에서 같은 lock 으로 옮겼다(push 는 lock 밖, [11 Lock 계약](11-adr.md)). 남은 지점은 단발 릴리즈 흐름인 issue-version 의 fetch·push 다 | #263, #320 |
| R-30 | 병렬 생성 직후 새 워크트리에서 저장소 설정 위치를 찾는 `git worktree list` 가 실패하거나 빈 출력을 내 `issue-start worktree` 가 `git 저장소가 아니다` 로 끝난다. 워크트리는 만들어진 뒤라 재실행은 재사용으로 수렴한다 | existing-defect | 낮음 (#218 측정 중 native 병렬 생성 약 1,600회 중 1회, 이후 재현 실패) | 낮음 (해당 이슈 재실행 필요) | [18 찾은 결함](18-worktree-benchmark.md#측정-중-찾은-결함), `.issue/218/evidence/after/pre-diagnostic-run1.json` | 원인 미확정. 오류가 git 의 종료 코드·시그널·stderr 를 남기도록 고쳤다(#218). 다음 발생의 사유로 원인을 정한다 | #218 |

## 도입 위험 (0.4.0 작업이 만들 수 있는 것)

| ID | 위험 | 가능성 | 영향 | 완화 | 담당 이슈 |
| --- | --- | --- | --- | --- | --- |
| R-20 | Provider 추출이 stdout 키나 exit code 를 바꿔 SKILL.md 분기와 phase 계약이 깨진다 | 중간 | 높음 | [02 계약](02-existing-contract-inventory.md) 1절의 키·exit 를 회귀 테스트로 고정한 뒤 추출한다 | #199 |
| R-21 | 실행 명령에 승인 레코드를 필수로 넣으면 기존 대화형 흐름과 테스트 38건(merge 관련: phase-auto 10, phase-ci 8, head 7, cleanup 13)이 깨진다 | 높음 | 중간 | 설계 5.5 순서대로 도입한다(관찰 → 경고 → 강제) | #206 |
| R-22 | Worktrunk `--path` 는 experimental 이고 `switch`/`remove` 에 dry-run 이 없다. 버전에 따라 동작이 달라질 수 있다 | 중간 | 중간 | 최소 지원 버전을 고정하고, capability 판정이 실패하면 native 로 되돌아간다 | #207, #210 |
| R-23 | Worktrunk 의 `wt remove` 는 기본이 백그라운드 제거다. 반환 직후 postcondition 검사가 틀린 결과를 낸다 | 높음 (기본 동작) | 중간 | `--foreground` 를 강제하고 `git worktree list` 로 재확인한다 | #210 |
| R-24 | Worktrunk 프로젝트 hook(`.config/wt.toml`)이 SAMSARA 워크트리에서 승인 없이 돌거나, SAMSARA 가 `--yes` 를 붙여 승인을 우회한다 | 중간 | 높음 | `--no-hooks` 를 기본으로 두고 승인된 setup 만 실행한다. #211: SAMSARA 승인 기록(명령 sha256)만 인정하고 `--yes` 를 붙이지 않는다([15](15-environment-trust-boundary.md)) | #211 |
| R-25 | GitButler 코드를 참고하다가 FSL 조건의 코드가 섞인다 | 낮음 | 높음 (MIT 배포 불가) | 공개 문서 개념만 참고한다. [06 License](06-license-analysis.md) | 전체 |
| R-26 | operation journal 이 Git·GitHub 상태보다 우선시되어 이중 정본이 생긴다 | 중간 | 높음 | 설계 5.3 대로 journal 은 의도와 진행만 기록하고, 판정은 실제 상태로 한다 | #203, #205 |
| R-27 | 공통 모듈 단일 원본화가 스킬 단독 설치를 깨뜨린다 | 중간 | 높음 | 배포 산출물에서 스킬 단독 설치 테스트를 돌린다 | #196 |
| R-28 | 0.4.0 의 승인 레코드·설정 저장·cleanup 재구성이 0.3.11~0.3.15 계약을 잃는다. 일괄 승인 1회, `merge.autoProceed` 의 무확인 진행, `merge.noCi`, attribution 차단, 원격 작업 브랜치 삭제, watchdog 추적이 대상이다 | 중간 | 중간 | [02 계약](02-existing-contract-inventory.md) 7절의 각 계약을 회귀 테스트로 고정한 뒤 바꾼다. 기존 테스트(`issue-merge-phase-ci.test.mjs:41`, `issue-merge-ci.test.mjs`, `issue-merge-cleanup.test.mjs`, `scripts/attribution.test.mjs`, `watchdog.test.mjs`)를 회귀 기준으로 쓴다. #259: 기준선(`58c9350`)의 #184~#201 테스트 32건 중 26건은 원본 그대로 통과한다. 나머지 6건은 0.4.0 이 바꾼 계약(#216 PR 응답 필드, #256 cleanup `--head` 결속, #258 GraphQL 리뷰 조회) 때문에 원본 fixture 로는 실패한다. #256 과 같은 방식으로 원본 파일을 바이트 그대로 두고 0.4.0 입력만 주입해 돌리면 4건이 통과하고, 0.4.0 이 더한 관측값 두 가지(argv 끝의 `--head <dry-run HEAD>`, GraphQL 호출 기록)만 0.3.x 모양으로 되돌리면 6건 모두 통과한다. 6건의 assert 줄은 기준선과 바이트 단위로 같다(`.issue/259/evidence/lever/original-baseline-tests.mjs`, 결과 `after/original-6-*.txt`) | #256, #257, #259 |
| R-31 | Worktrunk 가 옵션과 무관하게 저장소 설정에 `worktrunk.history`·`history-path`·`hints.*`·`default-branch` 를 써서, SAMSARA 가 워크트리를 만들 때마다 사용자의 Worktrunk 상태(`wt switch -` 대상, 기본 브랜치 판정)를 바꾼다(14.5 위반, v0.83.0 실측) | 높음 (`git.provider=worktrunk` 생성마다) | 중간 | `runWorktrunk` 가 실행 전 `worktrunk.*` 를 읽고 실행 뒤 바뀐 키만 되돌린다. 회귀 테스트 `worktree-provider.test.mjs` 14.5. 해결됨([18](18-worktree-benchmark.md#측정-중-찾은-결함)) | #218 |
