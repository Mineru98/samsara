## 작업 요약

`issue-plan`이 초안을 작성하기 전에 기존 `.issue` Git ignore 블록을 적용하고, 작성할 초안 경로가 실제로 무시되는지 확인하도록 절차를 변경했습니다. `lint`와 `register --dry-run`은 저장소를 수정하지 않는 기존 동작을 유지합니다.

## 변경 전후

블록이 없는 별도 임시 Git 저장소에서 동일한 초안 두 파일을 만들고 `git status --short --untracked-files=all`과 `git check-ignore`를 비교했습니다.

변경 전:
```text
?? .issue/plan/draft/P01.md
?? .issue/plan/draft/plan.json
```

변경 후:
```text
?? .gitignore
```

변경 후 `git check-ignore`는 `.issue/plan/draft/plan.json`과 `.issue/plan/draft/P01.md`를 모두 출력했습니다. `.gitignore` 자체는 새 파일로 표시됩니다. 화면 변경이 아니므로 이미지 캡처는 해당하지 않습니다. 원본 출력은 증거 폴더의 `before/git-status.txt`와 `after/git-status.txt`에 있습니다.

## 변경 파일

- `skills/issue-plan/SKILL.md` — 초안 작성 전 보호 규칙 적용 및 경로 확인 절차 추가
- `skills/issue-plan/scripts/issue-plan.test.mjs` — 실제 Git 상태와 특수 문자가 포함된 경로 검증
- `skills/issue-plan/scripts/issue-plan-register.test.mjs` — lint와 dry-run이 `.gitignore`를 생성하지 않는지 검증

## 검증

- `node --test skills/issue-plan/scripts/issue-plan.test.mjs`: 50개 통과. 일반 경로와 특수 문자가 포함된 경로에서 각각 실행했습니다.
- `node --test skills/issue-plan/scripts/issue-plan-register.test.mjs`: 36개 통과. 전체 실행은 읽기 전용 검증 보강 전이며, 보강된 테스트는 별도로 실행해 통과했습니다.
- `node scripts/build-shared-modules.mjs --check`: 통과.
- 독립 코드 리뷰: critical 0, high 0, medium 0, low 0. 첫 리뷰에서 발견한 테스트 경로 문제는 수정 후 재검토했습니다.

## 남은 이슈

없음.
