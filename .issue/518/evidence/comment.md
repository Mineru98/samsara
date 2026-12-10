## 작업 요약

gate 기록이 이제 판정 대상(origin 저장소와 실제로 조회한 트래커)을 담습니다. hook은 현재 origin과 트래커 설정이 가리키는 대상과 같은 `ready` 기록만 적용합니다. 다른 대상의 판정, 대상을 확인할 수 없는 경우, 대상이 없는 이전 형식(schemaVersion 1) 기록에는 다시 판정하라고 안내하고 편집을 막습니다.

## 변경 전후

화면 변경이 없는 hook·CLI 로직이라 캡처 대신 같은 재현 스크립트를 수정 전후 코드에서 실행했습니다. 임시 Git 저장소(origin `acme/app`)와 모의 gh만 썼고, 실제 GitHub에는 요청하지 않았습니다.

| 상황 | 전 | 후 |
| --- | ---: | ---: |
| `gate 42 --repo other/app` 결과 | `GATE=ready`, 기록 남음 | `GATE=ready`, 기록 안 남음 |
| 그 뒤 편집 hook | allow | **deny** |
| 식별자 없는 schemaVersion 1 `ready` 기록 | allow | **deny** |

원본은 [before/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/518/evidence/before/repro.txt), [after/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/518/evidence/after/repro.txt)입니다. 재현 스크립트는 [repro-518.mjs](https://github.com/Mineru98/samsara/blob/main/.issue/518/evidence/repro-518.mjs)입니다.

## 변경 파일

- `tools/shared/issue-gate-contract.mjs`: 기록 형식 2에 `target { code, tracker }`를 더했습니다. origin URL 정규화(`codeIdentity`), 조회한 이슈 URL로 트래커를 식별하는 `issueTrackerId`, Jira 설정 식별, 대상 비교 함수를 넣었습니다. `ready`는 두 식별이 모두 있어야 유효합니다.
- `tools/shared/issue-tracker.mjs`: `gateTarget(root)`가 origin 설정값과 provider 설정(읽기 전용)으로 현재 대상을 계산합니다. `provider.github.repo`가 코드 저장소와 다르면 트래커를 확인 불가로 둡니다.
- `tools/shared/issue-relations.mjs`: `evaluateGate`가 조회한 트래커를 돌려줍니다. `targetGate`는 다른 대상의 `ready`는 기록하지 않고, `ready`가 아닌 판정은 대상이 달라도 기록해 이전 `ready`를 무효로 만듭니다.
- `skills/issue-start/scripts/issue-start.mjs`: `gate`·`fetch`·`worktree`의 기록 경로가 대상을 대조하고, 기록하지 않으면 사유를 출력합니다.
- `hooks/start-gate.mjs`: `ready`이면서 현재 대상과 같은 기록만 통과시킵니다.
- 테스트: `tools/shared/issue-relations.test.mjs`에 회귀 테스트를 더했습니다. GitHub·Jira 식별, origin·provider·Jira 프로젝트 변경, 식별 실패, v1 기록, 실제 CLI 재판정, 연결된 워크트리 공유를 다룹니다. hook 테스트 fixture는 형식 2 기록과 origin을 쓰고, HOME을 격리합니다.
- `docs/security.md`: hook 판정 설명에 대상 식별을 한 문장 더했습니다. `docs/platforms.md`·capability bundle·스킬별 공유 모듈 사본은 생성기로 다시 만들었습니다.

## 검증

- RED → GREEN: 새 회귀 테스트가 구현 전에는 실패했고, 구현 후에는 관련 테스트 622건이 모두 통과합니다.
- 전체 `*.test.mjs` 92개 파일 2564건 중 2562건 통과, 실패 0, skip 2(pwsh 없음). `docs/platforms.md` 생성기 실행 결과입니다.
- `scripts/build-shared-modules.mjs`, `scripts/build-phase-capability-bundle.mjs --check`, `scripts/platform-table.mjs --check` 통과.
- 코드 리뷰(ocr delegation, 별도 서브에이전트) 2회. 1회차 high 1·medium 3을 고쳤고, 2회차 결과는 critical 0 / high 0 / medium 0 / low 3입니다.

## 남은 이슈

- 코드 저장소와 다른 이슈 저장소(fork의 upstream, `provider.github.repo`, `gh repo set-default`)와 SSH 호스트 별칭 origin은 지금은 편집 허용에 쓰이지 않습니다. 신뢰 연결 설정은 [#536](https://github.com/Mineru98/samsara/issues/536)에서 다룹니다.
- 리뷰 low 3건은 [#542](https://github.com/Mineru98/samsara/issues/542)로 옮겼습니다. 기록하지 않은 `ready`도 CLI가 `GATE=ready`로 출력하는 점, hook의 대상 식별 git 호출에 hook의 시간 예산을 적용하지 않은 점, 다른 대상 blocked 판정의 끝단 CLI 테스트가 없는 점입니다.
