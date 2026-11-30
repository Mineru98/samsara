## 작업 요약

오케스트레이터가 issue-merge 6단계 일괄 승인을 자동으로 고를 때, 화면 문장을 해석하다 생기는 빈틈을 없앴습니다.

issue-merge 6단계는 이제 질문 직전에 기계 판독용 줄을 고정 형식으로 출력합니다. PR 마다 한 줄, 사전 통합 테스트 결과 한 줄입니다.

```text
MERGE-BATCH pr=#53 head=3f2a9c1 preflight=clean ci=success critic=proceed
MERGE-BATCH integration=4/4
```

`handle.sh` 는 표와 자유 문장을 더 읽지 않고 이 줄만 읽습니다. 그 밖에 읽는 것은 질문의 `head 로 N개` 하나입니다. "전부 승인" 이 실제로 merge 하는 범위이기 때문입니다. 다음 경우는 모두 NEEDS 로 넘기고 키를 보내지 않습니다.
- MERGE-BATCH 줄이 없을 때.
- `MERGE-BATCH` 가 들어간 줄 중 하나라도 정해진 두 형식과 정확히 맞지 않을 때. 덧붙은 문구, 공백 2칸, 빠진 칸, 대문자, 짧은 head, 터미널 줄바꿈, 문장 속 언급이 해당합니다.
- integration 줄이 정확히 하나가 아니거나 `N/N`(N>0) 이 아닐 때.
- `pr=` 줄 수가 질문의 N 과 다를 때.

gh·워크트리 실측 검사는 그대로입니다. head 일치, `MERGEABLE`+`CLEAN`, 워크트리 HEAD·dirty, merge_issues 범위, 중복 PR 을 봅니다.

## 변경 전후

CLI 스크립트라 화면 캡처 대신 같은 하니스로 전후 출력을 비교했습니다. 하니스는 herdr·gh 스텁과 실제 git 워크트리로 `handle.sh` 를 실행합니다.

| 화면 | 전 (`origin/main`) | 후 (`16bb915`) |
| --- | --- | --- |
| #250 low 1. 6단계 제목 줄 뒤 실패 문구 | AUTO (enter 전송) | **NEEDS** |
| #250 low 2. 표 마지막 행 바로 아래 `│` 줄 (box) | AUTO (enter 전송) | **NEEDS** |
| #250 low 2. 표 마지막 행 바로 아래 `\|` 줄 (pipe) | AUTO (enter 전송) | **NEEDS** |
| #250 low 3. `통합  테스트` 공백 2칸 실패 줄 | AUTO (enter 전송) | **NEEDS** |
| MERGE-BATCH 전부 통과 | NEEDS | **AUTO** |
| MERGE-BATCH `integration=3/4` | NEEDS | NEEDS |
| MERGE-BATCH integration 줄 없음 | AUTO (enter 전송) | **NEEDS** |
| MERGE-BATCH 줄 끝 덧붙은 문구 | NEEDS | NEEDS |

```text
# 전: #250 low 1
AUTO merge-64-66 issue-merge 전부 승인 (표의 PR 전부 head·MERGEABLE CLEAN·preflight/CI/critic·통합 테스트 통과)
keys: agent send-keys merge-64-66 enter

# 후: #250 low 1
NEEDS merge-64-66 일괄 승인 기준 불일치: 승인 근거 줄(MERGE-BATCH) 없음
keys: (없음)
```

원본은 `.issue/269/evidence/before/handle-cases.txt`, `.issue/269/evidence/after/handle-cases.txt` 에 있습니다.

## 변경 파일

- `skills/issue-merge/references/verify-and-close.md`. 1절 일괄 승인에 MERGE-BATCH 줄의 형식과 출력 규칙을 넣었습니다.
- `skills/herdr-orch/scripts/handle.sh`. `batch_mismatch` 가 표·문장 해석 대신 MERGE-BATCH 줄만 파싱합니다.
- `skills/herdr-orch/scripts/handle.test.mjs`. 줄 형식 테스트로 옮겼습니다. #250 low 3건 화면(pipe·box 포함 4개)과 개수 불일치 회귀 테스트를 추가했습니다.
- `skills/herdr-orch/SKILL.md`, `skills/herdr-orch/references/codex.md`. 자동 응답의 판정 근거가 MERGE-BATCH 줄이라는 문장을 한 줄씩 추가했습니다.

## 검증

- `sh scripts/check-shared.sh` 는 exit 0 입니다(shared block: 4 copies match).
- `node scripts/build-phase-capability-bundle.mjs --check` 는 exit 0 입니다(closure 43/43, bundle 3 copies match).
- `node --test` 로 herdr-orch 테스트 45/45, 저장소 `scripts/*.test.mjs` 19/19 가 통과합니다. handle 테스트 39개는 awk 를 gawk·mawk·busybox 로 바꾸고 `LC_ALL=C` 로 돌려도 모두 통과합니다.
- 새 #250 low 회귀 테스트 4개는 `origin/main` 의 `handle.sh` 에서 실패하는 것을 확인했습니다(AUTO 를 내기 때문).
- 코드 리뷰는 별도 서브에이전트로 2회 돌렸습니다. 1회차 medium 1건(질문의 merge 개수와 MERGE-BATCH 줄 수를 묶지 않아 줄에 없는 PR 까지 merge 될 수 있음)은 `16bb915` 에서 고쳤습니다. 최종 `16bb915` 기준 critical 0 / high 0 / medium 0 / low 1 입니다.
- 원본은 `.issue/269/evidence/after/checks.txt`, `.issue/269/evidence/review.json` 에 있습니다.

## 남은 이슈

- 설계상 MERGE-BATCH 줄이 통과를 말하면 화면의 다른 문장은 보지 않습니다. 올바른 줄과 함께 6단계 제목 줄 끝에 실패 문구가 있으면 AUTO 입니다. 판정 책임이 issue-merge 가 출력하는 줄로 옮겨 갔습니다. #250 low 회귀 테스트는 줄이 없는 원래 화면으로 확인합니다.
- 리뷰 low 1건이 남았습니다. MERGE-BATCH 블록이 마지막 질문과 위치로 묶이지 않습니다. tab 이 질문을 다시 띄우면서 줄을 새로 출력하지 않으면 화면에 남은 이전 블록으로 판정될 수 있습니다. 질문 뒤에 찍힌 줄도 받아들입니다. 이는 문서의 "승인 화면을 다시 띄우면 줄도 새로 출력한다" 를 tab 이 어긴 경우입니다. head 가 바뀌었으면 gh·워크트리 검사가 막습니다. 완료 기준 밖이라 후속 개선 후보로 둡니다.
