# 12. Dependency-aware Backlog

설계 문서 28장의 GIT-00~GIT-37 을 이미 등록된 `version:0.4.0` 이슈와 대응시켰다. 의존 관계는 각 이슈 본문의 `## 선행 이슈` 를 `gh issue view` 로 읽은 값이다. 2026-11-30 에 처음 읽었고, 오케스트레이터 요청(#256·#257·#259 추가)에 맞춰 같은 날 다시 읽었다. 그 사이 #260~#264 가 등록되고 #231 이 닫혀서 세 번째로 읽은 값을 쓴다. #260·#261 은 이 분석의 후속 등록 후보가, #262~#264 는 아래 미대응 설계 백로그가 등록된 것이다. #264 는 선행에 Phase 2 이슈(#209, #212)가 있어 Phase 4 에 두었다. 이 문서는 원격 이슈를 바꾸지 않는다. 의존 관계를 고칠 필요가 있으면 아래 "설계 DAG 와 다른 점" 에 적고 해당 이슈에서 처리한다.

## 백로그와 의존 관계

아래 표가 DAG 의 정본이다. `선행` 칸은 `#번호` 를 쉼표로 나열하고, 없으면 `-` 다. 검사 도구는 이 표만 읽는다.

<!-- backlog-dag:start -->
| 이슈 | GIT | 제목 | Phase | 우선순위 | 선행 |
| --- | --- | --- | --- | --- | --- |
| #194 | GIT-00 | 0.4.0 Architecture Discovery와 기준선 분석 | 0 | P0 | - |
| #195 | - | 필수 CLI 설치·버전 점검 hook 추가 | 1A | P0 | - |
| #196 | GIT-01 | 공통 모듈 단일 원본화와 drift 검증 범위 확대 | 1A | P0 | #194 |
| #198 | GIT-04 | 워크트리 dry-run 부작용 제거 | 1A | P0 | #194 |
| #199 | GIT-02, GIT-03 | WorktreeProvider 계약과 NativeGitProvider 추출 | 1A | P0 | #194, #196, #198 |
| #202 | GIT-11 | 저장소·이슈·워크트리 단위 lock 추가 | 1B | P0 | #194, #196 |
| #203 | GIT-08 | Operation Journal 추가 | 1B | P0 | #194, #196, #202 |
| #204 | GIT-05(일부), GIT-12 | 설정 파일 저장의 원자성·중첩 키 보존·동시 갱신 보호 | 1B | P0 | #194, #196, #202 |
| #205 | GIT-09, GIT-10 | 중단된 작업의 상태 재조정과 최소 복구 | 1B | P0 | #194, #202, #203 |
| #206 | GIT-06, GIT-07 | 실행 시점 guard 재검증과 승인 레코드 결합 | 1B | P0 | #194, #202, #203 |
| #207 | GIT-13 | Worktrunk capability 판정과 최소 지원 버전 확정 | 1C | P0 | #194, #195, #199 |
| #208 | GIT-17 | 워크트리 제거 전 검증과 증거 보존 cleanup | 1C | P0 | #199, #206 |
| #210 | GIT-14, GIT-15, GIT-16 | WorktrunkProvider와 Provider 선택·postcondition 검증 | 1C | P0 | #199, #203, #205, #207 |
| #209 | GIT-20 | 커밋 전 이슈 범위 대조와 secret 검사 | 2 | P1 | #194 |
| #211 | GIT-18, GIT-19 | 승인된 환경 setup과 cache 복사 정책 | 2 | P1 | #210 |
| #212 | GIT-21 | history rewrite 감지와 force push 거버넌스 | 2 | P1 | #194, #206 |
| #213 | GIT-22 | review·evidence·approval 상태 구분과 변경 유형별 무효화 | 2 | P1 | #194, #206, #212 |
| #214 | GIT-23, GIT-24 | merge 충돌 보고의 확정·추정 구분과 에이전트 출력 구조화 | 2 | P1 | #194 |
| #215 | GIT-25 | merge 후보 분류의 영속 scheduler 화 | 2 | P1 | #203, #206 |
| #216 | GIT-26 | 원격 merge 경쟁 조건 재검증과 자동 종료 방지 | 2 | P1 | #206, #215 |
| #217 | GIT-27 | 작업·lock·복구 상태 조회 명령과 doctor | 2 | P1 | #202, #203, #205, #215 |
| #221 | GIT-28 | 이슈 의존 그래프 계산과 순환 감지 | 3 | P2 | #194 |
| #222 | GIT-29 | 의존 관계 기반 stacked branch 미리보기 모드 | 3 | P2 | #205, #210, #212, #213, #214, #215, #221 |
| #223 | GIT-31 | 의존 관계를 포함한 통합 status 조회 | 3 | P2 | #217, #221 |
| #218 | GIT-35 | Native Git 대비 Worktrunk 벤치마크 | 4 | P1 | #210, #211 |
| #219 | GIT-36 | 0.4.0 복잡도 점검과 아키텍처 리뷰 | 4 | P1 | #210, #213, #215, #216, #218, #256, #257, #259, #263, #264 |
| #220 | GIT-37 | 0.4.0 사용자 문서와 마이그레이션 가이드 | 4 | P1 | #204, #210, #215, #219, #256, #257, #259, #264 |
| #256 | GIT-17 보강 | 0.3.13~0.3.15 cleanup 로컬·원격 작업 브랜치 삭제 계약을 0.4.0 cleanup 검증·Provider 제거와 통합 | 2 | P1 | #208, #210, #212 |
| #257 | GIT-25, GIT-27 보강 | issue-watch watchdog·herdr 착수 연동(0.3.13~0.3.14)을 0.4.0 상태 조회·scheduler·lock 과 통합 | 2 | P1 | #202, #215, #217 |
| #259 | GIT-07, GIT-12, GIT-26 보강 | 0.3.11~0.3.12 merge 일괄 승인·autoProceed·noCi·attribution 계약을 0.4.0 guard·승인 레코드·설정 저장에 보존 | 2 | P1 | #204, #206, #213, #216 |
| #250 | - | herdr-orch handle.sh 의 issue-merge 6단계 자동 응답을 일괄 승인 화면 기준으로 갱신 | M | P2 | #229 |
| #252 | - | issue-merge phase 정리 효과의 retainRemoteBranches 필드와 실제 원격 브랜치 삭제 동작 정합 | M | P2 | #230 |
| #254 | - | 세션 시작 CLI 점검 hook 견고성 보강 (#195 후속) | M | P2 | #195 |
| #260 | - | 이슈 번호 추론 정규식 3종 통일과 없는 파일 참조·resolver 에이전트 model 누락 정리 | 1A | P1 | - |
| #261 | - | ontology guard 의 ajv 부재 fail-open 차단과 플러그인 배포에 검증기 포함 | 1B | P0 | - |
| #262 | GIT-05 | 설정 스키마·우선순위·호환성 | 1B | P0 | #204 |
| #263 | GIT-33 | 병렬 워크트리·중단 복구 통합 검증 | 1C | P0 | #202, #203, #205, #210 |
| #264 | GIT-34 | 배포 형태·보안 통합 검증 | 4 | P0 | #196, #209, #212, #261 |
<!-- backlog-dag:end -->

`M` 은 0.3.x 후속 정리 이슈다. #231 은 처음 반영 직후 닫혀서 외부 완료 선행으로 옮겼다. 설계 GIT 백로그에 대응하지 않지만 `version:0.4.0` 라벨이 붙어 있어 의존 검사에 함께 넣었다. 우선순위 `P2` 는 이 문서가 붙인 값이다. 아래 이슈는 이미 닫힌 선행이라 표 밖에 두고 검사에서 충족으로 본다.

<!-- backlog-external-done:start -->
완료된 외부 선행: #190, #191, #193, #201, #229, #230, #231 (2026-11-30 `gh issue view` 로 모두 CLOSED 확인)
<!-- backlog-external-done:end -->

## 0.3.11~0.3.15 계약 수용 이슈

설계 요구 문서와 처음 등록한 0.4.0 이슈는 2026-11-30 01시(KST) 기준으로 작성됐다. 그 뒤 0.3.11~0.3.15 에 들어온 계약을 0.4.0 구조에 맞춰 보존하려고 세 이슈가 추가됐다. 각 계약의 코드 위치와 현재 동작은 [02 계약](02-existing-contract-inventory.md) 7절에 있다.

| 이슈 | 보존할 0.3.x 계약 | 0.4.0 에서 닿는 이슈 | 선행 근거 |
| --- | --- | --- | --- |
| #256 | cleanup 의 로컬·원격 작업 브랜치 삭제(#237 #238 #244), 자동 정리를 dry-run 판정과 HEAD 에 묶기(#253) | #208 cleanup 검증, #210 Provider 제거, #212 force push 거버넌스(`--force-with-lease` 삭제) | 제거 경로가 Provider 로 옮겨 간 뒤에 통합해야 한다 |
| #257 | issue-watch watchdog(#233 #239), herdr-orch 배치 시작 시 감시 tab 기동(#234), herdr 안 바로 착수와 추적 목록 연동(#235) | #202 lock, #215 scheduler, #217 상태 조회 | watchdog 이 읽는 상태를 scheduler·lock 상태와 하나로 맞춘다 |
| #259 | merge 일괄 승인(#184), `merge.autoProceed`(#185, #191), `merge.noCi`/`ciGate`(#186, #193), attribution 금지(#187, #201) | #204 설정 저장, #206 승인 레코드, #213 무효화, #216 원격 merge 재검증 | 승인 레코드와 설정 저장이 이 계약을 깨지 않아야 한다 |

## Cycle 검사

검사 도구(`.issue/194/evidence/after/backlog-dag-check.mjs`)는 위 표를 파싱해 Kahn 위상 정렬을 돌린다. 함께 두 가지를 더 확인한다. 선행 이슈가 표 안에 있는지, 선행 이슈의 Phase 가 같거나 앞서는지다. 실행 명령과 결과 원본은 이슈 증거 `.issue/194/evidence/after/backlog-dag-check.txt` 에 있다.

결과(2026-11-30 재실행, `node .issue/194/evidence/after/backlog-dag-check.mjs docs/architecture/0.4.0/12-backlog.md`, exit 0). 같은 Phase 안에서는 번호 순으로 정렬한다.

```text
nodes=38 edges=96 external-done=#190 #191 #193 #201 #229 #230 #231
unknown predecessors: none
phase order violations: none
cycle: none
topological order: #194 #195 #196 #198 #199 #260 #202 #203 #204 #205 #206 #261 #262 #207 #208 #210 #263 #209 #211 #212 #213 #214 #215 #216 #217 #256 #257 #259 #221 #222 #223 #218 #264 #219 #220 #250 #252 #254
```

## 대응되지 않은 설계 백로그

설계 28장 항목 중 처음 분석 때 독립 이슈가 없던 것들이다. Phase 0 은 원격 이슈를 만들지 않는다(7.6). 그 뒤 GIT-05·33·34 는 #262·#263·#264 로 등록됐다. 남은 것은 GIT-30, GIT-32 다.

| GIT | 항목 | 현재 상태 | 판단 |
| --- | --- | --- | --- |
| GIT-05 | Configuration Schema and Compatibility (provider mode `native`/`worktrunk`/`auto`, 22장) | #262 로 등록됨(선행 #204) | #210 의 Provider 선택이 이 키를 읽는다 |
| GIT-30 | Stacked PR Restack and Retargeting | #222 는 미리보기 모드만 다룬다 | 32.3 에 따라 별도 승인이 있을 때만 필요하다. 지금은 등록하지 않는다 |
| GIT-32 | Provider Contract and Regression Tests | #199·#210 의 완료 기준에 일부 들어 있다 | 별도 이슈 없이 #199·#210 에서 충족한다. #219 에서 누락 여부를 점검한다 |
| GIT-33 | Concurrency and Recovery Tests | #263 으로 등록됨 | 32.1 의 \"최소 10개 병렬 Worktree 실행 검증\" 을 #263 이 맡는다 |
| GIT-34 | Security and Packaging Validation | #264 로 등록됨 | 배포 형태·보안 통합 검증 |

`#195` 는 설계 28장에 없는 항목이다. #207 의 선행으로 등록되어 있어서 Phase 1A 에 두었다.

## 설계 DAG(28.1) 와 다른 점

실제 이슈 의존 관계는 cycle 이 없지만, 설계 문서의 DAG 와 다른 곳이 있다. 착수 순서에 영향을 주는 것만 적는다. 처음 조회 때는 #222 선행에 #221 이 없었다. 재조회 때는 추가되어 있어서 표에서 뺐다.

| 위치 | 설계 28.1 | 실제 이슈 | 영향 |
| --- | --- | --- | --- |
| Commit Scope (#209) | Provider Contract Verification 뒤 | #194 만 선행 | Phase 2 항목이 Phase 1 보다 먼저 착수될 수 있다. 코드 접점이 커밋 guard 라서 Provider 와 충돌할 가능성은 낮다(추정) |
| Conflict Intelligence (#214) | Provider Contract Verification 뒤 | #194 만 선행 | 위와 같다. merge-resolver 출력만 바꾸므로 Provider 와 독립적이다(추정) |
| Native Regression | Native Provider 뒤 별도 단계 | 독립 이슈 없음 | #199 완료 기준의 회귀 테스트로 대체한다 |
| Approval Validation (#206) | Journal·Lock·Recovery 뒤 | #202·#203 뒤, #205 와는 병렬 | Recovery 없이 승인 재검증이 먼저 들어갈 수 있다. 서로 다른 파일을 건드려 문제는 작다(추정) |

## 개발 이슈의 필수 항목

설계 28장은 모든 개발 이슈에 Objective, Existing Implementation, Scope, Out of Scope, Dependencies, Design Contract, Acceptance Criteria, Test Plan, Security Considerations, Migration Impact, Rollback or Recovery Plan, Evidence Requirement 를 요구한다. 현재 이슈는 `issue-create` 템플릿(배경, 요구사항, 현재/기대 동작, 완료 기준, 영향 범위, 선행/후행 이슈, 참고)을 쓴다.

| 설계 항목 | 이슈 템플릿에서 대응하는 절 |
| --- | --- |
| Objective | 배경, 요구사항 |
| Existing Implementation | 현재 동작 |
| Scope / Out of Scope | 요구사항, 영향 범위 (Out of Scope 는 전용 절이 없다) |
| Dependencies | 선행 이슈, 후행 이슈 |
| Acceptance Criteria | 완료 기준 |
| Design Contract, Test Plan, Security, Migration, Rollback, Evidence | 전용 절이 없다. 착수 시 `plan.md` 의 검증 방법·증거 계획에서 채운다 |

각 이슈의 Existing Implementation 근거는 이 문서 묶음의 [Gap Analysis](07-gap-analysis.md) 를 인용하면 된다.
