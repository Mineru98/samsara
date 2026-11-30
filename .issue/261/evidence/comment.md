## 작업 요약

설치된 플러그인에서 ontology guard 가 실제로 검사하게 했습니다. 검증기를 쓸 수 없으면 이제 통과가 아니라 막힘(fail-closed)입니다. `ajv` 의존을 없애고 네 action 스키마가 쓰는 키워드만 해석하는 검증기를 `validate.mjs` 에 두었기 때문에, 플러그인 캐시와 새 워크트리에서 설치 단계 없이 그대로 돕니다. 결정은 [ADR-018](https://github.com/Mineru98/samsara/blob/dc30dc5c8216db0da10f2ddba0702af4f83e59de/docs/architecture/0.4.0/adr/ADR-018-ontology-guard-fail-closed.md) 에 적었습니다.

## 변경 전후

화면이 없는 변경이라 캡처 대신 텍스트 증거를 남겼습니다. 같은 probe([guard-probe.mjs](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/261/evidence/guard-probe.mjs))를 전후에 돌렸습니다. probe 는 git 이 추적하는 `skills/`·`tools/` 만 복사해 플러그인 캐시와 같은 구성을 만들고(`node_modules` 없음, `ajv` resolve 불가), 무관한 cwd 와 플러그인 루트 cwd 에서 start·merge guard 를 부릅니다.

| 경우 | 전 | 후 |
| --- | --- | --- |
| 닫힌 이슈 착수 | `ok:true` (skipped) | `ok:false` |
| 선행 이슈 미완료 착수 | `ok:true` (skipped) | `ok:false` |
| 증거 없는 merge | `ok:true` (skipped) | `ok:false` |
| 정상 착수·merge | `ok:true` (skipped, 검사 안 함) | `ok:true` (검사함) |
| 새 워크트리 `ontology.test.mjs` | 7건 중 3건 실패 (`Ajv를 불러오지 못했습니다`) | 10건 모두 통과 |
| 전체 `*.test.mjs` | 212건 중 209건 통과 | 215건 모두 통과 |

원본: [before/guard-probe.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/261/evidence/before/guard-probe.txt), [after/guard-probe.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/261/evidence/after/guard-probe.txt), [before/baseline-tests.tap](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/261/evidence/before/baseline-tests.tap), [after/full-tests.tap](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/261/evidence/after/full-tests.tap).

## 핵심 발견

설치본의 실패 원인은 `ajv` 만이 아니었습니다. 어댑터가 island(`tools/issue-ontology`)를 스크립트 위치가 아니라 `process.cwd()` 에서 찾았습니다. 사용자 저장소에서 실행하면 `ajv` 이전에 island 를 못 찾아 `island missing` 으로 건너뛰었습니다. 설치된 v0.3.15 캐시를 그대로 probe 에 넣어 재현했습니다(before 파일 두 번째 블록). 이제 island 는 `<plugin>/skills/<skill>/scripts/../../../tools/issue-ontology` 로 찾고, `ISSUE_ONTOLOGY_ROOT` 덮어쓰기는 유지합니다.

## 변경 파일

- `tools/issue-ontology/validate.mjs`. `ajv` import 를 지우고 `type`·`const`·`required`·`properties`·`additionalProperties:false`·`allOf`·`if/then` 만 해석합니다. 다른 키워드나 모르는 `type` 은 스키마 오류로 막습니다.
- `tools/issue-ontology/package.json`, `package-lock.json`. `ajv` 의존을 지웠습니다. `version` 은 issue-version 이 읽으므로 남겼습니다.
- `skills/{issue-create,issue-start,issue-end,issue-merge}/scripts/issue-ontology.mjs`. 스크립트 기준 island, 검증기를 못 쓰면 `ok:false`. 4사본은 같은 내용입니다.
- `skills/issue-end/scripts/issue-end.mjs`. `ontology-guard` 와 `issue-end.pr` phase 의 건너뛰기를 지우고 guard 함수 하나로 합쳤습니다. `--skip-ok` 와 `ONTOLOGY_SKIPPED=1` 은 없어졌습니다. 증거 규칙은 issue-merge 와 같게 맞췄습니다(before·after 둘 다, 또는 둘 다 없고 `comment.md`).
- `tools/issue-ontology/ontology.test.mjs`. skip 을 기대하던 테스트를 막힘 기대로 바꿨고 3건을 추가했습니다.
- `skills/issue-end/references/report-and-pr.md`. PR 직전 guard 설명이 "island 가 없으면 skip" 으로 남아 있어 fail-closed 동작과 증거 규칙에 맞게 고쳤습니다.
- `skills/*/contracts/issue-phase-capability-bundle-v1.json`. 바뀐 스크립트에 맞춰 closure 를 다시 만들었습니다.
- `docs/architecture/0.4.0/adr/ADR-018-ontology-guard-fail-closed.md`. #194 의 `11-adr.md` 가 아직 main 에 없어서 충돌을 피하려고 별도 파일로 두었습니다.

## 완료 기준 대조

| 완료 기준 | 결과 | 근거 |
| --- | --- | --- |
| `ajv` 를 지운 환경에서 착수·merge guard 가 `ok:true` 로 통과하지 않는 테스트 | 충족 | `start and merge guards validate inside a plugin cache copy without ajv`, `... fail closed when the validator cannot be used` |
| 플러그인 캐시 형태에서 guard 가 실제로 검증 | 충족 | after/guard-probe.txt, 위 테스트가 `ajv` resolve 불가를 먼저 확인 |
| 새 워크트리에서 ontology 테스트 통과 | 충족 | 이 워크트리에 `node_modules` 없이 10/10. 설치 단계가 필요 없어졌습니다 |
| 기존 테스트, `check-shared.sh`, 번들 `--check` 통과 | 충족 | 215/215, [after/checks.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/261/evidence/after/checks.txt) |

## 검증

- 테스트가 동작을 잡는지 변이로 확인했습니다. guard 를 다시 통과로 되돌리면 2건, island 를 cwd 기준으로 되돌리면 2건, end 증거 규칙을 옛 규칙으로 되돌리면 1건이 실패합니다.
- 코드 리뷰(`issue-review`, 구현과 분리된 에이전트) 2회. 1차의 high 1건(문서 이슈 PR 이 end guard 에 막힘)과 low 2건(`type: "constructor"` 가 통과, create guard 테스트 누락)을 `dc30dc5` 에서 고쳤습니다. 2차는 critical 0 / high 0 / medium 1 / low 4 입니다. 그 뒤 `4be80dd` 는 문서(`.md`) 한 개만 바꿨고 ocr 기준 리뷰 대상 파일이 0개라, 2차 결과를 그 커밋 기준으로 다시 기록했습니다.

## 남은 이슈

이 이슈의 완료 기준과는 무관합니다.

- `issue-end context` 의 `evidenceComplete`(`issue-end.mjs:150`)는 아직 before·after 를 둘 다 요구합니다. 문서 이슈는 guard 는 통과하지만 재캡처 흐름으로 안내됩니다. 원래부터 있던 동작입니다.
- issue-end 는 `/comment.md` 로 끝나는 파일만, issue-merge 는 `comment.md` 로 끝나는 파일을 리포트로 셉니다. 같은 판정식이 두 스크립트에 따로 있습니다.
- 새 해석기는 값이 `undefined` 인 속성을 있는 것으로 봐서 Ajv 보다 엄격합니다. 호출부가 JSON 직렬화 가능한 사실만 넘기므로 지금은 차이가 없습니다.
- end guard 테스트는 HOME 을 격리하지 않아, 개발자 설정의 provider 가 jira 면 결과가 달라질 수 있습니다.
- `issue-end.pr` phase 경로를 직접 부르는 테스트는 없습니다. CLI `ontology-guard` 와 같은 함수를 쓰므로 CLI 테스트가 간접으로 지킵니다.
