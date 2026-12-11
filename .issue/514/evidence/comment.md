## 작업 요약

#514의 격리 리뷰 탭을 명시적으로 선택할 수 있습니다. 기본 리뷰는 탭을 만들지 않습니다. 인증은 부모 실행기가 중개하고, 탭은 미리 정한 리뷰 한 건만 요청할 수 있습니다.

## 변경 전후

변경 전에는 탭 실행 경로가 없었습니다. 변경 후에는 정상 결과를 공통 실행기로 수집하며, 시작 실패와 종료 불명을 구분합니다. 응답이 유실돼도 다른 탭을 닫지 않고 기존 예약을 재확인합니다. 화면 모양이 아닌 프로세스 경계와 결과 수집이 대상이므로 화면 캡처 대신 합성 입력으로 실행 결과를 기록했습니다.

## 검증

- Linux aarch64에서 `sh scripts/release-check.sh` 통과. 2,609건 중 2,607건 통과, 실패 0건. `pwsh` 부재로 2건을 건너뛰었습니다.
- 독립 Herdr 서버와 합성 게이트웨이로 정상 기록 및 응답 유실 후 복구를 확인했습니다. 실제 계정 인증정보, 외부 모델, Codex는 사용하지 않았습니다.
- 독립 리뷰는 12개 파일을 모두 검토했고 최종 지적은 0건입니다.
- [변경 전](https://github.com/Mineru98/samsara/blob/main/.issue/514/evidence/before.txt) · [변경 후](https://github.com/Mineru98/samsara/blob/main/.issue/514/evidence/after.txt) · [리뷰 기록](https://github.com/Mineru98/samsara/blob/main/.issue/514/evidence/review.json)

## 남은 이슈

리뷰 지적은 없습니다. 실제 계정 및 외부 모델 호환성, macOS·Windows 실기 동작은 검증하지 않았습니다.
