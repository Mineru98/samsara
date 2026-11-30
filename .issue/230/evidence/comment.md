## 작업 요약

오케스트레이터가 승인 없이 실행하는 phase 효과 중 원격을 바꾸는 것은 이제 `remote-idempotent` 로 따로 분류됩니다. 로컬 효과와 구분해서 다룰 수 있습니다.
자동 정리는 `cleanup --dry-run` 판정이 정리 대상 워크트리 경로와 현재 HEAD 에 맞을 때만 승인 없이 나옵니다. 다른 워크트리나 이전 HEAD 의 판정이면 `approval-required` 로 돌아갑니다.
코드 리뷰에서 자동 정리도 원격 작업 브랜치를 지울 수 있다는 지적(high)이 나왔습니다. 그래서 자동 정리 역시 `remote-idempotent` 로 분류했습니다.

## 변경 내용

- 분류 집합에 `remote-idempotent` 를 추가했습니다. 대상은 `issue-phase-contract.mjs` 와 `phase-protocol-v1.json`, `phase-envelope-v1.schema.json`, `capability-bundle-v1.schema.json` 이며, start·end·merge 세 사본에 같은 바이트로 반영했습니다.
- `issue-merge-phase.mjs` 에서 승인 없는 해소 push 와 자동 정리를 `remote-idempotent` 로 냅니다.
- `cleanupAuto` 를 boolean 에서 `{ auto, worktree, headSha }` 객체로 바꿨습니다. phase 는 경로와 실제 HEAD 를 대조하고, 읽지 못하면 승인으로 돌립니다.
- `cleanup --dry-run` 출력에 `headSha` 를 추가했습니다. HEAD 를 읽지 못하면 `auto: false` 입니다.
- `issue-merge-phase-api-v1.json` 의 `cleanupAuto` 스키마를 바꾸고, `$comment` 에 로컬·원격 분류 기준을 적었습니다.
- 번들의 resolve-review·close-cleanup 효과 선언을 갱신하고 재생성했습니다. `skills/issue-merge/SKILL.md` 설명도 맞췄습니다.

## 변경 전후

같은 스크립트(`.issue/230/evidence/phase-probe.mjs`)로 임시 저장소와 워크트리 두 개를 만들고 phase 요청을 실제로 실행했습니다.

| 요청 | 전 | 후 |
| --- | --- | --- |
| critic PASS 자동 해소 push | `local-idempotent` | **`remote-idempotent`** |
| `cleanupAuto: true` (대상 정보 없음) | 승인 없이 정리 제안 | **요청 거부 (exit 2)** |
| 다른 워크트리의 dry-run 판정 | 표현 불가 (boolean 만 받음) | **`CLEANUP_APPROVAL_REQUIRED`** |
| 같은 워크트리, 이전 HEAD 의 판정 | 표현 불가 | **`CLEANUP_APPROVAL_REQUIRED`** |
| 경로·HEAD 가 맞는 판정 | 표현 불가 | 승인 없이 정리 제안 (`remote-idempotent`) |
| `cleanup --dry-run` 출력 | `headSha` 없음 | **`headSha` 포함** |

원본은 `.issue/230/evidence/before/phase-probe.txt` 와 `.issue/230/evidence/after/phase-probe.txt` 입니다. UI 변경이 없어 화면 캡처는 생략했습니다.

## 검증

- `node --test` 를 issue-merge·issue-start·issue-end·scripts·tools/issue-ontology 테스트에 돌렸습니다. 결과는 118 통과, 0 실패입니다(`.issue/230/evidence/after/tests.txt`).
- `node scripts/build-phase-capability-bundle.mjs --check` 결과는 closure 43/43 일치, 번들 3개 사본 일치, exit 0 입니다(`.issue/230/evidence/after/bundle-check.txt`).
- 새 테스트는 세 가지입니다. 다른 워크트리 판정과 다른 HEAD 판정은 자동 정리가 되지 않고, boolean `cleanupAuto` 는 거부됩니다.
- 코드 리뷰는 두 번 돌렸습니다. 1차는 high 1건(자동 정리의 원격 브랜치 삭제)이었고 수정했습니다. 2차는 critical 0, high 0, medium 0, low 1 입니다(`.issue/230/evidence/review.json`).

## 완료 기준

- [x] 계약과 `issue-merge-phase.mjs` 의 효과 분류가 원격·로컬 변경을 구분한다
- [x] 다른 워크트리의 `cleanupAuto` 판정으로는 자동 정리가 나오지 않는 phase 테스트가 있다
- [x] 번들 해시(`node scripts/build-phase-capability-bundle.mjs --check`)가 통과한다

## 남은 이슈

- (low, 리뷰) `worktreeRemoved: true` 인 완료 응답 경로에서는 경로만 대조합니다. 이 경로에 다른 워크트리 판정을 넣는 테스트가 없습니다. 지금 코드는 승인으로 돌립니다.
- (완료 기준 밖) 정리 효과 요청의 `retainRemoteBranches: true` 는 아무도 읽지 않습니다. 실제 `cleanup` 은 원격 브랜치를 지울 수 있어 필드 이름과 동작이 어긋납니다. #230 이전부터 있던 필드라 후속 이슈 [#252](https://github.com/Mineru98/samsara/issues/252)로 남겼습니다. 위 low 지적도 같은 이슈에 넣었습니다.
- 호출자 영향: `cleanupAuto` 형식이 바뀌어 boolean 을 넘기던 호출자는 exit 2 를 받습니다. 0.4.0 미배포 계약이라 호환 경로는 두지 않았습니다.
