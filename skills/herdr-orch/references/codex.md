# herdr-orch — Codex 오케스트레이터 판

이 pane(오케스트레이터)은 직접 코드를 고치지 않는다. 이슈마다 tab 을 열어 작업을 맡기고,
감시·질문 대리·종료·통합 판단만 한다. 사용자는 이 pane 하고만 대화한다.

이 문서는 오케스트레이터와 모든 tab 이 Codex(`cx`)일 때의 판이다. Claude Code 판(`SKILL.md`)과 착수 순서·merge 판정은 같고,
tab 실행 명령·모델·스킬 호출·질문에 답하는 방법이 다르다. `cc` 는 띄우지 않는다.
주 작업 모델은 `gpt-6.1-terra` 다. 이슈 tab 과 merge 사다리 1단계가 모두 terra 로 돈다.

| Claude Code 판 | 이 판(Codex) |
| --- | --- |
| 이슈 tab `cc --mode=dev --model=opus` | `cx --mode=dev --model gpt-6.1-terra -c model_reasoning_effort=high` |
| 스킬 호출 `/issue-start` · `/issue-merge` | `$issue-start` · `$issue-merge` (셸에서는 작은따옴표로 감싼다 — `"$issue…"` 는 변수로 풀린다) |
| merge 사다리: 사용량 20% 미만이면 `cc` opus·fable | `cx` 사다리만 쓴다. 20% 미만·알 수 없음이면 띄우기 전에 사용자에게 묻는다 |
| tab 질문은 AskUserQuestion 화면(`blocked`), `send-keys` 로 고른다 | 일반 텍스트 질문(`done`/`idle`), `agent prompt` 로 답한다 |
| 오케스트레이터가 AskUserQuestion 으로 묻는다 | 이슈 번호·질문·선택지·권장안을 일반 메시지로 적고 턴을 끝내 답을 기다린다 |
| `run_in_background` 로 감시기를 띄운다 | 감시기를 포그라운드로 돌린다. 이벤트가 나면 스스로 끝난다 |
| 스크립트를 그대로 부른다 | 스크립트 앞에 `ORCH=codex` 를 붙인다. `scripts/` 는 스킬 폴더(`SKILL.md` 옆) 기준 경로이고, 실행은 작업 저장소 루트에서 한다(`watch-tab.sh` 는 `$PWD` 를 감시의 작업 폴더로 쓴다. `start-tab.sh` 는 대상 워크트리(`WORKTREE=`, `$PWD` 의 연결 워크트리, `issue-<N>` 의 워크트리 순)가 있으면 그 workspace 에 워크트리를 작업 폴더로 열고, 없으면 `$PWD` 를 쓴다) |

cx tab 의 동작은 merge tab(#64~#71 회차)에서 실측했다. 이슈 tab(issue-start·issue-end)을 cx 로 돌린 실측은 아직 없어 해당 항목에 `[미검증: cx 이슈 tab]` 을 붙인다.

상태 표시: `[검증]` 은 이 저장소에서 실측으로 확인한 동작, `[미검증]` 은 아직 확인 전.

## 전제 [검증]

```bash
test "${HERDR_ENV:-}" = 1    # 아니면 herdr 밖이라고 알리고 멈춘다
herdr status                  # server running, endpoint_compatible: yes
```

`cx` 는 `codex` 를 감싸는 셸 함수다. herdr 는 그 프로세스를 `codex` agent 로 인식한다.
그래서 `agent start` 가 아니라 `pane run` 으로 `cx` 를 띄운다. `--tmux` 는 붙이지 않는다(붙이면 herdr pane 이 아니라 tmux 세션으로 빠진다).
`--mode=dev` 는 samsara 플러그인을 켠 dev 모드 실행기로 띄운다(`cxm.zsh --mode dev --dry-run` 으로 확인).

## 0. 착수 순서 — 의존 관계로 파도(wave)를 나눈다 [검증]

- 선행 이슈가 없는 이슈만 지금 tab 으로 연다. 선행 이슈가 있으면 그 PR 이 merge 된 뒤에 연다. 사용자에게 묻지 않는다.
- 예(이 저장소): 1파 #71 #66 #70 #67 #64 → #71 merge 후 #69 · #66·#70 merge 후 #65 → 마지막 #72.
- 한 번에 열 tab 수는 독립 이슈 수만큼(실측 5개 동시 착수).

### 감시 tab — 배치마다 하나 [검증: 실제 herdr 에서 STARTED · EXISTS · watchdog 종료 뒤 tab 소멸 실측 #234]

버전 배치(`version:X.Y.Z`)를 시작하면 첫 이슈 tab 을 열기 전에 감시 tab 을 연다. 교체 오케스트레이터로 다시 시작했을 때도 같은 명령을 그대로 실행한다.

```bash
scripts/watch-tab.sh <X.Y.Z> orch-<XYZ> <처음 배치 이슈 N,M,...>   # → STARTED <tab> <pane> | EXISTS <tab>
```

- 이 pane 에 `orch-<XYZ>` 이름을 붙이고, workspace 에 `watchdog <X.Y.Z>` tab 이 없을 때만 새로 열어 `/issue-watch` 의 `watchdog.sh --repo --version --orch --workspace --issues` 를 돌린다.
- `EXISTS` 면 이미 떠 있는 감시 tab 을 그대로 쓴다. 새로 만들지 않는다.
- 오케스트레이터 이름은 버전에서 만든다(예: 0.3.13 → `orch-0313`). watchdog 이 띄운 교체 오케스트레이터도 같은 이름을 받으므로 감시 대상이 끊기지 않는다.
- `/issue-start` 를 이슈 하나만 단독으로 돌릴 때는 감시 tab 을 열지 않는다. 감시 단위는 배치다.

## 1. 이슈 tab 열기 [검증: tab 생성 / 미검증: cx 이슈 tab 기동(`--mode=dev` 는 dry-run 만 확인)]

```bash
node ../issue-start/scripts/issue-start.mjs fetch <N>
node ../issue-start/scripts/issue-start.mjs worktree <N> --slug <영문-slug> --no-status   # → WORKTREE_PATH=<경로>
WORKTREE=<경로> ORCH=codex scripts/start-tab.sh issue-<N> "#<N> start[6.1 terra]: <짧은 제목>" '$issue-start #<N>'   # → <agent> <tab> <pane> <status>
```

사용자가 `--until <값>` 을 줬으면 첫 프롬프트를 `'$issue-start #<N> --until <값> — 이 tab 은 PR 까지만 한다'` 로 보낸다. 저장소 설정 `flow.until` 만 있을 때와 값이 `pr` 일 때(merge tab 을 열지 않는다)의 규칙은 issue-start `references/flow-until.md` 의 `herdr tab`.

이슈 tab 은 워크트리를 먼저 만들고 그 워크트리 workspace 에 연다(#590). 워크트리 workspace 를 열지 못하면 tab 을 만들지 않고 exit 1 이며, 이 workspace 에 대신 열지 않는다(#636). slug·실패 처리·정리는 `references/tab-launch.md` 의 `첫 프롬프트 기동·재시도` 를 따른다.

`ORCH=codex` 일 때 `start-tab.sh` 의 기본 실행 명령은 `cx --mode=dev --model gpt-6.1-terra -c model_reasoning_effort=high` 다. 저장소 설정 `session.start` 가 있으면 그 값이 기본값보다 우선하고, `runner` 를 비우면 `cx` 로 본다(#621, 세부는 `references/tab-launch.md`). 이번만 다른 모델로 띄울 때는 `LAUNCH="<명령>"` 을 앞에 붙인다.

- 출력 상태·exit, 이름 lock, 첫 프롬프트 재시도는 `references/tab-launch.md` 를 따른다. `$issue-start` 제출은 성공하고 `working` 대기만 실패했을 때, 입력창에 원문이 남아 있어야 Enter 를 한 번 더 보낸다. 구분선이 없는 화면에서는 `›` 입력란의 배경과 하단 상태줄로 입력창을 식별한다. 출력 기록에 남은 `›` 줄만으로는 제출하지 않는다. 시작 여부가 불분명하면 tab 을 닫거나 직접 재제출하지 않는다.
- `working` 판정 대기는 기본 15초이고 `START_TIMEOUT_MS=<ms>` 로 바꾼다. 근거는 `references/tab-launch.md`.
- `UPDATE_PROMPT` 면 codex "Update available" 화면이 떠 있는 것이다. 업데이트는 스크립트도 오케스트레이터도 스스로 고르지 않는다.
  3 질문 대리처럼 `[#<N> tab 질문 대리] codex <현재> → <새 버전> 업데이트 화면입니다. 어떻게 할까요?` 를 일반 메시지로 묻고(선택지 `건너뛰기 (권장)` / `이 버전은 건너뛰기` / `업데이트`) 턴을 끝낸다.
  건너뛰기면 화면을 읽어 커서(`›`)를 해당 선택지로 옮겨 `enter` 한다. 업데이트 화면이 닫히면 `references/tab-launch.md` 의 재기동 조건을 확인한다. 업데이트면 `scripts/end-tab.sh --close issue-<N>` 로 tab 을 정리하고 사용자가 업데이트한 뒤 다시 연다. [미검증: 실제 codex 화면으로 감지, fake 화면으로만 확인]
- `HOOKS_REVIEW` 면 "hooks need review" 화면이 떠 있는 것이다. 6 통합의 "cx tab 동작" 항목대로 처리한 뒤 첫 프롬프트를 다시 보낸다. [미검증: cx 화면 문구로 감지 실측 전]
- `TRUST_PROMPT` 면 SKILL.md 1단계 "폴더 신뢰 화면 처리"(키 조작은 `references/tab-launch.md`) 순서를 따른다. codex 신뢰 화면은 선택지 문구가 다르므로 화면을 읽어 고른다. [미검증: cx]
  신뢰 여부를 물을 때는 `[#<N> tab 질문 대리] 새 폴더 <경로> 를 신뢰할까요?`(merge tab 은 `[#<N> #<M> tab 질문 대리]`)를 일반 메시지로 적고 턴을 끝낸다.

- tab 이름 형식: 착수 `#<N> start[<모델>]: <제목>`, 통합 `#<N> #<M> merge[<단계 모델>]: <요지>`.
- 포커스는 오케스트레이터 tab 에 남긴다(`--no-focus`).
- 이미 만든 pane 은 `pane move <pane> --new-tab --workspace <ws> --label <이름> --no-focus` 로 프로세스를 살린 채 tab 으로 옮길 수 있다.

## 2. 15초 감시 [검증]

```bash
scripts/watch.sh --interval 15 issue-<N> [issue-<M> ...]   # 포그라운드, 명령 시간 제한은 넉넉히(예: 30분)
```

agent 여러 개를 한 번에 넘길 수 있다. 하나라도 이벤트가 나면 끝나므로, 처리한 뒤 남은 agent 로 다시 띄운다.
15초마다 상태를 찍고 `blocked | idle | done | gone` 이 되면 `EVENT <agent> <state>` 를 남기고 끝난다.
cx tab 은 질문을 띄우고 입력을 기다릴 때도 `done`/`idle` 이다. 이벤트가 나면 `agent read issue-<N> --source visible` 로 화면을 읽어
질문인지(3), 끝났는지(4), 중간 보고 뒤 멈춘 것인지 가린다.
이벤트로 끝나면 아래 3·4 로 처리하고, 계속 돌아야 하면 감시기를 다시 띄운다.
`agent prompt` 를 보낸 직후에는 잠깐 `done` 으로 읽히므로, 감시기를 다시 띄우기 전에 `agent wait <agent> --until working --timeout 15000` 으로 작업 시작을 확인한다.
명령 시간 제한으로 이벤트 없이 끊겼으면 같은 명령을 그대로 다시 띄운다 [미검증: Codex 오케스트레이터 실측 전].

## 3. 질문 대리 [검증: cx merge tab / 미검증: cx 이슈 tab]

- 화면은 `agent read issue-<N> --source visible` 로 읽는다.
- 화면의 질문·선택지·tab 의 진행 요약을 그대로 옮겨 일반 메시지로 사용자에게 묻고 턴을 끝낸다. 답이 오기 전에는 tab 에 아무것도 보내지 않는다.
  질문 제목에 `[#<N> tab 질문 대리]` 를 붙여 어느 이슈의 질문인지 드러낸다. 오케스트레이터의 권장 판단이 있으면 함께 적는다.
  선택지에는 tab 화면의 선택지 번호(`1.`, `tab 2번` 등)를 적지 않고 선택지 문구만 옮긴다. 사용자는 그 번호가 무엇을 가리키는지 알 수 없다.
  여러 tab 의 질문을 한 번에 물을 때도 질문마다 이슈 번호를 붙여 구분하고, 사용자가 `#<N>: <선택지 문구>` 로 답하게 한다. 선택지와 tab 화면 번호의 대응은 오케스트레이터만 기억한다.
- 답 넣기: `agent prompt issue-<N> "<답>"`. tab 이 번호 선택지를 적었으면 번호와 선택지 문구를 함께 보낸다(예: `"2. 검토 승인하고 PR 만들기"`).
  여러 질문을 한 번에 물었으면 질문별 답을 한 메시지에 번호를 맞춰 담는다.
- 보낸 뒤 `agent wait issue-<N> --until working --timeout 15000` 으로 답이 받아들여졌는지 확인한다.
  `blocked` 로 선택 화면(커서 `❯`)이 떠 있으면 그 화면은 `agent send-keys issue-<N> down ... enter` 로 고르고, 키마다 화면을 다시 읽어 커서 위치를 확인한 뒤 enter 한다.
- 사용자가 항상 같은 답을 고르는 질문은 해당 스킬 쪽을 고치는 이슈로 올린다(예: #82). 다만 tab 세션은 설치된 플러그인 버전의 스킬을 읽으므로, 고친 스킬이 배포되기 전까지는 오케스트레이터가 아래 "자동 응답" 표대로 답한다.

### 자동 응답 — 묻지 않고 답하는 질문 [검증: cc tab 기준]

표의 단계 번호와 선택지 문구는 Claude Code tab 에서 확인한 것이다. cx tab 은 같은 질문을 일반 텍스트로 묻고 문구가 조금 다를 수 있으니, 번호가 아니라 질문의 뜻으로 맞춘다.

| 질문 | 답 | 확인할 것 |
| --- | --- | --- |
| issue-start 12 · issue-end 7 메인 최신화 `dirty` | 잠시 치워두고 받아오기 | 막은 이름이 `/` 로 끝나면(중첩 저장소) 사용자에게 묻는다. 여러 tab 이면 **하나씩** 답한다. 옛 스킬은 맨 위 stash 를 꺼내므로, 메인 폴더 `git stash list` 에서 `issue-sync` 가 사라진 뒤 다음 tab 에 답한다 |
| issue-start 13 다음 행동 | 검토 승인하고 PR 만들기 (tab 이 "검토 후 issue-end" / "바로 issue-end" 로 띄우면 "바로 issue-end". "검토 후" 는 고르지 않는다) | 화면의 검증 결과가 통과(실패는 환경 원인으로 설명됨)일 때. 실패가 남아 있으면 사용자에게 묻는다. 두 문구 어느 것도 없으면 사용자에게 묻는다 |
| issue-start 11 증거 이미지 렌더링 | 잘 보인다 | 코멘트 본문의 이미지 URL 이 모두 HTTP 200 이고, 내려받아 열어 본 after 이미지가 주장과 맞을 때. 아니면 "깨져 보인다" |
| issue-start 4 등 "도구 설치" | 이미 있으면 설치하지 않게 직접 입력 | 예: Go 는 `/home/mineru/.local/go/bin` 에 있다. 설치 선택지는 기존 설치를 덮어쓸 수 있으니 고르지 않는다(실측: #69) |
| issue-end 10 PR 생성 | 만든다 | 대상 브랜치가 작업 기준 브랜치와 같을 때. 다르면 사용자에게 묻는다 |
| issue-end 11 다음 행동 | 여기서 종료 → tab 정리 | 4 참조 |
| issue-merge 3 후보 확정 · 6 PR merge · 7 정리 | 6 참조 | 6 참조 |

설계 범위·해석을 정하는 질문(issue-start 4단계 등), 원격 브랜치에 push·revert 하는 선택은 자동 응답하지 않고 사용자에게 묻는다.
선택지에 없는 지시도 `agent prompt issue-<N> "<지시>"` 로 그대로 보낸다.

작업 기준 브랜치가 저장소 기본값과 다르면, 메인 체크아웃뿐 아니라 각 워크트리의 `.issue/settings.json` 도 `main` 으로 다시 감지될 수 있다(실측: #88, #89). #90(PR #94) 이 merge·배포되기 전에는 tab 을 열 때 이 점을 지시에 넣거나, 미러 결과를 확인한다.

답을 보낼 셸이 zsh 이면 `set -- $x` 처럼 단어 분할에 기대는 반복문은 `bash -c` 로 감싼다(zsh 는 분할하지 않는다).

## 4. 종료 판단과 tab 정리 — 묻지 않고 자동 [미검증: cx 이슈 tab]

- issue-end 가 PR 을 만들고 마지막 "다음 행동" 질문(`issue-end 11단계`)을 띄우면 그 이슈의 tab 일은 끝난 것이다.
  이 질문은 사용자에게 묻지 않는다. merge 는 그 tab 에서 하지 않는다.
- "종료" 선택지 번호는 화면마다 다르다. 화면에서 `종료` 가 적힌 선택지의 번호를 읽어 그 번호와 문구를 보낸다.
- 자동 처리: `agent prompt issue-<N> "<번호>. 여기서 종료"` → `agent wait --until working --timeout 15000` →
  `agent wait --until idle --until done` → 마지막 출력(PR 번호, 남은 판단 거리)을 읽어 둔다 → `scripts/end-tab.sh --close issue-<N>`.
  워크트리 workspace 의 마지막 tab 은 닫지 않고 agent 만 종료해 빈 셸로 남긴다(#613). 그 밖의 tab 은 닫는다. exit 1 이면 종료로 보고하지 않고 원인을 알린다.
- tab 이 질문 없이 PR 링크와 함께 작업을 끝냈다고 보고하고 `done` 이면 그대로 마지막 출력을 읽고 같은 명령으로 정리한다.
- 정리한 뒤 사용자에게 결과 요약(PR, 남은 판단 거리)만 알린다. 오케스트레이터가 착수한 tab 만 정리한다.
- 감시 tab(`watchdog <X.Y.Z>`)은 닫지 않는다. watchdog 이 완료(`DONE`)나 오류로 끝나면 셸도 끝나 tab 이 스스로 사라진다. 배치를 중단할 때만 `herdr tab close` 로 닫는다.
- tab 이 "워크트리 전부 merge" 를 권해도 따르지 않는다. 닫힌 이슈의 워크트리까지 묶으려 한다(실측: #55). merge 대상은 5 의 판정으로만 정한다.

## 5. merge 대상 판정 — tab 을 정리할 때마다 [검증: MERGE·HOLD(draft·UNKNOWN)·EXCLUDE(닫힌 이슈 워크트리)]

tab 을 하나 정리할 때마다 실행한다. PR·이슈·워크트리는 읽기만 한다. 판정과 진행 상태는 저장소·base 별 scheduler(`<git-common-dir>/samsara/scheduler/`)에 남으므로 오케스트레이터가 바뀌거나 중단돼도 다음 실행이 이어 받는다(#215).

```bash
cd <작업 저장소 루트>
ORCH=codex node <herdr-orch 스킬 폴더 절대 경로>/../issue-merge/scripts/issue-merge.mjs schedule --base <작업 기준 브랜치> \
  --live <아직 tab 이 도는 이슈들> --owned <이 오케스트레이터가 착수한 이슈들>
```

`schedule`(하위 명령 `release`·`hold`·`mark` 포함)과 `candidates` 는 cwd 의 git 저장소를 판정한다. 그래서 작업 저장소에서 스크립트를 절대 경로로 부른다. 스킬 폴더에서 `../issue-merge/…` 로 부르면 작업 저장소가 아닌 곳을 본다. 설치 폴더가 git 저장소면 그 저장소를 판정하고(예: PR 이 없으면 오류 없이 `rows: []`·`action: none`), 아니면 git 저장소가 아니라는 오류로 끝난다. 어느 쪽도 "후보 없음" 으로 읽지 않는다.

0.3.x 의 `python3 scripts/merge-candidates.py` 는 없어졌다. 같은 옵션(`--base`·`--live`·`--owned`·`--merging`)으로 위 `schedule` 을 쓰고, 상태를 남기지 않고 판정만 보려면 같은 자리에서 `ORCH=codex node <herdr-orch 스킬 폴더 절대 경로>/../issue-merge/scripts/issue-merge.mjs candidates` 를 쓴다.

gh 조회가 실패하면 exit 2 로 끝난다. "후보 없음" 으로 보지 않는다. 잠시 뒤 다시 돌리고, 계속 실패하면 사용자에게 알린다.

`--base` 는 저장소 설정이 아니라 실제 작업 기준 브랜치다(예: 저장소 설정값은 `main` 인데 이번 배치는 `dev/<버전>-alpha` 에서 작업하면 `dev/<버전>-alpha`).

| 판정 | 조건 |
| --- | --- |
| MERGE | 오케스트레이터가 맡은 이슈 · tab 종료 · base 일치 · draft 아님 · `MERGEABLE`+`CLEAN` · check 실패 없음(check 0개는 `merge.noCi=true` 일 때만) · 이슈가 열려 있고 `status:review` · PR 에 `.issue/<N>/evidence/` 있음 · 워크트리 HEAD = PR head · 워크트리 clean |
| HOLD | 위 조건 중 시간이 지나면 풀릴 수 있는 것이 걸림: tab 작업 중, draft, 충돌·미정 mergeState, check 미통과, check 0개(`merge.noCi` 미정·false), `status:review` 아님, 증거 없음, 미push 커밋, 저장 안 된 변경, 워크트리 git 조회 실패 |
| EXCLUDE | 묶으면 안 되는 것: 맡지 않은 이슈의 PR, base 불일치, 닫힌 이슈, 이슈 번호 없는 브랜치, PR 없는 워크트리(예: 닫힌 #55 의 남은 워크트리) |

- PR 직후나 base 가 움직인 직후에는 `mergeable=UNKNOWN` 이 나온다. GitHub 가 다시 계산하는 중이니 몇 초 뒤 `gh pr view <PR> --json mergeable` 로 확인하고 재판정한다(실측: #83).
- `overlap` 은 MERGE 후보끼리 같은 파일을 고친 목록이다. 막지는 않지만 표에 함께 적는다(issue-merge 가 순서·충돌을 처리).
- `mergeable=UNKNOWN` 은 스크립트가 5초 간격으로 최대 30초 다시 조회한다.
- 이전 merge 회차에서 보류한 PR(예: 결함 확인으로 보류된 #89 PR #93)은 `schedule hold --base <b> --pr <PR> --reason <사유>` 로 남긴다. 새 commit 이 올라오기 전까지 MERGE 판정이어도 `waiting` 으로 남고 묶이지 않는다(실측: #65 #69 #97 회차에서 #89 제외). 풀 때는 `--clear`.
- `entries[].status` 가 진행 상태다. `ready` 만 merge tab 에 넘긴다. `waiting`(HOLD·보류), `blocked`(묶음 밖 선행 이슈 미완료·순환·조회 실패), `analyzing`~`awaiting-approval`(merge tab 에 넘김), `merging`·`verifying`·`completed`·`recovery-required`(Journal 과 실제 PR 상태에서 계산), `failed`(재시도 3회 초과, 새 commit 이 와야 풀림), `cancelled`(PR 닫힘·EXCLUDE).
- 대기 중 PR 에 새 commit 이 오면 처음부터 다시 판정하고 보류·재시도 횟수를 지운다. 이전 head 의 승인 레코드는 `approvalReference` 에 잡히지 않는다.
- `resume` 은 merge 는 됐는데 이슈 close 가 끊긴 항목과 이어서 할 명령이다. merge tab 을 다시 열어 이어 처리한다. `errors` 가 있으면 exit 2 다(그 PR 상태를 조회하지 못해 그대로 뒀다).

### 자율 결정 — 묻지 않는다

merge 를 띄울지는 오케스트레이터가 스크립트의 `action` 으로 정한다. 사용자에게 묻지 않고, 결정과 판정표를 알리기만 한다.

| `action` | 조건 | 할 일 |
| --- | --- | --- |
| `merge` | MERGE 판정이 있고, 작업 중인 이슈 tab 도 다른 merge tab 도 없다 | 6 으로 바로 merge tab 을 연다 |
| `wait` | MERGE 가 있지만 작업 중인 이슈 tab 이나 merge tab 이 남아 있다. 또는 이미 merge 단계(`analyzing`~`merging`)에 있는 항목이 있다 | 그 tab 이 끝나 닫힐 때 다시 판정해 함께 묶는다 |
| `none` | MERGE 판정이 없다 | 아무것도 띄우지 않는다 |

- HOLD 는 묶지 않고 사유만 알린다. 특히 draft 는 사용자가 고른 상태라 오케스트레이터가 ready 로 바꾸지 않는다.
- EXCLUDE 는 어떤 경우에도 묶지 않는다.
- 사용자가 직접 "지금 merge" · "ready 로 바꿔" 등을 지시하면 그 지시가 우선한다.

## 6. 통합 [진행 중 실측: #68 #82]

### merge 실행 사다리 [검증: 각 단계 기동·모델 표시 실측]

merge tab 을 열기 전에 `references/merge-ops.md` 의 참고 리뷰 신뢰 계정 준비를 따른다. 사용자의 선택이 없으면 미판정으로 계속한다. merge tab 은 아래 `cx` 사다리의 1단계(6.1 terra high)부터 띄운다. `cc` 사다리는 쓰지 않는다. 설정에 `session.merge` 가 있으면 사다리 대신 그 명령 하나만 나온다(#621).

```bash
python3 scripts/codex-usage.py            # REMAINING=<n> (최근 codex 세션의 rate_limits 기록. 지난 resets_at 은 초기화로 본다)
ORCH=codex scripts/merge-launch.sh <단계> <N> <M>...  # RUNG · LAUNCH · PROMPT 출력, 단계가 끝나면 EXHAUSTED=1, 사용량 부족이면 LOW_USAGE=1
LAUNCH="<LAUNCH>" scripts/start-tab.sh merge-<N>-<M> "#<N> #<M> merge[<단계 모델>]: …" '<PROMPT>'   # PROMPT 는 작은따옴표로 감싼다(`$issue` 가 변수로 풀리지 않게)
```

merge tab 도 `start-tab.sh` 의 출력 상태·exit 로 기동 결과를 가린다. `working`(0) 이 아니면 감시기를 띄우지 않고 아래 표를 따른다. 나머지 상태와 재기동 조건은 `references/tab-launch.md` 를 따른다.

| 출력 상태 | exit | 처리 |
| --- | --- | --- |
| `TRUST_PROMPT` | 2 | 1 의 `TRUST_PROMPT` 항목. 질문 제목은 `[#<N> #<M> tab 질문 대리]` |
| `HOOKS_REVIEW` | 2 | 아래 "cx tab 동작" 의 hooks 항목 |
| `UPDATE_PROMPT` | 2 | 1 의 `UPDATE_PROMPT` 항목 (실측: astra low·medium tab 에서 첫 프롬프트를 두 번 삼켰다) |
| `SCREEN_UNREADABLE` | 3 | 입력 직전 화면을 읽지 못했다. Enter 를 보내거나 다음 단계 tab 을 열지 않는다. `references/tab-launch.md` 의 `SCREEN_UNREADABLE` 처리 |
| `NOT_STARTED:<status>` | 3 | 입력창 일치를 확인하지 못했거나 재전송 뒤에도 착수를 확인하지 못했다. 이미 시작했는지 불분명하면 재제출하거나 닫지 않는다. `agent read <agent> --source visible` 로 화면을 읽어 위 세 화면인지 가리고, 아니면 사용자에게 화면을 보여 주고 묻는다. 다시 열 때는 실패한 tab 을 `herdr tab close <tab_id>` 로 먼저 닫는다(그 agent 이름이 남아 있으면 `start-tab.sh` 가 `ALREADY_RUNNING` 으로 막는다). 같은 단계로 한 번 다시 열어도 같으면 사다리 다음 단계로 올리지 말고 묻는다(모델 문제가 아니다) |

| 사다리 (앞에서부터) | 첫 프롬프트 |
| --- | --- |
| `cx` 6.1 terra high → 6.1 sol medium → 6.1 sol high → 6 astra low → 6 astra medium | `$issue-merge #N #M …` (codex 는 `$` 로 스킬을 부른다) |

- 남은 사용량이 20% 미만이거나 알 수 없으면(`LOW_USAGE=1`) tab 을 띄우지 않고 사용량을 알린 뒤 사용자에게 진행 여부를 묻는다.

- `cx` 실행 형식: `cx --model gpt-6.1-terra -c model_reasoning_effort=high` (`--tmux` 를 붙이지 않는다 — 붙이면 herdr pane 이 아니라 tmux 세션으로 빠진다). herdr 는 `codex` agent 로 인식한다. merge tab 은 `--mode=dev` 없이 띄운다 — 이 형식으로 `$issue-merge` 가 도는 것을 실측했다(#64~#71).
- 기록값은 마지막 codex 세션 시점 값이다. cx tab 을 띄운 뒤 화면 하단 `weekly <n>% left` 가 실시간 값이니, 다음 단계로 올라갈 때는 그 값을 우선한다(실측: 기록 74% / 화면 72%).
- 다음 단계로 올라가는 조건: 비판 검토 block 이 세 번째 나옴, 또는 tab 이 충돌을 해소하지 못하고 멈춤(같은 오류 반복·스스로 중단 제안). 이때 지금 tab 에는 "중단"(아무것도 merge 안 됨)을 넣고 닫은 뒤, 같은 이슈 묶음으로 다음 단계 tab 을 연다. `.issue/merge/<묶음>/` 의 plan·review 는 그대로 두어 다음 단계가 이어 받게 한다.
- 단계를 올릴 때마다 사용량을 다시 확인한다. 사다리 도중 20% 아래로 내려가면 다음 단계를 띄우지 않고 사용자에게 묻는다.
- cx tab 동작 — 첫 항목(CI 문구)은 merge tab 만, 나머지는 이슈 tab 에도 적용한다 [검증: #64~#71 cx merge 회차]
  - (merge tab 만) issue-merge 의 "CI 통과" 조건을 문자 그대로 읽어 CI 가 없는 저장소의 PR 을 전부 보류한다. 그래서 cx 의 첫 프롬프트에 "CI 없음 = 검사 없음, 증거·base-tree 통합 테스트가 게이트" 를 붙인다(`merge-launch.sh` 가 붙인다). 이미 보류로 끝났으면 같은 내용을 `agent prompt` 로 보내 이어가게 한다.
  - 질문은 AskUserQuestion 화면이 아니라 일반 텍스트로 묻고, 입력을 기다리는 동안 상태가 `blocked` 가 아니라 `done`/`idle` 이다. 감시기는 `done` 에서도 멈추므로 화면을 읽어 질문인지 완료인지 가린다. 답은 `agent prompt <agent> "<답>"` 으로 보낸다.
  - `agent prompt` 직후 잠깐 `done` 으로 읽힌다. 감시기를 다시 띄우기 전에 `agent wait <agent> --until working --timeout 15000` 으로 작업 시작을 확인한다.
  - `~/.codex/hooks.json` 이 바뀌면 codex 가 시작할 때 "hooks need review" 화면을 띄워 첫 프롬프트를 삼킨다. 상태는 `done` 으로 읽힌다. hook 신뢰는 사용자에게 묻고(실측: 사용자가 trust all 선택 → `t`), `esc` 로 닫은 뒤 첫 프롬프트가 시작되지 않았다고 확인한 경우에만 `start-tab.sh` 로 재기동한다. `start-tab.sh` 는 이 화면을 `HOOKS_REVIEW`(exit 2)로 알리고 선택하지 않는다.
  - 사다리 단계를 올릴 때 이전 단계가 남긴 `.issue/merge/<묶음>/` 계획·의미 충돌 목록·사용자 결정(예: S3)을 첫 프롬프트에 요약해 넘긴다.
- `EXHAUSTED=1` 이면 더 올리지 않고 사용자에게 상황을 보고하고 묻는다.
- tab 이름에 단계 모델을 넣는다. 예: `#64 #66 merge[6.1 sol medium]: …`.

### merge tab 진행

- MERGE 판정 이슈만 묶어 새 tab 을 연다. 이름 `#<N> #<M> merge: <각 이슈 요지>`, agent 이름 `merge-<N>-<M>`.
- 첫 프롬프트는 사다리의 `PROMPT`(`$issue-merge #<N> #<M>`, 번호는 의존 순서)다. `scripts/watch.sh --interval 15 merge-<N>-<M>` 으로 감시하고, 그동안 판정을 다시 돌릴 때는 `schedule` 에 `--merging` 을 붙인다.
- merge tab 을 열기 직전에 `references/merge-ops.md` 의 독립 기대 배치 파일과 회차 ID를 준비하고 `schedule --claim --review-id` 응답을 별도 파일에 저장한다. `claimed` 에 든 이슈만 묶고 비어 있으면 tab 을 열지 않는다. 두 파일 경로를 `merge-launch.sh` 에 전달한다.
- merge tab 이 끝나면(전부·일부 merge, 중단, 사다리 교체 모두) 먼저 `schedule` 을 다시 돌려 merge 된 항목을 반영하고, 작업 저장소에서 `node <herdr-orch 스킬 폴더 절대 경로>/../issue-merge/scripts/issue-merge.mjs schedule release --base <b> --owned <맡은 이슈들>` 로 아직 넘긴 상태(`analyzing`~`awaiting-approval`, 넘긴 뒤의 `merging`)인 이 오케스트레이터의 항목만 되돌린 뒤 다시 판정한다. 출력의 `busy` 는 merge 프로세스가 아직 도는 항목이니 잠시 뒤 다시 release 한다. 3회를 넘기면 `failed` 로 멈추니 사용자에게 알린다.
- issue-merge 3단계 질문에 답하면 `schedule mark --base <b> --pr <PR> --status preflight`, 6단계 일괄 승인 질문에 답하기 전에는 `--status awaiting-approval` 로 남긴다. merge 실행 뒤 상태는 Journal 에서 계산되므로 따로 남기지 않는다.
- 의존 순서는 `schedule` 의 `merge_issues` 순서다(`issue-merge deps` 와 같은 계산). 의존이 없으면 번호 오름차순과 같다. 순환·없는 번호·조회 실패가 걸린 이슈는 `blocked` 로 빠지니 묶지 않고 사용자에게 알린다. 최종 순서는 issue-merge 계획과 일괄 승인이 정한다.
- issue-merge 3단계 "후보 확정" 질문은 오케스트레이터가 답한다. tab 이 고른 대상이 `merge_issues` 와 정확히 같으면 "이대로 진행". preflight 가 이 질문 뒤에 돌더라도 충돌은 6단계 일괄 승인에서 다시 걸러지므로 기다리지 않는다(실측: #64 #66 #67 #70 #71). 다르면 "일부 제외" 로 판정 밖 이슈를 빼거나, 판정 대상이 빠졌으면 사용자에게 알린다(실측: #68 #82, tab 도 #55 를 스스로 뺐다).
- issue-merge 6단계 일괄 승인 질문("위 표의 head 로 N개를 순서대로 merge 할까요?" · 전부 승인 / 일부만 승인 / 중단)도 오케스트레이터가 답한다. 답하기 전에 표의 PR 전부를 하나씩 직접 확인한다:
  PR 이 `merge_issues` 에 있음 · 표의 head SHA(짧은 SHA, 접두 일치) = `gh pr view` 의 headRefOid = 워크트리 HEAD · `MERGEABLE`+`CLEAN` · 표의 preflight 가 `clean`/`resolved`, CI 가 `success`/`none`, critic 이 `proceed` · tab 이 보고한 사전 통합 테스트 통과.
  자동 응답(`scripts/handle.sh`)은 표와 문장 대신 tab 이 질문 직전에 출력한 `MERGE-BATCH` 줄(issue-merge `verify-and-close.md` 1절)만 읽고, 줄이 없거나 형식이 어긋나면 NEEDS 로 넘긴다.
  자동 응답하거나 사용자에게 질문을 넘길 때는 가시 화면에 참고 리뷰 목록이 있으면 그 목록과 재검증되지 않았다는 경고를 사용자에게 함께 전달한다. 목록이 화면에 없거나 잘렸으면 확인할 수 없다고 알린다. 이 목록을 승인 근거로 쓰지 않는다.
  전부 맞으면 "전부 승인". 하나라도 어긋나면 "전부 승인" 을 고르지 않는다. 어긋난 PR 이 `merge_issues` 밖이거나 head·`MERGEABLE`+`CLEAN`·표의 칸이 어긋난 것뿐이면 "일부만 승인" 을 고른 뒤 전부 맞는 PR 번호만 보내고, 뺀 PR 과 사유를 사용자에게 알린다. 전부 맞는 PR 이 0개면 답하지 않고 사용자에게 대신 묻는다. 통합 테스트가 실패했거나 보고가 없거나, `merge_issues` 의 PR 이 표에서 빠졌거나, 어긋난 원인을 가릴 수 없으면 답하지 않고 사용자에게 대신 묻는다(실측: PR #83 head 67d91ff).
  merge 도중 `head-changed` 로 한 PR 의 재승인 질문이 오면 tab 이 새 head 로 preflight·CI·critic 을 다시 돌렸는지, 질문의 새 head = headRefOid = 워크트리 HEAD 인지를 포함해 같은 항목을 그 PR 하나에 대해 확인한다. 모두 맞으면 승인하고, 하나라도 어긋나면 답하지 않고 사용자에게 대신 묻는다.
- issue-merge 7단계 "워크트리 정리" 도 오케스트레이터가 답한다. 대상 PR 이 모두 `MERGED` 이고 워크트리가 clean 이면 "전부 정리"(merge 한 이슈만). 맡지 않은 이슈의 워크트리(예: #55)까지 지우는 선택지는 고르지 않는다.
- issue-merge 의 "보정 커밋 push" 승인도 오케스트레이터가 답한다. 답하기 전에 직접 확인한다:
  push 대상이 그 이슈의 작업 브랜치(`feat/·fix/·chore/<N>-…`)이고 `main`·작업 기준 브랜치가 아님 · force push 아님 ·
  diff 가 tab 이 계획에 적은 보정 항목(예: S1 마이그레이션 번호, S2 테스트, S4 schema)의 파일만 건드림 ·
  tab 이 보정 뒤 누적 트리에서 돌린 테스트가 통과했다고 보고함.
  모두 맞으면 승인, 하나라도 다르면(계획 밖 파일, force push, 테스트 실패·미실행) 사용자에게 묻는다.
  계획 항목 밖 파일이 끼어 있으면 그 파일의 diff 를 본다. 테스트 파일(`*_test.go` 등)에 보정 항목을 검증하는 단언만 추가됐으면 범위 안으로 보고, 제품 코드가 바뀌었으면 사용자에게 묻는다(실측: #71 `859bbf9` 의 schema 검증 테스트 5개).
  push 에 base 를 작업 브랜치로 병합한 커밋이 함께 실리면 `git show --cc <merge>` 로 충돌 해소 내용을 본다. 양쪽 변경을 모두 살린 합집합이면 승인 범위로 보고, 한쪽 줄을 버렸으면 사용자에게 묻는다(실측: #66 `5899b23` config.go 합집합).
- issue-merge 5단계 "비판 검토 block 후 계획 진행" 질문: 남은 block 이 기준 문구·절차 불일치이고 고칠 방법이 화면에 적혀 있으면 "반영 후 재검토" 를 고른다(재검토 생략은 고르지 않는다). block 이 범위·설계 문제면 사용자에게 묻는다. 세 번째 block 이 나오면 묻지 않고 "merge 실행 사다리" 의 다음 단계로 올린다(실측: #64~#71 2회차 block).
- 충돌을 "어떻게" 해소할지 고르는 질문(예: S3 처리 방식)처럼 범위·설계를 정하는 질문은 계속 사용자에게 대신 묻는다.
- 그 밖에 계획에 없던 되돌릴 수 없는 단계도 사용자에게 묻는다.
- issue-merge 가 끝나면 4 와 같이 묻지 않고 tab 을 닫는다. 닫은 뒤 판정을 다시 돌려 묶은 PR 이 사라졌는지(merged) 확인하고 결과를 알린다. 배치가 끝나면 `references/merge-ops.md` 의 `배치 종료 정리` 를 한다.
