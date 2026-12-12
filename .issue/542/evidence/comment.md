## 작업 요약

`gate`, `fetch`, `worktree`가 판정을 디스크에 썼는지 표준 오류의 `GATE_RECORDED=true|false`로 알립니다. `true`는 **기록했다**는 뜻이지 편집을 허용한다는 뜻이 아닙니다. hook이 대상 저장소를 찾을 때도 다른 Git 조회와 같은 4초 마감과 정리된 환경을 씁니다.

## 변경 전후

같은 로컬 이슈 데이터로 실제 CLI를 실행했습니다. 변경 전에도 저장소가 다르면 `exit 2`였습니다. 바뀐 점은 호출자가 판정 파일을 열지 않고도 기록 여부를 알 수 있다는 것입니다.

| 실행 | 변경 전 | 변경 후 |
| --- | --- | --- |
| `fetch 42 --dry-run` | `exit 0`, 파일 없음 | `exit 0`, `GATE_RECORDED=false`, 파일 없음 |
| `gate 42` | `exit 0`, `ready` 저장 | `exit 0`, `GATE_RECORDED=true`, `ready` 저장 |
| `gate 42 --repo x/y` (다른 저장소의 열린 이슈) | `exit 2`, `unverified` 저장 | `exit 2`, `GATE_RECORDED=true`, `unverified` 저장 |

별도 확인에서 같은 저장소의 `ready` 직후 다른 저장소의 닫힌 이슈를 조회했습니다. CLI가 `blocked`를 기록하고 `exit 2`로 끝났습니다. 그다음 `Edit`을 호출하자 hook이 `deny`를 반환했습니다. 대상이 다른 `worktree` 호출도 새 워크트리를 만들지 않았습니다.

[변경 전 CLI 기록](https://github.com/Mineru98/samsara/blob/main/.issue/542/evidence/before/cli.txt) · [변경 후 CLI 출력·저장값·hook 응답](https://github.com/Mineru98/samsara/blob/main/.issue/542/evidence/after/cli.txt)

## 검증

- `c36efdff`에서 #542 회귀 테스트 6건을 다시 실행해 모두 통과했습니다. Git 환경 격리, 지연된 대상 조회의 편집 거부, 앞선 조회가 쓴 시간을 공통 마감에서 빼는 동작을 확인했습니다. [회귀 테스트 출력](https://github.com/Mineru98/samsara/blob/main/.issue/542/evidence/after/relations.txt)
- 전체 검증 기록은 2,582건 통과, 실패 0건, PowerShell 미설치로 2건 건너뜀입니다. `RELEASE_CHECK=pass`입니다. [전체 검증 요약](https://github.com/Mineru98/samsara/blob/main/.issue/542/evidence/after/verification.txt)
- [공식 리뷰](https://github.com/Mineru98/samsara/blob/main/.issue/542/evidence/review.json)는 `c36efdff` 기준 29개 파일을 검토했고 지적은 없었습니다. CLI와 hook 변경이므로 화면 캡처 대신 실행 기록을 남겼습니다.
