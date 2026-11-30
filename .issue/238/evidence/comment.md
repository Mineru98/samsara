## 작업 요약

`issue-merge cleanup` 이 원격 작업 브랜치를 지울지 판정하는 부분을 #237 리뷰 지적대로 보강했습니다.
`--branch` 없이 실행해도 워크트리의 현재 브랜치로 원격을 판정하고, 증거 URL 검사가 `?ref=`·`compare/a...b`·소문자 `%2f`·이슈 본문을 잡습니다.
PR 미병합 원인은 한 문구로 통일했고, `gh` 는 evidence/origin/원격 존재 판정을 통과한 뒤에만 부릅니다.

## 변경 전후

UI 변경이 없어 캡처 대신 테스트 결과를 남깁니다.

| 항목 | 전 | 후 |
| --- | ---: | ---: |
| cleanup 테스트 수 | 7 | 11 |
| 기존 코드에서 새 테스트 실패 | - | **3건** (완료 기준 1·2·3) |
| 새 코드에서 실패 | 0 | **0** |

새 테스트 중 완료 기준을 겨냥한 3건은 기존 코드에서 실패하고 새 코드에서 통과합니다. 원격 이미 삭제·`gh pr view` 실패 테스트는 기존 동작을 고정하는 회귀 테스트라 양쪽 모두 통과합니다.

원본: [before/cleanup-test.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/238/evidence/before/cleanup-test.txt) · [after/cleanup-test.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/238/evidence/after/cleanup-test.txt) · [after/new-tests-on-base-code.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/238/evidence/after/new-tests-on-base-code.txt)

## 변경 파일

- `skills/issue-merge/scripts/issue-merge.mjs` — `remoteBranchFacts` 가 PR·이슈를 지연 로딩, 정규식 접두 `/`·`=`·`...` 와 `%2[Ff]`, 이슈 본문 검사, `cmdCleanup` 이 워크트리 제거 전에 브랜치를 읽음
- `skills/issue-merge/scripts/issue-merge-cleanup.test.mjs` — URL 3형태 + 이슈 본문, `--branch` 없음, 중복 없음, 원격 이미 삭제, `gh pr view` 실패
- `skills/*/contracts/issue-phase-capability-bundle-v1.json` — 번들 재생성 (issue-merge.mjs 해시)

## 검증

- `node --test skills/issue-merge/scripts/*.test.mjs` 71/71 통과
- `node --test scripts/*.test.mjs` 19/19 통과
- `node scripts/build-phase-capability-bundle.mjs --check` 43/43, `scripts/check-shared.sh` 통과
- 코드 리뷰(issue-review): critical 0 / high 0 / medium 1 / low 2

## 남은 이슈

- (medium) `--branch` 없이 실행하면 원격은 판정·삭제하지만 로컬 브랜치 삭제는 여전히 `--branch` 기준이라 로컬 브랜치가 남습니다. 완료 기준 밖이라 손대지 않았습니다.
- (low) 브랜치 바로 뒤에 `.` 이 오는 URL(`compare/<브랜치>...main`, 문장 끝 마침표)은 잡지 못합니다.
- (low) 조기 종료 시 `gh` 가 호출되지 않는다는 것을 직접 확인하는 테스트는 없습니다.
- 진행 상태 라벨은 issue-start 스크립트가 `status:open` → `status:plan` → `status:in-process` 로 자동 갱신했습니다. 그 밖의 라벨·마일스톤은 그대로입니다.
