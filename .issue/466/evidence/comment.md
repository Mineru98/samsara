## 작업 요약

- `issue-review`에서 herdr 리뷰 탭을 우선하고, 탭을 시작할 수 없을 때 독립 서브에이전트로 대체합니다.
- 실행별 입력과 결과를 구분하고, 중복 실행과 검토 대상 변경을 확인한 뒤 기존 `review.json` 형식으로 기록합니다.
- Codex의 지원 가능한 사용자 모델·provider 설정을 격리 탭에 반영하고, finding의 시작 줄·끝 줄·category를 필수 검증합니다.

## 변경 전후

- 변경 전에는 herdr 환경에서도 독립 서브에이전트만 사용했습니다.
- 변경 후에는 공통 실행기가 호스트와 workspace를 확인합니다. 실행 중이거나 시작 여부가 불확실하면 추가 리뷰를 띄우지 않습니다.
- 화면이나 성능 변경이 아니므로 스크린샷과 성능 수치 대신 전후 테스트 원본을 증거로 남겼습니다.

## 변경 파일

- `skills/issue-review/`: 실행기, 격리된 탭 도우미, 결과 검증 및 회귀 테스트
- `skills/issue-start/SKILL.md`: 리뷰 실행 경로 안내
- `skills/issue-start/contracts/`, `skills/issue-end/contracts/`, `skills/issue-merge/contracts/`: 단계 계약 사본 갱신
- `docs/platforms.md`: 최종 코드 트리의 플랫폼 실측 결과

## 검증

- 동일한 `node --test skills/issue-review/scripts/issue-review.test.mjs`: 변경 전 20개, 변경 후 29개 통과
- Codex 설정과 finding 필드 검증은 합성 입력으로 실패를 재현한 뒤 수정 후 통과를 확인
- `sh scripts/release-check.sh`: 1,668건 중 1,666건 통과, 실패 0건, `pwsh` 미설치로 2건 건너뜀
- 독립 코드 리뷰: critical 0건, high 0건, medium 1건, low 0건. 리뷰 대상 11개 파일을 모두 검토
- 실제 herdr의 별도 탭에서 모의 Claude·Codex와 Linux bwrap으로 결과 수집 및 소스 쓰기 차단 확인. 실제 모델 인증과 응답은 검증하지 않음
- Linux에서 실행했으며 macOS·Windows와 실제 마켓플레이스 설치는 검증하지 않음

## 남은 이슈

- finding의 파일과 줄이 대상 커밋에 실제 존재하는지는 검증하지 않습니다. 삭제된 파일의 이전 버전 위치를 포함하는 별도 규칙이 필요합니다.
- 지원하지 않는 Codex 설정, 공용 인증이 필요한 사용자 지정 endpoint 등은 탭 생성 전에 독립 리뷰로 fallback합니다. 전달된 비밀의 임의 변형까지 출력 검사로 완전히 탐지할 수는 없습니다.
