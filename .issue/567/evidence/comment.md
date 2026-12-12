## 작업 요약

- 테스트와 워크트리 벤치마크는 실제 Herdr를 호출하지 않습니다. 일반 `issue-start`의 workspace 자동 열기는 그대로입니다.
- Git 워크트리 정리에 성공하면 저장소와 체크아웃 경로가 일치하는 연결 workspace를 찾습니다. 일치하는 항목이 하나 있고 ID가 안전하면 `herdr workspace close <id>`를 표준 오류로 안내합니다. workspace를 닫거나 pane 상태를 조회하지 않습니다.
- [Dots 지적과 사용자 결정](https://github.com/Mineru98/samsara/issues/567#issuecomment-7615613046)에 따라 자동 종료를 제거했습니다. 이전 방식은 pane 상태 조회 뒤 시작된 작업을 종료할 수 있었습니다.

## 변경 전후

- [수정 전](before/manual-close-hint.txt). 새 정리 회귀가 이전 구현의 pane 조회와 잘못된 안내 동작을 잡았습니다.
- [수정 후](after/manual-close-hint.txt). 실제 임시 Git 워크트리와 Herdr stub으로 정리 후 수동 안내와 종료 요청 없음을 확인했습니다. Git 제거에 실패하거나 일치하는 workspace가 없으면 안내하지 않습니다.
- [초기 테스트 격리 증거](after/test-herdr.txt)와 [이전 Dots 보정 결과](after/dots-pane-cleanup.txt)는 이력으로 남겼습니다. 현재 동작은 수동 종료 안내 기록을 따릅니다.

## 검증

- Git 경로 환경 변수를 해제한 일반 셸에서 `sh scripts/release-check.sh`가 통과했습니다.
- 검증 중 실제 Herdr 서버는 `workspace list`로만 조회했습니다. 테스트가 만든 workspace는 없었고 최종 조회에 임시 체크아웃 workspace도 없었습니다.
- macOS와 Windows에서는 이번 검사를 실행하지 않았습니다.
