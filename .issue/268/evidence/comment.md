## 작업 요약

증거 완결성 판정이 세 곳에 따로 있어서 결과가 달랐습니다. 이제 `issue-common.mjs` 의 `evidenceSummary()` 하나가 판정하고 세 곳이 그 값을 씁니다. 규칙은 그대로입니다. before·after 가 둘 다 있거나, 둘 다 없고 `comment.md` 만 있으면 완결입니다.

## 변경 전후

화면이 없는 CLI 변경이라 스크린샷 대신 같은 시나리오의 판정값을 기록했습니다. 임시 저장소에 증거 파일만 바꿔 넣고 세 명령을 실행했습니다 ([probe.mjs](https://github.com/Mineru98/samsara/blob/main/.issue/268/evidence/probe.mjs)).

변경 전 ([before/judgement.txt](https://github.com/Mineru98/samsara/blob/main/.issue/268/evidence/before/judgement.txt))

| 시나리오 | 증거 파일 | context evidenceComplete | end ontology-guard | merge guard |
| --- | --- | --- | --- | --- |
| 리포트만 | comment.md | **false** | pass | pass |
| pr-comment 만 | pr-comment.md | false | block | **pass** |
| before 하나 | before/state.txt, comment.md | false | block | block |
| before+after | before/state.txt, after/state.txt, comment.md | true | pass | pass |

변경 후 ([after/judgement.txt](https://github.com/Mineru98/samsara/blob/main/.issue/268/evidence/after/judgement.txt))

| 시나리오 | 증거 파일 | context evidenceComplete | end ontology-guard | merge guard |
| --- | --- | --- | --- | --- |
| 리포트만 | comment.md | true | pass | pass |
| pr-comment 만 | pr-comment.md | false | block | block |
| before 하나 | before/state.txt, comment.md | false | block | block |
| before+after | before/state.txt, after/state.txt, comment.md | true | pass | pass |

굵게 표시한 두 칸이 어긋나던 곳입니다. 문서 이슈는 context 만 재캡처로 보냈고, `pr-comment.md` 는 merge guard 만 리포트로 셌습니다.

## 변경 파일

- `skills/*/scripts/issue-common.mjs` (4개 사본) 공유 블록에 `evidenceSummary()` 추가. `complete` 필드가 판정 결과입니다
- `skills/issue-end/scripts/issue-end.mjs` 로컬 `evidenceSummary` 를 지우고 `context` 와 `endOntologyGuard` 가 `.complete` 사용
- `skills/issue-merge/scripts/issue-merge.mjs` merge guard 와 inventory 집계가 `evidenceSummary()` 사용
- `skills/issue-end/references/context-triage.md`, `evidence-recheck.md` 의 `evidenceComplete` 설명을 새 규칙으로 갱신
- `skills/*/contracts/issue-phase-capability-bundle-v1.json` 스크립트 해시가 바뀌어 재생성
- `tools/issue-ontology/ontology.test.mjs` 테스트 3개 추가·교체
  - 네 시나리오에서 context, ontology-guard, merge guard 판정이 같은지 확인
  - end guard 가 HOME 을 임시 폴더로 격리하고, before 하나만 있을 때 거부 사유가 `/observed/evidenceComplete` 이며 `trackerAuth` 가 아님을 확인
  - `issue-end.mjs phase` 로 `issue-end.pr` 을 직접 불러 리포트만 있으면 exit 3(`pr-create-approval-required`), before 하나면 exit 2(`ONTOLOGY_GUARD`)인지 확인

## 검증

[after/verification.txt](https://github.com/Mineru98/samsara/blob/main/.issue/268/evidence/after/verification.txt)

- 전체 `*.test.mjs` 276개 통과
- `sh scripts/check-shared.sh` 4개 사본 일치
- `node scripts/build-phase-capability-bundle.mjs --check` closure 43/43, bundle 3개 일치
- 수정 전 코드로 새 테스트를 돌리면 판정 일치 테스트가 실패합니다 (회귀 확인)
- jira 설정이 든 HOME 에서 `ontology.test.mjs` 를 돌려도 12개 모두 통과합니다 (사용자 설정 격리 확인)
- 코드 리뷰 2회. 1회차 medium 1건(merge guard 통과를 stderr 문구로만 판단)을 79bee13 에서 고쳤고, 2회차는 지적 0건입니다 ([review.json](https://github.com/Mineru98/samsara/blob/main/.issue/268/evidence/review.json))

## 남은 이슈

- 동작 변화 하나가 있습니다. merge guard 는 이제 `pr-comment.md` 만 있는 폴더를 완결로 보지 않습니다. issue-end 와 같은 규칙으로 맞춘 결과이고 이슈 요구사항이 지적한 차이입니다
