## 작업 요약

`issue-plan` 초안 준비와 검사를 저장소 루트에서 실행하고, 초안도 같은 루트에 작성합니다. 필요한 ignore 규칙은 추적되는 `.gitignore` 대신 Git 로컬 제외 파일에 추가합니다.

## 변경 전후

기존 준비 절차는 `.gitignore`의 레거시 줄을 제거할 수 있었고, 하위 디렉터리에서 실행한 검사는 루트와 다른 경로를 확인할 수 있었습니다. 수정 후 하위 디렉터리에서 실행한 준비 명령은 루트의 초안 두 파일을 무시했으며 `.gitignore`를 변경하지 않았습니다. 실제 출력은 `after/git-status.txt`에 있습니다. 기존 초안 노출 결과는 `before/git-status.txt`에 있습니다.

로컬 제외 파일은 연결된 워크트리에서 공유되지만 다른 복제본에는 전파되지 않습니다. 이미 추적 중이거나 다른 규칙 때문에 무시되지 않는 초안은 작성 전에 중단합니다.

## 변경 파일

- `skills/issue-plan/SKILL.md` — 저장소 루트 고정과 Git 로컬 제외 절차.
- `skills/issue-plan/scripts/issue-plan.test.mjs` — 하위 디렉터리, 추적 `.gitignore`, 연결 워크트리와 이미 추적 중인 초안 회귀 테스트.
- `skills/issue-plan/scripts/issue-plan-register.test.mjs` — lint와 dry-run의 읽기 전용 동작 검증.

## 검증

- 회귀 테스트 RED: 기존 절차에서 추적 `.gitignore` 변경과 잘못된 초안 위치를 확인했습니다. GREEN: 수정 후 해당 테스트가 통과했습니다.
- 하위 디렉터리에서 실제 준비 명령과 초안 작성을 실행하고 `git check-ignore` 및 `git status`를 확인했습니다.
- `node scripts/build-shared-modules.mjs --check`: 통과.
- 독립 코드 리뷰: `c4dcb8060ec4f90e3dae153ae80db50da3aa6cdf` 기준 critical, high, medium, low 모두 0건. OCR 대상 테스트 파일 2개와 OCR이 제외한 `SKILL.md`를 검토했습니다.
- `git ls-files -z '*.test.mjs' | xargs -0 node --test`: 1,598개 중 1,596개 통과, 2개 건너뜀, 실패 0개.

## 남은 이슈

전체 테스트에 기존 건너뜀 2개가 있습니다.
