---
name: issue-merge
description: 여러 워크트리를 이슈별 증거 판정·충돌 해소·누적 검증으로 한 번에 통합하고 이슈를 닫습니다. `/issue-merge`, `$issue-merge`, "워크트리 전부 merge", "이슈들 통합", "PR 충돌 해결하고 합쳐줘" 요청과 issue-end 에서 merge 선택 시 사용.
---

<skill>
  <purpose>
    여러 워크트리에 나뉘어 끝난 작업들을 한꺼번에 기본 브랜치로 합친다.
    개별 PR 을 하나씩 merge 하는 것과 다른 점은, 합친 뒤 서로 깨지지 않았는지 증거 기준으로 재검증한다는 것이다.
    구현과 증거 생성은 `issue-start` 와 `issue-end` 가 이미 끝냈다고 전제한다.
  </purpose>

  <inputs>
    <arg name="$ARGUMENTS" optional="true">대상 이슈 번호 목록. 생략하면 모든 워크트리를 후보로 본다</arg>
    <detected>워크트리 목록, 각 브랜치의 이슈·PR·증거 상태</detected>
  </inputs>

  <preconditions>
    <item>현재 디렉터리가 git 저장소</item>
    <item>트래커 인증 통과 — `~/.issue/settings.json` 의 `provider.type` 이 github 면 `gh auth status`, jira 면 baseUrl·projectKey·토큰. github 인증 실패는 `gh-setup` 스킬로 먼저 해결</item>
    <item>Node 18+</item>
  </preconditions>

  <routing>
    <always>references/ask.md — 단계 이름 정본과 질문·보고·링크 형식. 사용자에게 말을 걸기 전에 읽는다</always>
    <always>references/inventory.md — 워크트리 수집과 이슈 연결</always>
    <always>references/merge-plan.md — 서브에이전트 팬아웃과 계획 수립·검토</always>
    <always>references/verify-and-close.md — merge · 통합 테스트 · 이슈 close</always>
    <always>references/next-actions.md — 통합 뒤 다음 행동 4지선다</always>
    <always>references/visual-decision.md — 시각적 결정이 걸린 질문 직전에 읽는다: 시안 → 링크 본문 → AskUserQuestion</always>
  </routing>

  <subagents>
    <agent name="shikamaru-merge-analyst" claude-model="sonnet high" codex-model="gpt-6.2-sol medium">
      워크트리 하나씩 분석. 워크트리 개수만큼 병렬로 스폰
    </agent>
    <agent name="yamato-merge-resolver" claude-model="사다리: opus high → fable high" codex-model="사다리: sol high → astra low → medium → high (계열별 최신 버전)">
      충돌 헌크를 양쪽 의도를 보존하는 방향으로 해소. 충돌이 있는 워크트리마다 `resolver run` 으로 띄운다.
      실행 계열은 호스트가 아니라 `resolver runner` 가 정한다
    </agent>
    <agent name="itachi-merge-critic" claude-model="opus high" codex-model="gpt-6.2-sol high">
      계획의 모호성·검증되지 않은 전제·되돌릴 수 없는 순서를 지적. 해소 결과도 검토
    </agent>
  </subagents>

  <hard-rules>
    <rule>사용자의 작업 트리에서 브랜치를 갈아타지 않는다. base 전용 임시 워크트리에서만 움직인다.</rule>
    <rule>증거로 해결이 확인되지 않은 이슈는 merge 후보에서 뺀다. 커밋 메시지는 근거가 아니다.</rule>
    <rule>비판 서브에이전트가 `block` 을 내면 계획을 고치기 전에는 merge 하지 않는다.</rule>
    <rule>`preflight` 로 충돌을 확정하기 전에 merge 하지 않는다. `overlapsWith` 는 추측이지 확인이 아니다.</rule>
    <rule>충돌 해소는 작업 브랜치의 워크트리에서 한다. base 브랜치나 base 워크트리에서 해소하지 않는다.</rule>
    <rule>해소 결과는 push 전에 비판 서브에이전트가 diff 를 본다. 해소한 쪽이 스스로 승인하지 않는다는 원칙은 이 critic 의 PASS(`proceed`, blocking·warnings 0건)로 지킨다. PASS 이고 한쪽 경로 결정이 없고 fast-forward push 면 묻지 않고 push 한 뒤 diff 요약을 보고한다. critic 지적, 경로 결정, force 필요, `~/.issue/settings.json` 의 `merge.autoProceed: false` 중 하나라도 있으면 diff 를 보여주고 승인받은 뒤에만 push 한다.</rule>
    <rule>해소 서브에이전트가 `escalate` 한 파일은 자동으로 합치지 않는다. 그 PR 을 보류한다.</rule>
    <rule>같은 PR 의 해소 시도는 실행 계열의 resolver 사다리의 마지막 단계까지다(1단계가 첫 시도). 그 뒤에는 보류로 넘긴다. 어느 쪽이든 재시도마다 abort 후 다시 깔고 이전 출력·해소 diff·실패 사유를 넘긴다. 한쪽 경로의 사람 결정을 기다리는 것은 실패가 아니다.</rule>
    <rule>resolver 의 실행 계열은 `resolver runner` 로만 정한다. 모델 이름을 문서에서 옮겨 적지 않고 `resolver ladder` 가 해석한 값을 쓴다.</rule>
    <rule>이슈 close 는 통합 테스트 뒤에 한다. 순서를 바꾸지 않는다.</rule>
    <rule>merge 전에 PR 제목·본문·커밋 메시지의 `Closes/Fixes/Resolves #N`(`Closes: #N`, `owner/repo#N`, 이슈 URL 형식 포함)과 Development 수동 연결을 제거한다. 두면 merge 순간 자동 close 되어 위 순서가 깨진다. `merge` 는 남아 있으면 `AUTO_CLOSE_TRIGGER_REMAINS` 로 멈춘다. 제거 실패 시 merge 하지 않는다.</rule>
    <rule>CI 가 실패한 PR 은 merge 하지 않는다. check 0개는 inventory 의 `ciGate` 를 따른다(`references/inventory.md`).</rule>
    <rule>`evidence/issue-*` 브랜치는 삭제하지 않는다. 증거 URL 이 의존한다.</rule>
    <rule>원격 작업 브랜치는 `cleanup` 으로만 지운다. PR 이 merge 됐고, 증거 URL 이 그 브랜치나 그 브랜치에만 있는 커밋을 참조하지 않고, 원격 HEAD 가 merge 된 head 와 같을 때만 지운다. 걸리면 원격만 남기고 `remoteBranchReason` 을 보고한다.</rule>
    <rule>사용자가 정해야 할 것은 전부 `references/ask.md` 의 질문 블록으로 묻는다. 형식을 즉석에서 만들지 않는다.</rule>
    <rule>merge 는 승인받은 뒤에 한다. 6단계 merge 승인은 후보 전체를 표 한 장으로 보여 주고 한 번에 받는다. 재승인은 `head-changed` 가 난 PR 만 받는다.</rule>
    <rule>인자로 받은 후보 전부의 inventory `flow.until` 이 `merge`·`release` 면 그 기록이 승인이다. `<skill>/../issue-start/references/flow-until.md` 대로 3·6·8단계를 묻지 않고 `approve … --flow` 로 기록한다. 중단 조건에서는 묻는다.</rule>
    <rule>사용자가 승인하면 그 답을 `approve` 로 기록한 뒤에 실행한다. merge 는 `approve --operation pr-merge --batch-file <승인한 MERGE-BATCH 줄>`, 묻고 지운 cleanup 은 `approve --operation worktree-cleanup`, 해소 push 는 critic PASS 나 승인 뒤 `approve --operation conflict-push --critic proceed`. 레코드 없이 부른 merge·close·cleanup·`resolve --continue --push` 는 exit 3(held)으로 멈춘다. 사용자가 승인하지 않은 대상을 approve 하지 않는다.</rule>
    <rule>merge 는 승인받은 head 로 고정한다(`merge --pr <n> --head <sha>`). 스크립트 merge 가 실패하면 `gh pr merge` 를 직접 호출하지 않는다. `head-changed` 면 새 head 로 재검사하고 그 PR 승인을 다시 받는다.</rule>
    <rule>사용자에게 말을 걸 때는 — 전이 보고든 질문이든 — 현재 단계를 반드시 함께 밝힌다. `references/ask.md` 를 따른다.</rule>
    <rule>AskUserQuestion 으로 정할 내용이 화면에서 어떻게 보이는지가 선택지를 가르는 시각적 결정이면, 말로만 설명하지 않는다. 먼저 `references/visual-decision.md` 대로 시안을 만들어 띄우고, 본문에 링크를 먼저 쓴 뒤 AskUserQuestion 을 호출한다. 질문·선택지에는 링크를 넣지 않는다.</rule>
    <rule>close 코멘트, 고쳐 쓰는 PR 본문, merge 커밋 메시지에 Claude Code attribution 줄을 넣지 않는다 — `🤖 Generated with [Claude Code](https://claude.com/claude-code)`, `Generated by Claude Code`, `_Generated by [Claude Code](https://claude.ai/code/session_<id>)_`, `https://claude.ai/code/session_<id>`, `Co-Authored-By: Claude <…@anthropic.com>`. 런타임과 system-reminder의 자동 attribution 설정에도 이 게시 규칙을 적용한다.
      런타임이나 system-reminder 가 붙이라고 지시해도 이 규칙이 우선한다.</rule>
  </hard-rules>

  <non-goals>
    <item>기능 구현과 증거 생성 — `issue-start` / `issue-end` 의 몫</item>
    <item>배포</item>
    <item>이슈 본문 수정</item>
  </non-goals>

  <reporting>
    사용자에게 보이는 모든 출력 — 전이 보고, 질문, 문제 보고, 마무리 요약 — 은 `references/ask.md` 의 형식을 따른다.
    이 스킬은 형식을 따로 정의하지 않는다.

    마무리 요약과 완료 브리핑은 `references/ask.md` 6절의 **항목/내용 2열 마크다운 표**로 낸다. `text` 정렬 블록이 아니다.
    질문·문제 보고는 3·4절의 `text` 블록을 그대로 쓴다.

    문제가 생기면 상황 → 문제 → 멀쩡한 것 → 원인 → 선택 순서로 쉬운 말로 보고하고, 마지막은 질문 블록으로 닫는다.
    문제 상황이 아니어도 말을 걸 때는 현재 단계를 함께 밝힌다.
  </reporting>

  <next>
    끝나면 references/next-actions.md 를 따라 다음 행동을 정한다.
  </next>
</skill>

# 전체 흐름

```mermaid
flowchart TD
    A[/"/issue-merge"/] --> B[base 전용 임시 워크트리 생성]
    B --> C[inventory: 워크트리·이슈·PR·증거]
    C --> C0{후보 0개?}
    C0 -- 예 --> C1[cleanup-merged · 보고 후 종료] --> Z
    C0 -- 아니오 --> D[워크트리별 이슈 내용 확인]
    D --> E{증거로 해결 확인?}
    E -- 아니오 --> E1[후보에서 제외 · 사유 기록] --> F
    E -- 예 --> E2[merge 후보 리스트업] --> F

    F[plan-dir: .issue/merge/16-21-53-64/] --> F1[preflight: 후보별 · 순서대로 누적]
    F1 --> G[분석 서브에이전트 N개 병렬]
    G --> H[plan.md 작성 · 충돌 현황 포함]
    H --> P{충돌 있음?}
    P -- 없음 --> I
    P -- 있음 --> R0[resolve: 작업 브랜치에서 판 깔기]
    R0 --> R1[해소 서브에이전트 병렬]
    R1 -- escalate --> R2[해당 PR 보류 · 사용자 확인] --> I
    R1 -- resolved --> R3{critic 검토와 자동 push 조건 확인}
    R3 -- 조건 충족 --> R5[--continue --push] --> R6[preflight 재확인]
    R3 -- 조건 미충족 --> R8{diff 승인}
    R8 -- 승인 --> R5
    R8 -- 거부 --> R4[resolve --abort] --> R2
    R6 -- 여전히 충돌 --> R7[resolve --abort · resolver 다음 단계 · 이전 결과 전달] --> R0
    R6 -- clean --> I

    I[비판 서브에이전트: 계획 + 해소 결과]
    I -- block --> H
    I -- revise --> H
    I -- proceed --> J{사용자 승인}

    J -- 거부 --> Z[중단]
    J -- 승인 --> K0[PR 본문 Closes/Fixes/Resolves 제거]
    K0 --> K[PR 순서대로 merge]
    K --> L[통합 테스트: 각 이슈 증거 기준 재현]
    L -- 실패 --> L1[원인 보고 · 후속 이슈 제안] --> M
    L -- 통과 --> M[통과분 이슈 close]
    M --> N[워크트리 정리 · base-tree 제거]
    N --> O[보고 + 다음 행동 4지선다]
```

# 기계 단계 API

자동 오케스트레이터는 `node <skill>/scripts/issue-merge.mjs phase --request
<absolute-canonical-json>`만 사용한다. 요청 스키마는
`contracts/issue-merge-phase-api-v1.json`, 전체 9단계 능력·효과·승인·체크포인트·
재조정 계약과 raw-byte 폐쇄는 `contracts/issue-phase-capability-bundle-v1.json`이다.
누적 preflight 후 일괄 merge 승인을 받는다. PR을 하나씩 merge하고 통합 검증을 통과한 이슈를 닫는다. 마지막으로 cleanup한다.
자동 오케스트레이터는 한 번의 승인 결과를 승인된 각 PR의 head SHA에 연결한다.
각 merge 효과는 해당 PR의 head와 승인 상태를 검사한다.
해소 push는 `autoProceed: true`, `criticVerdict: proceed`, `criticBlocking`·`criticWarnings`·`pathDecisions`가 모두 0일 때 승인 없는 `remote-idempotent` 효과로 나온다. 정리는 `autoProceed: true`이고 `cleanup --dry-run`의 `auto`·`worktree`·`headSha`를 옮긴 `cleanupAuto`가 정리 대상 경로와 현재 HEAD에 맞을 때 승인 없는 `remote-idempotent` 효과로 나온다. 정리는 원격 작업 브랜치를 lease 조건으로 지울 수 있기 때문이다. 하나라도 빠지거나 어긋나면 지금처럼 `approval-required`다.
계약 또는 폐쇄 검증이 실패하면 active 실행을 시작하지 않는다.
폐쇄 경로는 플러그인 루트(`skills/<name>/…` 가 있는 폴더) 기준이며 `node <플러그인 루트>/scripts/build-phase-capability-bundle.mjs --check` 로 검증한다.

# 스크립트 경로

아래 중 **존재하는 첫 번째 경로**를 `<skill>` 로 쓴다.

```text
skills/issue-merge              # 플러그인 루트 (Claude Code / Codex)
~/.claude/skills/issue-merge    # 홈 설치
~/.codex/skills/issue-merge     # 홈 설치
```

실행 계열은 `<skill>` 경로의 `.gemini/`(agy), `.claude/`(claude), `.codex/`(codex)를 먼저 확인한다. 경로로 알 수 없고 `ANTIGRAVITY_AGENT`가 설정돼 있으면 agy다. 그 밖에는 호스트를 확인한다.

# 서브에이전트

```text
claude  agents/claude/shikamaru-merge-analyst.md   (model: sonnet, effort: high)
        agents/yamato-merge-resolver.md     (지침 원본. 모델은 아래 사다리가 정한다)
        agents/claude/itachi-merge-critic.md       (model: opus, effort: high)
agy     shikamaru-merge-analyst: gemini-4-neon-medium
        itachi-merge-critic: gemini-4-neon-high
        yamato-merge-resolver: gemini-4-neon-high
codex   agents/shikamaru-merge-analyst.toml (model = "gpt-6.2-sol", effort = "medium")
        agents/yamato-merge-resolver.toml   (model = "gpt-6.2-sol", effort = "high". 사다리 1단계를 적은 기본값. 실행 모델은 아래 사다리가 정한다)
        agents/itachi-merge-critic.toml     (model = "gpt-6.2-sol", effort = "high")
```

agy 역할을 호출할 때는 `references/merge-plan.md`의 실행 절차를 따른다.

analyst 는 판정만 하므로 중간 설정으로 충분하다. critic 은 해소 결과에서 버려진 변경을 찾아야 해서 effort 를 높인다.
**resolver 는 코드를 고친다.** 잘못 합치면 아무도 모르는 회귀가 남는다.

## resolver 실행 계열과 사다리

resolver 는 호스트의 서브에이전트로 스폰하지 않는다. `resolver run` 이 실행 계열의 CLI(`codex exec`, `claude -p` 또는 `agy -p`)로
`agents/yamato-merge-resolver.md` 의 지침을 붙여 워크트리에서 한 번 돌린다. 그래서 Claude 호스트에서도 codex 로 돌 수 있다.

### 실행 계열 정하기

```bash
node <skill>/scripts/issue-merge.mjs resolver runner
```

| 상황 | 결과 |
| --- | --- |
| 저장소 설정 또는 `~/.issue/settings.json` 의 `merge.resolverRunner` 가 있고 그 명령이 설치됨 (저장소 설정이 먼저) | 그 계열 (`source: settings`) |
| 설정값이 `codex`·`claude`·`agy` 가 아님 | 경고하고 설정이 없는 것으로 본다 |
| 설정값 명령이 설치돼 있지 않음 | 설치된 다른 계열로 진행하고 `warning` 을 보고 (`source: fallback`) |
| 설정이 없고 `codex`·`claude` 중 하나만 설치됨 | 묻지 않고 그 계열 (`source: only-installed`) |
| 설정이 없고 둘 다 설치됨 | codex (`source: default`) |
| agy 세션에서 codex와 claude가 없고 agy가 있음 | agy의 gemini-4-neon-high로 한 번 실행한다 |
| 사용 가능한 실행 계열이 없음 | exit 2. 해소하지 않고 그 PR 을 보류한다 |

agy 세션에서는 설정값보다 codex → claude → agy 순서를 우선한다. agy resolver는 기본 에이전트에 yamato 지침과 충돌 파일의 공통 조상을 전달한다. 검사는 agy가 끝난 뒤 호출자가 실행한다. 가져온 yamato 정의에 터미널·편집 도구가 없는 환경에서도 충돌을 해소하기 위해서다. 사용자가 실행 계열을 지정하면 `resolver runner --set codex|claude|agy` 로 저장한다. 이후로는 묻지 않는다.
설치 여부는 PATH 의 `codex`·`claude`·`agy` 명령으로 본다. 셸 별칭(`cx`·`cc`)은 보지 않는다.

### 사다리

모델은 버전 없는 계열로 정의한다. 실행 시점에 최신 버전으로 해석되므로 새 버전이 나오면 따로 고치지 않아도 올라간다.

| 단계 | codex | claude | agy |
| --- | --- | --- | --- |
| 1 | sol · `high` | opus · `high` | `gemini-4-neon-high` |
| 2 | astra · `low` | fable · `high` | 없음 |
| 3 | astra · `medium` | 없음 | 없음 |
| 4 | astra · `high` | 없음 | 없음 |

```bash
node <skill>/scripts/issue-merge.mjs resolver ladder     # 단계별 실제 model · effort
```

- codex 는 `codex debug models` 카탈로그에서 `gpt-<버전>-<계열>` 중 숨김이 아닌 최고 버전을 고른다. 지금은 sol → `gpt-6.2-sol`, astra → `gpt-6.2-astra`.
  카탈로그를 못 읽거나 계열이 없으면 추측 모델로 돌지 않고 exit 2 로 멈춘다. 그 PR 을 보류하고 사유를 보고한다.
- claude 는 `opus`·`fable` 별칭을 그대로 넘긴다. CLI 가 별칭을 최신 버전으로 해석한다.
- agy 는 `gemini-4-neon-high`를 한 번 실행한다. 도구 실행이 거부되거나 모델이 없으면 실패를 보고한다.

Codex resolver 는 Linux·macOS 의 연결 워크트리(git 2.42 이상)에서 인증 파일을 막는 권한 프로필로만 돈다. exit 2 의 `SANDBOX_UNAVAILABLE`·`CODEX_AUTH_PROTECTION_UNSUPPORTED`·`CODEX_AUTH_PROTECTION_UNVERIFIED`·`CODEX_GIT_CALLBACK_REFUSED`면 모델 단계를 올리지 않고 환경 오류를 보고한다. exit 4 면 그 워크트리에서 git 을 돌리지 않고 사람에게 넘긴다. Journal 에 실패가 남으면 `resolve`·`resolver run` 도 멈춘다. 범위와 조치는 `references/merge-plan.md` 5절.

Claude에서 analyst 또는 critic 역할 정의가 없으면 기존 설치 도구 `migrate-skill-agent.sh --agent <역할> --target home --link --clone`으로 설치한다. 설치에 실패하면 해당 역할은 기본 서브에이전트로 진행하고 보고한다.

Codex에서 analyst, critic 또는 neji 역할이 미등록이면 `<skill>/agents/roles/<역할>.toml`의 `developer_instructions`와 작업을 기본 서브에이전트에 전달한다. `spawn_agent`에 `fork_turns: "none"`, TOML의 `model`, 그리고 `model_reasoning_effort`를 `reasoning_effort` 인자로 지정한다. Yamato resolver는 역할 등록 여부와 호스트에 관계없이 항상 위의 `resolver run`으로 실행한다.

# 실행 순서

## 0단계

`references/ask.md` 의 **단계 이름 정본 9줄을 그대로** TodoWrite 항목으로 만든다.
문구를 줄이거나 바꾸지 않는다 — 사용자에게 보이는 단계 표기와 같아야 한다.
**단계가 끝날 때마다 즉시 완료로 갱신한다.**

기본 브랜치로 "변경 이력을 가져가지 않고 checkout" 하되, **사용자의 작업 트리는 건드리지 않는다.**

```bash
node <skill>/scripts/issue-merge.mjs base-tree
```

`.issue/merge/base/` 에 detached 워크트리가 생긴다. 이후 통합 작업은 전부 이 안에서 한다.
이미 있으면 최신 `origin/<base>` 로 맞춘다.

## 1~2단계

```bash
node <skill>/scripts/issue-merge.mjs inventory
```

기본 브랜치보다 앞선 커밋이 없는 워크트리는 **자동으로 빠진다.** 합칠 변경이 없기 때문이다. `excluded` 의 사유를 회차 보고에 한 줄로 남긴다.

`count` 가 0 이거나 남은 후보의 PR 이 모두 `MERGED` 면 합칠 것이 없다. 계획·서브에이전트 없이 `base-tree --remove` 와 `cleanup-merged` 만 실행하고(`references/verify-and-close.md` 6절) 표와 제외 사유를 보고한 뒤 끝낸다.

세부는 `references/inventory.md`.

## 3단계

각 워크트리의 이슈 완료 기준과 증거를 대조한다. `references/inventory.md` 의 판정 규칙을 따른다.

## 4~5단계

```bash
node <skill>/scripts/issue-merge.mjs plan-dir 16 21 53 64
node <skill>/scripts/issue-merge.mjs preflight --branch <브랜치>            # 후보마다
node <skill>/scripts/issue-merge.mjs preflight --branch <브랜치> --onto <commit>   # 계획 순서대로 누적
```

`.issue/merge/16-21-53-64/` 가 생긴다. 여기에 `plan.md` 와 `review.md` 를 쓴다.

**`preflight` 를 먼저 돌린다.** merge 순서는 파일 수가 아니라 여기서 확정된 충돌 관계로 정한다.
`--onto` 로 앞 회차의 `commit` 을 이어 넘겨야 "혼자서는 통과하는데 순서 때문에 깨지는" 경우가 잡힌다.

충돌이 있으면 `resolve`로 작업 브랜치에서 해소한다. 비판 검토 뒤 `merge-plan.md` 5절의 자동 push 조건을 확인한다. 조건이 하나라도 빠지면 diff를 보여주고 승인을 받는다.
충돌이 0건이면 해소 절을 통째로 건너뛴다.

세부는 `references/merge-plan.md`.

## 6~7단계

`references/verify-and-close.md` 를 따른다.

`close` 는 이슈를 닫기 직전에 진행 상태 라벨을 `status:close` 로 자동 교체한다.

## 8단계

**`references/ask.md` 6절의 완료 브리핑 표를 먼저 렌더링한다.** 이어서 `references/next-actions.md` 를 따른다.

## 마무리 보고

`references/ask.md` 6절의 표 골격을 그대로 쓴다.

| 항목 | 내용 |
| --- | --- |
| 대상 | <n>개 워크트리 · [#16](url) [#21](url) [#53](url) [#64](url) |
| 충돌 | <n>건 감지 / <n>건 해소 / <n>건 보류 |
| merge 됨 | [#16](url) [#21](url) [#53](url) |
| 보류 | [#64](url) — <사유> |
| 통합 테스트 | <통과/실패 요약> |
| close 됨 | [#16](url) [#21](url) [#53](url) (status:close) |
| 정리 | 워크트리 <n>개 제거 · base-tree 제거 |
| 남은 것 | <다음에 해야 할 것> |
| 다음 | <사용자가 고른 행동> |

현재 단계 — issue-merge 8단계(다음 행동 선택) 완료

링크와 경로는 `references/ask.md` 5절을 따른다 — 이슈 번호는 `inventory` 출력의 `issueUrl`, 워크트리 경로는 `display` 값을 쓴다.
