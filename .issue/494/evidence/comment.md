## 작업 요약

저장소 식별자를 비교할 때 양쪽의 대소문자를 정규화해 같은 저장소의 열린 선행과 Parent를 허용합니다. 실제 다른 저장소의 관계는 계속 거부합니다.

## 변경 전후

- 변경 전 fake gh 재현에서 같은 저장소의 열린 선행과 Parent가 각각 다른 저장소로 오인되어 거부됐습니다.
- 변경 후 두 경우 모두 통과하고 실제 생성 시 관계 연결까지 확인했습니다. 실제 다른 저장소의 선행과 Parent는 계속 거부됐습니다. dry-run도 확인했습니다.
- 화면 변경이 아니므로 이미지 대신 `before/regression.txt`, `after/regression.txt`와 `after/verification.txt`에 테스트 출력을 남겼습니다.

## 변경 파일

- `tools/shared/issue-relations.mjs`와 생성된 스킬별 사본 — 저장소 식별자 정규화.
- `skills/issue-create/scripts/issue-create.test.mjs` — fake gh 회귀 테스트.
- `skills/issue-start`, `issue-end`, `issue-merge`의 capability bundle — 변경된 사본의 무결성 해시 갱신.

## 검증

- 전체 테스트: 1594개 중 1592개 통과, 실패 0개, 건너뜀 2개.
- `node scripts/build-shared-modules.mjs --check`와 `node scripts/build-phase-capability-bundle.mjs --check` 통과.
- `node scripts/verify-distribution.mjs`: 최종 HEAD 사본에서 pass 12, fail 0, not-run 2. 마켓플레이스 실제 설치와 macOS·Windows 검사는 실행하지 않았습니다.
- 독립 리뷰: 대상 10개 파일, critical 0 / high 0 / medium 0 / low 0. 대상 커밋 `195261645654986aa1a093fe21ad3a2d1878a813`.

## 남은 이슈

없음.
