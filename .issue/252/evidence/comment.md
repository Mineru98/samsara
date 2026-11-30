## 작업 요약

정리 효과 요청(`closed-issue-worktree-cleanup`)에서 아무 코드도 읽지 않던 `retainRemoteBranches: true` 를 지웠습니다.
실제 `cleanup` 은 lease 조건으로 원격 작업 브랜치를 지울 수 있고, #230 이 이미 그 효과를 `remote-idempotent`(자동) / `approval-required`(승인) 로 분류했습니다.
그래서 원격 보존 플래그를 새로 만드는 대신 이름이 거짓말하던 필드를 지우는 쪽을 골랐습니다. 효과 분류는 그대로 둡니다.
`worktreeRemoved: true` 완료 경로에는 다른 워크트리 판정이 자동 완료로 이어지지 않음을 고정하는 phase 테스트를 넣었습니다.

## 완료 기준

- [x] 정리 효과 요청의 필드가 `cleanup` 실제 동작과 어긋나지 않는다. 요청은 `{ argv }` 하나뿐이고, 테스트가 요청 전체를 비교합니다.
- [x] `worktreeRemoved: true` + 다른 워크트리 `cleanupAuto` 판정 phase 테스트가 있다. 실제로 만들고 제거한 워크트리를 대상으로 다른 경로 판정이면 `CLEANUP_APPROVAL_REQUIRED` 로 멈추고, 같은 경로 판정이면 `complete` 입니다.
- [x] `node scripts/build-phase-capability-bundle.mjs --check` 가 통과한다. closure 43/43, 사본 3개 일치.

## 변경 전후

| 항목 | 전 | 후 |
| --- | ---: | ---: |
| `retainRemoteBranches` 사용처 | 1 (읽는 곳 0) | **0** |
| phase-auto 테스트 | 10 pass | **11 pass** |
| 번들 --check | 통과 | 통과 |

원본: [before/field-usage.txt](https://github.com/Mineru98/samsara/blob/main/.issue/252/evidence/before/field-usage.txt) · [after/field-usage.txt](https://github.com/Mineru98/samsara/blob/main/.issue/252/evidence/after/field-usage.txt) · [before/phase-auto-test.txt](https://github.com/Mineru98/samsara/blob/main/.issue/252/evidence/before/phase-auto-test.txt) · [after/phase-auto-test.txt](https://github.com/Mineru98/samsara/blob/main/.issue/252/evidence/after/phase-auto-test.txt) · [after/bundle-check.txt](https://github.com/Mineru98/samsara/blob/main/.issue/252/evidence/after/bundle-check.txt)

화면 변경이 없는 스크립트·테스트 작업이라 캡처 대신 명령 출력을 증거로 남겼습니다.

## 변경 파일

- `skills/issue-merge/scripts/issue-merge-phase.mjs` 에서 `retainRemoteBranches: true` 한 줄 삭제
- `skills/issue-merge/scripts/issue-merge-phase-auto.test.mjs` 에서 요청 전체 비교로 강화, 제거된 워크트리 판정 테스트 추가
- `skills/{issue-start,issue-end,issue-merge}/contracts/issue-phase-capability-bundle-v1.json` 번들 해시 재생성

## 검증

- `node --test skills/issue-merge/scripts/*.test.mjs scripts/*.test.mjs` 96/96 통과
- 판별력 확인([mutation-check.txt](https://github.com/Mineru98/samsara/blob/main/.issue/252/evidence/after/mutation-check.txt)). phase 스크립트를 옛 코드로 되돌리면 요청 비교 테스트가, 제거된 워크트리에서 경로 대조를 건너뛰게 바꾸면 새 테스트가 각각 실패합니다.
- 코드 리뷰(issue-review): critical 0 / high 0 / medium 0 / low 0

## 남은 이슈

없음.
