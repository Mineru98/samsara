## 작업 요약

herdr-orch 오케스트레이터가 issue-merge 6단계 일괄 승인을 자동으로 고를 때, 화면에 남은 이전 `MERGE-BATCH` 블록이나 질문 아래 줄로 "전부 승인"이 나던 문제를 막았습니다.
이제 `handle.sh` 는 마지막 6단계 질문(`head 로 N개`) 바로 앞에 이어진 블록만 인정합니다. 블록 밖 줄이 보이거나 질문이 둘 이상이면 NEEDS 로 사람에게 넘깁니다.
블록과 질문 사이에는 Claude Code 질문 화면 모양만 허용합니다. 빈 줄, 그리고 구분선 바로 아래 ☐ 머리칩, 질문 첫 줄(`issue-merge 6단계` 표기)입니다.

## 변경 전후

화면 캡처 대신 재현 스크립트(`repro.mjs`, 테스트와 같은 herdr·gh stub)로 같은 화면을 수정 전후 코드에 넣은 결과입니다.

| 화면 | 전 (`715f7be`) | 후 (`01d9f4e`) |
| --- | --- | --- |
| 정상: 블록 바로 뒤 질문 | AUTO | AUTO |
| 재질문: 이전 블록·질문이 남고 새 질문 앞에 블록 없음 | **AUTO** | NEEDS (질문 2개) |
| 재질문: 이전 질문은 스크롤로 사라지고 이전 블록만 남음 | **AUTO** | NEEDS (블록 밖 줄) |
| 질문 뒤에 MERGE-BATCH 줄 | **AUTO** | NEEDS (블록 밖 줄) |

원본: [before/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/276/evidence/before/repro.txt) · [after/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/276/evidence/after/repro.txt) · [repro.mjs](https://github.com/Mineru98/samsara/blob/main/.issue/276/evidence/repro.mjs)

## 변경 파일

- `skills/herdr-orch/scripts/handle.sh` — `batch_mismatch` 의 awk 가 화면을 줄 번호로 기억하고, 마지막 질문 위 블록 범위를 잡아 그 밖의 줄과 질문 수를 판정
- `skills/herdr-orch/scripts/handle.test.mjs` — 회귀 테스트 8건 추가, 질문 수 표기가 빠진 화면 테스트의 기대 사유 문구 갱신(결과는 그대로 NEEDS)

## 검증

| 항목 | 전 | 후 |
| --- | ---: | ---: |
| `node --test skills/herdr-orch/scripts/handle.test.mjs` | 39/39 | **47/47** |

- 새 테스트를 수정 전 `handle.sh` 에 돌리면 5건이 실패합니다(새 NEEDS 4건과 사유 문구 1건). 원본: [before/test.txt](https://github.com/Mineru98/samsara/blob/main/.issue/276/evidence/before/test.txt) · [after/test.txt](https://github.com/Mineru98/samsara/blob/main/.issue/276/evidence/after/test.txt)
- gawk `C.UTF-8` / `C` 로케일과 mawk 에서 47/47 통과. 처음 구현의 멀티바이트 대괄호 정규식이 C 로케일에서 `⏺` 줄을 틈으로 받던 문제를 alternation 으로 바꿔 막았습니다.
- 코드 리뷰 2회. 1차 high 1건(틈 허용이 넓어 `issue-merge 6단계` 언급 문장·`✔` 줄로 이전 블록이 통과)은 틈을 질문 화면 모양으로 좁히고 회귀 테스트 3건으로 고쳤습니다. 2차는 critical 0 / high 0 / medium 0 / low 2. 결과: [review.json](https://github.com/Mineru98/samsara/blob/main/.issue/276/evidence/review.json)

## 남은 이슈

- (low) 좁은 pane 에서 질문이 세 줄 이상으로 접히거나, 두 줄 질문 사이에 빈 줄이 있거나, 구분선·칩 없이 두 줄 질문이 오면 계약을 지킨 화면도 NEEDS 가 됩니다. 안전한 쪽으로 틀리는 경우입니다.
- (low) "구분선·☐ 칩·빈 줄·한 줄 질문" 화면이 AUTO 인지 확인하는 테스트가 없습니다. 두 줄 질문 화면 테스트만 있습니다.
