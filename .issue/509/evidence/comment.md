## 변경 요약

#509의 단독 설치 검증을 부분 증거로 남깁니다. 제품 코드는 변경하지 않았습니다.

## 검증

- 기준 커밋 `96329913`의 `issue-create`, `issue-start`, `issue-end`, `issue-merge`를 각각 별도로 설치했습니다. Codex 0.175.0은 각 스킬을 발견하고 해당 스킬을 지정한 부모 턴을 수락했습니다. 네 부모 턴 모두 격리 환경 안의 모의 서버와 한 번씩 요청·응답을 주고받고 종료했습니다. 외부 모델이나 실제 인증은 사용하지 않았습니다.
- [스킬별 오프라인 관찰 기록](https://github.com/Mineru98/samsara/blob/main/.issue/509/evidence/after/offline-codex.jsonl)에는 모의 응답을 실제 자식 결과로 집계하지 않았습니다.
- [`sh scripts/release-check.sh` 결과](https://github.com/Mineru98/samsara/blob/main/.issue/509/evidence/after/release-check.txt)는 `RELEASE_CHECK=pass`입니다. 테스트 2,586개 중 2,584개가 통과했고 2개를 건너뛰었습니다. 실패는 없습니다.

## 남은 이슈

기준 커밋에는 비교할 #509 실행 기록이 없었습니다. 이번 네 부모 턴도 실제 제품 단계 수행까지 확인한 것은 아닙니다. 대상은 스킬별 호출 6건(Neji 4건, Shikamaru와 Itachi 각 1건)입니다. 여섯 자식 역할의 실제 호출·원본 지침 수신·과제 결과는 **격리 조건 미충족(#510 sandbox 인증 파일 읽기 차단 실패)으로 미검증**입니다. [#510의 격리 검사](https://github.com/Mineru98/samsara/issues/510#issuecomment-7604955475)에서 읽을 수 있었던 것은 가짜 인증 파일입니다. 실제 인증 파일을 읽거나 복사하지 않았습니다. Yamato resolver의 실제 실행도 이 기록으로 입증하지 않습니다.
