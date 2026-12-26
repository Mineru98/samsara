# herdr-orch tab 기동·화면 조작 세부

`SKILL.md` 1~4 절에서 옮긴 원문(키 조작·대기 시간·관찰)이다. 언제 묻고 언제 스스로 답하는지는 SKILL.md 본문에 있다.

```bash
scripts/watch-tab.sh <X.Y.Z> orch-<XYZ> <처음 배치 이슈 N,M,...>   # → STARTED <tab> <pane> | EXISTS <tab>
```

## 감시 tab

- 이 pane 에 `orch-<XYZ>` 이름을 붙이고, workspace 에 `watchdog <X.Y.Z>` tab 이 없을 때만 새로 열어 `/issue-watch` 의 `watchdog.sh --repo --version --orch --workspace --issues` 를 돌린다.
- `EXISTS` 면 이미 떠 있는 감시 tab 을 그대로 쓴다. 새로 만들지 않는다.
- 오케스트레이터 이름은 버전에서 만든다(예: 0.3.13 → `orch-0313`). watchdog 이 띄운 교체 오케스트레이터도 같은 이름을 받으므로 감시 대상이 끊기지 않는다.

## 첫 프롬프트 기동·재시도

수동으로 착수할 때도 작업 저장소 루트에서 `start-tab.sh` 에 원래 프롬프트 전체를 넘긴다(`scripts/` 는 이 스킬 폴더 기준). 예를 들어 이슈 착수는 다음과 같다.

```bash
node ../issue-start/scripts/issue-start.mjs fetch <N>
node ../issue-start/scripts/issue-start.mjs worktree <N> --slug <영문-slug> --no-status   # → WORKTREE_PATH=<경로>
WORKTREE=<경로> scripts/start-tab.sh issue-<N> "#<N> start: <짧은 제목>" "/issue-start #<N>"
```

실행 명령과 공통 지시(#621). 키와 값은 `docs/configuration.md` 의 `하위 세션 실행 설정` 에 있다.

- 실행 명령은 `LAUNCH` → 저장소·사용자 설정 `session.start`(agent 이름이 `merge-` 로 시작하면 `session.merge`) → 기본값 순서다. 사용자가 이번에 도구나 모델을 지정했으면 `LAUNCH` 로 넘긴다. 저장된 설정과 같은 모드·모델을 프롬프트에 다시 적지 않는다.
- 설정이나 `LAUNCH` 가 도구를 정하면 `/issue-…` 와 `$issue-…` 의 첫 글자도 그 도구에 맞게 바꾼다.
- 저장소 설정의 `session.instructions`(공통 지시 파일)·`git.baseBranch`·`merge.noCi` 는 `start-tab.sh` 가 첫 프롬프트 끝에 한 번 붙인다. 호출하는 쪽에서 같은 내용을 덧붙이지 않는다. 합친 프롬프트가 700자를 넘으면 아래 긴 슬래시 프롬프트 규칙을 그대로 따른다.
- 설정값이 잘못됐거나 공통 지시 파일이 없거나 저장소 밖이면 workspace 와 tab 을 열지 않고 `✗ <원인>` 과 exit 1 로 끝난다. 원인을 사용자에게 알리고 설정이나 파일을 고친 뒤 다시 실행한다.

이슈 tab 은 워크트리를 먼저 만들고 그 워크트리 workspace 에 연다(#590).

- slug 는 이슈 제목을 영문 kebab-case 로 줄여 정한다(`issue-start` 의 `--slug` 와 같은 규칙). `--no-status` 는 진행 상태 라벨을 tab 안의 `/issue-start` 가 옮기게 둔다.
- `start-tab.sh` 는 대상 워크트리를 `WORKTREE=` 값, `$PWD` 가 연결 워크트리(메인 체크아웃 제외) 안이면 그 루트, agent 이름이 `issue-<N>` 이면 그 이슈의 기존 워크트리 순으로 정한다(#636). 대상이 있으면 agent 이름과 관계없이 `herdr worktree open --no-focus` 로 그 workspace 를 열고(이미 열려 있으면 같은 workspace) 그 안에서 워크트리를 cwd 로 agent 를 띄운다. 보던 화면의 포커스는 바뀌지 않는다. 대상이 없으면 `$HERDR_WORKSPACE_ID` 에 `$PWD` 를 작업 폴더로 만든다. 이 선택을 끄는 환경 변수·옵션은 없다.
- 연결 워크트리(메인 체크아웃 제외) workspace 의 pane 이 하나뿐이고, agent 가 없고, 그 셸이 워크트리에서 다른 명령 없이 쉬고 있으면 그 tab 을 `<tab 이름>` 으로 바꿔 쓴다(#613). 띄운 지 30초가 지난 셸에는 `ctrl+c` 를 보내 남은 입력(이어쓰기 포함)을 취소한다. 그보다 어린 셸은 rc 를 읽는 중일 수 있어 키를 보내지 않는다(`ctrl+c` 가 rc 를 끊는다). 실행 명령 앞에 화면 지우기(`printf`)를 붙인다. 하나라도 어긋나거나 조회에 실패하면 새 tab 을 만든다. 갓 연 workspace 의 셸은 rc 를 읽는 중일 수 있어 약 3초까지 다시 확인한다. `read` 같은 셸 내장 명령은 쉬는 셸과 구분하지 못한다.
- tab 안의 `/issue-start` 는 5단계에서 이 워크트리를 그대로 재사용한다. slug 가 달라도 새로 만들지 않는다.
- `fetch`·`worktree` 가 0 이 아니면 워크트리 준비를 마치지 못한 것이다(착수 게이트, 배치 미정, `RECOVERY_HOLD` 등). 마지막 오류 줄을 사용자 보고에 적고 `WORKTREE=` 없이 `start-tab.sh` 를 실행한다. 그 이슈의 워크트리가 없으면 tab 은 이 workspace 에, 이미 있으면(만들다 만 것 포함) 그 워크트리 workspace 에 생기고, tab 안의 `/issue-start` 가 같은 사유를 사용자에게 묻는다.
- `start-tab.sh` 가 `워크트리 workspace 를 열지 못해` 로 exit 1 이면 어느 workspace 에도 tab 을 만들지 않았다. 이 workspace 에 대신 열지 않는다. 원인을 보고하고, 원인을 고친 뒤 같은 명령을 다시 실행한다. `워크트리를 조회하지 못해`·`워크트리가 여러 개라` 로 끝나도 같고, 여러 개면 `WORKTREE=<경로>` 로 하나를 정한다. tab 생성 실패는 이번에 연 workspace 만 닫는다. 이번 실행 전부터 열려 있던 workspace 는 남기고, 메시지에 그 id 와 `herdr workspace close <id>` 를 적는다. 남은 workspace 는 사용자에게 알리고 닫을지 묻는다.
- 워크트리는 오케스트레이터가 이번 작업에서 만든 폴더다. 폴더 신뢰 화면(`TRUST_PROMPT`)이 뜨면 SKILL.md 의 규칙대로 묻지 않고 신뢰한다.
- herdr 0.9.5 는 마지막 tab 을 닫으면 workspace 도 닫는다. 그래서 `end-tab.sh` 가 워크트리 workspace 의 마지막 tab 을 닫으면 workspace 가 목록에서 사라진다(#638). git 워크트리·브랜치·파일은 남고, 같은 `WORKTREE` 로 `start-tab.sh` 를 다시 실행하면 workspace 가 다시 열린다. 워크트리 제거는 merge 뒤 정리(`issue-merge cleanup`, `cleanup-merged`)가 한다.
- 감시 tab·watchdog·merge tab 은 지금처럼 오케스트레이터 workspace 에 둔다. watchdog 은 이 저장소의 워크트리를 cwd 로 도는 agent 도 `[에이전트]` 에 센다.

출력의 마지막 칸과 exit 로 결과를 가린다. `working` 이면 다시 보내지 않는다. 재기동이 필요하면 화면과 상태를 확인하고 실패한 tab 만 `scripts/end-tab.sh --close <agent>` 로 정리한 뒤(워크트리 workspace 의 마지막 tab 이면 workspace 도 닫히고, `start-tab.sh` 가 다시 연다), 처음과 같은 환경(`ORCH`·`LAUNCH`)과 인자로 `start-tab.sh` 를 다시 실행한다. 기존 pane 에 첫 프롬프트나 제출용 Enter 를 직접 보내지 않는다. 그래야 재시도에도 중복 기동 방지, 긴 입력 분리, 차단 상태와 붙여넣기 표시 검사가 적용된다.

## 출력 상태·exit 표

| 출력 상태 | exit | 뜻 |
| --- | --- | --- |
| `working` | 0 | 첫 프롬프트가 들어가 착수됐다. 슬래시·일반 프롬프트 모두 재전송 직전 화면을 읽은 뒤 상태가 `working` 이면 Enter 를 더 보내지 않는다 |
| `TRUST_PROMPT` | 2 | 폴더 신뢰 화면("Is this a project you created or one you trust?")이 떠 있다. 프롬프트는 보내지 않았거나 화면이 삼켰다 |
| `HOOKS_REVIEW` | 2 | codex "hooks need review" 화면이 떠 있다. 6 통합의 "cx tab 동작" 항목대로 처리한다 |
| `UPDATE_PROMPT` | 2 | codex "Update available" 화면이 떠 있다. 아래 "업데이트 화면 처리" 를 따른다 |
| `BLOCKED` | 2 | 일반 프롬프트를 Herdr 가 `agent_blocked` 로 거절했거나, 슬래시 입력·첫 Enter 또는 재전송 직전에 agent 가 `blocked` 였다. 그 입력은 보내지 않았다. Enter 직전에 멈췄으면 보낸 명령 글자가 입력창에 남아 있으니, 첫 프롬프트를 다시 보내야 하면 `scripts/end-tab.sh --close <agent>` 로 tab 을 정리하고 다시 연다. 사용자 응답을 기다리는 화면이므로 답하지 않는다. `herdr pane read <pane> --source visible` 로 화면을 읽어 위 세 화면인지 가리고, 아니면 사용자에게 화면을 보여 주고 묻는다 |
| `NOT_STARTED:<status>` | 3 | 입력창에 원문이 남았다고 확인하지 못했거나 Enter 재전송 1회 뒤에도 착수를 확인하지 못했다. 상태 조회 실패는 `unknown` 이다. 화면과 작업 기록을 확인한다. 시작 여부가 불분명하면 tab 을 닫거나 다시 제출하지 않는다 |
| `PASTED` | 3 | 입력창에 원문 대신 접힌 붙여넣기 표지가 있다. Enter 를 보내지 않았다. 접힌 채 제출하면 일반 텍스트로 실행될 수 있다 |
| `SCREEN_UNREADABLE` | 3 | 첫 프롬프트 전, 슬래시 명령의 첫 Enter 전 또는 Enter 재전송 전에 `pane read` 가 실패했거나 화면에 공백만 있다. 빈 결과도 포함한다. 그 시점부터 아무 입력도 보내지 않는다. 이미 보낸 입력은 취소되지 않으므로 화면과 작업 기록을 확인하기 전에는 재제출하지 않는다 |
| `SEND_FAILED` | 3 | 프롬프트나 Enter 전송에 실패했거나 슬래시 입력을 확인하지 못했다. 이후 `working` 만 보고 착수로 판단하거나 재전송하지 않는다 |
| `ALREADY_WORKING` | 3 | 슬래시 입력 전송 또는 첫 Enter 전에 이미 `working` 이었다. 해당 입력을 보내지 않았다. 다른 작업일 수 있으니 tab 을 닫거나 다시 제출하지 않는다 |
| `STATUS_UNKNOWN` | 3 | 슬래시 입력 전송·첫 Enter 또는 양쪽 경로의 재전송 직전에 상태가 없거나 알 수 없는 값이거나 조회에 실패했다. 해당 입력을 보내지 않았다. 화면과 상태를 확인한다 |
| `ALREADY_RUNNING:<agent>@<pane>,…` | 4 | 같은 이슈에 같은 역할의 agent 가 이미 붙어 있다. tab 을 만들지 않았다. 그 agent 를 감시·대리하고 새로 띄우지 않는다. 오케스트레이터가 일부러 다시 여는 경우(exit 2·3 뒤 재기동)면 그 tab 을 먼저 `end-tab.sh --close` 로 정리하고 다시 실행한다 |
| `AGENT_LOOKUP_FAILED` | 4 | herdr agent 목록을 조회하지 못했다. tab 을 만들지 않았다. `herdr status` 를 확인한 뒤 다시 연다 |
| `LAUNCH_IN_PROGRESS` | 4 | 같은 agent 이름을 다른 실행(issue-create 의 herdr 착수 등)이 지금 띄우는 중이다. tab 을 만들지 않았다. 다음 감시 주기에 `agents --issue <N>` 로 붙은 agent 를 확인하고, 없을 때만 다시 연다 |
| `LAUNCH_LOCK_FAILED` | 4 | agent lock 을 잡거나 launch 기록을 남기지 못했다. tab 을 만들지 않았다. `issue-start.mjs doctor` 로 남은 lock 을 확인한다 |

- tab 을 만들기 전에 `issue-start.mjs agents --for <agent 이름> --json` 으로 겹치는 agent 를 찾는다(issue-start `references/observe.md`). 이 확인부터 agent 이름 붙이기까지는 `issue-start.mjs agent-launch <agent 이름>` 이 쥔 그 이름의 lock 안에서 한다(#257). issue-create 의 herdr 착수와 이 오케스트레이터가 같은 이슈를 동시에 열어도 하나만 뜬다. 같은 이름이거나, 같은 이슈에 같은 역할(착수끼리, merge 끼리)로 붙은 agent 다. 그 이슈 워크트리 안에서 도는 이름 없는 agent 도 착수와 겹친다. 착수 tab 이 남아 있어도 merge tab 은 열린다.
- 배치 상태는 `issue-start.mjs doctor`(중단된 작업·남은 lock·라벨 state 불일치)와 `operations`·`locks`·`queue`·`agents` 로 본다. 읽기 전용이고 승인 근거가 아니다.
- 첫 제출 뒤 `working` 대기가 실패하면 현재 입력창의 내용 전체를 보낸 텍스트와 비교한다. 화면 폭 때문에 파일 경로나 문장이 접혀도 비교한다. 출력에 남은 명령, 흐리게 표시된 제안, 입력창의 일부만 일치하는 화면은 재전송 근거가 아니다. 원문이 입력창에 남았고 상태가 `idle`·`done` 일 때만 Enter 를 한 번 더 보낸다. 화면을 읽지 못하면 두 경로 모두 `SCREEN_UNREADABLE` 로 멈춘다. 이후 상태가 `working` 이어도 이 결과를 바꾸지 않는다. 직접 Enter 를 보태지 않는다.
- 일반 프롬프트는 `herdr agent prompt` 로 제출하고, 성공한 뒤에만 `agent wait` 로 `working` 을 기다린다. 슬래시 명령도 Enter 전송이 성공해야 대기한다. 전송 실패 뒤에 보인 `working` 을 착수로 보지 않는다. 슬래시 입력 전송·첫 Enter 와 두 경로의 재전송은 각각 직전에 상태를 조회한다. `blocked` 이거나 상태가 불분명하면 입력하지 않는다. `working` 의 처리는 위 표처럼 첫 제출 전과 재전송 전이 다르다.
- 긴 슬래시 프롬프트(#530): Claude Code 는 입력 전체가 800자를 넘으면 입력창에서 `[Pasted text #N]` 으로 접고, 접힌 채 제출되면 슬래시 명령을 실행하지 않고 일반 프롬프트로 처리한다. 세션 기록의 첫 user 메시지가 `<command-name>` 이 아니라 `<pasted_content>` 가 되고 agent 는 그대로 `working` 이 된다. 실측(herdr 0.9.5, Claude Code v2.1.341): 764자는 그대로, 804자부터 접혔다. 한글도 바이트가 아니라 글자 수로 센다. 짧은 여러 줄 입력은 줄 수만으로는 접히지 않았다. 그래서 `/` 로 시작하고 700자를 넘는 첫 프롬프트만 파일로 나눈다. `/issue-merge` 는 명령과 같은 줄에서 `#530 #531`, `530 531`, `#530,#531` 처럼 공백·쉼표로 구분한 대상만 남긴다. `#530` 다음 줄이 `3 단계로 검토` 로 시작하면 `3` 은 파일 본문에 둔다. `/issue-start`·`/issue-end`·`/issue-review` 는 `#N` 하나를 남긴다. 이 세 명령의 맨 숫자 `N` 은 agent 이름이 `issue-N` 일 때만 대상으로 해석한다. `samsara:` 접두사도 같은 규칙을 따른다. 다른 명령의 숫자와 나머지 설명은 파일에 둔다. 명령·대상·파일 경로만으로도 700자를 넘으면 전송하지 않고 tab 생성 전에 exit 1 로 멈춘다. 실측: 936자 `/mstack:mineru-mode …` 가 `<command-name>` 으로 기록되고 스킬이 로드됐다.
- 파일은 `$PWD/.issue/herdr/prompts/prompt-<난수>` 에 새로 만든다. 각 상위 디렉터리를 링크를 따르지 않고 연 뒤 다음 디렉터리를 만든다. 기존 파일은 덮어쓰지 않는다. `prompts` 는 `700`, 파일은 `600` 이다. 다음 긴 기동에서 마지막 수정 후 만 8일 이상 지난 일반 `prompt-*` 파일만 지운다. 다른 기동이 먼저 지운 파일은 건너뛴다.
- 슬래시 명령의 첫 Enter 전에는 화면을 다시 읽는다. 원문이 입력창에 남아 있어도 폴더 신뢰, hooks 검토, 업데이트 화면이 뜨면 해당 보호화면 상태(exit 2)로 멈춘다. 원문에 `[Pasted text` 나 `[Pasted Content` 가 글자로 들어 있어도 전체 입력이 일치하면 제출한다. 입력 대신 접힌 표지만 있으면 `PASTED` 다. 본문 한 줄이 표지 하나로만 보이는 등 글자와 접힌 입력을 구분할 수 없으면 `SEND_FAILED` 로 멈춘다.
- `working` 판정 대기는 기본 15초다. 실측에서 착수는 2~10초 안에 끝났고, 15초를 넘기면 화면이 프롬프트를 삼킨 경우였다. 느린 모델·기기에서는 `START_TIMEOUT_MS=<ms>` 로 늘린다(예: `START_TIMEOUT_MS=30000 scripts/start-tab.sh …`). Enter 재전송 뒤 대기에도 같은 값을 쓴다.
- exit 2 에서는 표의 상태에 맞게 화면부터 처리한다. `BLOCKED` 를 신뢰·hooks·업데이트 승인으로 간주하지 않는다. 첫 프롬프트가 시작되지 않았으면 위의 `start-tab.sh` 재시도 절차를 따른다.

## 폴더 신뢰 화면 — 2~5 키 조작

2. SKILL.md 1단계에서 신뢰하기로 한 경우에만 선택한다. 커서 기본값은 `No, exit` 다. `agent send-keys issue-<N> down` 뒤 화면을 다시 읽어 `❯ Yes, I trust this folder` 를 확인하고 `enter`.
3. 화면을 다시 읽어 신뢰 화면이 닫혔는지 확인한다.
4. 이미 `working` 이면 그대로 감시한다. 상태가 불분명하면 입력을 보내거나 tab 을 닫지 않는다.
5. 첫 프롬프트가 시작되지 않았으면 위의 `start-tab.sh` 재시도 절차를 따른다.

## codex 업데이트 화면 — 2~3 키 조작

2. 건너뛰기면 화면을 읽어 커서(`›`)를 해당 선택지로 옮기고 `enter`. 키마다 화면을 다시 읽어 확인한다.
3. 화면이 닫혔는지 확인하고 신뢰 화면 처리 4·5와 같이 상태를 판별한다. 재기동은 `start-tab.sh` 로만 한다. 건너뛰기 화면이 다시 나타나면 반복해서 tab 을 열지 말고 사용자에게 알린다.

## pane 옮기기

- 이미 만든 pane 은 `pane move <pane> --new-tab --workspace <ws> --label <이름> --no-focus` 로 프로세스를 살린 채 tab 으로 옮길 수 있다.

agent 여러 개를 한 번에 넘길 수 있다. 하나라도 이벤트가 나면 끝나므로, 처리한 뒤 남은 agent 로 다시 띄운다.
15초마다 상태를 찍고 `blocked | idle | done | gone` 이 되면 `EVENT <agent> <state>` 를 남기고 끝난다.
알림을 받으면 아래 3·4 로 처리하고, 계속 돌아야 하면 감시기를 다시 띄운다.
## 15초 감시

`EVENT` 가 나올 때마다(blocked·idle·done·gone) `node ../issue-start/scripts/issue-start.mjs progress --version <X.Y.Z>`(버전이 없는 묶음이면 이슈 번호 목록)를 실행해 출력 첫 줄을 그대로 사용자에게 알린다. 실패하면 완료율을 짐작하지 않고 `확인 못 함` 이라고 알린다.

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
  `agent wait --until idle --until done` → tab 정리.
- tab 정리: `herdr tab close <tab_id>` 로 닫고 `closed <tab_id> (<agent>)` 를 출력한다. 그 tab 이 workspace 의 마지막 tab 이면 herdr 가 workspace 도 닫는다. workspace 를 조회하지 못하면 아무것도 닫지 않고 exit 1 이다.
- `--close` 는 질문에 답하지 않고 tab 정리만 한다. 착수에 실패한 tab 을 다시 열 때와, "종료" 에 답한 뒤 정리에 실패해 다시 실행할 때 쓴다.
- agent 가 `working` 이면 어느 tab 도 닫지 않고 exit 1 이다. `blocked`·`unknown` 은 `--close` 가 있을 때만 닫는다. 멈춘 채 `working` 으로 남은 tab 을 강제로 닫아야 하면 화면을 확인한 뒤 `herdr tab close <tab_id>` 를 직접 쓴다.
