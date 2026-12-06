## 작업 요약

네 역할의 모델과 추론 강도를 조정했습니다. 충돌 해소 도구는 저장된 설정을 우선하며, 설정이 없으면 Codex를 먼저 선택하고 Codex가 없으면 Claude를 사용합니다.

| 충돌 해소 | 변경 전 | 변경 후 |
| --- | --- | --- |
| 두 CLI 설치, 설정 없음 | 사용자 선택 | Codex 자동 선택 |
| Codex 재시도 | sol medium → sol high → astra low → astra medium | sol high → astra low → astra medium → astra high |
| Claude 재시도 | opus high → fable low → fable medium → fable high | opus high → fable high |

## 검증

- Claude CLI에서 haiku/high 요청에 응답한 모델은 `claude-haiku-5-5`였습니다.
- 네 역할의 정의가 홈에 없는 Codex에서 각 역할을 실행했습니다. 실행 기록에서 neji는 terra/high, shikamaru는 sol/medium, itachi와 yamato는 sol/high를 확인했습니다.
- 전체 테스트 1,251건 중 1,239건 통과, 실패 0건입니다. Worktrunk 또는 PowerShell이 필요한 12건은 건너뛰었습니다.
- 공유 모듈 사본 76개와 단계 계약 사본 3개가 일치했습니다. 최종 코드 리뷰는 15개 파일을 검토했고 critical·high 0건, medium 1건, low 2건을 남겼습니다.
- CLI 출력과 모델 실행 기록은 저장소의 `.issue/424/evidence/`에 있습니다.

## 남은 이슈

- README의 resolver 기본값 설명이 현재 Codex 우선 선택과 다릅니다 (medium).
- resolver에 도달할 수 없는 오류 대체 문구가 남아 있습니다 (low).
- resolver 테스트 머리 주석에 삭제된 질문 단계가 남아 있습니다 (low).
- 플랫폼 검사 표는 코드 트리 변경 후 재측정이 필요합니다. 이번 release-check에서는 이 검사만 실패했습니다.
