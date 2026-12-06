## 작업 요약

네 역할의 모델과 추론 강도를 조정했습니다. 충돌 해소 도구는 저장된 설정을 우선하며, 설정이 없으면 Codex를 먼저 선택하고 Codex가 없으면 Claude를 사용합니다.

| 충돌 해소 | 변경 전 | 변경 후 |
| --- | --- | --- |
| 두 CLI 설치, 설정 없음 | 사용자 선택 | Codex 자동 선택 |
| Codex 재시도 | sol medium → sol high → astra low → astra medium | sol high → astra low → astra medium → astra high |
| Claude 재시도 | opus high → fable low → fable medium → fable high | opus high → fable high |

## 검증

- Claude CLI에서 haiku/high 요청에 응답한 모델은 `claude-haiku-5-5`였습니다.
- 네 역할의 정의가 홈에 없는 Codex에서 각 역할의 모델과 추론 강도를 확인한 기존 기록을 보존했습니다. 최종 변경의 실제 호스트 spawn은 독립 재실행하지 않았습니다.
- 전체 테스트 1,254건 중 1,242건 통과, 실패 0건, 12건 건너뜀.
- 배포 검사 12건 통과, 2건 미실행. release-check에서는 플랫폼 표의 코드 트리 재측정 검사만 실패했습니다.
- 최종 코드 `5905d9861946dbcd57859b01306a80632bcc4896`의 독립 issue-review는 25개 파일을 검토했고 critical·high·medium 0건, low 1건입니다. cx 재리뷰는 APPROVE / CLEAR입니다.
- 스킬에 포함된 역할 사본 7개는 원본과 일치하며 공유 모듈과 단계 계약 검사도 통과했습니다. 단독 설치에서 실제 Codex 호스트의 네 역할 실행은 독립 재현하지 않았습니다.

## 남은 이슈

- Yamato 역할 사본의 교육용 충돌 마커 예시가 `git diff --check`에서 실제 충돌 마커로 감지됩니다 (LOW). 예시는 원본과 동일합니다.
- 플랫폼 검사 표는 코드 트리 변경 후 재측정이 필요합니다.
