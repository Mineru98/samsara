# 다음 행동

이슈를 만들고 라벨 점검까지 끝났으면 사용자가 다음에 무엇을 할지 고르게 한다. 번호만 알려주고 끝내면 등록해 둔 이슈가 그대로 방치된다.

## 선택지 (순서 고정)

AskUserQuestion 으로 제시한다. 바로 착수하는 쪽이 기본값이다.
호출 표기는 `/` 가 정본이다. Codex 계열에서는 `$` 접두도 같은 스킬을 가리키므로, 사용자가 쓰는 접두를 그대로 따라 적는다.

```text
질문   다음으로 무엇을 할까요?

1. 바로 착수 (권장)   /issue-start #<번호> — 분석하고 워크트리까지 만듭니다
2. 이슈 더 등록       /issue-create — 지금 떠오른 다른 건도 남겨 둡니다   ← 더 등록할 후보가 있을 때만 넣는다
3. 라벨 정리          라벨이 없는 기존 이슈에 라벨을 붙입니다
4. 여기서 종료        번호만 기억해 두고 나중에 시작합니다
```

2번은 고정 선택지가 아니다. **더 등록할 후보가 실제로 있을 때만** 넣는다. 판정은 아래 `더 등록할 후보란` 을 따른다.
후보가 없으면 2번을 빼고 남은 선택지를 위로 당겨 다시 번호를 매긴다.

## 더 등록할 후보란

이번 등록에 담지 않은, 사용자가 남기고 싶어 할 만한 별도 작업이다.

- 사용자가 이번 요청에서 함께 말했지만 분할·중복으로 이번에 등록하지 않은 건
- 분해·중복 검사 중 드러났으나 이번 범위에 넣지 않은 별도 작업

이런 후보가 하나도 없으면 "이슈 더 등록" 은 물어볼 것이 없는 질문이다. 등록할 내용이 없는데 매번 등록을 권하지 않는다.
후보가 있으면 무엇을 더 등록할지 한 줄로 함께 제시한다.

## AskUserQuestion 도구로 출력한다

이 선택지는 **반드시 AskUserQuestion 도구 호출로 낸다.** 선택지를 평문으로 늘어놓고 질문으로 끝내지 않는다 — 그러면 사용자가 클릭으로 고를 수 없다.

- `.claude/` 런타임: 위 텍스트 블록을 먼저 출력한 뒤, **같은 라벨·같은 순서로 AskUserQuestion 을 이어 호출한다.**
- `.codex/` 런타임: AskUserQuestion 이 없으므로 텍스트 블록만 출력하고 답을 기다린다.

도구 호출은 아래 JSON 형태를 그대로 따른다. 텍스트 블록의 각 줄이 그대로 매핑된다.

- `questions[0].question` — 머리표기(현재 단계) + 질문 문장 한 줄
- `questions[0].header` — 12자 이내 짧은 라벨 (예: "다음 행동")
- `questions[0].multiSelect` — `false` (하나만 고른다)
- `questions[0].options[]` — 텍스트 블록의 선택지마다 `{ label, description }`. 권장안은 label 끝에 " (권장)". 자유 입력이 필요하면 description 에 "직접 알려주세요"

```json
{
  "questions": [
    {
      "question": "다음으로 무엇을 할까요?",
      "header": "다음 행동",
      "multiSelect": false,
      "options": [
        { "label": "바로 착수 (권장)", "description": "/issue-start #<번호> — 분석하고 워크트리까지 만듭니다" },
        { "label": "이슈 더 등록", "description": "/issue-create — 더 등록할 후보가 있을 때만 넣는다" },
        { "label": "라벨 정리", "description": "라벨이 없는 기존 이슈에 라벨을 붙입니다" },
        { "label": "여기서 종료", "description": "번호만 기억해 두고 나중에 시작합니다" }
      ]
    }
  ]
}
```

조건에 따라 뺀 선택지(후보 없을 때의 이슈 더 등록 등)는 `options` 에서도 뺀다. 텍스트 블록과 도구 호출의 선택지가 어긋나지 않게 한다.

선택지를 제시하기 전에 재료를 모아 함께 보여준다.

```bash
gh issue list --state open --limit 10 --json number,title,url,labels
```

상황에 따라 권장 위치를 바꾼다.

- 6단계의 `UNLABELED` 가 0 이 아니고 아직 안 붙였으면 **3번(라벨 정리)을 권장으로 올린다.** 라벨이 없으면 `issue-start` 가 브랜치 prefix 를 추론하지 못한다.
- 사용자가 여러 건을 한꺼번에 말했고 그중 이번에 등록하지 않은 건이 남았으면 2번(이슈 더 등록)을 넣고 권장으로 올린다. 더 등록할 후보가 없으면 2번을 빼둔 상태 그대로 둔다.
- 그 외에는 1번이 권장이다.

이슈는 `[설명](링크)` 형식으로 보여준다. 세부는 SKILL.md 의 `링크와 경로 쓰는 법`.

## 1번 — 바로 착수

여러 건을 등록했어도 첫 번호 하나만 착수한다. 어디서 착수할지는 herdr 안인지로 가른다.

```text
HERDR_WORKSPACE_ID 있음 + <skill>/../herdr-orch/scripts/start-tab.sh 있음   → herdr tab 착수
그 밖                                                                        → 같은 세션 착수
```

### herdr tab 착수

워크트리를 먼저 만들고 그 워크트리 workspace 의 빈 tab(쓸 수 없으면 새 tab)에서 agent `issue-<번호>` 를 띄워 `issue-start` 를 자동 실행한다(#590, #613). 이 세션의 포커스는 그대로다(`start-tab.sh` 가 `--no-focus` 로 연다).
메인 체크아웃(이슈를 등록한 저장소 루트)에서 실행한다. slug 는 이슈 제목을 영문 kebab-case 로 줄여 정한다.
`fetch`·`worktree` 가 0 이 아니면 워크트리 준비를 마치지 못한 것이다. 오류 줄을 보고에 적고 `export WORKTREE=` 줄을 건너뛰어 실행한다. 그 이슈의 워크트리가 없으면 tab 은 현재 워크스페이스에 메인 체크아웃을 작업 폴더로 생기고, 이미 있으면 `start-tab.sh` 가 그 워크트리 workspace 에 연다(#636). 워크트리 workspace 를 열지 못하면(exit 1) tab 은 생기지 않는다. 현재 워크스페이스에 대신 열지 않고 원인을 보고한다.
나머지 세부(실패·정리)는 `<skill>/../herdr-orch/references/tab-launch.md` 의 `첫 프롬프트 기동·재시도`.

```bash
I=<skill>/../issue-start/scripts/issue-start.mjs
node "$I" fetch <번호>
node "$I" worktree <번호> --slug <영문-slug> --no-status   # → WORKTREE_PATH=<경로>
export WORKTREE=<경로>
S=<skill>/../herdr-orch/scripts/start-tab.sh
# claude 계열 — 실행 명령은 저장소 설정 session.start, 없으면 start-tab 기본값 cc --mode=dev --model=opus
# 사용자가 이번에 도구·모델을 지정했으면 앞에 LAUNCH="<명령>" 을 붙인다. 설정보다 우선한다
"$S" issue-<번호> "#<번호> start: <짧은 제목>" "/issue-start #<번호>"
# codex 계열 — ORCH=codex 면 설정이 없을 때 start-tab 의 cx 기본값으로 뜬다. $ 가 풀리지 않게 작은따옴표로 감싼다
ORCH=codex "$S" issue-<번호> "#<번호> start: <짧은 제목>" '$issue-start #<번호>'
```

출력은 `<에이전트 이름> <tab_id> <pane_id> <상태>` 한 줄이다. 상태로 가른다.

```text
working (exit 0)                       착수 완료. 아래 watch 연동으로 넘어간다
TRUST_PROMPT · UPDATE_PROMPT ·         tab 화면이 첫 프롬프트를 막았다. 그 화면에 답하지 않는다.
HOOKS_REVIEW · BLOCKED (exit 2)        출력 줄을 그대로 보고하고 AskUserQuestion 으로 묻는다
NOT_STARTED:<상태> (exit 3)            프롬프트는 갔지만 working 이 되지 않았다. 위와 같이 묻는다
SCREEN_UNREADABLE (exit 3)             입력 직전 화면을 읽지 못했다. 키를 더 보내지 않고 화면과 작업 기록을 확인한다
PASTED · SEND_FAILED ·                 첫 프롬프트의 제출을 확인하지 못했다. 직접 Enter 를 보내지 않는다.
STATUS_UNKNOWN (exit 3)                위와 같이 묻는다
ALREADY_RUNNING:<agent>@<pane> ·       이 이슈에 이미 agent 가 붙어 있거나(herdr-orch 가 먼저 열었다) 지금 띄우는 중이다.
LAUNCH_IN_PROGRESS (exit 4)            tab 을 만들지 않았다. 새로 띄우지 않고 그 agent 를 마무리 보고에 적는다. 아래 watch 연동은 그대로 한다
AGENT_LOOKUP_FAILED ·                  herdr agent 목록이나 agent lock 을 확인하지 못해 띄우지 않았다(중복을 막으려고 멈춘 것이다).
LAUNCH_LOCK_FAILED (exit 4)            실패와 같이 묻는다
```

중복 확인과 tab 생성은 `start-tab.sh` 가 이슈 agent 이름(`issue-<번호>`)의 lock 안에서 한다(#257). herdr-orch 가 같은 이슈를 동시에 열어도 tab 은 하나만 생긴다.

실패했을 때의 질문.

```text
질문   issue-create 8단계(다음 행동)입니다. herdr tab 이 착수하지 못했습니다(<상태>). 어떻게 할까요?
- 이 세션에서 착수 (권장)   tab 은 두고 같은 세션에서 /issue-start #<번호> 를 실행합니다
- tab 에서 직접 처리         tab <tab_id> 의 화면을 직접 처리하신 뒤 알려 주세요
- 여기서 종료               번호만 남기고 끝냅니다
```

착수했으면 `issue-watch` 가 이 이슈를 놓치지 않게 감시를 붙인다. 이 구간은 herdr tab 착수일 때만 오므로 항상 herdr 안이다. **감시 시작 명령을 사용자에게 안내하지 않는다.** 필요하면 여기서 직접 띄운다(#591).

먼저 버전 배치 watch 가 돌고 있는지 본다.

```bash
find .issue/watchdog/status.txt -mmin -2 2>/dev/null | grep -q . && echo WATCH=batch || echo WATCH=none
```

- `WATCH=batch` 는 기본 주기(30초) 배치 watch 가 2분 안에 `status.txt` 를 갱신했다는 뜻이다. 그 추적 목록에 더하고 끝낸다. 실행 중인 watch 가 매 회차 `issues.txt` 를 다시 읽으므로 버전 라벨이 달라도 다음 주기부터 감시 대상이 된다. 다음 주기 뒤 `status.txt` 에 `#<번호>` 와 `issue-<번호>` 가 보이는지 한 번 확인한다.

```bash
echo <번호> >> .issue/watchdog/issues.txt
```

- `WATCH=none` 이면 단건 감시 tab 을 띄운다. 번호를 단건 추적 목록에 먼저 더한 뒤 `watch-tab.sh --issues-only` 를 부른다. 메인 체크아웃(저장소 루트)에서 실행한다.

```bash
mkdir -p .issue/watchdog-issues && echo <번호> >> .issue/watchdog-issues/issues.txt
<skill>/../herdr-orch/scripts/watch-tab.sh --issues-only orch-issues <번호>
```

단건 감시(`watchdog.sh --issues-only`)는 버전 배치 watch 와 다르다. 버전이 필요 없고, 추적 이슈(`--issues` + `.issue/watchdog-issues/issues.txt`)만 보며, 릴리즈를 기다리지 않고, 추적 이슈가 모두 닫히면 끝난다. 오케스트레이터(`orch-issues`, 이 세션 pane)가 사라져도 교체 세션을 띄우지 않는다. 그래서 배치를 merge·릴리즈까지 몰고 가는 herdr-orch 교체가 생기지 않는다.

출력 첫 줄로 가른다.

```text
STARTED <tab_id> <pane_id>   새 단건 감시 tab 을 열었다. 이 세션 pane 이 orch-issues 이름을 받았다
EXISTS <tab_id>              같은 워크스페이스에 단건 감시 tab 이 이미 있다. 새로 열지 않는다.
                             번호는 위에서 issues.txt 에 더했으므로 다음 회차부터 함께 본다
exit ≠ 0                     띄우지 못했다. 사유(출력 줄)를 마무리 보고에 적고 흐름은 계속한다.
                             재시도 명령이나 수동 시작 명령을 안내하지 않는다
```

마무리 보고에 tab 정보를 남긴다.

```text
착수      herdr tab <tab_id> · pane <pane_id> · 에이전트 issue-<번호> · working
감시      배치 watch 에 #<번호> 추가 | 단건 감시 tab <tab_id> 새로 띄움 | 단건 감시 tab <tab_id> 에 #<번호> 추가 | 띄우지 못함: <사유>
```

### 같은 세션 착수

herdr 밖이거나 `herdr-orch` 가 설치되지 않았으면 같은 번호로 `issue-start` 를 이어서 실행한다.

```text
/issue-start #<번호>
```

**초안 내용을 대화 컨텍스트에서 재사용하지 않는다.** `issue-start` 가 `gh` 로 실제 등록된 본문을 다시 받아와 그것을 기준으로 분석한다. 등록 과정에서 사용자가 웹에서 손봤을 수 있다.

`issue-start` 가 없으면 설치한다.

```bash
sh <migrate-skill-agent>/scripts/migrate-skill-agent.sh \
  --skill issue-start --target home --link --clone --flavor <claude|codex>
```

설치도 안 되면 **직접 구현을 시작하지 않는다.** 이슈 번호와 다음에 칠 명령만 안내하고 끝낸다.

## 2번 — 이슈 더 등록

같은 절차를 처음부터 다시 밟는다. 성숙도 게이트는 이미 통과했으므로 건너뛴다.

## 3번 — 라벨 정리

`references/label-audit.md` 를 따른다. 제안한 라벨을 한 번에 승인받아 붙인 뒤 이 4지선다로 돌아온다.

## 4번 — 종료

마무리 보고를 출력하고 끝낸다.

```text
다음      /issue-start #<번호> 로 언제든 시작하실 수 있습니다
```

## 하지 않는 것

- **코드 수정.** 이 스킬은 이슈 생성까지만 한다.
- **이슈 상태 변경·코멘트·PR.** 각각 `issue-start` / `issue-end` / `issue-merge` 의 몫이다.
- **사용자에게 묻지 않고 다음 스킬로 넘어가기.** 이 선택은 반드시 사용자가 한다.
