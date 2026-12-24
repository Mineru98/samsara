## 작업 요약

merge 된 워크트리를 merge 한 주체와 상관없이 한 번에 정리하는 `issue-merge.mjs cleanup-merged [<번호>...] [--dry-run]` 을 추가했습니다. 지워도 되는지는 단건 `cleanup` 의 판정을 그대로 씁니다. 후보가 0개인 `/issue-merge`, `herdr-orch` 배치 종료, `issue-version` 마무리에서 이 명령을 부르도록 스킬 문서를 고쳤습니다.

## 변경 전후

bare 원격과 가짜 `gh` 로 만든 임시 저장소에서 같은 시나리오를 변경 전후 코드로 실행했습니다.

| 워크트리 | 전 | 후 |
| --- | --- | --- |
| merge commit 으로 merge 됨 | `inventory` 가 제외하고 정리 안 됨 | 정리함 |
| squash merge, 원격 브랜치 삭제됨 | 정리 명령 없음 | 정리함(로컬 브랜치 포함) |
| PR 열림 | 정리 명령 없음 | 남김: PR 이 merge 되지 않음(OPEN) |
| PR 없음 | 정리 명령 없음 | 남김: PR 이 없음 |
| merge 뒤 미커밋 변경 | 정리 명령 없음 | 남김: 미커밋 변경 있음 |
| merge 뒤 추가 커밋 | 정리 명령 없음 | 남김: 원격 브랜치 HEAD 가 merge 된 head 와 다름 |
| merge 뒤 폴더가 사라짐 | 등록·브랜치가 남음 | 정리함 |

dry-run 전후로 워크트리·로컬 브랜치·원격 브랜치 목록이 같습니다. 화면이 없는 변경이라 이미지 대신 실행 원본을 남깁니다.

- 원본: [변경 전](https://github.com/Mineru98/samsara/blob/main/.issue/617/evidence/before/scenario.txt) · [변경 후](https://github.com/Mineru98/samsara/blob/main/.issue/617/evidence/after/scenario.txt) · [시나리오 스크립트](https://github.com/Mineru98/samsara/blob/main/.issue/617/evidence/scenario.mjs)

## 변경 파일

- `skills/issue-merge/scripts/issue-merge-sweep.mjs` (신규): 대상 분류와 건별 실행. 한 건이 실패해도 계속하고 표로 보고
- `skills/issue-merge/scripts/issue-merge.mjs`: 명령 등록. 단건 `cleanup` 이 폴더가 없는 등록도 처리. merge 된 PR head 가 담은 커밋이면 로컬 브랜치를 `-D` 로 삭제
- `skills/issue-merge/scripts/issue-merge-scheduler.mjs`: 끝나지 않은 merge 의 PR 조회
- `tools/shared/herdr-worktree.mjs` 와 복사본 5개: 지우기 전에 작업 중인 agent 확인
- 문서: `issue-merge`(SKILL.md, inventory.md, verify-and-close.md), `herdr-orch`(SKILL.md, codex.md, merge-ops.md), `issue-version/SKILL.md`, `docs/operations.md`, `docs/security.md`
- capability bundle 3개는 생성기로 갱신

## 검증

- 완료 기준 7개 가운데 "후보가 0개인 `/issue-merge` 도 정리한다"는 명령 동작을 테스트로, 스킬이 이 명령을 부르는 부분은 문서 변경으로 확인했습니다. `/issue-merge` 세션 전체를 실제로 돌려 보지는 않았습니다. 나머지 6개는 `issue-merge-sweep.test.mjs`(16건)가 확인합니다.
- 전체 `scripts/release-check.sh` 는 `6fc5ec82` 에서 돌렸습니다: 3,256건 중 통과 3,253, 실패 1, 건너뜀 2(pwsh 없음). 배포 검사 통과 12, 실패 0.
  - 실패 1건은 사용법 문장을 비교하는 `scripts/cli-usage.test.mjs` 였고, 기대 문장을 고쳐 해소했습니다.
  - `platform-table` 도 실패합니다. `docs/platforms.md` 의 측정값이 낡은 것으로, 릴리즈 PR 에서 갱신합니다.
- 그 뒤 서브모듈 보호를 넣은 최종 코드(`2951f0d8`)에서는 전체를 다시 돌리지 않고 관련 테스트 114건(일괄·단건 정리, herdr 정리, `cli-usage`, `skill-size`, 공유 모듈, bundle)만 돌려 모두 통과했습니다. 전체 검사는 merge 단계에서 다시 돌립니다.
- 이 저장소에서는 dry-run 만 실행했습니다. 실제 herdr 로는 확인하지 않았고 가짜 herdr 로 테스트했습니다.
- 독립 코드 리뷰: 전체 변경은 `f6b4635a` 까지, 그 뒤 수정분은 확인 리뷰로 `2951f0d8` 까지 봤습니다. 마지막 결과는 critical 0, high 0, medium 1, low 0 입니다. 앞선 리뷰의 high 2건은 고쳤습니다.

## 남은 이슈

- (medium) 임시 폴더 base-tree(`.issue/merge/base`)의 서브모듈 경로에 직접 `git clone` 하고 다른 로컬 브랜치에만 커밋해 두면, `cleanup-merged` 가 base-tree 를 지울 때 그 커밋이 사라집니다. `issue-merge` 흐름에는 이렇게 하는 단계가 없습니다. 보통의 서브모듈(`git submodule update`)은 사유와 함께 남깁니다.
- (low) 상위 폴더를 읽을 권한이 없으면 `--dry-run` 없이 부른 단건 `cleanup` 이 사유 대신 내부 오류를 출력합니다.
- (low) dry-run 이 실제 결과와 다른 경우가 있습니다: 전에 끊긴 정리, 지금 상태와 맞지 않는 기존 승인, `.git` 이 없는 base-tree.
- (low) base-tree 와 함께 지워지는 gitignore 대상 파일은 dry-run 에 나오지 않습니다.
- (low) `cmdCleanup` 에 중첩된 조건식이 1곳 있습니다.
- herdr 밖의 터미널이 쓰는 워크트리와, scheduler 를 거치지 않고 다른 세션이 직접 돌리는 `/issue-merge` 는 감지하지 못합니다.
- workspace 를 닫으면 그 안의 일반 셸에서 돌던 프로세스도 끝납니다.
