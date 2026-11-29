## 작업 요약

issue-merge 6단계의 merge 승인을 PR 마다 묻던 방식에서, 후보 전체 검사 결과 표 한 장에 대한 승인 1회로 바꿨습니다.
승인한 PR 은 지금처럼 승인 시점 head 로 고정해 `merge --pr <n> --head <sha>` 로 merge 하고, `head-changed` 가 난 PR 만 재검사·재승인합니다.
계약(`issue-merge-phase-api-v1.json`)은 PR 요청마다 `mergeApproved` 와 `headSha === expectedHeadSha` 를 보는 구조라 이미 일괄 승인과 맞아서 바꾸지 않았습니다.

## 변경 전후

문서·스크립트 테스트만 바뀌어 화면 캡처는 생략했습니다. 승인 규칙 문구의 전후를 텍스트 증거로 남겼습니다.

| 위치 | 전 | 후 |
| --- | --- | --- |
| `SKILL.md:61` | 여러 PR 을 묶어서 한 번에 승인받지 않는다 | 후보 전체를 표 한 장으로 보여 주고 한 번에 받는다. 재승인은 `head-changed` PR 만 |
| `verify-and-close.md` 1절 | 다음 PR 로 넘어가기 전에도 그 PR 의 승인 질문을 따로 받는다 | 일괄 승인 표·질문 블록(전부 승인 / 일부만 승인 / 중단) 추가. 승인한 PR 은 다시 묻지 않는다 |
| `verify-and-close.md` `head-changed` 행 | 이 PR 승인을 다시 받는다 | 이 PR 승인만 다시 받는다. 나머지 승인 PR 은 다시 묻지 않는다 |
| `ask.md:94` | 여러 승인을 묶지 않는다 | 6단계 merge 일괄 승인은 하나의 결정이다 |

유지한 것: `SKILL.md:62` 의 head 고정 merge(`--head`)와 `gh pr merge` 직접 호출 금지.

원본: `.issue/184/evidence/before.txt`, `.issue/184/evidence/after.txt`, `.issue/184/evidence/test.txt`

## 변경 파일

- `skills/issue-merge/SKILL.md` — 61행 승인 규칙
- `skills/issue-merge/references/verify-and-close.md` — 1절 일괄 승인 절, `head-changed` 행, 59-60행 문구
- `skills/issue-merge/references/ask.md` — 94행 일괄 승인 예외
- `skills/issue-merge/scripts/issue-merge-phase-ci.test.mjs` — PR 3개 배치 테스트 추가
- `skills/{issue-start,issue-end,issue-merge}/contracts/issue-phase-capability-bundle-v1.json` — SKILL.md 바이트 변경에 따른 closure 해시 재생성

## 검증

- 새 테스트: 승인 1회로 PR 3개 모두 `pr-merge` 효과가 각자 승인 head 로 제안되고, head 를 바꾼 PR 하나만 `STALE_HEAD` 로 멈춤. 통과
- `node --test skills/issue-merge/scripts/*.test.mjs` 45/45 통과
- `node scripts/build-phase-capability-bundle.mjs --check` closure 42/42, 3 copies match
- `sh scripts/check-shared.sh` 4 copies match
- 저장소 전체 `node --test` 151/154. 실패 3건은 `tools/issue-ontology` 에서 Ajv 미설치(`npm ci` 안 함)로 main 에서도 똑같이 실패
- 코드 리뷰(issue-review): critical 0 / high 0 / medium 0 / low 2

## 남은 이슈

- (low) 새 테스트가 "일부만 승인" 에서 빠진 PR 이 `MERGE_APPROVAL_REQUIRED` 로 멈추는지는 단언하지 않는다
- (low) 테스트 이름은 "재승인" 을 말하지만 실제로는 head 바뀐 PR 이 `STALE_HEAD` 로 멈추는 것까지만 본다
- #185 · #186 도 `skills/issue-merge/SKILL.md` 를 고치므로 capability bundle 해시 줄이 통합 때 충돌한다. merge 뒤 `build-phase-capability-bundle.mjs` 재실행으로 풀린다
