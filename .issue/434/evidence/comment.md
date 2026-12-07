## 작업 요약

Linux에서 Codex 샌드박스 점검을 모델 호출 전에 실행하고, 점검에 실패하면 `SANDBOX_UNAVAILABLE`을 반환해 모델 단계를 올리지 않도록 했습니다. Codex 도움말에서 샌드박스 명령 형식을 확인해 구버전과 현재 버전의 구문을 구분합니다.

## 변경 전후

변경 전에는 bwrap 오류가 모델 실행 실패와 구분되지 않았습니다. 변경 후에는 이 장비에서 resolver가 모델 호출 전에 같은 bwrap 오류와 `SANDBOX_UNAVAILABLE`을 보고하고 종료합니다. 화면 변경이 없어 스크린샷은 생략했습니다. 원본 출력은 `.issue/434/evidence/before/sandbox.txt`와 `.issue/434/evidence/after/sandbox.txt`에 남겼습니다.

## 변경 파일

- `skills/issue-merge/scripts/issue-merge-resolver.mjs`와 테스트에 격리 점검과 명령 형식 검증을 추가했습니다.
- `skills/issue-merge/SKILL.md`와 `references/merge-plan.md`에 오류 처리와 대응 경로를 기록했습니다.

## 검증

- `node --test skills/issue-merge/scripts/issue-merge-resolver.test.mjs`: 26개 통과.
- 독립 코드 리뷰: critical 0건, high 0건, medium 0건, low 0건.
- Codex 0.174.0에서 실제 resolver가 `SANDBOX_UNAVAILABLE`과 bwrap 원문을 반환했고, 실행 추적에서 점검 대상이 `true`임을 확인했습니다.
- 단독 설치 역할 시도와 확인하지 못한 사유는 `.issue/434/evidence/role-host-results.txt`에 기록했습니다.

## 남은 이슈

- 격리가 정상적으로 작동하는 환경에서의 실행은 이 장비에서 확인하지 못했습니다. 구버전 Codex도 실제 격리 실행까지는 검증하지 못했습니다.
- AppArmor 설정값은 확인했지만 bwrap 오류의 단독 원인인지는 확정하지 못했습니다.
- 단독 설치에서 각 역할이 실제로 정상 수행됐는지는 확인하지 못했습니다. 시도별 제한 사항은 역할 증거 파일에 기록했습니다.
