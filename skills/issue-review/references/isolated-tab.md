# Linux 격리 탭 리뷰

운영자가 이 경로를 선택한 경우에만 기본 실행 명령 대신 다음 명령을 한 번 실행한다. `workspaceId`는 `HERDR_WORKSPACE_ID`와 같아야 한다. `HERDR_SOCKET_PATH`에는 같은 Herdr 서버의 Unix 소켓 절대 경로가 필요하다. 실행기는 탭을 만들기 전에 해당 워크스페이스의 탭 목록을 확인한다.

```bash
node <issue-review>/scripts/run-review.mjs --isolated-tab <절대-request.json> <게이트웨이의-절대-Unix-소켓> <모델> 3<"$REVIEW_KEY_FILE"
```

## 입력과 인증

- 운영자가 게이트웨이, 모델, 전용 bearer 파일을 지정한다. 저장소, preview, 모델 출력에서 가져오지 않는다. 기존 로그인 파일을 넘기지 않는다. 게이트웨이가 리뷰 자료를 어디로 보내는지 먼저 확인한다.
- 게이트웨이는 Unix 소켓에서 `POST /v1/chat/completions`를 받고 `choices[0].message.content`로 JSON 결과를 반환해야 한다. 소켓의 정규 절대 경로를 쓴다. 소켓과 상위 디렉터리는 root 또는 현재 사용자 소유여야 한다. 그룹이나 다른 사용자가 쓸 수 있는 상위 디렉터리에는 sticky bit가 필요하다. 소켓을 직접 담은 디렉터리는 현재 사용자만 접근할 수 있어야 한다.
- FD 3에는 현재 사용자만 접근할 수 있는 전용 일반 파일을 연다. 키는 RFC 6750 bearer 문자로 된 16~4096자 문자열이다. 키는 부모만 게이트웨이 요청에 붙인다.
- `input.rules`와 `input.diffs`에는 수집한 규칙과 diff를 각각 비어 있지 않은 문자열로 넣는다. 중개기는 대상 경로·규칙·diff·원본·지시를 보낸다. `input.context`에서는 `issueSummary` 문자열과 `acceptanceCriteria` 문자열 배열만 보낸다. 로컬 경로를 넣지 않는다. 배경이 없으면 빈 문자열과 빈 배열을 쓴다. 단일 `context` 문자열은 거부한다.
- bwrap 안에는 시스템 Node, 필요한 라이브러리, 리뷰 클라이언트, 예약에 속한 중개 소켓만 읽기 전용으로 보인다. 홈·저장소·호스트 네트워크·부모 환경은 상속하지 않는다. 탭은 본문 없는 `/review` 요청을 한 번만 보낼 수 있다. 모델·목적지·헤더·프롬프트를 정할 수 없다. 격리 대상은 리뷰 클라이언트다. 호스트의 Herdr, 시작 셸, 운영자가 지정한 게이트웨이는 신뢰 대상이다.

## 결과와 복구

- `completed`이면 `resultPath`가 원래 요청과 같은지 확인하고 완료 token으로 5절의 `record`를 실행한다. `finish-fallback`은 호출하지 않는다.
- `hold/isolated_tab_unavailable`은 시작 전 전제 실패다. `failed/isolated_tab_failed`는 종료를 확인했지만 채택할 결과가 없다는 뜻이다. `failed/result_reservation_lost`이면 예약 파일이 사라졌거나 바뀌었다. 경로를 재사용하지 않는다. 자동으로 독립 리뷰로 바꾸지 않는다.
- `hold/agent_exit_unconfirmed`이면 중개 소켓은 닫히지만 예약과 종료 표식 디렉터리는 남는다. `hold/isolated_tab_cleanup_pending`이면 생성 또는 정리를 확인하지 못했다. `recheckToken`과 확인된 `tabId`, `paneId`를 비공개로 보관한다. 부모가 응답 전에 종료됐다면 원래 워크트리의 비공개 `.issue/review-runner/active/tab-pending.json`에서 `recheckToken`을 읽는다.

같은 Herdr 서버와 워크스페이스에서 원래 요청으로 재확인한다. FD 3이나 모델 호출은 필요 없다.

```bash
node <issue-review>/scripts/run-review.mjs recheck-isolated-tab <절대-request.json> <recheckToken>
```

실행 중인 부모가 예약을 소유하면 `hold/launch_in_progress`를 반환한다. 결과가 이미 `ready`이면 소유권을 확인한 뒤 같은 `completed` 응답과 완료 token을 다시 반환한다. 그 token으로 `record` 또는 `discard-completed`를 진행한다.

아직 `ready`가 아니면 재확인은 소유한 탭만 닫는다. 생성 응답을 잃었으면 고유 라벨로 탭을 찾는다. 명령을 보내기 전이었다면 정리 후 `hold/isolated_tab_unavailable`을 반환한다. 종료 표식이 없거나 신호 종료이면 탭이 사라졌거나 실행이 시작됐다는 증거와 실행 잠금 해제를 함께 확인한다. 종료를 확인하면 늦은 출력을 채택하지 않고 `failed/isolated_tab_failed`를 반환한다. 재확인으로 예약을 해제해도 `resultPath`는 삭제하지 않는다. 다음 요청에는 새 경로를 쓴다. 종료나 소유권이 불명이면 예약을 직접 지우거나 새 리뷰를 띄우지 않는다.
