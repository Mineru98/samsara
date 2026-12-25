# herdr-orch merge 실행 세부

`SKILL.md` 5~6 절에서 옮긴 원문(명령·상태값·사다리)이다. merge 자동 승인·보정 커밋 push·되돌릴 수 없는 단계의 조건은 SKILL.md 본문에 있다.

tab 을 하나 닫을 때마다 실행한다. PR·이슈·워크트리는 읽기만 한다. 판정과 진행 상태는 저장소·base 별 scheduler(`<git-common-dir>/samsara/scheduler/`)에 남으므로 오케스트레이터가 바뀌거나 중단돼도 다음 실행이 이어 받는다(#215).


## schedule 의 작업 폴더

`schedule`(하위 명령 `release`·`hold`·`mark` 포함)과 `candidates` 는 cwd 의 git 저장소를 판정한다. 그래서 작업 저장소에서 스크립트를 절대 경로로 부른다. 스킬 폴더에서 `../issue-merge/…` 로 부르면 작업 저장소가 아닌 곳을 본다. 설치 폴더가 git 저장소면 그 저장소를 판정하고(예: PR 이 없으면 오류 없이 `rows: []`·`action: none`), 아니면 git 저장소가 아니라는 오류로 끝난다. 어느 쪽도 "후보 없음" 으로 읽지 않는다.

0.3.x 의 `python3 scripts/merge-candidates.py` 는 없어졌다. 같은 옵션(`--base`·`--live`·`--owned`·`--merging`)으로 위 `schedule` 을 쓰고, 상태를 남기지 않고 판정만 보려면 같은 자리에서 `node <herdr-orch 스킬 폴더 절대 경로>/../issue-merge/scripts/issue-merge.mjs candidates` 를 쓴다.


## 판정 세부

- PR 직후나 base 가 움직인 직후에는 `mergeable=UNKNOWN` 이 나온다. GitHub 가 다시 계산하는 중이니 몇 초 뒤 `gh pr view <PR> --json mergeable` 로 확인하고 재판정한다(실측: #83).
- `overlap` 은 MERGE 후보끼리 같은 파일을 고친 목록이다. 막지는 않지만 표에 함께 적는다(issue-merge 가 순서·충돌을 처리).
- `mergeable=UNKNOWN` 은 스크립트가 5초 간격으로 최대 30초 다시 조회한다.
- 이전 merge 회차에서 보류한 PR(예: 결함 확인으로 보류된 #89 PR #93)은 `schedule hold --base <b> --pr <PR> --reason <사유>` 로 남긴다. 새 commit 이 올라오기 전까지 MERGE 판정이어도 `waiting` 으로 남고 묶이지 않는다(실측: #65 #69 #97 회차에서 #89 제외). 풀 때는 `--clear`.

- 대기 중 PR 에 새 commit 이 오면 처음부터 다시 판정하고 보류·재시도 횟수를 지운다. 이전 head 의 승인 레코드는 `approvalReference` 에 잡히지 않는다.
- `resume` 은 merge 는 됐는데 이슈 close 가 끊긴 항목과 이어서 할 명령이다. merge tab 을 다시 열어 이어 처리한다. `errors` 가 있으면 exit 2 다(그 PR 상태를 조회하지 못해 그대로 뒀다).

## merge 실행 사다리

merge tab 은 아래 사다리의 1단계부터 띄운다. 어느 사다리를 쓸지는 Codex 남은 사용량으로 정한다.

설정에 `session.merge` 가 있으면 `merge-launch.sh` 가 사용량과 관계없이 그 명령 하나만 `RUNG=1/1` 로 낸다(#621). 2단계는 `EXHAUSTED=1` 이므로 더 올리지 않고 사용자에게 묻는다. 사용자가 이번에 다른 모델을 지정했으면 `LAUNCH` 에 그 명령을 넣는다. `merge.noCi=false` 면 cx 첫 프롬프트에 CI 없음 안내를 붙이지 않는다.

### 참고 리뷰 신뢰 계정 준비

merge tab 을 열기 전에 작업 저장소의 실제 repo 를 `gh api 'repos/{owner}/{repo}' --hostname github.com --jq .full_name` 으로 확인하고, 메인 체크아웃의 `.issue/review-trust.json` 을 읽는다. 파일의 `repo` 가 일치하고 `trustedAuthorId` 가 양의 안전한 정수면 그대로 쓴다.

파일이 없거나 읽을 수 없거나 repo 또는 ID 가 맞지 않으면 사용자에게 repo 를 보여 주고 이 저장소의 리뷰 표식 작성자로 신뢰할 GitHub 계정을 선택하게 한다. 현재 인증 계정은 `gh api user --hostname github.com --jq .login` 으로 조회해 선택지로 제시할 수 있지만 자동 선택하지 않는다. 다른 로그인 지정과 설정 없이 미판정으로 계속하기도 제시한다. 조회 실패나 사용자의 선택이 없으면 미판정으로 계속한다.

파일이 없고 사용자가 계정을 명시적으로 선택한 경우에만 작업 저장소에서 아래 명령을 실행한다. 선택한 로그인은 #468 표식을 작성하는 계정이어야 한다.

```bash
node <herdr-orch 스킬 폴더 절대 경로>/scripts/review-trust.mjs <확인한 owner/repo> <선택한 GitHub 로그인>
```

명령은 GitHub REST 로 저장소와 계정 숫자 ID 를 확인하고 무시 대상인 메인 체크아웃에만 새 파일을 만든다. 기존 파일은 내용이 잘못되었거나 다른 repo 여도 덮어쓰지 않는다. 기존 설정을 바꾸려면 사용자가 직접 확인하고 수정해야 한다. 실패하거나 설정하지 않으면 참고 리뷰는 미판정이며 기존 승인 및 merge 절차는 그대로다.

직전 claim 전에 오케스트레이터가 사용할 repo, base, owned 를 독립적으로 기록한다. repo 는 작업 저장소에서 `gh api 'repos/{owner}/{repo}' --jq .full_name` 의 결과이며 `GH_REPO` override 도 반영한다. `node -e 'console.log(require("node:crypto").randomUUID())'` 로 회차 ID 를 만든다. 새 임시 파일에 `{"repo":"<repo>","base":"<base>","owned":[<기존 --owned 번호들>],"correlationId":"<ID>"}` 를 claim 응답을 읽지 않고 작성한다. 순서까지 `--owned` 입력과 같아야 한다.

기존 schedule 명령을 한 번만 실행해 `--claim --review-id <ID>` 응답을 다른 새 절대 경로 파일에 저장한다. exit 0 이 아니거나 JSON 을 읽지 못하면 claim 을 성공으로 취급하지 않는다. 응답의 `claimed` 로만 이슈를 묶는다. 두 파일을 덮어쓰지 않고 사다리 교체에도 그대로 쓴다. `REVIEW_EXPECTED_FILE=<기대 파일> REVIEW_CLAIM_FILE=<응답 파일> scripts/merge-launch.sh ...` 로 두 경로를 전달한다. 경로를 전달할 수 없으면 참고 범위는 미확인이고 승인 절차는 그대로 둔다. 이 대조는 실수로 다른 파일을 전달하는 경우를 막으며 로컬 파일 위조에 대한 인증이 아니다.

```bash
python3 scripts/codex-usage.py            # REMAINING=<n> (최근 codex 세션의 rate_limits 기록. 지난 resets_at 은 초기화로 본다)
scripts/merge-launch.sh <단계> <N> <M>...  # LADDER · LAUNCH · PROMPT 출력, 단계가 끝나면 EXHAUSTED=1
LAUNCH="<LAUNCH>" scripts/start-tab.sh merge-<N>-<M> "#<N> #<M> merge[<단계 모델>]: …" "<PROMPT>"
```

merge tab 도 `start-tab.sh` 의 출력 상태·exit 로 기동 결과를 가린다. `working`(0) 이 아니면 감시기를 띄우지 않고 아래 표를 따른다. 첫 프롬프트가 시작되지 않았다고 확인한 경우에만 `references/tab-launch.md` 의 재기동 절차를 쓴다.

| 출력 상태 | exit | 처리 |
| --- | --- | --- |
| `TRUST_PROMPT` | 2 | 1 "폴더 신뢰 화면 처리". 질문 제목은 `[#<N> #<M> tab 질문 대리]` |
| `HOOKS_REVIEW` | 2 | 아래 "cx tab 동작" 의 hooks 항목 |
| `UPDATE_PROMPT` | 2 | 1 "codex 업데이트 화면 처리" (실측: astra low·medium tab 에서 첫 프롬프트를 두 번 삼켰다) |
| `BLOCKED` | 2 | Herdr 가 일반 프롬프트를 차단했거나 슬래시 입력·첫 Enter 또는 재전송 직전에 `blocked` 라 보내지 않았다. `references/tab-launch.md` 의 `BLOCKED` 처리 |
| `NOT_STARTED:<status>` | 3 | 입력창 일치를 확인하지 못했거나 재전송 뒤에도 착수를 확인하지 못했다. 이미 시작했는지 불분명하면 재제출하거나 닫지 않는다. `agent read <agent> --source visible` 로 화면을 읽어 위 세 화면인지 가리고, 아니면 사용자에게 화면을 보여 주고 묻는다. 다시 열 때는 실패한 tab 을 `herdr tab close <tab_id>` 로 먼저 닫는다(그 agent 이름이 남아 있으면 `start-tab.sh` 가 `ALREADY_RUNNING` 으로 막는다). 같은 단계로 한 번 다시 열어도 같으면 사다리 다음 단계로 올리지 말고 묻는다(모델 문제가 아니다) |
| `PASTED` | 3 | 슬래시 프롬프트가 붙여넣기로 접혀 제출하지 않았다. `references/tab-launch.md` 의 `PASTED` 처리 |
| `SCREEN_UNREADABLE` | 3 | 입력 직전 화면을 읽지 못했다. 키를 보내거나 다음 단계 tab 을 열지 않는다. `references/tab-launch.md` 의 `SCREEN_UNREADABLE` 처리 |
| `SEND_FAILED` | 3 | 프롬프트나 Enter 전송에 실패했거나 슬래시 입력을 확인하지 못했다. 다시 보내지 않는다. `references/tab-launch.md` 의 `SEND_FAILED` 처리 |
| `ALREADY_WORKING` | 3 | 슬래시 명령 전송이나 첫 Enter 전에 이미 작업 중이다. 재제출하거나 tab 을 닫지 말고 작업을 확인한다 |
| `STATUS_UNKNOWN` | 3 | 슬래시 입력 또는 어느 경로든 Enter 재전송 직전에 상태를 확인할 수 없었다. 입력을 보내지 말고 화면과 상태를 확인한다 |


| 남은 사용량 | 사다리 (앞에서부터) | 첫 프롬프트 |
| --- | --- | --- |
| 20% 이상 | `cx` 6.1 terra high → 6.1 sol medium → 6.1 sol high → 6 astra low → 6 astra medium | `$issue-merge #N #M …` (codex 는 `$` 로 스킬을 부른다) |
| 20% 미만 · 알 수 없음 | `cc --mode=dev --model=opus --effort=high` → `cc --mode=dev --model=fable` | `/issue-merge #N #M …` |

- `cx` 실행 형식: `cx --model gpt-6.1-terra -c model_reasoning_effort=high` (`--tmux` 를 붙이지 않는다 — 붙이면 herdr pane 이 아니라 tmux 세션으로 빠진다). herdr 는 `codex` agent 로 인식한다.
- merge tab 을 손으로 열 때도 `LAUNCH` 를 반드시 넘긴다. 빠뜨리면 `session.merge` 설정, 없으면 `start-tab.sh` 기본값(`cc --mode=dev --model=opus`, effort medium)으로 뜬다(실측: 한 번 빠뜨려 다시 띄움).
- 기록값은 마지막 codex 세션 시점 값이다. cx tab 을 띄운 뒤 화면 하단 `weekly <n>% left` 가 실시간 값이니, 다음 단계로 올라갈 때는 그 값을 우선한다(실측: 기록 74% / 화면 72%).

- 단계를 올릴 때마다 사용량을 다시 확인한다. cx 사다리 도중 20% 아래로 내려가면 cc 사다리 1단계로 넘어간다.
- codex(cx) tab 의 차이 [검증: #64~#71 cx 회차]

  - 질문은 AskUserQuestion 화면이 아니라 일반 텍스트로 묻고, 입력을 기다리는 동안 상태가 `blocked` 가 아니라 `done`/`idle` 이다. 감시기는 `done` 에서도 멈추므로 화면을 읽어 질문인지 완료인지 가린다. 답은 `agent prompt <agent> "<답>"` 으로 보낸다.
  - `agent prompt` 직후 잠깐 `done` 으로 읽힌다. 감시기를 다시 띄우기 전에 `agent wait <agent> --until working --timeout 15000` 으로 작업 시작을 확인한다.

  - 사다리 단계를 올릴 때 이전 단계가 남긴 `.issue/merge/<묶음>/` 계획·의미 충돌 목록·사용자 결정(예: S3)을 첫 프롬프트에 요약해 넘긴다.

- tab 이름에 단계 모델을 넣는다. 예: `#64 #66 merge[6.1 sol medium]: …`.

## merge tab 진행 — 이름·첫 프롬프트·release·mark

- MERGE 판정 이슈만 묶어 새 tab 을 연다. 이름 `#<N> #<M> merge: <각 이슈 요지>`, agent 이름 `merge-<N>-<M>`.
- 첫 프롬프트는 사다리의 `PROMPT`(cc 는 `/issue-merge #<N> #<M>`, cx 는 `$issue-merge #<N> #<M>`, 번호는 의존 순서)다. `scripts/watch.sh --interval 15 merge-<N>-<M>` 으로 감시하고, 그동안 판정을 다시 돌릴 때는 `schedule` 에 `--merging` 을 붙인다.

- merge tab 이 끝나면(전부·일부 merge, 중단, 사다리 교체 모두) 먼저 `schedule` 을 다시 돌려 merge 된 항목을 반영하고, 작업 저장소에서 `node <herdr-orch 스킬 폴더 절대 경로>/../issue-merge/scripts/issue-merge.mjs schedule release --base <b> --owned <맡은 이슈들>` 로 아직 넘긴 상태(`analyzing`~`awaiting-approval`, 넘긴 뒤의 `merging`)인 이 오케스트레이터의 항목만 되돌린 뒤 다시 판정한다. 출력의 `busy` 는 merge 프로세스가 아직 도는 항목이니 잠시 뒤 다시 release 한다. 3회를 넘기면 `failed` 로 멈추니 사용자에게 알린다.
- issue-merge 3단계 질문에 답하면 `schedule mark --base <b> --pr <PR> --status preflight`, 6단계 일괄 승인 질문에 답하기 전에는 `--status awaiting-approval` 로 남긴다. merge 실행 뒤 상태는 Journal 에서 계산되므로 따로 남기지 않는다.

## 배치 종료 정리

맡은 이슈가 모두 닫혔거나 배치를 끝내기로 했으면, 마지막 `schedule` 뒤에 메인 체크아웃에서 한 번 실행한다. 밖에서 merge 된 배치 이슈의 워크트리도 여기서 정리된다.

```bash
node <herdr-orch 스킬 폴더 절대 경로>/../issue-merge/scripts/issue-merge.mjs cleanup-merged <배치 이슈 번호들>
```

배치 이슈 번호를 반드시 붙인다. 번호를 빼면 맡지 않은 이슈의 워크트리까지 정리한다. 출력 표를 사용자에게 알리고, `남김`·`실패` 는 사유를 함께 적는다. 판정 규칙은 issue-merge `references/verify-and-close.md` 6절에 있다.
