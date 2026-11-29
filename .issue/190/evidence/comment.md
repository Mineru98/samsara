## 작업 요약

[#184](https://github.com/Mineru98/samsara/issues/184) ([PR #189](https://github.com/Mineru98/samsara/pull/189)) 에서 issue-merge 6단계 merge 승인이 후보 전체 일괄 승인 1회로 바뀌었는데, herdr-orch 문서 두 곳이 아직 "6단계 PR 별 승인" 이라고 적고 있었습니다. 두 곳 모두 "6단계 일괄 승인" 으로 고쳤습니다. 충돌이 6단계에서 다시 걸러지므로 기다리지 않는다는 뜻은 그대로입니다.

## 변경 전후

문서 두 줄만 바뀌는 작업이라 화면 캡처와 성능 측정은 의미가 없어 생략했습니다. 대신 대상 줄을 텍스트로 남겼습니다.

| 파일 | 변경 전 | 변경 후 |
| --- | --- | --- |
| `skills/herdr-orch/SKILL.md:233` | 충돌은 6단계 **PR 별 승인**에서 다시 걸러지므로 | 충돌은 6단계 **일괄 승인**에서 다시 걸러지므로 |
| `skills/herdr-orch/references/codex.md:218` | 충돌은 6단계 **PR 별 승인**에서 다시 걸러지므로 | 충돌은 6단계 **일괄 승인**에서 다시 걸러지므로 |

원본: [before/wording.txt](https://github.com/Mineru98/samsara/blob/main/.issue/190/evidence/before/wording.txt) · [after/wording.txt](https://github.com/Mineru98/samsara/blob/main/.issue/190/evidence/after/wording.txt)

변경 근거: `skills/issue-merge/references/verify-and-close.md` 1절 "일괄 승인 — merge 전에 한 번" 과 `skills/issue-merge/SKILL.md:61` 이 6단계 승인을 표 한 장·한 번으로 정의합니다. 그 표에 preflight 열이 있으므로 충돌은 여전히 6단계에서 걸러집니다.

## 변경 파일

- `skills/herdr-orch/SKILL.md` (+1 −1)
- `skills/herdr-orch/references/codex.md` (+1 −1)

## 검증

- `grep -rn "PR 별 승인" skills` → 0건
- `sh scripts/check-shared.sh` → shared block: 4 copies match (exit 0)
- `node scripts/build-phase-capability-bundle.mjs --check` → closure 43/43 match, capability bundle 3 copies match (exit 0)
- 코드 리뷰: 건너뜀 — 리뷰 대상 파일 0개 (변경 2개 모두 `.md`, ocr unsupported_ext)

## 남은 이슈

- 바로 아래 줄(`SKILL.md:234`, `codex.md:219`)은 아직 issue-merge 6단계 질문을 `"PR #X 를 merge 할까요?"` 로 적고, 오케스트레이터가 PR 하나씩 확인해 답하는 흐름으로 설명합니다. 실제 질문은 이제 후보 전체 일괄 승인 한 번입니다. 이 이슈 범위 밖이라 고치지 않았고, 별도 이슈로 다루는 것이 좋겠습니다.
