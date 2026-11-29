## 작업 요약

CI 없는 저장소는 `<repo>/.issue/settings.json` 의 `merge.noCi: true` 로 기록해 두면 issue-merge 가 check 0개 PR 을 "검사 없음"(`ciGate: no-checks`)으로 판정하고 후보에 남깁니다. 설정이 없으면(기본값 `null`) `ask` 로 한 번 묻고 저장 여부를 함께 고르게 합니다. 실패·취소·시간 초과·진행 중 check 와 조회 실패는 설정과 무관하게 `hold` 입니다.

## 변경 전후

화면이 없는 스크립트 변경이라 이미지 대신 같은 프로브를 전후로 돌린 출력을 남깁니다. 가짜 gh 로 네 경우를 흉내 냈습니다.

| 경우 | 전 `prChecks` | 후 `prChecks` | 후 `ciGate` (noCi=true / false / null) |
| --- | --- | --- | --- |
| check 0개 | none | none | **no-checks** / hold / **ask** |
| 실패한 check | fail | fail | hold / hold / hold |
| TIMED_OUT check | **pass** | **fail** | hold / hold / hold |
| gh 조회 오류 | **none** | **null** | hold / hold / hold |

변경 전에는 조회 오류도 `none` 이라 "check 0개" 와 섞였고, `state` 만 보던 탓에 TIMED_OUT·CANCELLED 가 `pass` 로 셌습니다. 지금은 gh 가 묶어 주는 `bucket` 필드로 판정합니다.

원본: [before/probe.txt](https://github.com/Mineru98/samsara/blob/main/.issue/186/evidence/before/probe.txt) · [after/probe.txt](https://github.com/Mineru98/samsara/blob/main/.issue/186/evidence/after/probe.txt) · [after/probe.mjs](https://github.com/Mineru98/samsara/blob/main/.issue/186/evidence/after/probe.mjs) · [after/tests.txt](https://github.com/Mineru98/samsara/blob/main/.issue/186/evidence/after/tests.txt)

## 변경 파일

- `skills/issue-merge/scripts/issue-merge-ci.mjs` 는 새 파일입니다. `ciGate` 판정 표, `merge.noCi` 읽기, `ci [--set none|present]` 서브커맨드를 담습니다.
- `skills/issue-merge/scripts/issue-merge.mjs` 는 inventory 출력에 최상위 `noCi` 와 후보별 `ciGate` 를 싣고 `ci` 를 연결합니다.
- `skills/*/scripts/issue-tracker.mjs` 4개 공용 사본에서 `prChecks` 가 "no checks reported" 만 `none` 으로 보고 `bucket` 으로 판정합니다.
- `skills/issue-merge/references/inventory.md` 에 `CI 판정` 절과 check 0개 질문 블록(4지선다)을 넣었습니다. `SKILL.md`, `merge-plan.md`, `verify-and-close.md` 의 CI 규칙도 `ciGate` 를 가리킵니다.
- `contracts/issue-phase-capability-bundle-v1.json` 3개 사본은 스크립트 바이트가 바뀌어 다시 생성했습니다.

## 검증

- `node --test skills/*/scripts/*.test.mjs scripts/*.test.mjs` 151/151 통과. 새 `issue-merge-ci.test.mjs` 5건은 실제 inventory 를 가짜 gh 로 돌려 판정합니다.
- `prChecks` 수정을 되돌리면 새 테스트가 실패하는 것을 확인했습니다.
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check` 통과.
- 실제 gh 2.102.0 확인. 이 저장소 PR #188 은 `none` 이고 noCi=true 일 때 `no-checks` 입니다. 없는 PR 은 `null` 이고 `hold` 입니다.
- 코드 리뷰(issue-review) 3회. 1차 high 1건(state 기반 판정 누락)을 고쳤고, 최종 critical 0 / high 0 / medium 0 / low 0 입니다.

## 남은 이슈

- 분석 에이전트 정의(`agents/shikamaru-merge-analyst.*`)의 출력 형식에 `ciGate` 와 `checks: null` 이 아직 없습니다. 후속 이슈 #193 으로 등록했습니다.
- `merge` 서브커맨드는 CI 를 다시 검사하지 않습니다. 스크립트는 사실만 모으고 판정은 SKILL 흐름이 맡는 기존 설계를 따랐습니다.
- #184·#185 도 `skills/issue-merge` 를 고칩니다. 능력 번들 JSON 3개는 해시라 merge 순서에 따라 다시 생성해야 합니다.
