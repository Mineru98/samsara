## 작업 요약

`/issue-start #N --until pr|merge|release` 또는 저장소 설정 `flow.until` 로 어디까지 묻지 않고 진행할지 한 번만 정합니다.
정한 값은 이슈마다 `<git-common-dir>/samsara/flows/<번호>.json` 에 승인 근거로 남고, `issue-end` 와 `issue-merge` 가 이 기록을 읽습니다.
옵션과 설정이 모두 없으면 기존 질문 흐름 그대로입니다. UI 변경이 없어 이미지 대신 CLI 출력으로 비교합니다.

## 변경 전후

| 입력 | 전 | 후 |
| --- | --- | --- |
| 옵션·설정 없음 | 명령 없음 | 정한 범위 없음(단계마다 질문) |
| `--until merge` | 명령 없음 | `merge`, 근거 `option` |
| `--until deploy` | 명령 없음 | 허용값을 알리고 거절(exit 1) |
| 설정 `pr` | 명령 없음 | `pr`, 근거 `repo` |
| 설정 `pr` + `--until release` | 명령 없음 | `release`, 근거 `option` |
| 설정 `release` | 명령 없음 | 이유와 함께 거절(exit 1) |
| `approve --flow` | 받지 않는 옵션 | 기록이 merge 를 포함한 이슈의 PR 만 승인 |

원본: `.issue/618/evidence/before.txt`, `.issue/618/evidence/after.txt`, 재현 스크립트 `.issue/618/evidence/probe.sh`

## 완료 기준별 확인

| 완료 기준 | 구현 | 확인 방법 |
| --- | --- | --- |
| `--until pr` 은 질문 없이 PR 까지 | issue-start 13단계, issue-end 9·10·11단계 규칙 | 문서 대조와 독립 리뷰. 실제 실행은 하지 않음 |
| `--until merge` 는 merge·검증·close·정리까지 | issue-merge 3·6·8단계 규칙, `approve --flow` | 승인·merge·close 는 테스트, 전체 흐름은 문서 대조 |
| `--until release` 는 `issue-version` 으로 | issue-merge 8단계 규칙 | 문서 대조. 실제 실행은 하지 않음 |
| 중단 조건마다 질문, 결과 보존 | `flow-until.md` 의 중단 조건 | 승인 거부는 테스트, 나머지는 문서 대조 |
| 옵션 우선, 잘못된 값은 시작 전 거절 | `flow --dry-run` 을 `fetch` 앞에서 실행 | 테스트와 CLI 출력 |
| 옵션·설정이 없으면 기존 흐름 | 기록이 없으면 `flow` 는 `null` | 테스트와 문서 대조 |
| 지정한 이슈 밖의 PR 은 merge 안 함 | `FLOW_NOT_APPROVED` 로 거부, 번호 없는 `/issue-merge` 는 질문 | 거부는 테스트, 번호 없는 호출은 문서 대조 |

## 변경 파일

- `tools/shared/issue-settings.mjs` — `flow.until` 스키마, 단계 값 검증·우선순위·기록 함수 (스킬별 사본은 생성기로 갱신)
- `skills/issue-start/scripts/issue-start.mjs` — `flow` 명령
- `skills/issue-end/scripts/issue-end.mjs`, `skills/issue-merge/scripts/issue-merge.mjs` — `flow` 출력, 이슈를 닫을 때 기록 정리
- `skills/issue-merge/scripts/issue-merge-guard.mjs` — `approve --flow` 와 승인 근거 기록
- `skills/issue-start/references/flow-until.md` — 묻지 않는 지점, merge 승인, 중단 조건, herdr tab 규칙의 정본
- issue-start·issue-end·issue-merge·herdr-orch 스킬 문서, `docs/configuration.md`, ADR-019

## 검증

- 관련 테스트 611개 통과: 커밋 `1613286e` 의 코드(flow·설정·승인·scheduler·herdr-orch 등)
- 그 뒤 `approve --flow` 변경을 포함한 관련 테스트 226개 통과: 커밋 `c1cf5028` 의 코드
- 그 뒤 커밋 `f4826c8e`·`50238779` 는 스킬 문서와 bundle 만 바꿨다. `f4826c8e` 에서 #618 테스트 8개, 최종 커밋 `50238779` 에서 공유 모듈·capability bundle·SKILL.md 크기 검사 14개 통과
- 전체 `scripts/release-check.sh` 는 첫 구현 커밋 `3d1a01a0` 직전의 staged 코드로 한 번 돌렸다. 실패는 `platform-table`(테스트 파일 수 표기) 하나이고 릴리즈 PR 에서 갱신한다. 이 검사의 배포본 항목은 당시 HEAD(변경 전)를 검사했다. 최종 코드로는 merge 단계에서 돌린다
- 독립 리뷰 6회. 앞 네 번의 지적 21건을 고쳤고, 다섯 번째의 2건은 문서 규칙으로 보완했다. 여섯 번째는 `f4826c8e` 뒤에 바뀐 부분만 봤고 critical 0 / high 0 / medium 1 / low 1 이다

## 남은 이슈

- medium: 교체 오케스트레이터가 정한 범위를 확인하지 못하는 때가 있다. 이슈를 닫으면 기록도 지우므로, `--until merge` 옵션만 쓴 배치에서 연 이슈가 모두 닫힌 뒤 오케스트레이터가 사라지면 볼 기록이 없다. 이때 교체 세션이 감시 tab 의 지시대로 릴리즈까지 갈 수 있다. 저장소 설정 `flow.until` 을 쓰면 이 문제가 없다
- low: herdr-orch 의 "감시 tab 은 배치를 중단할 때만 닫는다" 문장이 `pr`·`merge` 로 끝낼 때 닫으라는 새 규칙과 어긋난다. 정본은 `flow-until.md` 다
