# 강제 범위와 신뢰 경계

SAMSARA 의 검사는 스킬과 그 스크립트를 거친 실행에만 걸립니다. 같은 OS 사용자 권한과 GitHub 자격 증명을 가진 사람이나 에이전트가 `git`·`gh` 를 직접 실행하면 막지 못합니다. 강한 보장이 필요하면 GitHub 쪽 보호를 함께 켭니다.

## 강제하는 범위

| 대상 | 스크립트가 막는 것 | 막지 못하는 것 |
| --- | --- | --- |
| PR merge | `issue-merge merge` 에서 승인 기록, head·base·본문·checks 재검증, `--match-head-commit`, merge 뒤 merge commit 확인. base 에 merge queue 가 켜져 있으면 queue 에 넣는 데서 멈추고 `MERGE_QUEUED` 로 보류 | `gh pr merge`·웹 UI·API 직접 호출. base 를 원자적으로 고정하는 것(head 만 원자적으로 고정) |
| 이슈 close | `issue-merge close` 에서 merge 승인과 PR `MERGED`·merge commit 확인. 이번 merge 의 통합 실패가 기록돼 있으면 `--integration passed` 없이 이슈를 닫을 수 없음. `external-merged --close` 는 넘겨받은 이슈·PR URL 이 지금 조회한 것과 같고 지금도 밖에서 merge 된 상태인지, `close-parents` 는 하위 이슈와 완료 기준을 다시 확인 | 통합 테스트 실행과 통과 여부 확인, `external-merged --close`·`close-parents` 를 사람이 확인했는지(승인 기록 없이 닫음), `gh issue close`·웹 UI, SAMSARA 를 거치지 않은 merge 의 자동 close |
| 워크트리 정리 | `issue-merge cleanup` 이 실행 직전에 대상 워크트리와 상태를 다시 판정. 자동 판정을 통과하지 못하면 승인 기록이 있어야 지움. 미커밋 변경은 승인과 `--force` 가 있어야 버림. Worktrunk 워크트리는 dirty·locked 면 지우지 않음. `cleanup-merged` 는 건마다 같은 판정을 부르고 승인이 필요한 것은 남김 | 자동 판정을 통과한 워크트리는 승인 기록 없이 지움. `git worktree remove`·`git push --delete` 직접 실행 |
| 착수 | `issue-start` 의 `gate`·`fetch`·`worktree` 가 본문 선행 ∪ Blocked by, sub-issue, 조상 이슈를 실시간으로 판정해 ready 가 아니면 exit 2. PreToolUse hook이 실행되는 환경에서는 일부 직접 Git 명령과 편집 도구에도 기록을 검사. `--allow-pending-predecessors` 로 넘긴 사유는 `<git-common-dir>/samsara/gates/<n>.json` 에 남고, 닫힌 이슈·조상은 넘길 수 없음(ADR-020) | hook이 없는 환경과 셸을 통한 파일 수정. 관계 필드가 없는 GHES 는 본문 선행만 봄(경고) |
| 브랜치 push | `branch-push` 는 원격 head 가 로컬 HEAD 의 조상일 때만 force 없이 push. 아니면 exit 3 으로 멈춤(`REMOTE_HISTORY_REWRITE`, `REMOTE_AHEAD`, `REMOTE_HISTORY_UNVERIFIED`) | 사용자가 직접 실행하는 `git push --force` |
| ontology guard | 검증기를 못 쓰면 막음. 스킬 폴더만 설치하면 `ISSUE_ONTOLOGY_ROOT` 없이는 막음 | guard 가 받는 사실은 호출 스크립트가 만듦. 사실 수집이 틀리면 guard 도 틀림 |
| secret 검사 | 커밋할 변경의 추가된 줄에서 내장 패턴 8종을, 변경 파일에서 민감한 파일명(`.env`, `.npmrc`, 키 파일 등. `.env.example` 류는 제외)을 찾음. `.gitattributes`·textconv 로 가릴 수 없음. 검사하지 못한 파일이 있거나 검사할 변경이 없으면 통과로 표시하지 않음 | 패턴 밖 형식, 압축·암호화된 binary, 작업 브랜치 push(`branch-push`)와 Confluence 게시. 아래 [secret 검사의 한계](#secret-검사의-한계) 참고 |
| 승인 주체 | 승인 기록이 `approve` 로 만들어진 뒤 바뀌지 않았는지(MAC), 대상·만료·저장소가 맞는지 | 실제로 사람이 승인했는지. 서명 키는 같은 OS 사용자면 읽을 수 있음 |

## 로컬 lock 과 원격

lock 은 같은 기계·같은 clone 안의 SAMSARA 프로세스끼리만 서로 막습니다. 다른 clone, 다른 기계, 사용자 터미널, GitHub 웹 UI·Actions 는 이 lock 을 모릅니다. 원격 경쟁은 조건부 원격 연산(`--match-head-commit`, `--force-with-lease`)과 서버 규칙이 막고, 결과가 어긋나면 원격 상태를 정본으로 봅니다.

## 서버 측 보호 권장 설정

기본 브랜치에 아래를 켜 두면 SAMSARA 를 거치지 않은 실행도 서버가 막습니다. `issue-merge merge` 는 base 의 merge queue, branch protection, ruleset, required up-to-date 를 조회해 `governance` 로 보고합니다. 설정을 대신 바꾸지는 않습니다.

* branch protection 또는 ruleset 에서 force push 와 브랜치 삭제 금지
* required status checks 와 required review
* 필요하면 merge queue. 켜면 SAMSARA 의 merge 는 queue 에 넣는 데서 멈추고, 같은 명령을 다시 실행하면 원격이 `MERGED` 인지 확인합니다
* 에이전트용 토큰은 필요한 저장소·권한만 가진 것으로 분리

기본 브랜치에 push 를 막으면 `issue-start` 의 증거 push 는 `evidence/issue-<번호>` 브랜치로 넘어갑니다.

근거는 [ADR-007·ADR-008 의 강제 범위와 한계](architecture/0.4.0/11-adr.md#강제-범위와-한계) 와 [14. 강제 범위](architecture/0.4.0/14-security-packaging-validation.md#강제-범위) 에 있습니다.

## hook 과 환경 준비의 신뢰 경계

**SessionStart hook.** `hooks/check-cli.sh` 가 실행하는 외부 명령은 조회뿐입니다. 점검 대상 CLI 의 `--version`, 저장소 설정 위치를 찾는 `git rev-parse`·`git worktree list`, 설치 안내가 필요할 때 패키지 관리자를 찾는 `command -v` 입니다. 설치 명령은 출력만 하고 실행하지 않습니다. `~/.issue/settings.json` 에 `cli` 키를 쓰며, 쓸 때마다 `schemaVersion`·`updatedAt` 을 다시 적습니다.

**이슈 생성 hook.** `hooks/issue-create.mjs`는 단순 명령과 리터럴 `cd` 경로를 검사해 실수를 줄입니다. 전체 셸 문법을 해석하거나 명령을 실행하지 않으므로 변수, 치환, 복잡한 제어 흐름과 실행 결과를 완전히 판정하지 못합니다. 보안 경계로 사용하지 마세요. 입력 검사에서 예외가 발생하면 명령을 허용하고 입력이나 설정 값을 제외한 진단을 표준 오류에 남깁니다.

**착수 게이트 hook.** Codex 는 `/hooks` 에서 신뢰하기 전까지 hook 을 실행하지 않습니다. 0.4.6에서는 신뢰 승인을 받지 못해 실제 호출을 확인하지 못했습니다. 0.4.7에서는 Linux aarch64의 Codex 0.177.3 으로 hook 3개를 직접 신뢰한 뒤 `.issue/` 가 있는 저장소의 gate 전 편집과 셸 쓰기가 거부되는 것을 확인했습니다([#559](https://github.com/Mineru98/samsara/issues/559)). `.issue/` 가 없는 저장소는 관리 대상이 아니라 편집과 일반 셸 실행을 허용합니다. macOS·Windows 와 다른 Codex 버전은 확인하지 않았습니다. 작업 전에 `issue-start.mjs gate <번호>`로 판정을 확인하세요.

hook이 실제로 호출되는 경우 `PreToolUse`는 현재 워크트리 또는 같은 Git 공통 디렉터리를 쓰는 주 체크아웃에 실제 `.issue/` 디렉터리가 있는 저장소를 검사합니다. 대상이 불확정인 쓰기는 현재 위치가 관리 저장소 밖이어도 거부합니다. 이슈 브랜치 생성은 새 브랜치를, 커밋은 실행 위치의 현재 브랜치를, 편집은 원본과 실제 대상의 워크트리를 기준으로 판정합니다. Git 공통 디렉터리의 정상 `ready` 기록이 없으면 `issue-start.mjs gate`를 안내합니다. 기록에는 판정 대상(origin 저장소와 실제로 조회한 트래커)이 남고, hook은 현재 origin과 트래커 설정이 가리키는 대상과 같은 기록만 적용합니다. 대상을 확인할 수 없거나 다른 기록, 대상이 없는 이전 형식 기록은 재판정을 요구합니다. 코드 저장소와 다른 GitHub 저장소의 이슈 판정은 `unverified`로 기록되어 `gate`·`fetch`·`worktree`도 종료 코드 2로 멈추며, `--allow-pending-predecessors`로 넘길 수 없습니다. 전송 방식(https·ssh 등)이 다른 origin은 github.com에서만 같은 저장소로 보고, 자체 호스팅 서버에서는 다른 대상으로 판정합니다. gate 기록과 워크트리별 병합 충돌 증거는 편집 도구로 직접 수정할 수 없습니다.

hook은 셸 명령에서 커밋·`merge --continue`·브랜치 생성·`worktree add`·`wt switch` 생성 후보를 찾아 실행 위치와 이슈 ref를 판정합니다. gate 미통과 이슈 브랜치에서는 확실한 리터럴 조회를 위임하고 편집·커밋 위험이 있거나 해석할 수 없는 명령을 거부합니다. 관리 저장소의 main과 ready 이슈 브랜치에서는 일반 명령을 위임하지만, 대상 위치를 확인할 수 없는 후보는 거부할 수 있습니다. 안전한 조회도 잘못 거부할 수 있습니다. `issue-start.mjs gate`는 실제 설치 경로와 리터럴 이슈 번호를 사용해야 합니다. hook은 인용을 해석한 단어를 포함해 직접 식별한 `--allow-pending-predecessors` 옵션을 거부합니다.

비관리 위치(`.issue/` 가 없는 저장소의 main·이슈 형식 브랜치, Git 밖 폴더)에서는 판정할 수 없는 일반 실행을 위임합니다. `node`·`gh`·`bun`·`bunx`, 인터프리터, 리터럴 리다이렉션이 여기에 해당합니다([#595](https://github.com/Mineru98/samsara/issues/595)). 리터럴 스크립트 경로를 넘긴 `bash|sh|zsh|dash x.sh`·`source x.sh`·`. x.sh` 와, 다시 판정해 위치 옵션·관리 저장소 경로가 없는 `bash -c`·`sh -c` 문자열도 `./x.sh` 와 같게 위임합니다([#599](https://github.com/Mineru98/samsara/issues/599)). 명령 맨 앞에서 전역 옵션 없이(`--no-pager` 만 허용) 셸을 실행하지 않는 하위 명령(`status`·`log`·`diff`·`fetch`·`switch` 등)으로 부른 Git 도 단독으로 쓰든 `;`·`&&`·`||`·`|` 로 다른 명령과 잇든 위임합니다(`true; git status`, `git fetch && git status`, [#603](https://github.com/Mineru98/samsara/issues/603)). 비관리 위치에서도 명시한 `--allow-pending-predecessors`, 동적 명령어와 동적 Git 대상(`git -C "$TARGET"` 등), 대상 저장소를 확정할 수 없는 커밋·브랜치·워크트리 생성 후보(`git --git-dir` 등), 리터럴 `cd`·`git -C` 로 관리 저장소에 들어가 gate 미통과 이슈 브랜치에서 하는 커밋·생성, gate 기록과 병합 충돌 증거 편집은 거부합니다. `eval`·here-string 같은 재해석 명령과 위치 옵션·관리 저장소 경로가 든 `bash -c` 문자열, `wt` 를 부르는 명령, 그 밖의 Git 명령(`nice git …`·`find … -exec git …` 같은 래퍼, `git -C`·`git -c`·`--config-env` 같은 전역 옵션, alias·`config`·`push`·`rebase -x`·`submodule foreach`·`--upload-pack` 처럼 셸을 실행하거나 다른 저장소로 쓰는 하위 명령, `commit`·`tag`·`merge`·`pull`·`add -e|-i|-p`·`checkout|reset|restore|stash -p`·`branch --edit-description` 처럼 `VISUAL`·`EDITOR` 로 편집기를 띄우는 하위 명령·옵션, `GIT_*` 환경 변수 이름(`GIT_DIR=…` 대입, `export`·`declare`·`printf -v`·`read`·`unset` 포함)·동적 단어(변수·glob·중괄호 확장 `GI{T,}_DIR`·`{git,-C,…}` 포함)·출력 리다이렉션·파일 쓰기 명령(`tee`·`cp`·`mv`·`sed -i` 등)이 함께 든 경우), 위치 옵션(`--chdir`·`--git-dir`·`--work-tree`·`--directory`, `env`·`make` 의 `-C`)을 쓰는 명령, 관리 저장소 안의 리터럴 경로를 인자나 `NAME=값` 할당으로 받는 명령(`cp a <관리 저장소>/file`, `GIT_DIR=<관리 저장소>/.git …`, `~/` 경로 포함)은 이 완화를 적용하지 않고 이전 판정을 따르므로 비관리 위치에서도 대부분 거부합니다. 이 위임에는 `env`·`printenv` 같은 환경 조회도 포함됩니다. hook은 자격 증명 출력을 막는 장치가 아닙니다. 비관리 위치에서 실행한 스크립트나 프로그램이 내부에서 관리 저장소를 건드리는 경우(예: 비관리 폴더에서 실행한 `node build.mjs`, `node -e`·`python3 -c` 의 인라인 코드가 관리 저장소에서 커밋)는 막지 못합니다. 변수(`"$TARGET"`)·glob·중괄호 확장으로 만든 경로와 관리 저장소를 가리키는 심링크 경로도 인자 검사에서 확인하지 못합니다. 비관리 저장소의 `.git/config`·hook·`.gitattributes` 를 다른 프로그램(`python3 -c` 등)이나 앞선 호출로 바꿔 둔 뒤 부른 Git 이 그 설정으로 관리 저장소에서 셸을 실행하는 경우도 막지 못합니다([#603](https://github.com/Mineru98/samsara/issues/603)).

셸 형태별 판정은 다음과 같습니다. 여기서 위임은 hook이 거부하지 않는다는 뜻이며, 명령의 안전성을 보증하지 않습니다.

| 형태 | 정책과 한계 |
| --- | --- |
| ANSI-C 인용 | 인용된 단어를 동적으로 취급합니다. 명령어 자체가 동적이면 실행 위치나 gate 상태와 관계없이 거부합니다. 그 밖의 불확실한 인용은 관리 저장소의 gate 미통과 이슈 브랜치에서 거부하지만, main이나 ready 이슈 브랜치에서는 위임할 수 있습니다. 이스케이프를 셸처럼 전부 해석하지 않습니다. |
| `eval` | 재해석 명령으로 취급합니다. 관리 저장소의 gate 미통과 이슈 브랜치와 비관리 위치에서는 거부하고, 관리 저장소의 main이나 ready 이슈 브랜치에서는 위임할 수 있습니다. 재해석 결과 전체를 판정하지는 않습니다. |
| 별칭 | 알 수 없는 명령이나 Git 하위 명령은 관리 저장소의 gate 미통과 이슈 브랜치에서 보수적으로 거부합니다. hook은 셸과 Git의 별칭 정의를 읽지 않으므로 별칭의 실행 결과를 보장하지 못합니다. |
| 변수 확장 | 동적 명령어와 동적 Git 하위 명령은 gate 상태와 관계없이 거부합니다. 동적 인자도 확실한 리터럴 조회로 취급하지 않아 관리 저장소의 gate 미통과 이슈 브랜치에서는 거부할 수 있습니다. 변수 값을 확장해 실행 결과를 판정하지는 않습니다. |
| 스크립트 파일 경유 | 직접 실행, 인터프리터, `source` 등을 통한 불확실한 실행은 관리 저장소의 gate 미통과 이슈 브랜치에서 보수적으로 거부합니다. main이나 ready 이슈 브랜치에서는 위임할 수 있습니다. 비관리 위치에서는 리터럴 경로를 넘긴 `bash\|sh\|zsh\|dash x.sh`·`source x.sh`·`. x.sh` 를 `./x.sh` 와 같게 위임하고, `bash -c`·`sh -c` 는 인자 문자열을 다시 판정해 Git 호출·위치 옵션·관리 저장소 경로가 없을 때만 위임합니다. 셸 옵션이 더 붙은 형태(`bash -lc`, `bash -x x.sh`, `bash -c -e …`), 표준 입력을 읽는 경로(`bash /dev/stdin`), bash 문법으로 다시 판정할 수 없는 `zsh -c`, 래퍼·앞쪽 할당 경유(`env bash x.sh`, `FOO=1 bash x.sh`), 관리 저장소를 가리키는 스크립트 경로는 비관리 위치에서도 거부합니다. 스크립트 내용을 읽어 내부 명령과 대상 저장소를 판정하지는 않습니다. |

이 판정은 명령 형태와 실행 위치에 따라 달라집니다. 대상이나 위치를 확인할 수 없는 경우에는 관리 저장소 밖이나 ready 상태에서도 거부할 수 있습니다. 명시적으로 식별한 `--allow-pending-predecessors`는 gate 상태와 관계없이 거부합니다.

진행 중 병합에서는 현재 미해소 충돌 경로와 이번 병합의 유효한 최초 충돌 증거에 포함된 stage 0 경로만 편집 예외입니다. 직접 커밋과 병합 뒤 보정 편집에는 일반 gate가 필요합니다. 불투명한 셸 명령이나 하위 프로세스 내부의 실행, 파일 수정, 우회 옵션은 사전에 확정할 수 없습니다.

이 hook은 사고 방지 장치이며 보안 경계가 아닙니다. 셸 문법 전체를 해석하지 않으므로 별칭과 불투명한 하위 프로세스를 통한 실행은 막지 못할 수 있습니다. 셸을 통한 파일 수정, hook을 끈 환경, 사용자의 직접 실행, 검사와 실행 사이의 외부 변경도 막지 못합니다. 예상 밖 내부 오류는 민감값 없이 진단하고 거부합니다.

**환경 준비 hook.** 워크트리의 `.config/wt.toml` 은 저장소에 커밋된 코드라 누구나 바꿀 수 있습니다. 그래서 `pre-start` hook 은 사용자가 명령을 보고 승인한 것만, 승인한 명령 그대로일 때만 실행합니다. 승인은 `<git-common-dir>/samsara/environment-approvals.json` 에 명령 sha256 으로 남습니다. 승인한 명령은 사용자 권한으로 실행되므로, 무엇을 하는지 읽고 승인합니다.

**저장소의 Git hook.** 워크트리 생성·커밋이 부르는 저장소 자체의 Git hook(`post-checkout` 등), filter, credential helper 는 사용자의 저장소 설정이라 끄지 않습니다. 커밋 전 검사(`commit-check`)는 저장소가 지정한 diff 프로그램을 실행하지 않습니다.

## secret 검사의 한계

* 내장 패턴은 알려진 형식 8종입니다. 저장소에 `.gitleaks.toml` 이 있거나 `--scanner gitleaks` 를 주면 내장 패턴 대신 gitleaks 를 씁니다. gitleaks 를 실행할 수 없으면 내장 패턴으로 대신하지 않고 `scanner-unavailable` 로 보고합니다.
* 내장 검사는 검사 대상 diff 가 아주 크면 실패합니다. 70MB 텍스트 파일을 함께 stage 하면 검사 전체가 `unknown` 이 되고, 다른 파일에 든 토큰도 검출 목록에 나오지 않습니다. `unknown` 은 깨끗하다는 뜻이 아닙니다.
* `commit-check` 는 보고용이라 커밋을 막지 않습니다. `requiresApproval` 이 켜지면 스킬이 커밋 전에 사용자에게 묻습니다. 증거 미러 push 는 secret 의심이 있거나 검사를 끝내지 못하면 보류합니다. 그 앞에 실행되는 작업 브랜치 push(`branch-push`)와 Confluence 게시에는 이 검사가 걸리지 않습니다.
* 검사 결과가 깨끗해도 비밀값이 없다는 보장이 아닙니다.
* Journal 과 실패 출력의 가림은 알려진 토큰 형식, 이름이 민감한 환경변수의 값(8자 이상), 이름이 민감한 `NAME=값` 의 값(8자 이상), URL 의 `user:password@` 에 적용됩니다.

전체 내용은 [15. Environment Setup Trust Boundary](architecture/0.4.0/15-environment-trust-boundary.md) 와 [14. 신뢰 경계](architecture/0.4.0/14-security-packaging-validation.md#신뢰-경계) 에 있습니다.
