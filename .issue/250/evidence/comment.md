## 작업 요약

`skills/herdr-orch/scripts/handle.sh` 의 issue-merge 6단계 자동 응답이 일괄 승인 화면(`1. 전부 승인`)을 읽도록 바꿨습니다.
표의 모든 PR 이 SKILL.md 6단계 확인 항목을 만족할 때만 "전부 승인" 을 고릅니다. 하나라도 어긋나거나 해석할 수 없으면 사유와 함께 `NEEDS` 를 출력하고 키를 보내지 않습니다.

판정 항목은 다음과 같습니다. PR 의 이슈가 agent 이름 `merge-<N>-<M>` 의 merge_issues 안에 있어야 합니다. merge_issues 전부가 표에 있어야 합니다. 표 행 수가 질문의 `N개` 와 같아야 하고 중복 PR 이 없어야 합니다. 표 head SHA 가 `headRefOid` 의 접두이고 워크트리 HEAD 와 같아야 합니다. `MERGEABLE`+`CLEAN` 이어야 하고 워크트리가 clean 해야 합니다. preflight 는 `clean`/`resolved`, CI 는 `success`/`none`, critic 은 `proceed` 여야 합니다. 화면의 통합 테스트 언급은 6단계 제목과 `사전 통합 테스트: N/N 통과`(N>0) 한 줄뿐이어야 합니다.

## 변경 전후

캡처 대신 같은 하니스로 전후 출력을 비교했습니다. 하니스는 herdr·gh 스텁과 실제 git 워크트리로 `handle.sh` 를 실행합니다. CLI 스크립트라 화면 캡처는 의미가 없습니다.

| 케이스 43개 | 전 | 후 |
| --- | ---: | ---: |
| AUTO (enter 전송) | 0 | **4** |
| NEEDS | 43 | 39 |
| 기준 통과 화면에서 "전부 승인" | NEEDS | **AUTO** |
| 기준 불일치 화면에서 키 전송 | 0 | 0 |

```text
# 전: 모든 PR 이 기준을 만족하는 일괄 승인 화면
NEEDS merge-64-66 blocked

# 후
AUTO merge-64-66 issue-merge 전부 승인 (표의 PR 전부 head·MERGEABLE CLEAN·preflight/CI/critic·통합 테스트 통과)
keys: agent send-keys merge-64-66 enter

# 후: 불일치 예
NEEDS merge-64-66 일괄 승인 기준 불일치: PR #102 표 head 0000000 ≠ PR head 7219455…
NEEDS merge-64-66 일괄 승인 기준 불일치: PR #101 MERGEABLE BLOCKED
NEEDS merge-64-66 일괄 승인 기준 불일치: PR #102 이슈 99 가 merge_issues( 64 66 ) 밖
NEEDS merge-64-66 일괄 승인 기준 불일치: 사전 통합 테스트 보고가 N/N 통과가 아님
```

원본은 `.issue/250/evidence/before/handle-cases.txt`, `.issue/250/evidence/after/handle-cases.txt` 에 케이스별로 있습니다.

## 변경 파일

- `skills/herdr-orch/scripts/handle.sh`: 옛 PR 하나짜리 6단계 분기를 지우고 일괄 승인 판정 `batch_mismatch` 로 바꿨습니다.
- `skills/herdr-orch/scripts/handle.test.mjs`: herdr·gh 스텁과 실제 git 워크트리로 AUTO 와 NEEDS 경로를 검증하는 테스트를 새로 넣었습니다.

## 검증

- `sh scripts/check-shared.sh` 는 exit 0 입니다(shared block: 4 copies match).
- `node scripts/build-phase-capability-bundle.mjs --check` 는 exit 0 입니다(closure 43/43, bundle 3 copies match).
- `node --test skills/herdr-orch/scripts/*.test.mjs` 는 49/49 통과입니다. handle 테스트 43개는 awk 를 gawk·mawk·busybox 로 바꾸고 `LC_ALL=C` 로 돌려도 모두 통과합니다.
- 새로 넣은 회귀 테스트는 리뷰 수정 전 커밋의 `handle.sh` 에서 실패하는 것을 확인했습니다.
- 코드 리뷰는 별도 서브에이전트로 7회 돌렸습니다. 1·2회차 high(통합 테스트 일부 통과 보고를 통과로 읽음)는 고쳤습니다. 이후 medium 지적(옛 표 행, 셀 병합, 재출력 표, 통합 테스트 앞 문구)도 고쳤습니다. 최종 `500cf38` 기준 critical 0 / high 0 / medium 0 / low 4 입니다.

## 남은 이슈

- 리뷰 low 3건이 남았습니다. 6단계 제목 줄 뒤 실패 문구, 표 바로 아래 `|` 를 포함한 줄, `통합  테스트` 다중 공백입니다. 실제 탭이 낼 화면일 가능성은 낮습니다. 화면 문장을 해석하는 방식의 한계라서 issue-merge 가 기계 판독용 줄을 출력하는 후속 이슈 [#269](https://github.com/Mineru98/samsara/issues/269) 로 분리했습니다. 나머지 low 1건은 이 세 경우의 회귀 테스트가 없다는 지적이고, 같은 후속 이슈에서 다룹니다.
- 자동 응답이 성립하려면 탭이 `사전 통합 테스트: N/N 통과` 줄을 화면에 남겨야 합니다. 이 줄이 없으면 지금처럼 `NEEDS` 로 넘어갑니다. 잘못 승인되지는 않습니다.
- "일부만 승인" 과 `head-changed` 재승인 질문은 자동화하지 않았습니다. 완료 기준 밖이라 `NEEDS` 로 넘깁니다.
