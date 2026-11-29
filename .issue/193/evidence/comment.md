## 작업 요약

분석 서브에이전트 정의(`agents/shikamaru-merge-analyst.md` / `.toml`)의 출력 형식을 #186 이후 inventory 출력에 맞췄습니다. `pr.checks` 에 `null`(조회 실패)을 넣고 `pr.ciGate`(pass / no-checks / ask / hold / null)를 추가했습니다. 판단 원칙에는 CI 판정을 inventory 값 그대로 옮기고 `checks: none` 을 통과로 읽지 않는다는 규칙을 넣었습니다.

## 변경 전후

화면이 없는 에이전트 정의 문서 변경이라 캡처를 생략했습니다. 대신 두 정의의 출력 형식을 inventory 값 집합(`skills/issue-merge/references/inventory.md` 의 후보 필드, `issue-merge-ci.mjs` 의 `ciGate()`)과 대조하는 프로브를 전후로 돌렸습니다.

| 항목 | 전 | 후 |
| --- | --- | --- |
| `pr.checks` (.md / .toml) | `pass\|fail\|pending\|none` — 불일치 | `pass\|fail\|pending\|none\|null` — 일치 |
| `pr.ciGate` (.md / .toml) | 없음 — 불일치 | `pass\|no-checks\|ask\|hold\|null` — 일치 |
| ciGate 판단 원칙 | 없음 | 있음 |
| 프로브 결과 | `RESULT=mismatch` | `RESULT=match` |

`ciGate` 는 inventory 에선 후보 최상위 필드이지만, 분석 출력은 원래 `checks` 를 `pr` 아래에 두고 있어서 그 구조를 유지하고 바로 옆에 넣었습니다.

원본: [before/probe.txt](https://github.com/Mineru98/samsara/blob/main/.issue/193/evidence/before/probe.txt) · [after/probe.txt](https://github.com/Mineru98/samsara/blob/main/.issue/193/evidence/after/probe.txt) · [after/probe.mjs](https://github.com/Mineru98/samsara/blob/main/.issue/193/evidence/after/probe.mjs) · [after/bundle-check.txt](https://github.com/Mineru98/samsara/blob/main/.issue/193/evidence/after/bundle-check.txt)

## 변경 파일

- `agents/shikamaru-merge-analyst.md`: 출력 형식의 `pr` 줄을 고쳤고, 판단 원칙에 CI 판정 규칙 1줄을 추가했습니다.
- `agents/shikamaru-merge-analyst.toml`: 같은 변경을 넣었습니다. 두 파일의 diff 는 같습니다.

## 검증

- `node scripts/build-phase-capability-bundle.mjs --check` 통과 (closure 43/43, bundle 3 copies match).
- TOML 파싱 확인(python `tomllib`).
- 옛 형식 문자열 `pass|fail|pending|none"` 이 저장소 다른 곳에 남아 있지 않은 것을 확인했습니다.
- 코드 리뷰(issue-review) 1회: critical 0 / high 0 / medium 0 / low 1. ocr 은 `.md` 를 리뷰 대상에서 빼서(지원 안 하는 확장자) `.toml` 만 정식 리뷰했고, 리뷰어가 `.md` diff 가 같다는 것도 확인했습니다.

## 남은 이슈

- (리뷰 low) 새 규칙은 `ciGate` 가 `ask` 나 `null` 이면 `merge` 추천을 막습니다. 그런데 `ask` 는 호출자가 사용자에게 물어 "CI 없음" 답을 받으면 merge 할 수 있습니다. 그 답 뒤에 호출자가 분석 결과를 뒤집어도 되는지가 정의에 적혀 있지 않습니다. PR 이 없는 워크트리(`ciGate: null`)도 같은 규칙에 걸립니다. 지금은 보수적으로 막는 쪽이라 그대로 두었습니다.
