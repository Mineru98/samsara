# 03. Git Workflow Execution Map

이슈 하나가 등록부터 정리까지 지나가는 단계마다 실제로 실행되는 git·gh 명령과, 그 단계가 바꾸는 상태를 적는다. "실행 주체" 열은 그 명령을 스크립트가 직접 실행하는지(스크립트), SKILL.md 의 셸 지시로 에이전트가 실행하는지(문서 지시) 구분한다. 줄 번호는 `main` `58c9350` (코드 마지막 변경 `d874fe8`, #253) 기준이다.

## 흐름

```text
issue-create ─▶ issue-start ──────────────────────────────────────────────▶ issue-end ─▶ issue-merge
                fetch → worktree → (before) → 구현 커밋 → issue-review         context      inventory → base-tree
                → evidence-commit → push → evidence-mirror → evidence-urls     → PR 생성    → preflight(누적) → resolve
                → report-check → 이슈 코멘트 → sync-base                                     → merge → verify → close → cleanup
```

## 단계별 명령과 상태 변화

상태 열의 표기는 다음과 같다. **L** 은 로컬 ref·워크트리, **R** 은 원격 ref, **T** 는 트래커(이슈·라벨·코멘트·PR), **F** 는 파일이다.

| 단계 | 실제 명령 | 실행 주체 | 바뀌는 상태 |
| --- | --- | --- | --- |
| issue-create `create` | `git rev-parse --show-toplevel`, `gh auth status`, 필요 시 `gh label create`, `gh issue create --title --body-file --label`, `gh issue edit --add-label/--remove-label` | 스크립트 | T: 이슈 생성, `status:open`, `version:X.Y.Z`. F: `.issue/<n>/request.md`, `.gitignore` 블록 |
| issue-start `fetch` | `gh issue view <n> --json …`, 선행 이슈마다 `gh issue view`, `gh auth token` 과 curl(이미지) | 스크립트 | F: `.issue/<n>/{issue.json, issue.md, images/}`. T: `status:plan` |
| issue-start `worktree` | `git remote`, `git symbolic-ref`/`show-ref` (detectBase), `git fetch <remote> <base> --prune` (`must`), `git cat-file -e` (영향 경로), `git worktree add [-b <br> <path> <remote>/<base> \| --track -b … \| <path> <br>]`, children 이면 `git check-ignore` | 스크립트 | L: 브랜치, 워크트리. F: `.issue/settings.json` (base 기록), `.issue/<n>/` 복사. T: `status:in-process` |
| before 증거 | `capture.mjs` (프론트엔드) 또는 텍스트 기록 | 문서 지시 | F: `.issue/<n>/evidence/before/` |
| `guard` | `git branch --show-current`, `git rev-parse --absolute-git-dir --git-common-dir`, detectBase | 스크립트 | 없음. 실패하면 exit 3 |
| 구현 커밋 | `git add -A -- ':!.issue'`, `git commit -m …` | 문서 지시 | L: 작업 브랜치 |
| issue-review | `git merge-base`, `git rev-list -1 HEAD -- :/ ':(top,exclude).issue'`, `ocr --version`, `git status --porcelain` | 스크립트 (+ ocr 위임 서브에이전트) | F: `.issue/<n>/evidence/review.json` |
| `evidence-commit` | `report-check` 검증, `git add -f` (stageEvidence, `.gitignore` 포함), `git diff --cached --quiet`, `git commit -m "docs(issue-N): …"` | 스크립트 | L: 증거 커밋 |
| 작업 브랜치 push | `git push -u origin <branch>` | 문서 지시 | R: 작업 브랜치 |
| `evidence-mirror --push` | `git fetch origin <base> --prune`, `git worktree add --detach <tmp> origin/<base>`, `git checkout -B issue-mirror/<n>`, `git add -f`, `git commit`, `git push <push URL> HEAD:<base>`. 거부되면 `git push <push URL> --force-with-lease=… HEAD:refs/heads/evidence/issue-<n>`. push 는 모든 push URL 로, 원격 추적 ref 는 git-admin lock 안에서 `git update-ref <new> <old>` 로 비교 갱신한다. 마지막에 `git worktree remove --force`, `git branch -D` | 스크립트 | R: **base 브랜치에 증거 커밋을 직접 push** 하거나 `evidence/issue-<n>` 생성. L: 임시 워크트리·브랜치를 만든 뒤 지움 |
| `evidence-urls` | `gh repo view`. 비공개면 `gh extension list`, `gh attach upload` | 스크립트 | T: user-attachments 업로드 (비공개 저장소) |
| 이슈 코멘트 | `report-check` 뒤 `gh issue comment <n> --body-file` | 문서 지시 | T: 코멘트 |
| `sync-base` | `git worktree list`, `git branch --show-current`, `git fetch origin <base>`, `git status --porcelain=v2`, `git diff-tree HEAD origin/<base>`, `git hash-object`, `git cat-file --filters`. 로컬 커밋이 있으면 `git rev-list --cherry-mark`, `git merge-tree --write-tree --merge-base`(git 2.41·2.42 면 먼저 `git check-attr` 로 합치는 방식을 견준다), `git hash-object -t commit`(서명하면 `git commit-tree -S`)로 작업 트리 없이 다시 얹는다. 결과를 `git update-index --index-info`, `git read-tree -m -u`, `git update-ref HEAD <결과> <실행 전 HEAD>` 로 한 번에 옮긴다. 옮기기 직전과 옮긴 뒤에 `git diff-index --cached` 로 index 가 실행 전 HEAD, 결과와 같은지 본다. 막히면 git 이 쓴 파일만 치우고 `git checkout-index` 로 되돌린다. 받아오기부터 옮기기까지 git-admin lock 안 | 스크립트 | L: **주 체크아웃** 의 base 브랜치 전진 |
| issue-end `context` | `git fetch origin <base>`, `git fetch origin refs/heads/evidence/issue-N:…`, `git hash-object` 와 `git rev-parse <ref>:<file>` 비교, `git status`, `@{u}`, `git rev-list --count`, `gh repo view`, `gh issue view`, `gh pr list --head <br> --state all` | 스크립트 | L: remote-tracking ref 만 |
| issue-end `pure-tree` | `git fetch`, `git merge-base origin/<base> HEAD`, `git worktree add --detach .issue/<n>/pure-tree <mb>` | 스크립트 | L: 임시 워크트리 |
| PR 생성 | `ontology-guard` 뒤 `gh pr create --base $BASE --head <br> --body-file …` (`skills/issue-end/references/report-and-pr.md:362`) | 문서 지시 | T: PR, `status:review` |
| issue-merge `inventory` | `git worktree list`, 워크트리마다 `git rev-list --count origin/<base>..<br>` 와 `git diff --name-only origin/<base>...<br>`, `gh issue view`, `gh pr list --head`, `gh pr checks --json bucket` | 스크립트 | 없음 |
| `base-tree` | `git fetch`, `git worktree add --detach .issue/merge/base origin/<base>` | 스크립트 | L: 임시 워크트리 |
| `preflight` (누적) | `git merge-tree --write-tree --name-only --no-messages <onto> <br>`. 깨끗하면 `git commit-tree <tree> -p <onto> -p <br>` 로 dangling 커밋을 만들어 다음 `--onto` 로 넘긴다. merge-tree 를 쓸 수 없으면 `.issue/merge/.preflight` 에서 `merge --no-commit` 후 abort | 스크립트 | ref 변화 없음 (dangling 커밋만) |
| `resolve` | `git fetch`, `git -c merge.conflictStyle=zdiff3 merge --no-edit origin/<base>`, `git ls-files -u`, `--continue` 면 `git add -u` 와 `git commit --no-edit`, `--push` 면 `git push <push URL> HEAD:refs/heads/<br>` (force 아님, 추적 ref 는 lock 안에서 비교 갱신) | 스크립트 (+ yamato-merge-resolver) | L/R: 작업 브랜치에 merge 커밋 |
| `merge` | `gh pr view --json …`, ontology guard, attribution 검사, `gh pr merge <n> --squash --match-head-commit <head>` | 스크립트 | R/T: base 에 squash merge. 작업 브랜치는 지우지 않음 |
| verify | `base-tree` 재실행 뒤 통합 테스트. 실패하면 `git revert` 와 `gh issue reopen` | 문서 지시 | L: base-tree |
| `close` | `gh issue edit` (status:close), `gh issue comment --body-file`, `gh issue close` | 스크립트 | T: 이슈 종료 |
| `cleanup` | `git worktree remove [--force]`, `git branch -d`, `git ls-remote origin refs/heads/<br>`, `gh pr view --json headRefOid,body`, `git push --force-with-lease=refs/heads/<br>:<remoteHead> origin --delete <br>` | 스크립트 | L: 워크트리·브랜치 삭제. R: 원격 브랜치 삭제 (`evidence/issue-*` 와 URL 이 참조하는 브랜치는 남김) |
| issue-version `pr` / `release` | `git switch -c`, `git add`, `git commit`, `git push -u origin`, `gh pr create`. release 는 `git fetch origin <base> --tags`, `git tag -a`, `git push origin <tag>`, `gh release create`. 실패하면 `git push origin :refs/tags/<tag>` 와 `git tag -d` 로 롤백 | 스크립트 | F: 버전 파일 8곳. R/T: 태그, 릴리즈 |

## herdr 를 거치는 실행

| 스크립트 | herdr 명령 | 하는 일 |
| --- | --- | --- |
| `herdr-orch/scripts/start-tab.sh` | `tab create --workspace --cwd --label --no-focus`, `pane rename`, `pane run`, `pane get`, `pane wait-output --regex --timeout`, `agent rename`, `pane read --source visible --lines 60`, `agent prompt`, `agent wait`, `agent send-keys` | 이슈마다 tab 을 열고 `cc --mode=dev --model=opus` 로 `/issue-start` 실행 |
| `watch.sh`, `handle.sh` | `agent get`, `agent read`, `agent send-keys` | 각 tab 의 질문을 사용자에게 대신 묻고 응답 전달 |
| `end-tab.sh`, `start-finish.sh` | `agent read`, `agent send-keys`, `agent wait`, `pane wait-output`, `tab close` | 끝난 tab 정리. 다른 세션의 stash 가 남아 있으면 거부 |
| `merge-launch.sh` | - | `codex-usage.py` 결과로 merge 세션의 모델 단계를 고름 |
| `issue-watch/scripts/watchdog.sh` | `agent list`, `agent prompt`, `agent rename`, `tab create`, `pane run`, `pane wait-output`, `workspace` | 30초마다 진척 확인, 오케스트레이터 깨우기·교체 |

## 원자성과 중단

| 단계 | 여러 상태를 바꾸는가 | 중간에 멈추면 | 재실행 시 |
| --- | --- | --- | --- |
| `worktree` | L + F + T | 브랜치만 만들어지고 라벨은 바뀌지 않을 수 있다 | `existingWorktreeFor`·`branchExists` 로 이어 간다 |
| `evidence-mirror --push` | R + L(임시) | 프로세스가 강제 종료되면 임시 워크트리·브랜치가 남을 수 있다(추정, 재현하지 않음) | `noChange` 판정으로 이어 간다 |
| `merge` | R + T | `gh pr merge` 결과가 불확실하면 PR 상태를 다시 조회해야 한다 | issue-end 계약의 `uncertainPrOutcome: reconcile-only` 가 이 상황을 다룬다. issue-merge 에는 같은 규칙이 없다 |
| `close` | T 세 번 (라벨 → 코멘트 → close) | 라벨만 `status:close` 이고 열린 이슈가 남을 수 있다 | `isIssueDone` 은 라벨만 보고도 "끝남" 으로 판정한다 |
| `cleanup` | L + R | 워크트리는 지웠는데 브랜치가 남을 수 있다 | `git branch -d` 를 다시 하면 된다 |
| `issue-version release` | R + T | 롤백 코드가 있다 | 태그와 릴리즈 존재 여부로 판정 |

operation journal 이 없어서 "어느 단계에서 멈췄는가" 는 기록되지 않는다. 다음 실행이 Git·GitHub 상태에서 추론한다. 이 추론을 기록으로 바꾸는 것이 #203·#205 의 범위다.
