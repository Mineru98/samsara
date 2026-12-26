# 상태 조회와 doctor

저장소에서 진행 중이거나 중단된 작업, 남은 lock, merge scheduler, herdr agent 를 파일을 열지 않고 본다(#217, 설계 21장·23.6·25장).

```bash
node <skill>/scripts/issue-start.mjs operations [--json]
node <skill>/scripts/issue-start.mjs worktrees  [--json]
node <skill>/scripts/issue-start.mjs locks      [--json]
node <skill>/scripts/issue-start.mjs queue      [--json]
node <skill>/scripts/issue-start.mjs agents     [--issue <n>] [--for <agent-name>] [--json]
node <skill>/scripts/issue-start.mjs doctor     [--offline] [--json]
node <skill>/scripts/issue-start.mjs overview   <n> [<n>...] [--mermaid] [--offline] [--json]
node <skill>/scripts/issue-start.mjs progress   [<n>...] [--version <X.Y.Z>] [--json]
```

| 명령 | 보여 주는 것 | 출처 |
| --- | --- | --- |
| `operations` | 끝나지 않은 작업(진행 중·중단됨)과 복구 명령 | Journal `<git-common-dir>/samsara/journal/`, 이슈 lock, 워크트리 생성은 실제 Git 상태로 재조정 분류 |
| `worktrees` | 워크트리마다 이슈·브랜치·경로·dirty·붙은 agent | `git worktree list`, `git --no-optional-locks status` |
| `locks` | lock 파일과 소유자 상태 | `<git-common-dir>/samsara/locks/`, `~/.issue/locks/` |
| `queue` | merge scheduler 에 저장된 항목 | `<git-common-dir>/samsara/scheduler/` |
| `agents` | herdr agent 와 이슈·워크트리 대응 | `herdr agent list` |
| `doctor` | 위 전부와 환경, 설정 파일, 라벨·state 불일치 | 위 출처, 사용자·저장소 `settings.json`, 트래커 열린 이슈 목록 1회 |
| `overview` | 이슈 묶음의 의존 그래프와 이슈별 워크트리·agent·진행 작업·review·증거·PR·CI·scheduler, 흐름 통계 | 위 로컬 출처, `.issue/<n>/evidence/`, 트래커 이슈 조회(묶음의 이슈마다 1회), `gh pr list` 1회 |
| `progress` | 완료율 한 줄과 이슈별 단계·PR·담당 tab·막힌 이유·필요한 행동 표 | 위 로컬 출처, 트래커 이슈 조회(이슈마다 1회와, 열린 이슈의 관계·선행), `gh pr list` 1회, 열린 PR 의 CI |

## 원칙

- 읽기 전용이다. 조회 전후로 저장소, index, Journal, lock, scheduler 파일이 바뀌지 않는다. lock 은 잡거나 회수하지 않고 기록만 읽는다.
- 별도 이벤트 저장소·대시보드·cache 가 없다. 매번 Journal 과 실제 Git 상태에서 계산한다. 외부 telemetry 를 보내지 않는다.
- 조회 결과는 실행 승인의 근거가 아니다. `worktree --recover`, `issue-merge approve`·`merge`·`close`·`cleanup` 은 실행 직전에 실제 상태를 다시 보고 스스로 판정한다.
- `queue` 는 저장된 값이다. 실행 상태(`merging`·`verifying`·`completed`·`recovery-required`)는 `issue-merge schedule` 이 Journal 과 원격 상태로 다시 계산한다.
- `doctor`·`overview`·`progress` 는 네트워크를 쓴다. `doctor` 는 트래커의 열린 이슈를 한 번(최대 200개) 조회해 `status:close` 라벨이 붙은 열린 이슈(R-16)를 찾는다. `--offline` 이면 건너뛴다.
- watchdog(`/issue-watch`)의 `.issue/watchdog/` 와 정본이 겹치지 않는다. 이 조회는 상태를 따로 저장하지 않는다. watchdog 은 `queue` 를 읽어 표시하고 판정은 하지 않는다(#257, 설계 문서 [21](../../../docs/architecture/0.4.0/21-watch-integration.md)).

## overview

`overview 223` 은 #223 에서 선행(`## 선행 이슈` ∪ GitHub Blocked by)을 따라 닿는 이슈를 모두 모아 한 화면에 보여 준다. 번호를 여럿 주면 그 묶음 전체다.
이름이 `status` 가 아닌 것은 `issue-start.mjs status <n> <상태>` 가 이미 라벨을 바꾸는 쓰기 명령이기 때문이다. 조회 명령이 쓰기 명령과 이름을 나누면 인자 실수가 쓰기로 번지지 않는다.

- 의존 그래프는 `issue-merge deps` 와 같은 `dependencyGraph`·`analyzeDependencies` 로 매번 계산한다(ADR-020). 관계를 확인하지 못한 열린 이슈는 `unknown`, sub-issue·조상 사유가 있는 이슈는 착수 게이트처럼 ready 가 아니다. 사람용 출력은 위상 순서의 텍스트 그래프다. `--mermaid` 면 같은 그래프를 mermaid 로 낸다. JSON 에는 둘 다 실린다.
- 끝난 이슈(닫힘 또는 `status:close`)는 선행을 따라가지 않는 잎이다. 지난 기록의 순환이 지금 판정을 막지 않게 하는 `deps` 의 규칙과 같다.
- review·증거는 그 이슈 워크트리의 `.issue/<n>/evidence/` 를 먼저 보고, 없으면 증거가 미러된 주 체크아웃을 본다. `review.blocking` 은 `review.json` 의 critical·high 지적 수다.
- PR 은 저장소의 PR 을 한 번(최대 200개) 읽어 head 브랜치 이름의 이슈 번호로 붙인다. 저장소는 트래커와 같은 `provider.github.repo` 설정을 따르고, 없으면 origin 이다. 열린 PR 이 있으면 그것을, 없으면 가장 최근 PR 을 쓴다. 200개가 다 찼는데 그 이슈의 PR 이 없으면 상한 밖에 있을 수 있어 `pr: null` 이 아니라 `unknown` 이다. CI 는 표에 표시할 PR 만 따로 조회해 `pass`·`fail`·`pending`·`none` 으로 묶고, REST 목록으로 PR 을 찾았어도 CI 를 읽지 못하면 `unknown` 으로 표시한다.
- 원격 조회가 실패하면 그 값만 `unknown` 이다. 트래커를 못 읽은 이슈는 `tracker: "unknown"`, PR 목록을 못 읽으면 모든 이슈의 `pr.state`·`pr.ci` 가 `unknown` 이다. 어느 쪽인지는 `sources` 에 남는다. `--offline` 은 두 원격 조회를 모두 건너뛴다(`skipped`).
- 흐름 통계는 묶음 이슈의 Journal 작업과 scheduler 이력에서 계산한다. `durationMs` 는 시작부터 `completed` 까지, `startWaitMs` 는 시작부터 처음 `running` 까지다. `merge.waitMs` 는 scheduler 항목의 가장 이른 이력부터 처음 대기 상태(`discovered`·`waiting`·`blocked`·`ready`)를 벗어날 때까지다. 이력은 항목마다 최근 20개만 남아서 하한값이다. `holdReasons` 는 `waiting` 이력의 사유를 ` / ` 로 나눠 항목 수를 센다.
- Journal 은 30일·끝난 작업 200개까지만 남는다. 그보다 오래된 흐름은 통계에 없다.
- 결과는 표시용이다. merge·close·cleanup 이 이 출력을 읽어 판정하지 않는다.

## progress

"얼마나 됐어", "남은 이슈가 뭐야" 에 답하는 명령이다(#622). 버전(`version:<X.Y.Z>` 라벨)이나 이슈 번호 목록을 받고, 둘 다 주면 합친다. `--version` 은 `v` 를 붙여도 된다.

```text
v0.4.13 완료 3/8 (37%) · 남음 5 · 답 필요 1 · 막힘 2
```

- 첫 줄이 요약이다. herdr-orch 가 tab 이 끝나거나 막힐 때 알리는 줄도 이 줄이다. JSON 에서는 `line` 이다.
- 완료는 트래커에서 닫힌 이슈만 센다. `status:close` 라벨만 붙은 열린 이슈는 완료가 아니다. 백분율은 소수점 아래를 버리므로 전부 닫혀야 100% 다. 단계별 예상치는 넣지 않는다.
- 상태를 읽지 못한 이슈, 없는 번호, PR 번호는 전체 수에 들지만 완료나 남음으로 세지 않고 `확인 못 함` 으로 센다. 하나라도 있으면 `percent` 는 `null` 이고 `백분율 확인 못 함` 으로 적는다. 버전 라벨 목록을 읽지 못하거나 500개 이상이거나 비었으면 표를 내지 않고 exit 1 이다.
- PR·herdr·Journal·scheduler 를 읽지 못하면 그 칸만 `확인 못 함` 이고 `sources` 에 `unknown` 으로 남는다. herdr 를 못 읽으면 질문 수도 `null` 이다. 이슈의 상태나 열린 이슈의 막힌 이유를 일부라도 읽지 못하면 `blockedComplete` 가 `false` 이고 첫 줄에 `막힘 2 이상(일부 확인 못 함)`, 확인된 것이 없으면 `막힘 확인 못 함` 으로 적는다.
- 표는 답 필요 → 막힘 → 확인 못 함 → 진행 중 → 대기 → 완료 순이다. `답 필요`(`question`)는 herdr agent 상태가 `blocked`(질문 대기)인 이슈다. agent 가 작업 중이면 막힌 이유가 있어도 `진행 중` 이고 이유는 칸에 남는다.
- 막힌 이유는 끝나지 않은 선행·하위·상위 이슈, 선행 관계의 순환, CI 실패, 초안·닫힌 PR, merge 됐지만 열린 이슈, scheduler 보류·실패, 중단된 작업(오류 코드 포함)이다. 이유마다 `action` 이 있다. 이번 PR 의 merge 뒤 통합 검증이 실패한 이슈(`INTEGRATION_FAILED`, 판정은 scheduler 와 같다)에는 바로 닫으라고 하지 않고, 검증을 다시 통과시킨 뒤 `close --integration passed` 로 닫으라고 안내한다. scheduler 값은 저장된 것이라 다음 `issue-merge schedule` 에서 바뀔 수 있다.
- PR 목록(최대 200개)이 다 찼어도 이슈 번호보다 작은 번호의 PR 까지 읽었으면 그 이슈의 PR 은 없다고 본다. GitHub 는 이슈와 PR 이 번호를 함께 쓴다. 닫힌 PR 의 CI 는 조회하지 않고 `null` 이다.
- 저장소 하나만 지원한다. 여러 저장소에 걸친 배치는 저장소마다 따로 실행한다. 두 저장소의 수를 합치지 않는다.

## 판정

`operations` 의 `active` 는 그 이슈 lock(이슈를 모르는 작업은 그 워크트리 lock, `agent-launch` 는 그 이름의 `agent` lock)을 살아 있는 프로세스가 쥐고 있다는 뜻이다. 작업이 실제로 도는 중이라 복구 안내를 내지 않는다. 다른 명령이 같은 lock 을 쥐고 있는 동안에도 `active` 로 보이므로, 끝난 뒤 다시 조회한다.
`active: false` 인 끝나지 않은 작업은 중단된 것이다. 워크트리 생성은 `issue-recovery` 처리기로 브랜치·워크트리·HEAD·사용자 변경·이슈 메타데이터를 관측해 `recovery.classification` 을 채운다.

`locks` 의 `ownerState`

| 값 | 표시 | 뜻 |
| --- | --- | --- |
| `alive` | 살아 있음 | 소유 프로세스가 돈다 |
| `child-alive` | 살아 있음(자식) | 소유자는 끝났지만 lock token 을 물려받은 자식이 돈다 |
| `dead` | 회수 가능 | 소유자와 자식이 모두 없다. 다음에 같은 lock 을 잡는 명령이 자동으로 회수한다 |
| `reused-pid` | 회수 가능(PID 재사용) | 같은 PID 에 다른 프로세스가 떠 있다. 회수 대상이다 |
| `unknown` | 확인 불가 | 다른 호스트, 읽을 수 없는 기록, 비 Linux 의 자식 확인 불가. 자동으로 회수되지 않는다. 사람이 확인한 뒤 지운다 |

`kind` 는 `lock`(`*.lock`), `claim`(`*.lock.reclaim-<token>`, 회수 중), `pending`(`*.lock.<token>.tmp`, 대기자의 소유자 기록)이다.
`pending` 은 lock 을 기다리는 프로세스가 미리 써 둔 기록이라 lock 을 쥔 것이 아니다. 소유자가 살아 있거나 확인할 수 없으면 사람용 출력은 `대기 중`, doctor 는 `LOCK_WAITING`(info)으로 낸다. 쓰는 도중에 읽혀 확인할 수 없는 경우도 있어 지우라고 안내하지 않는다. 소유자가 끝난 pending 은 `회수 가능`(`LOCK_STALE`)이고 다음 획득이 지운다.

`agents` 는 작업 폴더가 이 저장소의 주 체크아웃이나 워크트리 안에 있는 agent 만 보여 준다. 이슈 번호는 저장소마다 따로라서 다른 저장소의 `issue-<N>` 은 이 저장소의 이슈에 붙은 것이 아니다.
`role` 은 agent 이름에서 정한다. `issue-<N>` 은 `start`, `merge-<N>-<M>…` 은 `merge`, 나머지는 `other` 다.
`issueIds` 는 이름의 번호와, agent 의 작업 폴더가 들어 있는 워크트리의 이슈 번호를 합친 것이다.
`--for <agent-name>` 은 그 이름으로 새 agent 를 띄우면 겹치는 agent 만 남긴다. 같은 이름이거나, 같은 이슈에 같은 역할(`merge` 끼리, 그 밖끼리)로 붙은 agent 다. herdr 의 agent 이름은 서버 전체에서 하나라 같은 이름은 다른 저장소의 agent 까지 본다. 이슈 대응은 이 저장소의 agent 만 본다.
herdr-orch `start-tab.sh` 는 tab 을 만들기 전에 이 조회를 부르고, 겹치는 agent 가 있으면 아무것도 만들지 않고 exit 4 로 멈춘다.
이 확인과 tab 생성은 `issue-start.mjs agent-launch <agent 이름> -- <명령>` 이 쥔 `agent` lock 안에서 한다(#257). 같은 이름을 다른 실행이 띄우는 중이면 감싼 명령을 실행하지 않고 exit 75, lock·Journal 오류는 exit 76 이다. `--observed-at <ms>` 를 주면 그 시각 뒤에 같은 이름의 `agent-launch` 기록이 갱신됐을 때도 exit 75 다(watchdog 교체 오케스트레이터).

## 복구 안내

| operationType | 안내 |
| --- | --- |
| `worktree-create` | `issue-start.mjs worktree <n> --branch <b> --path <p> --dry-run` 으로 분류를 보고, 이어서 하려면 `--recover`, 직접 확인한 기록을 닫으려면 `--dismiss <operationId>` |
| `pr-merge` | `issue-merge.mjs schedule --base <base>` 가 Journal 과 원격 PR 상태로 재조정 |
| `issue-close` | `issue-merge.mjs schedule --base <base>`. 이슈가 열려 있으면 승인 뒤 `issue-merge close --issue <n>` |
| `worktree-cleanup` | 워크트리가 남아 있으면 `issue-merge.mjs cleanup --worktree <p> --branch <b> --dry-run` 으로 확인한다. 이미 제거됐다면 남은 브랜치 정리를 확인하고 승인 뒤 `--dry-run` 자리에 `--recover` 를 넣어 실행한다. 브랜치 기록이 없는 작업에는 `--branch` 를 붙이지 않는다. |
| `conflict-push` | `git -C <p> status -sb`, `git ls-remote origin <b>` 로 해소 커밋이 원격에 있는지 확인 |
| `agent-launch` | `herdr agent list` 로 그 이름의 agent 가 떠 있는지 확인한다. 떠 있으면 띄우기는 끝난 것이다. 없으면 남은 tab 을 닫고 띄운 명령(`start-tab.sh`, watchdog)을 다시 실행한다. 워크트리 workspace 의 마지막 tab 을 닫으면 workspace 도 닫히고, `start-tab.sh` 가 다시 연다 |
| 그 밖 | Journal 기록을 열어 실제 상태와 대조 |

## exit code

| exit | 뜻 |
| --- | --- |
| 0 | 조회 완료. 문제가 있어도 0 이다. `doctor` 의 판정은 `ok` 로 본다. `doctor` 는 Journal·lock 경로 오류도 진단으로 내고 0 이다 |
| 1 | 조회 실패(저장소 아님, Journal 디렉터리가 symlink(대상이 없는 dangling symlink 포함), 안전하지 않은 lock 경로 등). `doctor` 는 해당하지 않는다. `--json` 이면 아래 오류 구조 |
| 2 | 잘못된 요청(알 수 없는 옵션) |

## JSON 구조

값은 타입이다. `a|b` 는 둘 중 하나, 키 끝의 `?` 는 그 객체가 `null` 일 수 있다는 뜻이다. 배열은 첫 원소가 원소 구조다.
`issue-observe.test.mjs` 가 실제 출력을 이 블록과 대조한다.

```json observe:operations
{
  "schema": "string",
  "command": "string",
  "operations": [
    {
      "operationId": "string",
      "operationType": "string",
      "issueId": "number|null",
      "branch": "string|null",
      "worktreePath": "string|null",
      "status": "string",
      "startedAt": "string",
      "updatedAt": "string",
      "errorCode": "string|null",
      "active": "boolean",
      "recovery?": {
        "classification": "string",
        "action": "string",
        "retryable": "boolean",
        "requiresApproval": "boolean",
        "reasons": ["string"],
        "observed": "object|null"
      },
      "suggestedAction": "string|null"
    }
  ],
  "unreadable": [{ "file": "string", "error": "string" }]
}
```

```json observe:worktrees
{
  "schema": "string",
  "command": "string",
  "worktrees": [
    {
      "path": "string",
      "branch": "string|null",
      "head": "string|null",
      "issueId": "number|null",
      "main": "boolean",
      "prunable": "boolean",
      "dirty": "boolean|null",
      "agents": ["string"]
    }
  ]
}
```

```json observe:locks
{
  "schema": "string",
  "command": "string",
  "locks": [
    {
      "path": "string",
      "kind": "string",
      "scope": "string|null",
      "id": "string|null",
      "operation": "string|null",
      "pid": "number|null",
      "host": "string|null",
      "acquiredAt": "string|null",
      "ownerState": "string",
      "reclaimable": "boolean",
      "ageMs": "number|null"
    }
  ]
}
```

```json observe:queue
{
  "schema": "string",
  "command": "string",
  "queues": [
    {
      "baseBranch": "string|null",
      "file": "string",
      "entries": [
        {
          "prNumber": "number",
          "issueId": "number|string|null",
          "branch": "string|null",
          "status": "string",
          "claimed": "boolean",
          "verdict": "string|null",
          "reasons": ["string"],
          "holdReason": "string|null",
          "retryCount": "number",
          "lastError": "string|null",
          "updatedAt": "string|null"
        }
      ]
    }
  ],
  "unreadable": [{ "file": "string", "error": "string" }]
}
```

```json observe:agents
{
  "schema": "string",
  "command": "string",
  "available": "boolean",
  "error": "string|null",
  "agents": [
    {
      "name": "string|null",
      "paneId": "string|null",
      "tabId": "string|null",
      "status": "string|null",
      "cwd": "string|null",
      "role": "string",
      "issueIds": ["number"],
      "worktreePath": "string|null"
    }
  ]
}
```

```json observe:overview
{
  "schema": "string",
  "command": "string",
  "roots": ["number"],
  "sources": { "tracker": "string", "pulls": "string", "agents": "string" },
  "dependencies": {
    "edges": [{ "from": "number", "to": "number" }],
    "cycles": [["number"]],
    "missing": ["number"],
    "notIssue": ["number"],
    "unknown": ["number"],
    "ready": ["number"],
    "order": "array|null"
  },
  "mermaid": "string",
  "issues": [
    {
      "number": "number",
      "title": "string|null",
      "root": "boolean",
      "tracker": "string",
      "statusLabel": "string|null",
      "predecessors": ["number"],
      "waitingOn": ["number"],
      "worktrees": [{ "path": "string", "branch": "string|null", "dirty": "boolean|null" }],
      "agents": [{ "name": "string|null", "status": "string|null", "role": "string" }],
      "operations": [{ "operationId": "string", "operationType": "string", "status": "string", "active": "boolean" }],
      "review?": { "status": "string", "blocking": "number|null", "reviewedSha": "string|null" },
      "evidence?": { "location": "string", "before": "number", "after": "number", "comment": "boolean" },
      "pr?": { "number": "number|null", "state": "string", "url": "string|null", "isDraft": "boolean|null", "ci": "string" },
      "scheduler": [
        { "baseBranch": "string|null", "prNumber": "number", "status": "string", "verdict": "string|null", "holdReason": "string|null" }
      ]
    }
  ],
  "flow": {
    "operations": [
      {
        "operationType": "string",
        "total": "number",
        "completed": "number",
        "unfinished": "number",
        "durationMs": { "count": "number", "medianMs": "number|null", "maxMs": "number|null" },
        "startWaitMs": { "count": "number", "medianMs": "number|null", "maxMs": "number|null" }
      }
    ],
    "merge": {
      "entries": "number",
      "waitingNow": "number",
      "waitMs": { "count": "number", "medianMs": "number|null", "maxMs": "number|null" },
      "holdReasons": [{ "reason": "string", "count": "number" }]
    }
  },
  "schedulerUnreadable": [{ "file": "string", "error": "string" }]
}
```

```json observe:progress
{
  "schema": "string",
  "command": "string",
  "version": "string|null",
  "line": "string",
  "summary": {
    "total": "number",
    "closed": "number",
    "open": "number",
    "unverified": "number",
    "percent": "number|null",
    "questions": "number|null",
    "blocked": "number",
    "blockedComplete": "boolean"
  },
  "questions": [{ "agent": "string|null", "tabId": "string|null", "paneId": "string|null", "issueIds": ["number"] }],
  "issues": [
    {
      "number": "number",
      "title": "string|null",
      "url": "string|null",
      "state": "string",
      "tracker": "string",
      "statusLabel": "string|null",
      "stage": "string",
      "pr?": { "number": "number|null", "state": "string", "url": "string|null", "isDraft": "boolean|null", "ci": "string|null" },
      "agents": [{ "name": "string|null", "status": "string|null", "tabId": "string|null", "paneId": "string|null" }],
      "blockers": [{ "code": "string", "reason": "string", "action": "string" }]
    }
  ],
  "sources": { "pulls": "string", "agents": "string", "operations": "string", "scheduler": "string" }
}
```

`progress` 의 `issues[].state` 는 `question`·`blocked`·`unverified`·`active`·`waiting`·`done`, `tracker` 는 `open`·`closed`·`unknown` 이다.

`schedulerUnreadable` 은 `queue` 의 `unreadable` 과 같다. 파일 전체를 쓸 수 없으면(JSON 아님·`schemaVersion`·`entries`·`baseBranch`·`repositoryId`) 그 파일의 항목은 `issues[].scheduler` 에 들지 않고, 일부 항목만 어긋나면 나머지 항목은 그대로 든다.

`tracker` 는 `open`·`done`·`missing`(없는 번호)·`not-issue`(PR 번호)·`unknown`(조회 실패) 이다. `sources.*` 는 `ok`·`unknown`·`skipped` 다.
`order` 는 선행이 앞에 오는 위상 순서이고 순환이 있으면 `null` 이다. `pr` 이 `null` 이면 그 이슈의 PR 이 없다는 뜻이고, 조회 실패와는 `state: "unknown"` 으로 구분한다.

`doctor` 의 `findings[]` 는 설계 25장 오류 구조에 `severity`(`error`·`warn`·`info`)를 더한 것이다. `ok` 는 `error` 가 하나도 없을 때 `true` 다.
`checks[].status` 는 `ok`·`warn`·`error`·`unknown`·`skipped` 다.
`settings` 점검은 사용자 설정(`~/.issue/settings.json`, 없으면 legacy)과 저장소 설정을 다른 명령이 읽는 방식 그대로 읽는다. doctor 와 overview 는 트래커를 정할 때도 설정 파일을 쓰지 않는다(legacy 이전 없음). 읽지 못하면 그 파일을 읽는 명령이 모두 멈추므로 `[error]` 다. 이때 `tracker` 는 `skipped` 다.

```json observe:doctor
{
  "schema": "string",
  "command": "string",
  "ok": "boolean",
  "checks": [{ "name": "string", "status": "string", "detail": "string" }],
  "findings": [
    {
      "severity": "string",
      "code": "string",
      "message": "string",
      "operationId": "string|null",
      "observedState": "object|null",
      "expectedState": "object|null",
      "retryable": "boolean",
      "recoveryRequired": "boolean",
      "suggestedAction": "string|null"
    }
  ]
}
```

조회가 실패하면(exit 1·2) `--json` 출력은 아래 구조다.

```json observe:error
{
  "schema": "string",
  "command": "string",
  "error": {
    "code": "string",
    "message": "string",
    "operationId": "string|null",
    "observedState": "object|null",
    "expectedState": "object|null",
    "retryable": "boolean",
    "recoveryRequired": "boolean",
    "suggestedAction": "string|null"
  }
}
```

## doctor 의 코드

| code | severity | 뜻 |
| --- | --- | --- |
| `RECOVERY_REQUIRED` | error | 중단된 Journal 작업, 또는 scheduler 의 복구 대기 항목 |
| `SETTINGS_CORRUPT`, `SETTINGS_UNREADABLE`, `SETTINGS_SYMLINK_LOOP` | error | 사용자·저장소 설정 파일을 읽지 못함(JSON·객체 아님, schemaVersion 오류, 디렉터리·권한 없음, 링크 순환). 조치는 그 파일을 고치거나 지우는 것이다 |
| `SETTINGS_MIGRATION_PENDING` | warn | 사용자 설정이 아직 legacy 위치(`~/.issue-plugin/settings.json`)에만 있다. doctor 는 옮기지 않고 그 자리에서 읽는다. 트래커를 쓰는 명령(`issue-start fetch`, `issue-merge inventory` 등)이 한 번 옮긴다 |
| `SETTINGS_INVALID`, `SETTINGS_SECRET` | error | 스키마에 맞지 않는 값(상위 키가 객체가 아님 포함)이나 설정 파일에 든 credential |
| `OPERATION_RUNNING` | info | 살아 있는 프로세스가 진행 중인 작업 |
| `JOURNAL_CORRUPT`, `JOURNAL_UNSUPPORTED_SCHEMA`, `JOURNAL_UNSAFE_PATH`, `JOURNAL_PERMISSION_DENIED` | error | 읽지 못한 Journal 파일. `JOURNAL_PERMISSION_DENIED` 는 읽을 권한이 없는 파일이다 |
| `LOCK_HELD` | info | 살아 있는 소유자가 쥔 lock (`kind` 가 `lock`·`claim`) |
| `LOCK_WAITING` | info | lock 을 기다리는 프로세스의 대기 기록(`pending`) |
| `LOCK_STALE` | warn | 회수 가능한 lock. 다음 획득이 회수한다 |
| `LOCK_OWNER_UNKNOWN` | error | 소유자를 확인할 수 없는 lock. 사람이 확인 뒤 지운다 |
| `LOCK_UNSAFE_PATH` | error | lock 폴더나 그 상위 폴더가 symlink·링크 루프·대상 없는 symlink·다른 사용자 소유·디렉터리가 아닌 파일이거나 읽을 수 없어 그 범위(`~/.issue/locks/` 또는 저장소 `samsara/locks/`)의 lock 을 읽지 못함, lock 파일 자체가 symlink 라 그 파일을 읽지 않음, 또는 lock 을 잡고 쓸 폴더(사용자 범위는 `~/.issue` 와 `locks/`)에 읽기·쓰기 권한이 없음(doctor 만 보고, 조회 명령은 읽을 수 있으면 그대로 읽는다). 메시지 괄호 안에 사유가, `suggestedAction` 에 조치가 있다. 그 경로만 빼고 나머지 lock 과 진단은 계속한다. 저장소 범위를 못 읽으면 진행 중인 작업도 `RECOVERY_REQUIRED` 로 보일 수 있다. `operations`·`locks` 는 같은 상태에서 exit 1 이다 |
| `WORKTREE_MISSING` | warn | 등록됐지만 폴더가 없는 워크트리 |
| `SCHEDULER_CORRUPT`, `SCHEDULER_UNSUPPORTED_SCHEMA` | error | 읽지 못한 scheduler 파일. `SCHEDULER_UNSUPPORTED_SCHEMA` 는 `schemaVersion` 이 다른 파일, `SCHEDULER_CORRUPT` 는 JSON 이 아니거나 `entries` 가 객체가 아니거나 `baseBranch`·`repositoryId` 가 파일 위치와 다른 파일, 또는 객체가 아니거나 허용되지 않는 `status`·`prNumber`(항목 키와 같아야 한다)·`issueId`·`retryCount`·`history`·`settledOperations`·`observedAt`(비었거나 지나간 ISO 시각) 모양이 맞지 않는 항목이 섞인 파일(나머지 항목은 그대로 보여 준다). `issue-merge schedule` 도 같은 규칙(`issue-scheduler-store.mjs`)으로 같은 코드를 내고 멈춘다 |
| `SCHEDULER_FAILED` | warn | 재시도 상한을 넘은 scheduler 항목 |
| `OWNERSHIP_MISMATCH` | error | 한 이슈에 merge 가 아닌 agent(착수 tab, 그 워크트리 안에서 도는 agent)가 둘 이상. `start-tab.sh` 가 막는 조합과 같다 |
| `LABEL_STATE_MISMATCH` | error | 열린 이슈에 `status:close` 라벨(R-16) |
| `REMOTE_STATE_UNKNOWN` | warn | 트래커 조회 실패로 라벨·state 를 확인하지 못함 |

다른 명령의 오류 코드와 exit code 대응은 저장소의 `docs/architecture/0.4.0/19-error-code-map.md` 에 있다.
