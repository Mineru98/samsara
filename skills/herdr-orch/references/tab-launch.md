# herdr-orch tab 기동·화면 조작 세부

`SKILL.md` 1~4 절에서 옮긴 원문(키 조작·대기 시간·관찰)이다. 언제 묻고 언제 스스로 답하는지는 SKILL.md 본문에 있다.

```bash
scripts/watch-tab.sh <X.Y.Z> orch-<XYZ> <처음 배치 이슈 N,M,...>   # → STARTED <tab> <pane> | EXISTS <tab>
```

## 감시 tab

- 이 pane 에 `orch-<XYZ>` 이름을 붙이고, workspace 에 `watchdog <X.Y.Z>` tab 이 없을 때만 새로 열어 `/issue-watch` 의 `watchdog.sh --repo --version --orch --workspace --issues` 를 돌린다.
- `EXISTS` 면 이미 떠 있는 감시 tab 을 그대로 쓴다. 새로 만들지 않는다.
- 오케스트레이터 이름은 버전에서 만든다(예: 0.3.13 → `orch-0313`). watchdog 이 띄운 교체 오케스트레이터도 같은 이름을 받으므로 감시 대상이 끊기지 않는다.

스크립트가 하는 일(수동 절차):

## start-tab.sh 가 하는 일(수동 절차)

```bash
R=$(herdr tab create --workspace "$HERDR_WORKSPACE_ID" --cwd "$PWD" \
      --label "#<N> start: <짧은 제목>" --no-focus)
P=<R 의 .result.root_pane.pane_id>
herdr pane rename "$P" "#<N> start: <짧은 제목>"
herdr pane run "$P" "cc --mode=dev --model=opus"
# pane get 의 agent=claude, agent_status=idle|done|blocked 가 될 때까지 2초 간격 확인 (보통 2~5초)
herdr agent rename "$P" issue-<N>
herdr pane read "$P" --source visible --lines 60   # 신뢰·hooks·업데이트 화면이면 보내지 않고 멈춘다
# `/` 로 시작하고 700자를 넘는 프롬프트는 명령과 바로 뒤의 이슈 번호(#N …)를 남기고 나머지를 새 파일
# .issue/herdr/prompts/prompt-XXXXXXXX 에 쓴 뒤 "/<명령> #N … <그 파일 절대경로> 의 지시를 Read 로 읽고 그대로 따른다" 만 보낸다
herdr pane send-text "$P" "/issue-start #<N>"
herdr pane wait-output "$P" --source visible --lines 60 --regex '\[Pasted (text|Content)' --timeout 1500   # 맞으면 제출하지 않고 PASTED, timeout 이 아닌 오류면 SEND_FAILED
herdr agent send-keys issue-<N> enter
herdr agent wait issue-<N> --until working --timeout 15000
# `/` 로 시작하지 않는 프롬프트는 agent prompt <agent> "<프롬프트>" --wait --until working --timeout 15000 으로 한 번에 보낸다
# 성공하면 착수된 것. 실패하면 화면을 다시 읽어 신뢰·hooks·업데이트 화면인지 가린다
# 입력창에 프롬프트 글자만 남아 있으면 Enter 가 빠진 것이다: agent send-keys enter → agent wait --until working (1회)
```

출력의 마지막 칸과 exit 로 결과를 가린다.

## 출력 상태·exit 표

| 출력 상태 | exit | 뜻 |
| --- | --- | --- |
| `working` | 0 | 첫 프롬프트가 들어가 착수됐다 |
| `TRUST_PROMPT` | 2 | 폴더 신뢰 화면("Is this a project you created or one you trust?")이 떠 있다. 프롬프트는 보내지 않았거나 화면이 삼켰다 |
| `HOOKS_REVIEW` | 2 | codex "hooks need review" 화면이 떠 있다. 6 통합의 "cx tab 동작" 항목대로 처리한다 |
| `UPDATE_PROMPT` | 2 | codex "Update available" 화면이 떠 있다. 아래 "업데이트 화면 처리" 를 따른다 |
| `BLOCKED` | 2 | 슬래시 프롬프트의 입력 전송·Enter 직전이나 Enter 재전송 직전에 agent 가 `blocked` 였다. 그 입력은 보내지 않았다. Enter 직전에 멈췄으면 보낸 명령 글자가 입력창에 남아 있으니, 첫 프롬프트를 다시 보내야 하면 tab 을 `herdr tab close <tab_id>` 로 닫고 다시 연다. 사용자 응답을 기다리는 화면이므로 답하지 않는다. `herdr pane read <pane> --source visible` 로 화면을 읽어 위 세 화면인지 가리고, 아니면 사용자에게 화면을 보여 주고 묻는다 |
| `NOT_STARTED:<status>` | 3 | 프롬프트를 보냈지만 Enter 재전송(1회) 뒤에도 `working` 이 되지 않았다. 화면을 읽어 원인을 가린다. agent 상태 조회에 실패하면 `<status>` 는 `unknown` 이다 |
| `PASTED` | 3 | 슬래시 프롬프트가 입력창에서 `[Pasted text #N]` 으로 접혔다. 제출하지 않았고 접힌 입력이 입력창에 남아 있다. 그대로 제출하면 슬래시 명령이 아니라 일반 텍스트로 처리된다. tab 을 `herdr tab close <tab_id>` 로 닫고, 프롬프트를 줄이거나 화면을 확인한 뒤 다시 연다 |
| `SEND_FAILED` | 3 | 슬래시 프롬프트의 `pane send-text` 가 실패했거나, 입력창의 `[Pasted` 확인이 timeout 이 아닌 오류로 끝났다(herdr 는 둘 다 exit 1 이고 stderr 의 `"code":"timeout"` 으로만 갈린다). Enter 를 보내지 않았다. 입력창 상태를 모르니 `herdr pane read <pane> --source visible` 로 화면을 확인하고, tab 을 닫은 뒤 다시 연다 |
| `STATUS_UNKNOWN` | 3 | 슬래시 프롬프트의 입력 전송·Enter·Enter 재전송 직전에 `herdr agent get` 으로 읽은 agent 상태가 `idle`·`done`·`blocked` 가 아니었거나(`null`·빈 값·필드 없음·`working`·알 수 없는 값) 조회에 실패했다. 그 입력은 보내지 않았다. 화면을 확인할 수 없으므로 `SEND_FAILED` 와 같이 처리한다 |
| `ALREADY_RUNNING:<agent>@<pane>,…` | 4 | 같은 이슈에 같은 역할의 agent 가 이미 붙어 있다. tab 을 만들지 않았다. 그 agent 를 감시·대리하고 새로 띄우지 않는다. 오케스트레이터가 일부러 다시 여는 경우(exit 2·3 뒤 재기동)면 그 tab 을 먼저 닫고 다시 실행한다 |
| `AGENT_LOOKUP_FAILED` | 4 | herdr agent 목록을 조회하지 못했다. tab 을 만들지 않았다. `herdr status` 를 확인한 뒤 다시 연다 |
| `LAUNCH_IN_PROGRESS` | 4 | 같은 agent 이름을 다른 실행(issue-create 의 herdr 착수 등)이 지금 띄우는 중이다. tab 을 만들지 않았다. 다음 감시 주기에 `agents --issue <N>` 로 붙은 agent 를 확인하고, 없을 때만 다시 연다 |
| `LAUNCH_LOCK_FAILED` | 4 | agent lock 을 잡거나 launch 기록을 남기지 못했다. tab 을 만들지 않았다. `issue-start.mjs doctor` 로 남은 lock 을 확인한다 |

- tab 을 만들기 전에 `issue-start.mjs agents --for <agent 이름> --json` 으로 겹치는 agent 를 찾는다(issue-start `references/observe.md`). 이 확인부터 agent 이름 붙이기까지는 `issue-start.mjs agent-launch <agent 이름>` 이 쥔 그 이름의 lock 안에서 한다(#257). issue-create 의 herdr 착수와 이 오케스트레이터가 같은 이슈를 동시에 열어도 하나만 뜬다. 같은 이름이거나, 같은 이슈에 같은 역할(착수끼리, merge 끼리)로 붙은 agent 다. 그 이슈 워크트리 안에서 도는 이름 없는 agent 도 착수와 겹친다. 착수 tab 이 남아 있어도 merge tab 은 열린다.
- 배치 상태는 `issue-start.mjs doctor`(중단된 작업·남은 lock·라벨 state 불일치)와 `operations`·`locks`·`queue`·`agents` 로 본다. 읽기 전용이고 승인 근거가 아니다.
- 입력창에 프롬프트 글자만 남고 `working` 이 아니면(기동 중 Enter 누락) 스크립트가 `enter` 를 한 번 더 보내고 다시 확인한다. 그래서 `NOT_STARTED` 는 재전송까지 실패한 경우다.
- 차단 상태 보호: 일반 프롬프트의 `herdr agent prompt` 는 `blocked` agent 에 보내지 않는다. 슬래시 프롬프트가 쓰는 `pane send-text`·`agent send-keys` 는 상태를 보지 않으므로, 스크립트가 입력 전송·Enter 직전마다 `herdr agent get` 으로 상태를 읽는다. Enter 재전송은 일반 프롬프트에서도 `agent send-keys` 를 쓰므로 그 직전에도 읽는다. 입력은 `idle`·`done` 일 때만 보낸다. 기동 대기가 첫 프롬프트를 받을 수 있다고 보는 상태가 이 둘이다. Enter 재전송 직전에 `working` 이면 첫 Enter 가 늦게 반영된 것이므로 다시 보내지 않고 `working` 으로 끝낸다. `blocked` 면 `BLOCKED`, 그 밖의 값이거나 조회에 실패하면 `STATUS_UNKNOWN` 으로 멈추고 그 입력을 보내지 않는다. 사용자 응답이 필요한 화면에 글자나 Enter 가 들어가지 않게 하기 위해서다.
- 긴 슬래시 프롬프트(#530): Claude Code 는 입력 전체가 800자를 넘으면 입력창에서 `[Pasted text #N]` 으로 접고, 접힌 채 제출되면 슬래시 명령을 실행하지 않고 일반 프롬프트로 처리한다. 세션 기록의 첫 user 메시지가 `<command-name>` 이 아니라 `<pasted_content>` 가 되고 agent 는 그대로 `working` 이 된다. 실측(herdr 0.9.5, Claude Code v2.1.341): 764자는 그대로, 804자부터 접혔다. 한글도 바이트가 아니라 글자 수로 센다. 짧은 여러 줄 입력은 줄 수만으로는 접히지 않았다. 그래서 `start-tab.sh` 는 `/` 로 시작하고 700자를 넘는 프롬프트를 나눈다. 명령과 바로 뒤에 이어지는 이슈 번호(`#530 #531`, `530`)는 슬래시 명령 인자로 그대로 보내고, 나머지 설명만 파일로 옮긴다. 대상 선택을 파일을 읽는 모델에 맡기지 않기 위해서다(`/issue-merge #530 #531 <파일> …`). 실측: 936자 `/mstack:mineru-mode …` 가 `<command-name>` 으로 기록되고 스킬이 로드됐다.
- 프롬프트 파일 경계: 파일 이름은 agent 이름과 무관하게 `mktemp` 로 `$PWD/.issue/herdr/prompts/prompt-XXXXXXXX` 를 새로 만든다. 같은 이름의 기존 파일이나 링크를 따라 덮어쓰지 않는다. 디렉터리는 `700`, 파일은 `600` 이다. `.issue/herdr/prompts` 가 링크 등으로 저장소 밖을 가리키면 파일을 쓰지 않고 tab 도 만들지 않은 채 exit 1 로 멈춘다. `.issue/**` 는 git 이 무시한다. 정리: 다음 긴 프롬프트 기동 때 7일 넘은 `prompt-*` 파일을 지운다. agent 가 재개·압축 뒤 다시 읽을 수 있어서 기동 직후에는 지우지 않는다. 슬래시 프롬프트는 제출 전에 입력창의 `[Pasted` 표시를 확인하고, 보이면 `PASTED` 로 멈춘다. 제출 뒤 화면에는 펼친 본문이 보여 제출 뒤에는 구분할 수 없다.
- `working` 판정 대기는 기본 15초다. 실측에서 착수는 2~10초 안에 끝났고, 15초를 넘기면 화면이 프롬프트를 삼킨 경우였다. 느린 모델·기기에서는 `START_TIMEOUT_MS=<ms>` 로 늘린다(예: `START_TIMEOUT_MS=30000 scripts/start-tab.sh …`). Enter 재전송 뒤 대기에도 같은 값을 쓴다.
- exit 2 는 화면이 프롬프트를 삼켰거나 삼킬 수 있다는 뜻이다. 화면을 처리한 뒤 첫 프롬프트를 다시 보낸다(아래 신뢰 화면 처리 4·5와 같은 순서).

## 폴더 신뢰 화면 — 2~5 키 조작

2. 선택한다. 커서 기본값은 `No, exit` 다. `agent send-keys issue-<N> down` 뒤 화면을 다시 읽어 `❯ Yes, I trust this folder` 를 확인하고 `enter`.
3. `agent wait issue-<N> --until idle --timeout 20000` 으로 기동을 기다린다.
4. 첫 프롬프트를 다시 보낸다: `agent prompt issue-<N> "<첫 프롬프트>" --wait --until working --timeout 15000`.
5. 4 가 실패하고 입력창(`❯ <첫 프롬프트>`)에 글자만 남아 있으면 기동 중에 Enter 가 빠진 것이다. `agent send-keys issue-<N> enter` 뒤 `agent wait issue-<N> --until working --timeout 10000` (실측: 이 경우로 한 번 걸렸다). `start-tab.sh` 는 처음 보낼 때 이 확인을 스스로 한다.

## codex 업데이트 화면 — 2~3 키 조작

2. 건너뛰기면 화면을 읽어 커서(`›`)를 해당 선택지로 옮기고 `enter`. 키마다 화면을 다시 읽어 확인한다.
3. `agent wait <agent> --until idle --until done --timeout 20000` 뒤 첫 프롬프트를 다시 보낸다(신뢰 화면 처리 4·5).

## pane 옮기기

- 이미 만든 pane 은 `pane move <pane> --new-tab --workspace <ws> --label <이름> --no-focus` 로 프로세스를 살린 채 tab 으로 옮길 수 있다.

agent 여러 개를 한 번에 넘길 수 있다. 하나라도 이벤트가 나면 끝나므로, 처리한 뒤 남은 agent 로 다시 띄운다.
15초마다 상태를 찍고 `blocked | idle | done | gone` 이 되면 `EVENT <agent> <state>` 를 남기고 끝난다.
알림을 받으면 아래 3·4 로 처리하고, 계속 돌아야 하면 감시기를 다시 띄운다.
## 15초 감시

이 pane 이 멈추거나 사라지는 경우는 0 에서 연 감시 tab(`/issue-watch`)이 맡는다. 감시 결과는 `.issue/watchdog/status.txt` 로 읽는다.

## 질문 대리 키 조작

- `blocked` 에서는 `agent read --lines N` 이 `agent_not_idle` 로 거절된다. `--source visible` 로 읽는다.

- 답 넣기: `agent send-keys issue-<N> down ... enter`. 키마다 화면을 다시 읽어 커서 위치(`❯`)를 확인한 뒤 enter.
  렌더링이 늦으니 `pane wait-output <pane> --match "❯ <번호>." --source visible --timeout 3000` 으로 확인한다.
- 질문이 여러 개(상단 `☐ A ☐ B ✔ Submit`)면 하나 답할 때마다 다음 질문이 나타난다. 마지막 `Review your answers` 에서 사용자 답과 일치하는지 확인하고 `Submit answers`.
- 답 넣은 직후 `agent wait` 는 아직 `blocked` 로 읽혀 바로 반환된다. `pane wait-output --match "User answered"` 로 반영을 확인한 뒤 기다린다.
- 대기 중인 tab 은 'Compacted while idle' 뒤 입력창 제안 문구(예: "e2e 없이 진행해줘")가 제출된 것처럼 진행될 수 있다(실측: #107). 외부 준비물을 기다리는 tab 은 오래 열어 두지 말고, 진행 범위를 정해 끝내거나 닫는다.

## start-finish.sh 가 하는 일

다음 행동은 "검토 승인하고 PR" 또는 "바로 issue-end" 줄을 고르고, "검토 후 issue-end" 는 지나친다. 다른 세션의 `issue-sync` stash 가 있으면 멈추고(exit 2) 기다린다(실측: #96).

## 선택지 밖 지시·기준 브랜치·zsh

선택지에 없는 지시를 넣을 때는 `Type something.` 줄로 커서를 옮기고 `herdr pane send-text <pane> "<지시>"` → 화면에 입력된 것을 확인 → `enter` (실측: #88 main revert + dev 재미러 지시).

작업 기준 브랜치가 저장소 기본값과 다르면, 메인 체크아웃뿐 아니라 각 워크트리의 `.issue/settings.json` 도 `main` 으로 다시 감지될 수 있다(실측: #88, #89). #90(PR #94) 이 merge·배포되기 전에는 tab 을 열 때 이 점을 지시에 넣거나, 미러 결과를 확인한다.

답을 보낼 셸이 zsh 이면 `set -- $x` 처럼 단어 분할에 기대는 반복문은 `bash -c` 로 감싼다(zsh 는 분할하지 않는다).

## end-tab.sh 가 하는 일

- "종료" 선택지 번호는 화면마다 다르다(3 또는 4). 번호로 옮기지 말고 `down` 을 하나씩 보내며 커서 줄에 `종료` 가 보일 때까지 옮긴다(실측: #89 는 3번).
- 자동 처리: "여기서 종료" 로 커서를 옮겨 확인 → enter → `pane wait-output --match "User answered"` →
  `agent wait --until idle --until done` → 마지막 출력(PR 번호, 남은 판단 거리)을 읽어 둔다 → `herdr tab close <tab_id>`.
