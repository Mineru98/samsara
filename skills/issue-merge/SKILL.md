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
    <agent name="shikamaru-merge-analyst" claude-model="opus" codex-model="gpt-6.1-terra medium">
      워크트리 하나씩 분석. 워크트리 개수만큼 병렬로 스폰
    </agent>
    <agent name="yamato-merge-resolver" claude-model="사다리: opus high → fable low → medium → high" codex-model="사다리: sol medium → high → astra low → medium (계열별 최신 버전)">
      충돌 헌크를 양쪽 의도를 보존하는 방향으로 해소. 충돌이 있는 워크트리마다 `resolver run` 으로 띄운다.
      실행 계열은 호스트가 아니라 `resolver runner` 가 정한다
    </agent>
    <agent name="itachi-merge-critic" claude-model="opus" codex-model="gpt-6.1-sol high">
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
    <rule>같은 PR 의 해소 시도는 실행 계열의 resolver 사다리 4단계까지다(1단계가 첫 시도). 그 뒤에는 보류로 넘긴다. 어느 쪽이든 재시도마다 abort 후 다시 깔고 이전 출력·해소 diff·실패 사유를 넘긴다. 한쪽 경로의 사람 결정을 기다리는 것은 실패가 아니다.</rule>
    <rule>resolver 의 실행 계열은 `resolver runner` 로만 정한다. `needsChoice` 일 때만 `references/ask.md` 의 질문 블록으로 한 번 묻고 `--set` 으로 저장한다. 모델 이름을 문서에서 옮겨 적지 않고 `resolver ladder` 가 해석한 값을 쓴다.</rule>
    <rule>이슈 close 는 통합 테스트 뒤에 한다. 순서를 바꾸지 않는다.</rule>
    <rule>merge 전에 PR 본문의 `Closes/Fixes/Resolves #N` 을 제거한다. 두면 merge 순간 자동 close 되어 위 순서가 깨진다. 제거 실패 시 merge 하지 않는다.</rule>
    <rule>CI 가 실패한 PR 은 merge 하지 않는다. check 0개는 inventory 의 `ciGate` 를 따른다(`references/inventory.md`).</rule>
    <rule>`evidence/issue-*` 브랜치는 삭제하지 않는다. 증거 URL 이 의존한다.</rule>
    <rule>사용자가 정해야 할 것은 전부 `references/ask.md` 의 질문 블록으로 묻는다. 형식을 즉석에서 만들지 않는다.</rule>
    <rule>merge 는 승인받은 뒤에 한다. 6단계 merge 승인은 후보 전체를 표 한 장으로 보여 주고 한 번에 받는다. 재승인은 `head-changed` 가 난 PR 만 받는다.</rule>
    <rule>merge 는 승인받은 head 로 고정한다(`merge --pr <n> --head <sha>`). 스크립트 merge 가 실패하면 `gh pr merge` 를 직접 호출하지 않는다. `head-changed` 면 새 head 로 재검사하고 그 PR 승인을 다시 받는다.</rule>
    <rule>사용자에게 말을 걸 때는 — 전이 보고든 질문이든 — 현재 단계를 반드시 함께 밝힌다. `references/ask.md` 를 따른다.</rule>
    <rule>AskUserQuestion 으로 정할 내용이 화면에서 어떻게 보이는지가 선택지를 가르는 시각적 결정이면, 말로만 설명하지 않는다. 먼저 `references/visual-decision.md` 대로 시안을 만들어 띄우고, 본문에 링크를 먼저 쓴 뒤 AskUserQuestion 을 호출한다. 질문·선택지에는 링크를 넣지 않는다.</rule>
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
    끝날 때는 항상 다음에 무엇을 할지 골라 준다. references/next-actions.md 의 4지선다를 그대로 쓴다.
  </next>
</skill>

# 전체 흐름

```mermaid
flowchart TD
    A[/"/issue-merge"/] --> B[base 전용 임시 워크트리 생성]
    B --> C[inventory: 워크트리·이슈·PR·증거]
    C --> C0{후보 0개?}
    C0 -- 예 --> C1[제외 사유 보고 후 종료] --> Z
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
계약 또는 폐쇄 검증이 실패하면 active 실행을 시작하지 않는다.
폐쇄 경로는 플러그인 루트(`skills/<name>/…` 가 있는 폴더) 기준이며 `node <플러그인 루트>/scripts/build-phase-capability-bundle.mjs --check` 로 검증한다.

# 스크립트 경로

아래 중 **존재하는 첫 번째 경로**를 `<skill>` 로 쓴다.

```text
skills/issue-merge              # 플러그인 루트 (Claude Code / Codex)
~/.claude/skills/issue-merge    # 홈 설치
~/.codex/skills/issue-merge     # 홈 설치
```

플러그인으로 실행할 때는 호스트가 실행 계열을 결정한다. 홈 설치에서는 `<skill>` 이
`.claude/` 밑이면 **claude**, `.codex/` 밑이면 **codex** 다.

# 서브에이전트

```text
claude  agents/shikamaru-merge-analyst.md   (model: opus)
        agents/yamato-merge-resolver.md     (지침 원본. 모델은 아래 사다리가 정한다)
        agents/itachi-merge-critic.md       (model: opus)
codex   agents/shikamaru-merge-analyst.toml (model = "gpt-6.1-terra", effort = "medium")
        agents/yamato-merge-resolver.toml   (model 없음. 아래 사다리가 정한다)
        agents/itachi-merge-critic.toml     (model = "gpt-6.1-sol", effort = "high")
```

analyst 는 판정만 하므로 중간 설정으로 충분하다. critic 은 해소 결과에서 버려진 변경을 찾아야 해서 effort 를 높인다.
**resolver 는 코드를 고친다.** 잘못 합치면 아무도 모르는 회귀가 남는다.

## resolver 실행 계열과 사다리

resolver 는 호스트의 서브에이전트로 스폰하지 않는다. `resolver run` 이 실행 계열의 CLI(`codex exec` 또는 `claude -p`)로
`agents/yamato-merge-resolver.md` 의 지침을 붙여 워크트리에서 한 번 돌린다. 그래서 Claude 호스트에서도 codex 로 돌 수 있다.

### 실행 계열 정하기

```bash
node <skill>/scripts/issue-merge.mjs resolver runner
```

| 상황 | 결과 |
| --- | --- |
| `~/.issue/settings.json` 의 `merge.resolverRunner` 가 있고 그 명령이 설치됨 | 그 계열 (`source: settings`) |
| 설정값 명령이 설치돼 있지 않음 | 설치된 다른 계열로 진행하고 `warning` 을 보고 (`source: fallback`) |
| 설정이 없고 `codex`·`claude` 중 하나만 설치됨 | 묻지 않고 그 계열 (`source: only-installed`) |
| 설정이 없고 둘 다 설치됨 | `needsChoice: true`. `references/ask.md` 3절 형식으로 한 번 묻는다. 권장은 codex |
| 둘 다 없음 | exit 2. 해소하지 않고 그 PR 을 보류한다 |

답을 받으면 `resolver runner --set codex|claude` 로 저장한다. 이후로는 묻지 않는다.
설치 여부는 PATH 의 `codex`·`claude` 명령으로 본다. 셸 별칭(`cx`·`cc`)은 보지 않는다.

### 사다리

모델은 버전 없는 계열로 정의한다. 실행 시점에 최신 버전으로 해석되므로 새 버전이 나오면 따로 고치지 않아도 올라간다.

| 단계 | codex | claude |
| --- | --- | --- |
| 1 | sol · `medium` | opus · `high` |
| 2 | sol · `high` | fable · `low` |
| 3 | astra · `low` | fable · `medium` |
| 4 | astra · `medium` | fable · `high` |

```bash
node <skill>/scripts/issue-merge.mjs resolver ladder     # 단계별 실제 model · effort
```

- codex 는 `codex debug models` 카탈로그에서 `gpt-<버전>-<계열>` 중 숨김이 아닌 최고 버전을 고른다. 지금은 sol → `gpt-6.2-sol`, astra → `gpt-6.2-astra`.
  카탈로그를 못 읽거나 계열이 없으면 추측 모델로 돌지 않고 exit 2 로 멈춘다. 그 PR 을 보류하고 사유를 보고한다.
- claude 는 `opus`·`fable` 별칭을 그대로 넘긴다. CLI 가 별칭을 최신 버전으로 해석한다.

단계를 올리는 조건과 넘길 맥락은 `references/merge-plan.md` 5절.

없으면 설치한다.

```bash
sh <migrate-skill-agent>/scripts/migrate-skill-agent.sh --agent shikamaru-merge-analyst --target home --link --clone
sh <migrate-skill-agent>/scripts/migrate-skill-agent.sh --agent yamato-merge-resolver  --target home --link --clone
sh <migrate-skill-agent>/scripts/migrate-skill-agent.sh --agent itachi-merge-critic    --target home --link --clone
```

설치가 안 되면 기본 서브에이전트로 진행하되 "모델 고정 실패"를 한 줄 보고한다.
**비판 단계 자체는 건너뛰지 않는다.** 모델이 무엇이든 계획을 한 번은 깨뜨려 봐야 한다.
resolver 를 고정하지 못했으면 그 사실을 해소 diff 를 보여줄 때 함께 알린다 — 사용자가 더 꼼꼼히 볼 근거가 된다.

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
이미 있으면 최신 `origin/<base>` 로 맞추기만 한다.

## 1~2단계

```bash
node <skill>/scripts/issue-merge.mjs inventory
```

기본 브랜치보다 앞선 커밋이 없는 워크트리는 **자동으로 빠진다.** 합칠 변경이 없어 판단할 것도 없기 때문이다. 조용히 버리지 않고 `excluded` 에 사유와 함께 남으므로, 회차 보고에 한 줄로 남긴다.

`count` 가 0 이면 합칠 것이 없다. 그 사실과 제외 사유만 보고하고 끝낸다. 계획을 세우거나 서브에이전트를 띄우지 않는다.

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

`close` 는 이슈를 닫기 직전에 진행 상태 라벨을 `status:close` 로 교체한다(자동). 별도 호출이 필요 없다.

## 8단계

**4지선다를 묻기 직전에, 방금 끝낸 통합의 전모를 `references/ask.md` 6절의 완료 브리핑 표로 먼저 렌더링한다.**
표 값은 새로 조회하지 않고 `inventory` 출력과 merge · close · 통합 테스트 결과를 그대로 쓴다. 브리핑표는 선택지를 대체하지 않는다 — 표를 낸 뒤 이어서 `references/next-actions.md` 의 4지선다를 그대로 제시한다.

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
