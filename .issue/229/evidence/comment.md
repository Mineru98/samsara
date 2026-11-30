## 작업 요약

herdr-orch 의 issue-merge 6단계 응답 절차가 PR 하나씩 묻는 옛 질문("PR #X 를 merge 할까요?")을 전제로 하고 있었습니다.
issue-merge `verify-and-close.md` 1절의 일괄 승인 질문(전부 승인 / 일부만 승인 / 중단)에 맞춰 두 파일의 절차를 같은 문구로 고쳤습니다.
답하기 전에 표의 PR 전부에 대해 head·`MERGEABLE`+`CLEAN`·표의 preflight/CI/critic·사전 통합 테스트를 확인하고, 어긋나면 "일부만 승인" 또는 사용자 질문으로 갑니다.

## 변경 전후

문서만 바뀐 이슈라 화면 캡처 대신 텍스트 원문으로 비교합니다.

| 전 | 후 |
| --- | --- |
| [before/procedure.txt](https://github.com/Mineru98/samsara/blob/main/.issue/229/evidence/before/procedure.txt) | [after/procedure.txt](https://github.com/Mineru98/samsara/blob/main/.issue/229/evidence/after/procedure.txt) |

- 전: PR 하나에 대해 확인하고 "merge 진행" 으로 답한다.
- 후: 표의 PR 전부를 확인한다. 전부 맞으면 "전부 승인", 일부 어긋나면 "일부만 승인" 뒤 맞는 PR 번호만 보낸다. 맞는 PR 0개·통합 테스트 실패나 미보고·후보 누락·원인 불명이면 사용자에게 묻는다. `head-changed` 재승인도 같은 기준으로 판단한다.

## 변경 파일

- `skills/herdr-orch/SKILL.md` — 6단계 응답 절차 교체 (249~252행)
- `skills/herdr-orch/references/codex.md` — 같은 문구로 교체 (233~236행)

## 검증

- `sh scripts/check-shared.sh` 통과, `node scripts/build-phase-capability-bundle.mjs --check` 통과 ([checks.txt](https://github.com/Mineru98/samsara/blob/main/.issue/229/evidence/after/checks.txt))
- 두 파일의 해당 블록이 글자 단위로 같음을 `diff` 로 확인
- 코드 리뷰: ocr 리뷰 대상 파일 0개(.md 는 지원 확장자 밖)라 skipped. 대신 별도 에이전트로 정본 대조 검토를 2회 돌려 지적(high 1, medium 3, low 3)을 모두 반영

## 남은 이슈

- 자동 응답 스크립트 `handle.sh` 는 아직 옛 질문 화면을 전제로 합니다. 새 화면에서는 매치되지 않아 `NEEDS` 로 떨어지므로 잘못 승인할 위험은 없습니다. 완료 기준 밖이라 [#250](https://github.com/Mineru98/samsara/issues/250)으로 분리했습니다.
