# 05. GitButler Reference Analysis

설계 6장(GitButler 통합 정책)에 따라 GitButler 를 실행 계층이 아닌 참고 대상으로 본다. 이 문서는 GitButler 의 공개 문서에 나온 개념을 SAMSARA 의 어느 계획에 참고할지 정리한다. 소스 코드는 읽거나 복제하지 않았다. 라이선스 판단은 [06 License Analysis](06-license-analysis.md) 에 있다.

## 확인 범위

| 항목 | 값 | 근거 |
| --- | --- | --- |
| 대상 버전 | `release/0.23.5` (2026-11-20, prerelease 아님) | `gh release list -R gitbutlerapp/gitbutler` |
| 라이선스 | FSL-1.1-MIT | 저장소 `LICENSE.md` 머리말 |
| 이 환경 설치 여부 | 설치 안 함. 설치는 필요하지 않다(참고 전용) | - |
| 확인 방식 | 공개 문서(`docs.gitbutler.com`)와 문서 저장소 `gitbutlerapp/gitbutler-docs` 원문 | 아래 각 행의 URL |

## 기능별 참고 판단

| GitButler 기능 | 개념 요약 (문서 기준) | SAMSARA 대응 | 설계 6장 분류 | 참고 대상 이슈 |
| --- | --- | --- | --- | --- |
| Operations Log / Timeline | 큰 작업 전마다 브랜치 상태, 커밋 안 한 작업, 충돌 상태를 스냅샷으로 Git object DB 에 남긴다. `but oplog`, `but oplog restore`, `but undo` 로 되돌린다. https://docs.gitbutler.com/features/timeline , https://docs.gitbutler.com/commands/but-oplog | SAMSARA 에는 작업 기록이 없다. 상태는 Git ref 와 이슈 라벨에만 남는다([01 AS-IS](01-as-is-architecture.md)) | 적극 참고 | #203 Operation Journal, #205 복구 |
| 범용 Undo | 모든 작업을 시간순으로 되돌린다 | 설계 12.9 는 범용 Undo 를 금지한다. 작업별 보상 절차만 둔다 | 제외 | - |
| Parallel(virtual) Branches | 여러 브랜치를 한 작업 디렉터리에 동시에 적용하고 `gitbutler/workspace` 에 합친 커밋을 유지한다. https://docs.gitbutler.com/features/branch-management/virtual-branches , https://docs.gitbutler.com/workspace-branch | SAMSARA 는 이슈 하나당 워크트리 하나를 쓴다. `git branch --show-current` 와 `git rev-parse HEAD` 가 이슈 브랜치를 가리킨다는 전제가 guard, review, merge 에 박혀 있다 | 제외. 호환 불가 | - |
| `gitbutler/workspace` 브랜치와 hook | 직접 `git commit` 을 막으려고 `pre-commit`, `post-checkout` hook 을 설치한다 | SAMSARA 워크트리에서 이 hook 이 돌면 `guard` 뒤의 `git commit` 이 막힌다 | 제외. 같은 저장소에서 함께 쓰지 않는다 | - |
| Stacked Branches | 서로 의존하는 브랜치를 쌓고 브랜치마다 PR 을 연다. `but move <branch> --above <dep>`. https://docs.gitbutler.com/features/branch-management/stacked-branches | 이슈 본문 `## 선행 이슈` 가 의존을 표현한다. 브랜치는 모두 base 에서 독립적으로 뗀다 | 선택 검토 | #222 (미리보기 모드), #221 |
| Commit 이동·분할 | `but move`, `but split` 은 파일이나 hunk 단위로 커밋을 옮기거나 나눈다. 기본적으로 upstream 에 merge 된 이력은 건드리지 않는다. https://docs.gitbutler.com/commands/but-move , https://docs.gitbutler.com/commands/but-split | 커밋은 `git add -A -- ':!.issue'` 로 한 번에 만든다. 범위 대조가 없다 | 선택 검토 (자동 이동은 제외) | #209 범위 대조 |
| Amend / Reword | `but amend`, `but reword` 는 위에 쌓인 커밋을 rebase 한다 | history rewrite 를 감지하지 않는다. 리뷰는 `.issue` 밖 마지막 커밋 SHA 로 무효화된다([07 E](07-gap-analysis.md#e-review-target-semantics)) | 적극 참고 (rewrite 뒤 상태 무효화 개념) | #212, #213 |
| First Class Conflicts | rebase 는 항상 성공하고 충돌 커밋을 "conflicted" 상태로 남긴다. 나중에 `but resolve` 로 하나씩 푼다. https://docs.gitbutler.com/features/branch-management/merging | issue-merge 는 누적 merge 시뮬레이션과 yamato-merge-resolver 로 충돌을 해소한다. 충돌 상태를 커밋에 남기지 않는다 | 표현 방식은 제외, 분류 개념만 참고 | #214 |
| Change Ownership | 변경(hunk)이 어느 브랜치에 속하는지 추적한다 | 워크트리가 소유 경계다. 같은 파일을 여러 이슈가 고치면 merge 단계에서 충돌로 드러난다 | 적극 참고 (범위 대조 근거로) | #209 |

## 결론

- 참고할 것은 데이터 모델이 아니라 개념이다. 대상은 네 가지다. 작업 직전 상태를 남기는 operation log, rewrite 뒤 파생 상태를 무효화하는 규칙, 확정 충돌과 잠재 충돌의 분류, 변경 소유권이다.
- Parallel Branch 와 `gitbutler/workspace` 는 SAMSARA 의 "브랜치 하나 = 워크트리 하나 = 이슈 하나" 계약과 충돌한다. 설계 6장의 "초기 구현에서 제외" 를 그대로 유지한다.
- 구현은 GitButler 코드를 참조하지 않고 Native Git 위에서 독립적으로 한다. 라이선스 조건은 06 에 있다.
