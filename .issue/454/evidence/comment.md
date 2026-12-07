## 작업 요약

- native provider가 고정 SHA 기준 브랜치의 upstream을 체크아웃 훅 실행 전에 설정하도록 순서를 바꿨습니다.
- 파일시스템 종류를 확인할 수 없을 때 `/` 대신 `unknown`을 기록합니다.

## 변경 전후

| 동작 | 변경 전 | 변경 후 |
| --- | --- | --- |
| 격리 저장소의 upstream 조회 훅 | upstream 조회 실패, `ADD_FAILED`, `recoveryRequired=true` | 생성 성공, 훅에서 `origin/main` 확인 |
| `findmnt` 실패와 `stat`의 `/` 출력 주입 | `conditions.filesystem`이 `/` | `conditions.filesystem`이 `unknown` |

Linux에서 같은 입력으로 비교했습니다. 실제 macOS 실행 결과가 아닙니다. 최종 after는 독립 리뷰가 끝난 뒤 구현 커밋 `83a8e24d5461f9684c1bf02d6d97af6eae352079`에서 다시 수집했습니다. 이 비교는 성능 측정이 아니라 동작 확인이므로 성능 차이를 주장하지 않습니다.

## 변경 파일

- `tools/shared/worktree-provider.mjs`, 스킬별 공유 사본 및 capability bundle — upstream 설정 순서와 생성물 동기화.
- `scripts/benchmark-worktree.mjs` — 파일시스템 조회 실패 처리.
- `skills/issue-start/scripts/worktree-provider.test.mjs`, `scripts/benchmark-worktree.test.mjs` — 실제 훅 및 입력 주입 회귀 테스트.

## 검증

- provider·벤치마크 집중 테스트 63건 통과, 실패·skip 0건.
- `sh scripts/check-shared.sh`, capability bundle `--check`, `git diff --check` 통과.
- 구현 커밋 기준 `node scripts/verify-distribution.mjs`: 12 pass, 0 fail, 2 not-run. 실제 marketplace 설치와 다른 OS 검사는 실행하지 않았습니다.
- 독립 `issue-review`: 9개 파일 검토, critical/high/medium/low 각 0건. `evidence/review.json`에 대상 커밋을 기록했습니다.
- before와 최종 after 원본은 각각 `.issue/454/evidence/before/`, `.issue/454/evidence/final-after/`에 있습니다. `evidence/after/`는 리뷰 전 작업 중 검증 자료입니다.
- 화면 변경이 아니므로 스크린샷은 없습니다.

## 남은 이슈

- macOS 장비에서 벤치마크를 실행하고 `conditions.filesystem` 실측값을 이 이슈에 남기는 완료 기준은 미충족입니다.
