# 04. Worktrunk Capability Matrix

설계 문서 14장(Worktrunk Integration)이 요구하는 Provider 동작을 Worktrunk 가 실제로 제공하는지 정리한다. 설계 33장의 "Worktrunk Integration Analysis" 와 "Provider Capability Matrix" 를 이 문서 하나로 묶었다.

## 확인 범위

| 항목 | 값 | 근거 |
| --- | --- | --- |
| 대상 버전 | v0.83.0 (2026-11-21 릴리즈) | `gh release view -R max-sixty/worktrunk`, `Cargo.toml` `version = "0.83.0"` |
| 이 환경 설치 여부 | 설치 안 됨 (`wt: command not found`). 이 기계의 Worktrunk 버전은 `unknown` | `which wt` |
| 확인 방식 | 저장소의 문서 원문(`docs/src/content/docs/*.md`)과 공개 문서 페이지 | 아래 각 행의 URL |
| 로컬 실행 검증 | **미실행**. 아래 모든 행은 "문서 확인, 로컬 미검증" 상태다 | Phase 1C #207 에서 실제 CLI 로 검증한다 |

바이너리 이름은 `wt` 와 `git-wt` 다. Windows 에서 `wt` 는 Windows Terminal 과 이름이 겹친다. 배포 경로는 brew, cargo, winget 이다. Rust 바이너리라서 SAMSARA 의 필수 의존성으로 넣지 않는다는 설계 5.4 와 맞는다. SAMSARA 는 이 바이너리를 외부 CLI 로만 호출한다.

## Provider 요구 동작 대비

열 설명은 다음과 같다. "Native 현재" 는 `skills/issue-start/scripts/issue-start.mjs` 의 `cmdWorktree` 와 `skills/issue-merge/scripts/issue-merge.mjs` 의 `cmdCleanup` 이 지금 하는 일이다. "Worktrunk" 는 v0.83.0 문서 기준이다.

| 요구 동작 (설계 절) | Native 현재 | Worktrunk v0.83.0 | 판정 | 출처 |
| --- | --- | --- | --- | --- |
| 새 브랜치로 워크트리 생성, base 지정 (10.2, 14.3) | `git worktree add -b <branch> <path> <remote>/<base>` | `wt switch -c <branch> -b <base>` | 제공 | https://worktrunk.dev/switch/ |
| 기존 로컬 브랜치로 생성 (14.3) | `git worktree add <path> <branch>` | `wt switch <branch>` (`--create` 없이) | 제공 | 같음 |
| 원격 브랜치만 있을 때 추적 브랜치 생성 | `git worktree add --track -b <branch> <path> <remote>/<branch>` | `wt switch <branch>` 가 `origin/<branch>` 에서 로컬 추적 브랜치를 만든다 | 제공 | 같음 |
| 기존 워크트리 재사용 (10.6) | `existingWorktreeFor` 로 찾아 그 경로를 출력 | 이미 있으면 이동만 한다 | 제공 | 같음 |
| 경로 결정 (SAMSARA layout: sibling `<repo>-issue-<n>`, children `.issue/worktrees/<n>-<slug>`) | `resolveWorktreePath` | 기본 템플릿 `{{ repo_path }}/../{{ repo }}.{{ branch \| sanitize }}` 는 SAMSARA 경로와 다르다. `--path` (experimental) 로 한 번만 덮어쓸 수 있다. 설정 키 `worktree-path`, 환경변수 `WORKTRUNK_WORKTREE_PATH` | 부분 제공. 경로 일치를 위해 매 호출에 `--path` 가 필요하고, 이 플래그가 experimental 이다 | https://worktrunk.dev/switch/ , https://worktrunk.dev/config/ |
| 상태 조회 (10.1 list/status) | `git worktree list --porcelain` | `wt list --format=json` (envelope 안에 `items[]`) | 제공 | https://worktrunk.dev/list/ |
| 브랜치를 보존한 제거 (14.7, 17장 증거 보존) | `git worktree remove` 후 `git branch -d` (`evidence/issue-*` 는 제외) | `wt remove --no-delete-branch` | 제공 | https://worktrunk.dev/remove/ |
| dirty 워크트리 강제 제거 | `git worktree remove --force` | `wt remove -f`. 지우기 전에 `refs/wt-backup/<branch>` 로 백업한다 | 제공 (Native 보다 안전) | 같음 |
| 제거 결과의 구조화 출력 (14.4) | 없음. 성공 여부를 exit code 로만 판단 | `wt remove --format json` 의 `branch_outcome`: `deleted`, `deferred`, `not_attempted`, `retained_unmerged`, `retained_checked_out`, `retained_raced`, `retained_failed` | 제공 | 같음 |
| 생성 결과의 구조화 출력 (14.4) | `WORKTREE_PATH=`, `BRANCH=` 같은 KEY=VALUE 줄 | `wt switch --format json`. 실패해도 이미 만든 워크트리를 결과에 담는다 | 제공 | https://worktrunk.dev/switch/ |
| 백그라운드 제거 여부 | 동기 실행 | 기본이 백그라운드 제거다. `--foreground` 로 동기 실행 | 주의. postcondition 검증(10.8) 전에 `--foreground` 가 필요하다 | https://worktrunk.dev/remove/ |
| dry-run (10.9) | `--dry-run` 이 있지만 파일을 쓴다([07 Gap Analysis B](07-gap-analysis.md#b-dry-run-side-effects)) | `switch`, `merge`, `remove` 에는 없다. `wt hook <type> --dry-run`, 일부 `wt step` 하위 명령에만 있다 | 미제공. dry-run 계획은 SAMSARA 가 직접 계산해야 한다 | https://worktrunk.dev/hook/ , https://worktrunk.dev/step/ |
| hook 생략 (15.2) | 해당 없음 (Native 는 git hook 외에 hook 이 없다) | `--no-hooks` (switch, merge, remove, step commit, step squash). `wt hook` 에는 없다 | 제공 | https://worktrunk.dev/hook/ |
| hook 종류 | - | `pre-`/`post-` × switch, start, commit, merge, remove. `pre-*` 는 동기이고 실패하면 작업을 중단한다. `post-*` 는 백그라운드다. `post-create` 라는 이름은 없다 | 15.4 "Before Evidence Barrier" 는 `post-start` 가 백그라운드라는 점을 고려해야 한다 | 같음 |
| hook 신뢰 모델 (15.2, 24.5) | - | 프로젝트 hook 은 처음 실행할 때 승인이 필요하다. 승인 기록은 `~/.config/worktrunk/approvals.toml` 에 남고, 템플릿이 바뀌면 다시 승인해야 한다. `-y/--yes` 는 이번 실행만 승인한다 | 제공. SAMSARA 는 `--yes` 를 자동으로 붙이지 않아야 한다 | https://worktrunk.dev/hook/ , https://worktrunk.dev/config/ |
| 설정 격리 (14.5) | `~/.issue/settings.json`, `<repo>/.issue/settings.json` | 사용자 `~/.config/worktrunk/config.toml` (`WORKTRUNK_CONFIG_PATH`), 프로젝트 `.config/wt.toml` (`WORKTRUNK_PROJECT_CONFIG_PATH`), 전역 `--config <path>`, `--config-set <toml>` | 제공. 호출마다 `--config` 로 SAMSARA 전용 설정을 줄 수 있다 | https://worktrunk.dev/config/ |
| 로컬 merge (19장과 겹침) | issue-merge 가 `gh pr merge` 로 원격 merge | `wt merge` 는 로컬 squash/rebase/fast-forward 후 cleanup 한다 | 사용하지 않음. 설계 14.10 대로 merge 는 SAMSARA 거버넌스에 남긴다 | https://worktrunk.dev/merge/ |
| 이슈 번호 기반 브랜치 계약 (6장) | `<prefix>/<n>-<slug>` 를 스크립트가 만든다 | 브랜치 이름은 호출자가 준다 | 호환. 이름은 SAMSARA 가 정하고 Worktrunk 에 넘긴다 | - |

## 판정 요약

- Worktrunk 는 생성, 재사용, 조회, 브랜치 보존 제거를 모두 제공하고, 구조화 출력도 지원한다. 문서 기준으로 설계 10.1 의 Provider 인터페이스를 덮는다.
- SAMSARA 가 계속 맡아야 하는 것은 세 가지다. dry-run 계획 계산, 경로 결정(layout), 실행 후 postcondition 검증이다. 이유는 각각 다음과 같다. `switch`/`remove` 에 dry-run 이 없다. 기본 경로 템플릿이 SAMSARA layout 과 다르다. 제거가 기본으로 백그라운드라서 반환 직후에는 상태가 확정되지 않는다.
- 최소 지원 버전은 아직 정하지 않았다. `--path` 가 experimental 이므로 #207 에서 실제 CLI 로 확인한 뒤 정한다.
- 이 문서의 모든 판정은 로컬 실행으로 확인하지 않았다. 설치 후 `wt --version`, `wt switch --format json`, `wt remove --no-delete-branch --foreground --format json` 을 임시 저장소에서 실행해 확정하는 것이 #207 의 완료 조건이다.
