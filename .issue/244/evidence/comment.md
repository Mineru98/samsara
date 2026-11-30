## 작업 요약

[#238](https://github.com/Mineru98/samsara/issues/238) 리뷰가 남긴 `issue-merge cleanup` 경계 3건을 닫았습니다.
`--branch` 없이 실행해도 로컬 브랜치 삭제가 원격 판정과 같은 브랜치(워크트리의 현재 브랜치)를 씁니다.
증거 URL 검사가 브랜치 바로 뒤의 `.`(`compare/<브랜치>...main`, 문장 끝 마침표)를 경계로 봅니다. `<브랜치>.y` 같은 다른 브랜치는 여전히 걸리지 않습니다.

## 변경 전후

UI 변경이 없어 캡처 대신 테스트 결과를 남깁니다.

| 항목 | 전 | 후 |
| --- | ---: | ---: |
| cleanup 테스트 수 | 11 | 13 |
| 기존 코드에서 새 테스트 실패 | - | **2건** (완료 기준 1·2) |
| 새 코드에서 실패 | 0 | **0** |

완료 기준 3의 테스트(`evidence/issue-*`·origin 없음에서 gh 호출 로그가 비어 있음)는 기존 동작을 고정하는 회귀 테스트라 양쪽 모두 통과합니다. gh 를 부르는 정상 경로에서는 로그가 남는지도 함께 확인해, 로그가 실제로 호출을 잡는다는 것을 보였습니다.

원본: [before/cleanup-test.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/244/evidence/before/cleanup-test.txt) · [after/cleanup-test.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/244/evidence/after/cleanup-test.txt) · [after/new-tests-on-base-code.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/244/evidence/after/new-tests-on-base-code.txt)

## 변경 파일

- `skills/issue-merge/scripts/issue-merge.mjs` — `cmdCleanup` 로컬 삭제를 `branch` 기준으로, `remoteBranchFacts` 정규식 뒤쪽 경계를 `(?![\w-]|\.[\w-])` 로
- `skills/issue-merge/scripts/issue-merge-cleanup.test.mjs` — URL 2형태와 `.y` 비일치, `--branch` 없이 로컬 삭제, 조기 종료 gh 미호출
- `skills/*/contracts/issue-phase-capability-bundle-v1.json` — 번들 재생성 (issue-merge.mjs 해시)

## 검증

- `node --test skills/issue-merge/scripts/*.test.mjs` 73/73 통과
- `node --test scripts/*.test.mjs` 19/19 통과
- `node scripts/build-phase-capability-bundle.mjs --check` 43/43, `scripts/check-shared.sh` 통과
- 코드 리뷰(issue-review): critical 0 / high 0 / medium 0 / low 2

## 남은 이슈

- (low) 새 정규식 경계 규칙에 이유를 적은 주석이 없어 되돌려질 수 있습니다. 테스트가 두 방향(마침표 일치, `.y` 비일치)을 고정하고 있어 손대지 않았습니다.
- (low) `'evidence/issue-'` 접두 검사가 두 곳에 있습니다. 완료 기준 밖이라 손대지 않았습니다.
- 진행 상태 라벨은 issue-start 스크립트가 `status:open` → `status:plan` → `status:in-process` 로 자동 갱신했습니다. 그 밖의 라벨·마일스톤은 그대로입니다.
