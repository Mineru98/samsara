## 작업 요약

비관리 위치(`.issue/` 가 없는 저장소의 main·이슈 형식 브랜치, Git 밖)에서 `true; git status`, `ls | head && git status`, `git fetch && git status`, `git fetch` 가 거부되던 문제를 고쳤습니다.
원인은 `hooks/start-gate-shell.mjs` 에서 명령에 `git` 단어만 있어도 `strict` 가 켜져 비관리 위임(`shellAction()` 의 `!action.strict`)을 통과하지 못한 것입니다.
이제 Git 을 명령 맨 앞에서 전역 옵션 없이(`--no-pager` 만 허용) 셸을 실행하지 않는 하위 명령으로 부를 때만 완화합니다. 관리 저장소 판정은 바꾸지 않았습니다.

## 판정 비교

hook 에 같은 입력을 넣어 판정을 쟀습니다. 위치 3곳(비관리 main·비관리 이슈 브랜치·Git 밖) × 도구 2개(`Bash`·`run_terminal_command`) × 명령 10종입니다.

| 명령 | 전 | 후 |
| --- | --- | --- |
| `git status` | 위임 | 위임 |
| `true; git status` | **deny** | 위임 |
| `ls \| head && git status` | **deny** | 위임 |
| `git fetch && git status` | **deny** | 위임 |
| `git fetch` | **deny** | 위임 |
| `git status \|\| ls` | 비관리 이슈 브랜치만 **deny** | 위임 |
| `cd <관리 저장소> && git commit -m x` | deny | deny |
| `git -C <관리 저장소> commit -m x` | deny | deny |
| `eval git status` | deny | deny |
| `cmd=git; $cmd status` | deny | deny |

| 집계 (60건) | 전 | 후 | 변화 |
| --- | ---: | ---: | ---: |
| deny | 50 | 24 | **-26** |
| 위임 | 10 | 36 | **+26** |

후의 deny 24건은 모두 거부를 유지해야 하는 관리 저장소 대상·`eval`·`$cmd` 입니다. 원본은 `.issue/603/evidence/before/decisions.txt`, `.issue/603/evidence/after/decisions.txt` 입니다.

## 중괄호 확장 우회 비교

7차 리뷰의 `GIT_*` 이름 쪼개기와 8차 리뷰의 명령 이름 만들기를 같은 규칙(중괄호 확장이 든 단어는 동적 단어)으로 막았습니다. 각 칸은 비관리 main / 비관리 이슈 브랜치 / Git 밖, 도구 `Bash`·`run_terminal_command` 순입니다(D=deny, p=위임).

| 명령 | 7fd21091 (수정 전) | fbdb23b1 (7차 시점) | cf147187 (후) |
| --- | --- | --- | --- |
| `export GI{T,}_DIR=..{,/managed-issue/.git} GI{T,}_WORK_TREE=..{,/managed-issue}; git rm -q f` | DD/DD/DD | **pp/pp/pp** | DD/DD/DD |
| `export G{H..I}T_DIR=..{,/managed-issue/.git}; git reset --hard` | DD/DD/DD | **pp/pp/pp** | DD/DD/DD |
| `{git,-C,managed-issue,commit,-m,x}` | **pp/pp/pp** | **pp/pp/pp** | DD/DD/DD |
| `true; {git,commit,-m,x}` | **pp/pp/pp** | **pp/pp/pp** | DD/DD/DD |
| `g{i,}t -C managed-issue commit -m x` | **pp/pp/pp** | **pp/pp/pp** | DD/DD/DD |
| `ls {a,b}` | pp/pp/pp | pp/pp/pp | pp/pp/pp |
| `true; git status` | DD/DD/DD | pp/pp/pp | pp/pp/pp |

원본은 `.issue/603/evidence/after/brace.txt` 입니다(14개 명령).

## 변경 파일

- `hooks/start-gate-shell.mjs` — Git 단어만으로 `strict` 를 켜지 않는다. 허용 하위 명령(`relaxedGit`)을 직접 부를 때만 완화하고, 래퍼·`-C`·`-c`·alias·`rebase -x`·`submodule foreach`·`--upload-pack`·`--output`(약어 포함)·`grep -O`, 편집기를 띄우는 하위 명령·옵션(`commit`·`tag`·`merge`·`pull`, `add -e|-i|-p`, `checkout|reset|restore|stash -p`, `branch --edit-description`), `GIT_*` 변수 이름(대입·`export`·`declare`·`printf -v`·`read`·`unset`)·동적 단어(변수·glob·중괄호 확장), 같은 명령의 출력 리다이렉션·파일 쓰기 명령이 함께 있으면 이전 판정을 따른다. 토크나이저는 단어에 붙은 `{`·`}`(`GI{T,}_DIR`, `{a..b}`, `{git,-C,…}`)를 셸처럼 한 단어로 묶어 동적 단어로 본다.
- `hooks/start-gate-review-regressions.test.mjs` — #603 회귀 테스트. 두 도구 × 세 위치에서 위 명령 위임, 관리 저장소 대상·재해석·override·셸 실행 Git 거부 유지, gate 없는 관리 이슈 브랜치 거부.
- `docs/security.md` — 비관리 위치 Git 위임 범위와 한계.

## 검증

- `node --test hooks/*.test.mjs` — main(`201d26d1`, #605) merge 뒤 631개 통과. 새 중괄호 테스트는 수정 전 코드(`fbdb23b1`·`83ce84c4`)에서 실패하는 것을 확인했습니다. 원본은 `.issue/603/evidence/after/tests.txt`.
- `sh scripts/release-check.sh` — 이번 회차에는 다시 돌리지 않았습니다(merge 탭 통합 검사). `0add2f1d` 기준으로 `platform-table` 하나만 실패했고, main(`7fd21091`)에서도 같은 기존 실패입니다.
- 코드 리뷰(issue-review) 8회. 7차 high(중괄호 확장으로 쪼갠 `GIT_*` 이름)는 `83ce84c4` 에서, 8차 high(중괄호 확장으로 만든 명령 이름 `{git,-C,…}`, #595 때부터 있던 구멍)는 `cf147187` 에서 고치고 거부 유지 테스트에 넣었습니다. 8차 리뷰 결과(`review.json`)는 `83ce84c4` 기준이라 `REVIEW_STATE=failed` 로 남아 있습니다. 그 지적은 `cf147187` 에서 고쳤고, 지시에 따라 리뷰는 다시 돌리지 않았습니다.

## 남은 이슈

- Git 이 아닌 명령의 중괄호 확장 경로(`cp x ..{,/managed-issue/f}`)는 관리 저장소 경로 검사에서 확인하지 못합니다. 변수·glob 경로와 같은 기존 한계로, 수정 전(`7fd21091`)부터 위임되던 형태입니다(`docs/security.md`).
- `release-check` 의 `platform-table` 실패는 이 변경과 무관한 기존 상태입니다(버전 올림 때 다시 측정).
- 비관리 저장소의 `.git/config`·hook·`.gitattributes` 를 다른 프로그램이나 앞선 호출로 바꿔 둔 뒤 부른 Git 은 막지 못합니다(`docs/security.md` 에 한계로 적음).
