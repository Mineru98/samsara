## 작업 요약

GraphQL 조회가 제한돼도 `overview`, `candidates`의 이슈 목록과 착수 게이트는 #545의 REST 폴백으로 확인 가능한 정보를 반환합니다. `overview`는 표시할 PR의 CI만 읽습니다. CI 조회에 실패하면 `unknown`으로 표시합니다.

## 변경 전후

GraphQL 거부를 주입하고 REST GET은 실제 GitHub에 보냈습니다. `candidates`의 첫 PR 목록만 고정 입력으로 제공했습니다.

| 동작 | 변경 전 | 변경 후 |
| --- | --- | --- |
| `gate 535` | 종료 코드 2, `unverified` | 닫힌 선행 이슈 #504 확인, 종료 코드 0, `ready` |
| `overview 535` | 선행 PR 상태 `unknown` | 선행 PR #545 `MERGED`. 확인하지 못한 CI는 `unknown` |
| `candidates` | 종료 코드 2, `GH_QUERY_FAILED` | 닫힌 이슈를 `EXCLUDE`로 분류, 종료 코드 0 |

화면을 바꾸지 않았습니다. 전후 CLI 출력과 실제 REST 요청 경로를 `before/rest-smoke.txt`와 `after/rest-smoke.txt`에 남겼습니다.

## 검증

- GraphQL 거부, REST 페이지 실패, 이슈와 PR 번호 구분을 포함한 집중 회귀 20건 통과. 제외할 PR만 있으면 상세 조회에 실패하도록 설정해도 종료 코드 0과 `EXCLUDE`를 반환합니다.
- REST가 닫힌 부모를 확인하면 이후 관계 조회가 실패해도 착수를 막습니다. 다른 저장소의 같은 번호를 가진 부모도 차단합니다.
- Linux aarch64 전체 회귀 2,788건 중 2,786건 통과, 실패 0건. `pwsh` 미설치로 2건을 건너뛰었습니다. 배포 검사는 12개 통과, 2개 미실행(T40), 실패 0개입니다.
- 공유 사본, capability bundle, 플랫폼 표의 일치 검사 통과.

## 남은 이슈

후보 PR 목록과 개별 PR의 CI는 GraphQL로 조회합니다. 이 변경은 후보의 이슈 목록, `overview`의 PR 목록, 착수 게이트에 한정합니다.
