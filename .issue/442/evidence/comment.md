## 작업 요약

`issue-plan project`로 GitHub Projects v2 구성을 만들거나 재사용하고, `sync`로 이슈 라벨과 선행 관계에 따른 Status·Wave를 동기화합니다. 같은 상태에서는 기존 값을 다시 쓰지 않습니다. Area 값은 설정하지 않으며, 보기별 group by는 수동 설정을 안내합니다.

## 변경 전후

- 변경 전: 기준 커밋에서 `project` 명령은 지원되지 않았습니다. 최초 출력은 `before/project.txt`이며, 같은 fake gh 조건으로 기준 커밋을 복원해 재현한 결과와 종료 코드 2는 `before/reproduced.txt`입니다.
- 변경 후: 같은 `project /nonexistent` 명령을 fake gh의 scope 없는 환경에서 실행하면 권한 안내와 종료 코드 1을 반환합니다. 원본은 `after/command.txt`이고, 사용법은 `after/project.txt`입니다.
- 화면이나 성능 변경이 아니므로 이미지 캡처와 성능 측정은 하지 않았습니다.

## 변경 파일

- `skills/issue-plan/scripts/issue-plan-project.mjs` — 권한 검사, 선행 관계 및 목표 상태 계산
- `skills/issue-plan/scripts/issue-plan-project-graphql.mjs` — 프로젝트 조회와 변경 적용
- `skills/issue-plan/scripts/issue-plan.mjs` 및 테스트 — CLI 연결과 fake gh 검증
- `skills/issue-plan/SKILL.md` — 사용법과 수동 설정 안내

## 검증

- `git ls-files -z '*.test.mjs' | xargs -0 node --test`: 1,542개 중 1,540개 통과, 실패 0개, 2개 건너뜀. 결과 요약은 `after/test-summary.txt`입니다.
- fake gh 공개 CLI 멱등성 테스트: 통과. 같은 입력의 두 번째 실행에서 쓰기 0건을 확인했습니다. 결과는 `after/idempotence.txt`입니다.
- `node --test scripts/skill-size.test.mjs`, `node scripts/build-shared-modules.mjs --check`, `node scripts/verify-distribution.mjs`: 통과. 앞의 두 결과는 `after/structural-checks.txt`에 기록했습니다.
- 독립 리뷰: critical 0, high 0, medium 0, low 0. 자세한 결과는 `review.json`에 기록했습니다.
- 실제 GitHub 미검증. `project` scope가 없는 환경이므로 실제 GitHub Projects 호출·생성은 하지 않았습니다.
- 검증 도중 지시서에서 금지한 linked worktree 대상 배포 검사로 임시 커밋이 생성됐다가 작업 브랜치를 원래 커밋으로 되돌렸습니다. 임시 커밋은 push하지 않았고 reflog에는 남아 있습니다.

## 남은 이슈

- `docs/platforms.md`의 기존 플랫폼 표 불일치는 이번 범위에서 수정하지 않았습니다.
- LSP 진단은 JavaScript 언어 서버가 설치되지 않아 실행하지 못했습니다.
