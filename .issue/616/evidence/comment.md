## 작업 요약

merge 와 close 가 끝난 이슈는 원격 브랜치를 남기더라도 로컬 워크트리, 로컬 브랜치, herdr workspace 를 묻지 않고 정리합니다. 원격을 남길 사유는 이제 원격 삭제만 막습니다.

## 변경 전후

squash merge 뒤 작업 브랜치에만 있는 증거 커밋 URL 이 이슈에 있는 상태를 임시 저장소에 만들고, 같은 스크립트로 쟀습니다(gh·herdr 는 가짜, git 은 실제).

| 항목 | 전 (`70cb48ad`) | 후 (`ccc20d8a`) |
| --- | --- | --- |
| `cleanup --dry-run` | `auto: false`, 원격 사유가 `askReasons` 에 있음 | `auto: true`, `askReasons: []`, 원격 사유는 `remoteKeepReasons` 에 있음 |
| `cleanup` | exit 3, 아무것도 지우지 않음 | exit 0 |
| 워크트리 / 로컬 브랜치 | 남음 / 남음 | 제거됨 / 제거됨 |
| 원격 브랜치 | 남음 | 남음 |
| herdr workspace | 그대로 | 닫힘 |

실제 herdr 0.9.5 에서도 임시 workspace 두 개로 확인했습니다. 워크트리 workspace 만 닫혔고, 메인 체크아웃 workspace 와 다른 workspace 의 tab 수는 그대로였습니다.

원본: [before](https://github.com/Mineru98/samsara/blob/main/.issue/616/evidence/before/cleanup.txt), [after](https://github.com/Mineru98/samsara/blob/main/.issue/616/evidence/after/cleanup.txt), [실제 herdr](https://github.com/Mineru98/samsara/blob/main/.issue/616/evidence/after/herdr-live.txt), [재현 스크립트](https://github.com/Mineru98/samsara/blob/main/.issue/616/evidence/repro.mjs). 화면 변경이 없어 캡처는 하지 않았습니다.

## 동작 조건

- 로컬을 지우지 않는 경우: 미커밋 변경, push 하지 않은 커밋, 잠긴 워크트리, 현재 작업 중인 워크트리, `merge.autoProceed: false`. 사유는 `askReasons` 에 나옵니다. PR 미merge·이슈 열림 같은 기존 조건도 그대로입니다.
- push 하지 않은 커밋은 원격 브랜치가 이미 지워진 경우에도 검사합니다. 전에는 이 경우를 검사하지 않았습니다.
- squash merge 처럼 `git branch -d` 가 거부하면, 남겨 둘 원격 브랜치가 같은 커밋을 담고 있을 때만 로컬 브랜치를 `-D` 로 지웁니다.
- workspace 는 워크트리가 실제로 제거된 뒤에만, herdr 가 기록한 연결 워크트리 경로와 저장소가 모두 맞는 하나만 닫습니다. idle·done 이 아닌 agent 가 있거나, 하나로 특정하지 못하거나, 정리를 실행한 workspace 면 닫지 않고 알립니다. 결과는 `herdrWorkspace` 의 `id`·`closed`·`reason` 입니다.
- herdr 가 없거나 서버가 꺼져 있어도 정리는 성공합니다.

## 변경 파일

- `skills/issue-merge/scripts/issue-merge.mjs`, `issue-merge-guard.mjs`(주석)
- `tools/shared/herdr-worktree.mjs`, `worktree-provider.mjs`, `issue-common.mjs` 와 생성된 복사본, capability bundle 3개
- `skills/issue-merge/SKILL.md`, `references/verify-and-close.md`, `skills/herdr-orch/references/tab-launch.md`, `skills/issue-start/references/worktree.md`, `docs/architecture/0.4.0/11-adr.md`
- `skills/issue-merge/scripts/issue-merge-cleanup.test.mjs`, `scripts/worktree-herdr-cleanup.test.mjs`

원격 사유 때문에 승인을 받아야 한다고 단언하던 기존 테스트와, workspace 를 닫지 않고 안내만 한다고 단언하던 테스트는 새 동작에 맞춰 고쳤습니다.

## 검증

- `scripts/release-check.sh` 전체: 테스트 3,173건 중 통과 3,171, 실패 0, skip 2(`pwsh` 없음). `verify-distribution` 은 pass 12, fail 0, not-run 2.
- 공유 모듈 복사본과 capability bundle 검사 통과.
- 코드 리뷰(`issue-review`): 최종 지적 0건. 앞선 두 회차의 medium 1건과 low 3건은 모두 고쳤습니다.

## 남은 이슈

- `release-check` 의 `platform-table` 이 실패합니다. `docs/platforms.md` 의 측정 행이 현재 코드와 달라 나는 실패이고, 릴리즈 PR 에서 갱신합니다.
- workspace 를 닫을지는 agent 상태만 봅니다. 그 workspace 의 일반 셸에서 돌던 프로세스(개발 서버 등)는 함께 종료됩니다.
- 원격 브랜치도 함께 지우는 squash merge 에서 로컬 브랜치에 upstream 기록이 없으면 지금처럼 로컬 브랜치가 남고 `reason` 에 사유가 나옵니다.
- 실제 herdr 확인은 Linux 에서만 했습니다.
