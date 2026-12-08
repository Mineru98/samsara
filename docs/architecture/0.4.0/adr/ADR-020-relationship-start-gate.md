# ADR-020 GitHub Relationships Start Gate

#194 의 `docs/architecture/0.4.0/11-adr.md` 와 같은 열 가지 항목을 쓴다. 이슈 #471 의 결정이고 [ADR-012](../11-adr.md#adr-012-single-source-of-truth-for-issue-dependency) 를 대체한다.

- **Context**: ADR-012 는 의존 정본을 이슈 본문 `## 선행 이슈` 하나로 두었다. GitHub 는 이제 Relationships(Blocked by·Blocking, Parent·sub-issue)를 제공하고 `gh` 2.94.0 부터 `gh issue view --json parent,subIssues,blockedBy,blocking` 으로 읽힌다. 사람이 Blocked by 를 걸어도 `issue-start` 는 보지 않았다. 게다가 `fetch` 는 선행 조회에 실패하면 통과했고(`readyChecked: false`), `worktree` 는 `fetch` 가 저장한 `issue.json` 본문만 봤다. Parent 관계는 어디서도 보지 않았다.
- **Problem**: 착수하면 안 되는 상태를 어디서, 무엇을 근거로, 어떤 실패 규칙으로 판정할지. `issue-merge deps`·scheduler·`overview`·watchdog 의 "착수 가능" 이 그 판정과 어긋나지 않게 할 방법.
- **Considered Alternatives**:
  ① 본문만 정본으로 유지하고 Relationships 는 무시한다(ADR-012 유지).
  ② Relationships 만 정본으로 옮기고 본문 선행은 지운다.
  ③ 본문 선행 ∪ Blocked by 를 선행으로 보고, Parent·sub-issue 를 사유로 더한 판정 함수 하나(`tools/shared/issue-relations.mjs`)를 `gate`·`fetch`·`worktree`·의존 그래프가 함께 쓴다. 관계는 이슈 조회와 따로 부른다.
  관계 조회를 기존 이슈 조회 필드에 섞는 안(ⓐ)과 별도 호출(ⓑ).
- **Decision**: ③과 ⓑ.
  - 사유: `BLOCKED_BY`(본문 선행 ∪ Blocked by 중 끝나지 않은 것. 끝남은 닫힘 또는 `status:close`, 다른 저장소 blocker 는 닫힘만), `HAS_OPEN_SUB_ISSUES`, `PARENT_BLOCKED`(조상이 `BLOCKED_BY`. 그 조상의 하위 이슈끼리 건 의존은 상속하지 않는다), `PARENT_CLOSED`, `ISSUE_CLOSED`, `UNVERIFIED`(조회 실패, `totalCount` 가 받은 수보다 큼, gh 2.94.0 미만, 조상 사슬이 끝나지 않음).
  - 판정: 막는 사유가 하나라도 있으면 `blocked`, 확인 못 한 사유만 있으면 `unverified`, 없으면 `ready`. `issue-start.mjs gate <n>` 이 `GATE=`·`GATE_REASONS=`(·`GATE_BYPASSED=`)를 내고 ready 가 아니면 exit 2 다. `fetch`·`worktree` 는 같은 판정을 실시간 조회로 하고 ready 가 아니면 exit 2 로 멈춘다. `worktree` 는 `issue.json` 본문을 쓰지 않는다.
  - 기록: `gate`·`fetch`·`worktree` 는 결과를 `<git-common-dir>/samsara/gates/<n>.json` 에 남긴다(dry-run 제외). 저장소 트리 밖이라 커밋·워크트리 복사로 들어오지 않는다.
  - 우회: `--allow-pending-predecessors` 는 `PARENT_CLOSED`·`ISSUE_CLOSED` 를 뺀 사유를 넘기고, 넘긴 사유를 기록의 `bypassed` 에 남긴다.
  - 의존 그래프: `dependencyGraph` 는 열린 이슈마다 같은 관계 사실(`relationFacts`)을 읽어 Blocked by 를 간선으로 합치고, 다른 저장소 blocker 는 `external`, 관계 사유는 `reasons` 로 노드에 둔다. 관계를 확인하지 못한 열린 이슈는 `unknown` 이다. `analyzeDependencies` 는 그런 노드를 `ready` 에서 빼고, 더 읽어야 하는 번호를 `unverified` 로 낸다. scheduler 의 merge 순서는 선행(본문 ∪ Blocked by)만 보고 Parent·sub-issue 사유로 merge 를 막지 않는다.
  - 호환: Jira 는 관계가 없어 지금처럼 본문만 본다. 서버가 관계 필드를 모르는 GHES 는 본문만 판정하고 경고한다. `issue-merge deps --facts` 의 `relations` 가 없는 번호는 본문만 본다. `hooks/check-cli.mjs` 는 gh 최소 2.94.0 을 점검한다.
- **Rationale**: GitHub 화면에서 건 관계와 본문 선행이 서로 다른 답을 내면 사람이 본 것과 스킬이 한 일이 어긋난다. 판정 함수를 하나로 두면 `gate`·deps·watchdog 이 같은 답을 낸다. 관계를 별도 호출로 읽으면 gh 2.94.0 미만에서도 이슈 조회는 깨지지 않고, 게이트만 `UNVERIFIED` 로 멈춘다.
- **Trade-offs**: 착수·그래프 조회마다 이슈당 gh 호출이 하나 늘고, 조상 사슬과 blocker 상태를 읽는 호출이 더해진다. 한 판정 안에서는 같은 이슈를 다시 묻지 않는다(`memoTracker`). 조회 실패를 통과로 보지 않으므로 네트워크가 불안정하면 착수가 막힌다.
- **Risks**: Relationships 와 본문이 다른 의존을 말해도 합집합이라 더 많이 막는다. 다른 저장소 조상은 닫힘만 확인한다(경고). GHES 버전별 필드 지원 차이는 서버 오류 문구(`doesn't exist on type`, `Cannot query field`)로만 가른다.
- **Compatibility Impact**: `fetch` 가 선행 조회 실패에도 통과하던 동작이 사라진다(exit 2). `worktree` 가 `fetch` 뒤에 바뀐 관계를 본다. `issue-merge deps` 출력에 `unverified` 가, `blocked[]` 에 `external`·`reasons` 가 생길 수 있다. `unblocked` 는 닫은 이슈의 `blocking` 목록도 후보로 보고, 후보의 `predecessors` 에 다른 저장소 blocker 의 `url` 이 들어갈 수 있으며 `reasons` 가 더해진다. watchdog 의 `판정 못 함` 사유는 `본문·관계·선행 조회 실패` 다. gh 2.94.0 미만은 `check-cli` 가 `outdated` 로 안내한다.
- **Validation Method**: `tools/shared/issue-relations.test.mjs`(사유 다섯 가지와 `ISSUE_CLOSED`·ready, 하위 이슈끼리 의존의 교착 방지, 우회 기록, GHES·Jira), `issue-start-worktree.test.mjs` `#471`(fetch 뒤 Blocked by 를 worktree 가 잡음), `issue-start-worktree.test.mjs` `#471`(선행·관계 조회 실패면 fetch exit 2), `issue-deps.test.mjs`·`watchdog-integration.test.mjs` `#471`(Blocked by 에만 있는 의존을 대기로 보고). 실제 GitHub 이슈의 Blocked by 로 `gate` 가 blocked → ready 로 바뀌는 증거는 #471 이슈 리포트에 있다.
- **Status**: accepted (#471). ADR-012 를 대체한다.
