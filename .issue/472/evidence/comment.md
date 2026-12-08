## 작업 요약

`issue-create.mjs create` 가 Parent 선언(`--parent <번호>`·`--no-parent`) 없이는 이슈를 만들지 않도록 막았습니다. 본문 선행·후행은 생성 뒤 Blocked by·Blocking 으로 연결하고, 되읽어서 확인합니다.
등록 전에 Parent 가 열린 이슈인지, 교착·순환이 없는지, gh 가 관계를 지원하는지 검사합니다. 연결에 실패하면 이슈를 다시 만들지 않고 `RELATIONS=incomplete`·exit 3 으로 끝냅니다. 빠진 관계는 새 `link` 명령으로 채웁니다.

## 변경 전후

| 항목 | 전 | 후 |
| --- | --- | --- |
| Parent 선언 없는 `create --dry-run` | exit 0 (통과) | **exit 2** (막음) |
| 본문 선행 → GitHub Blocked by | 등록 안 함 | **생성 뒤 연결 + 되읽기** (`RELATIONS=ok`) |
| 선행이 Parent 와 같음(교착) | 검사 없음 | **exit 2**, 등록 안 함 |
| `issue-create.mjs link <번호>` | 알 수 없는 명령 (exit 2) | **빠진 관계만 연결, 재실행 멱등** |

실제 GitHub 에 시험 이슈 [#484](https://github.com/Mineru98/samsara/issues/484)·[#485](https://github.com/Mineru98/samsara/issues/485) 를 등록해 확인했고, 확인 뒤 두 이슈를 닫았습니다.

- `create`(선행 #484) → `관계 연결: Blocked by #484`, `RELATIONS=ok`
- `link 484 --parent 485` → `관계 연결: Parent #485`. 재실행하면 연결 없이 `RELATIONS=ok`
- 되읽기: #484 `{"blocking":[485],"parent":485}`, #485 `{"blockedBy":[484],"subIssues":[484]}`

측정 원본: `.issue/472/evidence/before/relations.txt`, `.issue/472/evidence/after/relations.txt`

## 변경 파일

- `skills/issue-create/scripts/issue-create.mjs` — `--parent`·`--no-parent`·`--no-dependencies`, 등록 전 관계 검사, 생성 뒤 연결·되읽기, `link` 명령
- `tools/shared/issue-tracker.mjs`(+ 생성 사본 4개) — `issueLink`(`gh issue edit --parent/--add-blocked-by/--add-blocking`)
- `skills/{issue-start,issue-end,issue-merge}/contracts/issue-phase-capability-bundle-v1.json` — 사본 해시 재생성
- `skills/issue-plan/scripts/issue-plan-register.mjs` — `create` 호출에 `--no-parent`
- `skills/issue-create/SKILL.md`, `references/create-and-handoff.md`·`split-requests.md`·`label-audit.md` — 분할 때 Parent·선후 관계를 정해 초안에 보여 주는 절차와 `관계 등록` 절
- 테스트: `issue-create.test.mjs`(#472 7건 추가), `issue-plan-register.test.mjs`(가짜 gh 관계 지원), `scripts/attribution.test.mjs`·`external-calls.test.mjs`(새 필수 플래그)

## 검증

- `node --test scripts/*.test.mjs tools/shared/*.test.mjs tools/issue-ontology/*.test.mjs skills/*/scripts/*.test.mjs` — 1504개 중 새 필수 플래그를 반영하지 않은 기존 호출 2건을 고친 뒤 모두 통과. 그 뒤 추가한 issue-create 테스트 92개도 통과
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check` 통과
- `node scripts/verify-distribution.mjs` — pass 12 / fail 0 / not-run 2 (마켓플레이스 실제 설치·다른 OS 는 이 기계에서 돌릴 수 없음)
- 코드 리뷰(issue-review): critical 0 / high 0 / medium 1 / low 0. 1차 리뷰의 medium(`link` 순환 검사가 이슈 자신의 Blocked by 를 따라가지 않음)은 `de4866ef` 에서 고치고 재리뷰를 받았습니다

## 남은 이슈

- (리뷰 medium) `issue-plan-register.mjs` 는 `create` 가 exit 3(`RELATIONS=incomplete`)으로 끝날 때 출력된 `ISSUE_NUMBER` 를 버리고 `uncertain` 으로 기록합니다. 그래서 다시 실행하면 수동 조정을 요구하고, 그 이슈를 선행으로 둔 이슈는 막힙니다. issue-plan 이 번호를 저장하고 `link` 로 보정하게 하는 일은 후속으로 남깁니다.
- `node scripts/platform-table.mjs --check` 는 main 에서도 실패합니다(`docs/platforms.md` 측정값이 낡음). 이번 변경과는 무관합니다.
