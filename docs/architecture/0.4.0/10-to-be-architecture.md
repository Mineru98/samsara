# 10. TO-BE Architecture

설계 8장의 목표 구조를 현재 코드에 맞춰 줄인 것이다. 원칙은 두 가지다. 이미 있는 것은 새로 만들지 않는다. 경계가 없어서 문제가 되는 곳에만 경계를 둔다(설계 5.6). 각 블록 옆의 표시는 [07 Gap Analysis](07-gap-analysis.md) 의 분류에서 왔다.

## 목표 구조

```text
SAMSARA
├── Control Plane (기존 유지, 판정 전용)
│     Issue Ontology ............. tools/issue-ontology + gateAction        [hardening: fail-closed 또는 skip 노출]
│     Phase Contracts ............ issue-*-phase.mjs, contracts/*.json      [유지]
│     Evidence Governance ........ issue-media, report-check, mirror        [유지 + cleanup 보호 보강]
│     Review Governance .......... issue-review reviewTarget/check          [유지 + merge 단계 연결]
│     Dependency Policy .......... predecessorNumbers / readyFact           [유지 + 그래프 계산 #221]
│     Merge Scheduler ............ merge-candidates 판정 → 영속 상태         [신규 #215]
│
├── Guarded Execution Boundary (신규, 얇게)
│     실행 하위 명령의 사전 검사 = phase 판정 함수 재사용                       [#206]
│       merge   ← staleMergeCode + review check + approval record
│       close   ← integrationPassed + merged 확인
│       cleanup ← cleanupFacts + verifiedCleanupTarget
│     Operation Journal ........ 작업 의도·진행 기록 (정본 아님)                [#203]
│     Lock ..................... 저장소 / 이슈 / 워크트리 단위                  [#202]
│     Reconciliation ........... journal + 실제 Git·GitHub 상태 대조           [#205]
│
├── Execution Adapters
│     Git Engine
│       Repository State ....... run/git/detectBase/detectRemote 단일화        [#196]
│       Worktree Provider ...... plan(순수) / apply(실행) 분리                 [#199]
│         ├── NativeGitProvider (기본)
│         └── WorktrunkProvider (명시 선택 시, capability 판정 통과 시)        [#207, #210]
│     Forge Adapter ............ issue-tracker.mjs (기존)                     [유지]
│     Agent Runtime ............ herdr-orch / issue-watch (기존)              [유지]
│
└── Observability
      작업·lock·복구 상태 조회, doctor                                         [#217]
      통합 status (의존 관계 포함)                                              [#223]
```

## 핵심 결정

**1. Guarded Execution 은 새 프레임워크가 아니라 phase 판정 재사용이다.** phase API 에는 이미 `staleMergeCode`, `verifiedCleanupTarget`, envelope 불변식이 있다. 부족한 것은 실행 명령이 이 판정을 부르지 않는다는 점 하나다. 실행 명령이 같은 판정 함수를 실행 직전에 부르고, 결과를 승인 레코드와 대조하게 한다. 근거는 설계 8장 "기존 Phase Contract 의 Effect Request 및 Approval 구조가 이미 해당 역할을 제공한다면 우선 재사용한다" 이다.

**2. Worktree Provider 의 경계는 `cmdWorktree` 를 계획과 실행으로 나눈 곳이다.** 계획(브랜치 이름, 경로, layout, 생성 모드, 영향 경로 검사)은 순수 함수로 만들고 dry-run 은 계획만 출력한다. 실행만 Provider 가 맡는다. 그러면 dry-run 부작용(#198)과 Provider 추출(#199)이 같은 변경으로 풀린다. Worktrunk 는 실행 단계만 대체한다. 경로 결정은 SAMSARA 에 남는다([04](04-worktrunk-capability-matrix.md)).

**3. 상태 정본은 바꾸지 않는다.** journal, scheduler, lock 은 의도와 진행만 기록한다. 판정은 항상 Git ref, `git worktree list`, GitHub 이슈·PR 상태로 한다(설계 5.3). 현재 SAMSARA 가 재실행할 때 실제 상태에서 이어 가는 방식(`existingWorktreeFor`, `evidencePublication`, `prForBranch`)을 그대로 유지한다.

**4. 로컬 상태는 git common dir 아래에 둔다.** 저장소 설정 위치를 계산하는 방식 세 가지(첫 worktree, common dir, toplevel)를 하나로 합친다. journal 과 lock 도 같은 기준을 쓴다. 그래야 워크트리 어디서 실행해도 같은 파일을 본다(ADR-006).

**5. 공통 모듈은 단일 원본에서 배포 사본을 만든다.** 스킬 단독 설치 원칙은 유지한다. 대신 원본 하나에서 사본을 생성하고 전체 파일 비교로 drift 를 검사한다(#196, ADR-016).

## 바뀌지 않는 것

- issue-create → issue-start → issue-review → issue-end → issue-merge 순서와 각 스킬의 하위 명령 이름.
- stdout 키와 exit code ([02 계약](02-existing-contract-inventory.md) 1절).
- 브랜치 이름 규칙, layout, 증거 경로, `evidence/issue-<n>` 보존.
- Native Git 이 기본 Provider 다. Worktrunk 가 없어도 지금과 똑같이 동작한다.
- herdr 는 Agent Runtime 으로 그대로 둔다.

## 정책 중복·우회 검토 (설계 34장 STEP 4)

| 검토 항목 | 현재 | TO-BE |
| --- | --- | --- |
| 정책 중복 | merge 후보 판정이 `merge-candidates.py` 와 `ciGate` 두 곳에 있다. base 탐지 구현이 4개다. 이슈 번호 정규식이 3개다 | 판정 규칙을 한 곳에 둔다(#215, #196) |
| 정본 중복 | 저장소 설정 위치 해석 3종 | common dir 기준 하나 |
| 실행 권한 우회 | 실행 하위 명령 직접 호출, ontology fail-open | 실행 시점 재검증(#206), skip 사실 노출 |
| 과도한 추상화 | 해당 없음 (현재 추상화가 부족한 쪽) | Provider 인터페이스는 Native·Worktrunk 두 구현이 실제로 있을 때만 둔다. Git 명령 전체를 감싸는 wrapper 는 만들지 않는다 |
