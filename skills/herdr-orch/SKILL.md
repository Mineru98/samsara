---
name: herdr-orch
description: herdr 안에서 이슈마다 tab 을 열어 `cc --mode=dev --model=opus` 로 /issue-start 를 돌리고, 15초 간격으로 감시하며 각 tab 의 AskUserQuestion 을 사용자에게 대신 묻고, 끝난 tab 을 닫고, 모인 PR 을 새 tab 의 /issue-merge #.. #.. 로 통합한다. "herdr-orch", "이슈들 tab 으로 병렬 진행", "herdr 로 이슈 오케스트레이션" 요청에 사용. Codex 오케스트레이터는 references/codex.md 를 따른다.
---

# herdr-orch

이 pane(오케스트레이터)은 직접 코드를 고치지 않는다. 이슈마다 tab 을 열어 작업을 맡기고,
감시·질문 대리·종료·통합 판단만 한다. 사용자는 이 pane 하고만 대화한다.

오케스트레이터가 Codex(`cx`)면 이 문서 대신 `references/codex.md` 를 따른다. 아래 `scripts/` 는 이 스킬 폴더 기준 경로이고, 명령은 모두 작업 저장소 루트에서 실행한다. `start-tab.sh`·`watch-tab.sh` 는 `$PWD` 를 tab 과 감시의 작업 폴더로 쓴다.

상태 표시: `[검증]` 은 이 저장소에서 실측으로 확인한 동작, `[미검증]` 은 아직 확인 전.

## 전제 [검증]

```bash
test "${HERDR_ENV:-}" = 1    # 아니면 herdr 밖이라고 알리고 멈춘다
herdr status                  # server running, endpoint_compatible: yes
```

`cc` 는 `claude` 를 감싸는 셸 함수다. herdr 는 그 프로세스를 `claude` agent 로 인식한다.
그래서 `agent start --kind claude` 가 아니라 `pane run` 으로 `cc` 를 띄운다.

## 0. 착수 순서 — 의존 관계로 파도(wave)를 나눈다 [검증]

- 선행 이슈가 없는 이슈만 지금 tab 으로 연다. 선행 이슈가 있으면 그 PR 이 merge 된 뒤에 연다. 사용자에게 묻지 않는다.
- 예(이 저장소): 1파 #71 #66 #70 #67 #64 → #71 merge 후 #69 · #66·#70 merge 후 #65 → 마지막 #72.
- 한 번에 열 tab 수는 독립 이슈 수만큼(실측 5개 동시 착수).

### 감시 tab — 배치마다 하나 [검증: 실제 herdr 에서 STARTED · EXISTS · watchdog 종료 뒤 tab 소멸 실측 #234]

버전 배치(`version:X.Y.Z`)를 시작하면 첫 이슈 tab 을 열기 전에 감시 tab 을 연다. 교체 오케스트레이터로 다시 시작했을 때도 같은 명령을 그대로 실행한다.

감시 tab 명령(`scripts/watch-tab.sh`)과 이름 규칙은 `references/tab-launch.md` 의 `감시 tab`. **배치 시작 전에 읽는다.**

- `/issue-start` 를 이슈 하나만 단독으로 돌릴 때는 감시 tab 을 열지 않는다. 감시 단위는 배치다.

## 1. 이슈 tab 열기 [검증]

```bash
scripts/start-tab.sh issue-<N> "#<N> start: <짧은 제목>" "/issue-start #<N>"   # → <agent> <tab> <pane> <status>
```


**첫 tab 을 열기 전에 `references/tab-launch.md` 를 읽는다** — 출력 상태·exit 표(`working`·`TRUST_PROMPT`·`HOOKS_REVIEW`·`UPDATE_PROMPT`·`NOT_STARTED`·`PASTED`·`SEND_FAILED`·`ALREADY_RUNNING`·`AGENT_LOOKUP_FAILED`·`LAUNCH_IN_PROGRESS`·`LAUNCH_LOCK_FAILED`), lock(#257), 수동 절차, 대기·Enter 재전송, 긴 슬래시 프롬프트의 파일 경유(#530).
읽지 못하면 출력이 `working`(exit 0)일 때만 진행한다. 그 밖의 출력이면 키를 보내지 않고, tab 을 새로 열지 않고, 화면을 보여 주며 사용자에게 묻는다.


### 폴더 신뢰 화면 처리 [검증: 새 폴더 `TRUST_PROMPT` · 재전송]

새 폴더(아직 신뢰하지 않은 폴더)에서 처음 tab 을 열면 뜬다. 같은 폴더의 두 번째 tab 부터는 뜨지 않는다.
폴더 신뢰는 보안 판단이라 스크립트는 선택지를 고르지 않는다. 오케스트레이터가 아래 순서로 처리한다.

1. 신뢰 여부를 정한다.
   - 오케스트레이터가 이번 작업에서 직접 만든 폴더(예: 방금 `git init` 한 저장소)면 묻지 않고 신뢰한다.
   - 그 밖의 폴더는 AskUserQuestion 으로 경로를 보여 주고 묻는다. 3 질문 대리 규칙대로 질문 제목에 `[#<N> tab 질문 대리]`(merge tab 은 `[#<N> #<M> tab 질문 대리]`)를 붙이고 `header` 를 `#<N>` 으로 둔다.
     예: `[#<N> tab 질문 대리] 새 폴더 <경로> 를 신뢰할까요?` — 선택지 `신뢰한다` / `거절하고 tab 닫기`. 사용자가 거절하면 `esc` 로 닫고 그 tab 을 닫는다.
2~5 키 조작은 `references/tab-launch.md`. **읽지 못하면 키를 보내지 않고 묻는다.**

### codex 업데이트 화면 처리 [검증: fake 화면으로 `UPDATE_PROMPT` · 미검증: 실제 codex 화면으로 감지]

codex 새 버전이 나오면 `cx` 가 시작할 때 "Update available! <현재> -> <새 버전>" 화면(`Update now` / `Skip` / `Skip until next version`)을 띄워 첫 프롬프트를 삼킨다.
업데이트는 실행 중인 다른 tab 의 codex 까지 바꾸는 설치라 스크립트는 고르지 않는다. 오케스트레이터가 아래 순서로 처리한다.

1. AskUserQuestion 으로 묻는다. 질문 제목 `[#<N> tab 질문 대리] codex <현재> → <새 버전> 업데이트 화면입니다. 어떻게 할까요?`, `header` `#<N>`.
   선택지 `건너뛰기 (권장)`(이번만 Skip) / `이 버전은 건너뛰기`(Skip until next version) / `업데이트`(tab 을 닫고 사용자가 직접 업데이트한 뒤 다시 연다).
2~3 키 조작(커서 이동·대기·재전송)은 `references/tab-launch.md`.
4. 업데이트를 고르면 그 tab 은 `herdr tab close <tab_id>` 로 닫고, 업데이트가 끝났다는 답을 받은 뒤 `start-tab.sh` 로 다시 연다.

- tab 이름 형식: 착수 `#<N> start: <제목>`, 통합 `#<N> #<M> merge` [통합은 미검증].
- 포커스는 오케스트레이터 tab 에 남긴다(`--no-focus`).

## 2. 15초 감시 [검증]

```bash
scripts/watch.sh --interval 15 issue-<N> [issue-<M> ...]   # run_in_background
```

감시기 동작(이벤트·재기동·감시 tab)은 `references/tab-launch.md` 의 `15초 감시`.


## 3. 질문 대리 [검증]

**질문 대리를 처음 하기 전에 `references/tab-launch.md` 의 `질문 대리 키 조작` 을 읽는다.** 읽지 못하면 tab 에 답을 넣지 않고 사용자에게 묻기만 한다.

- 화면의 질문·선택지·tab 의 진행 요약을 그대로 옮겨 AskUserQuestion 으로 사용자에게 묻는다.
  질문 제목에 `[#<N> tab 질문 대리]` 를 붙이고 `header` 도 `#<N>` 으로 둬 어느 이슈의 질문인지 드러낸다. 오케스트레이터의 권장 판단이 있으면 함께 적는다.
  선택지에는 tab 화면의 선택지 번호(`1.`, `tab 2번` 등)를 적지 않고 선택지 문구만 옮긴다. 사용자는 그 번호가 무엇을 가리키는지 알 수 없다.
  여러 tab 의 질문을 한 번에 물을 때도 질문마다 이슈 번호를 붙여 구분한다. 선택지와 tab 화면 번호의 대응은 오케스트레이터만 기억한다.
- 사용자가 항상 같은 답을 고르는 질문은 해당 스킬 쪽을 고치는 이슈로 올린다(예: #82). 다만 tab 세션은 설치된 플러그인 버전의 스킬을 읽으므로, 고친 스킬이 배포되기 전까지는 오케스트레이터가 아래 "자동 응답" 표대로 답한다.

### 자동 응답 — 묻지 않고 답하는 질문 [검증]

| 질문 | 답 | 확인할 것 |
| --- | --- | --- |
| issue-start 12 · issue-end 7 메인 최신화 `dirty` | 잠시 치워두고 받아오기 | 여러 tab 이 동시에 이 질문에 있으면 **하나씩** 답한다. 옛 스킬은 맨 위 stash 를 꺼내므로, 메인 폴더 `git stash list` 에 `issue-sync` 가 사라진 뒤 다음 tab 에 답한다 |
| issue-start 13 다음 행동 | 검토 승인하고 PR 만들기 (tab 이 "검토 후 issue-end" / "바로 issue-end" 로 띄우면 "바로 issue-end". "검토 후" 는 고르지 않는다) | 화면의 검증 결과가 통과(실패는 환경 원인으로 설명됨)일 때. 실패가 남아 있으면 사용자에게 묻는다. 두 문구 어느 것도 없으면 사용자에게 묻는다 |
| issue-start 11 증거 이미지 렌더링 | 잘 보인다 | 코멘트 본문의 이미지 URL 이 모두 HTTP 200 이고, 내려받아 열어 본 after 이미지가 주장과 맞을 때. 아니면 "깨져 보인다" |
| issue-start 4 등 "도구 설치" | 이미 있으면 설치하지 않게 직접 입력 | 예: Go 는 `/home/mineru/.local/go/bin` 에 있다. 설치 선택지는 기존 설치를 덮어쓸 수 있으니 고르지 않는다(실측: #69) |
| issue-end 10 PR 생성 | 만든다 | 대상 브랜치가 작업 기준 브랜치와 같을 때. 다르면 사용자에게 묻는다 |
| issue-end 11 다음 행동 | 여기서 종료 → tab 닫기 | 4 참조 |
| issue-merge 3 후보 확정 · 6 PR merge · 7 정리 | 6 참조 | 6 참조 |

issue-start 마지막 화면(메인 최신화 + 다음 행동)은 `scripts/start-finish.sh <agent> <메인 경로>` 로 한 번에 답한다. 다음 행동은 "검토 승인하고 PR" 또는 "바로 issue-end" 줄을 고르고, "검토 후 issue-end" 는 지나친다. 다른 세션의 `issue-sync` stash 가 있으면 멈추고(exit 2) 기다린다(실측: #96).

설계 범위·해석을 정하는 질문(issue-start 4단계 등), 원격 브랜치에 push·revert 하는 선택은 자동 응답하지 않고 사용자에게 묻는다.


## 4. 종료 판단과 tab 닫기 — 묻지 않고 자동 [검증]

- issue-end 가 PR 을 만들고 마지막 "다음 행동" 질문(`issue-end 11단계`)을 띄우면 그 이슈의 tab 일은 끝난 것이다.
  이 질문은 사용자에게 묻지 않는다. merge 는 그 tab 에서 하지 않는다.
- 실행: `scripts/end-tab.sh <agent>` — 아래 절차를 한 번에 한다(실측: #103).
  키 조작은 `references/tab-launch.md` 의 `end-tab.sh 가 하는 일`.
- 닫은 뒤 사용자에게 결과 요약(PR, 남은 판단 거리)만 알린다. 오케스트레이터가 만든 tab 만 닫는다.
- 감시 tab(`watchdog <X.Y.Z>`)은 닫지 않는다. watchdog 이 완료(`DONE`)나 오류로 끝나면 셸도 끝나 tab 이 스스로 사라진다. 배치를 중단할 때만 `herdr tab close` 로 닫는다.
- tab 이 "워크트리 전부 merge" 를 권해도 따르지 않는다. 닫힌 이슈의 워크트리까지 묶으려 한다(실측: #55). merge 대상은 5 의 판정으로만 정한다.

## 5. merge 대상 판정 — tab 을 닫을 때마다 [검증: MERGE·HOLD(draft·UNKNOWN)·EXCLUDE(닫힌 이슈 워크트리)]

```bash
cd <작업 저장소 루트>
node <herdr-orch 스킬 폴더 절대 경로>/../issue-merge/scripts/issue-merge.mjs schedule --base <작업 기준 브랜치> \
  --live <아직 tab 이 도는 이슈들> --owned <이 오케스트레이터가 착수한 이슈들>
```

gh 조회가 실패하면 exit 2 로 끝난다. "후보 없음" 으로 보지 않는다. 잠시 뒤 다시 돌리고, 계속 실패하면 사용자에게 알린다.

`--base` 는 저장소 설정이 아니라 실제 작업 기준 브랜치다(예: 저장소 설정값은 `main` 인데 이번 배치는 `dev/<버전>-alpha` 에서 작업하면 `dev/<버전>-alpha`).

| 판정 | 조건 |
| --- | --- |
| MERGE | 오케스트레이터가 맡은 이슈 · tab 종료 · base 일치 · draft 아님 · `MERGEABLE`+`CLEAN` · check 실패 없음(check 0개는 `merge.noCi=true` 일 때만) · 이슈가 열려 있고 `status:review` · PR 에 `.issue/<N>/evidence/` 있음 · 워크트리 HEAD = PR head · 워크트리 clean |
| HOLD | 위 조건 중 시간이 지나면 풀릴 수 있는 것이 걸림: tab 작업 중, draft, 충돌·미정 mergeState, check 미통과, check 0개(`merge.noCi` 미정·false), `status:review` 아님, 증거 없음, 미push 커밋, 저장 안 된 변경, 워크트리 git 조회 실패 |
| EXCLUDE | 묶으면 안 되는 것: 맡지 않은 이슈의 PR, base 불일치, 닫힌 이슈, 이슈 번호 없는 브랜치, PR 없는 워크트리(예: 닫힌 #55 의 남은 워크트리) |

- `entries[].status` 가 진행 상태다. `ready` 만 merge tab 에 넘긴다. `waiting`(HOLD·보류), `blocked`(묶음 밖 선행 이슈 미완료·순환·조회 실패), `analyzing`~`awaiting-approval`(merge tab 에 넘김), `merging`·`verifying`·`completed`·`recovery-required`(Journal 과 실제 PR 상태에서 계산), `failed`(재시도 3회 초과, 새 commit 이 와야 풀림), `cancelled`(PR 닫힘·EXCLUDE).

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


**merge tab 을 열기 전에 `references/merge-ops.md` 를 처음부터 끝까지 읽는다.** 신뢰 계정 준비와 사다리 명령(`codex-usage.py`·`merge-launch.sh`·`LAUNCH=… start-tab.sh`), 기동 결과 처리, `schedule release`·`mark` 가 거기 있다.
읽지 못하면(파일 없음·읽기 실패·내용이 잘림) merge tab 을 열지 않고 판정표와 함께 사용자에게 알린다. 아래 승인·중단 조건은 이 본문에 있으며 reference 없이 완화하지 않는다.

| 출력 상태 | exit | 처리 |
| --- | --- | --- |
| `NOT_STARTED:<status>` | 3 | Enter 재전송까지 실패했다. `agent read <agent> --source visible` 로 화면을 읽어 위 세 화면인지 가리고, 아니면 사용자에게 화면을 보여 주고 묻는다. 다시 열 때는 실패한 tab 을 `herdr tab close <tab_id>` 로 먼저 닫는다(그 agent 이름이 남아 있으면 `start-tab.sh` 가 `ALREADY_RUNNING` 으로 막는다). 같은 단계로 한 번 다시 열어도 같으면 사다리 다음 단계로 올리지 말고 묻는다(모델 문제가 아니다) |
| `PASTED` | 3 | 슬래시 프롬프트가 입력창에서 붙여넣기로 접혀 제출하지 않았다. 사다리를 올리지 않고 tab 을 닫은 뒤 `references/tab-launch.md` 의 `PASTED` 처리대로 다시 연다 |
| `SEND_FAILED` | 3 | 슬래시 프롬프트 입력 전송이나 입력창 확인이 실패해 Enter 를 보내지 않았다. 사다리를 올리지 않고 `references/tab-launch.md` 의 `SEND_FAILED` 처리를 따른다 |
- 다음 단계로 올라가는 조건: 비판 검토 block 이 세 번째 나옴, 또는 tab 이 충돌을 해소하지 못하고 멈춤(같은 오류 반복·스스로 중단 제안). 이때 지금 tab 에는 "중단"(아무것도 merge 안 됨)을 넣고 닫은 뒤, 같은 이슈 묶음으로 다음 단계 tab 을 연다. `.issue/merge/<묶음>/` 의 plan·review 는 그대로 두어 다음 단계가 이어 받게 한다.
- codex(cx) tab 의 차이 중 승인·질문 관련 항목(나머지는 `references/merge-ops.md`):
  - issue-merge 의 "CI 통과" 조건을 문자 그대로 읽어 CI 가 없는 저장소의 PR 을 전부 보류한다. 그래서 cx 의 첫 프롬프트에 "CI 없음 = 검사 없음, 증거·base-tree 통합 테스트가 게이트" 를 붙인다(`merge-launch.sh` 가 붙인다). 이미 보류로 끝났으면 같은 내용을 `agent prompt` 로 보내 이어가게 한다.
  - `~/.codex/hooks.json` 이 바뀌면 codex 가 시작할 때 "hooks need review" 화면을 띄워 첫 프롬프트를 삼킨다. 상태는 `done` 으로 읽힌다. hook 신뢰는 사용자에게 묻고(실측: 사용자가 trust all 선택 → `t`), `esc` 로 닫은 뒤 첫 프롬프트를 다시 보낸다. `start-tab.sh` 는 이 화면을 `HOOKS_REVIEW`(exit 2)로 알리고 선택하지 않는다.
- 사다리를 건너뛰는 경우: 모델 문제가 아니라 설치 플러그인 문제(예: codex 쪽 0.3.6 issue-merge 의 계약 해시 불일치로 실행 거부)로 cx tab 이 시작조차 못 하면, cx 다음 단계도 같은 플러그인이라 같은 결과다. 사용자에게 묻고 cc 사다리(별도 설치본)로 넘긴다(실측: #65 #69 #97 회차).
- merge tab 을 손으로 열 때도 `LAUNCH` 를 반드시 넘긴다. 빠뜨리면 `start-tab.sh` 기본값(`cc --mode=dev --model=opus`, effort medium)으로 뜬다(실측: 한 번 빠뜨려 다시 띄움).
- `EXHAUSTED=1` 이면 더 올리지 않고 사용자에게 상황을 보고하고 묻는다.

### merge tab 진행

- merge tab 을 열기 직전에 `references/merge-ops.md` 의 절차로 repo·base·owned·회차 ID를 claim 과 별도로 기록하고 같은 ID를 `schedule --claim --review-id` 에 넘긴다. JSON 응답을 별도 임시 파일에 저장한다. 응답의 `claimed` 에 든 이슈만 묶는다. `claimed` 가 비어 있으면 tab 을 열지 않는다. 두 파일을 `REVIEW_EXPECTED_FILE`, `REVIEW_CLAIM_FILE` 로 `merge-launch.sh` 에 넘긴다. 저장에 실패하면 참고 범위는 미확인이다. 참고 표는 merge 대상을 늘리지 않는다.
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
- issue-merge 가 끝나면 4 와 같이 묻지 않고 tab 을 닫는다. 닫은 뒤 판정을 다시 돌려 묶은 PR 이 사라졌는지(merged) 확인하고 결과를 알린다.
