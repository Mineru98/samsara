## 작업 요약

집계 없이 끝난 테스트를 `release-check`가 실패로 보고하고, 테스트 프로세스가 남긴 종료 신호나 진단을 출력합니다. 이 변경은 다음 실패를 진단하기 위한 것입니다. [#515 당시 실패](https://github.com/Mineru98/samsara/issues/515#issuecomment-7584676209)의 원인은 확인하지 못했습니다.

## 통제 실험과 원 사건

| 조건 | 변경 전 | 변경 후 |
| --- | --- | --- |
| 테스트 프로세스에 `SIGTERM` 전달 | 러너 종료값 `1`, 신호 이름 없음 | 러너 종료값 `143`, `signal=SIGTERM` 출력 |
| TAP 집계 없이 종료값 `0` 반환 | 전체 검사 통과 | `reason=missing-tap-summary`로 전체 검사 실패 |
| 테스트 시작 중 예외 발생 | 첫 수정은 예외 메시지를 놓침 | 집계가 없으면 원본 진단을 출력해 예외 메시지를 보존 |

[변경 전 출력](https://github.com/Mineru98/samsara/blob/main/.issue/547/evidence/before/release-check.txt) · [변경 후 출력](https://github.com/Mineru98/samsara/blob/main/.issue/547/evidence/after/release-check.txt) · [시작 예외 출력](https://github.com/Mineru98/samsara/blob/main/.issue/547/evidence/after/review-startup-exception.txt)

#515에서 보존된 것은 빈 집계와 종료값 `1`입니다. 신호와 원본 TAP가 없어 당시 실패를 `SIGTERM`, 시간 초과, 메모리 부족 중 어느 것으로도 단정할 수 없습니다. 실행 시간이 원인이라는 근거가 없어 `issue-plan-register` 테스트는 수정하지 않았습니다.

## 검증

구현 커밋 `59f7a839`에서 부하가 있는 동안 전체 검사를 3회 연속 실행했습니다. 세 번 모두 `RELEASE_CHECK=pass`였고, 매회 2,555건 중 2,553건 통과, 실패 0건, 건너뜀 2건이었습니다. 이 결과는 원 사건의 부하 조건이나 원인 해소를 입증하지 않습니다. [실행별 집계와 시작 부하](https://github.com/Mineru98/samsara/blob/main/.issue/547/evidence/after/final-release-check.txt) · [코드 리뷰 결과](https://github.com/Mineru98/samsara/blob/main/.issue/547/evidence/review.json)

## 남은 이슈

- [ ] #515에서 집계 없이 끝난 원인을 재현 기록으로 확정한다.
- [x] 집계 없는 파일의 종료 신호 또는 사유를 출력한다.
- [ ] 원인 해소 후 부하 조건에서 3회 연속 통과를 확인한다. 진단 개선 뒤의 3회 통과와 구분한다.
