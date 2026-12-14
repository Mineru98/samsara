## 작업 요약

세 테스트 파일이 만든 임시 디렉터리를 테스트 종료 시 지우도록 고쳤습니다.
`review-display`·`review-trust` 는 만든 경로(형제 linked worktree 포함)를 모아 파일 단위 `after` 에서 지우고, `issue-merge-scheduler` 는 정리가 빠져 있던 테스트 2개에 `t.after(w.cleanup)` 을 붙였습니다.

## /tmp 디렉터리 수 비교

| 접두사 | 전 (세 파일 1회) | 후 (세 파일 3회) | 후 (전체 테스트 1회) |
| --- | ---: | ---: | ---: |
| `review-display-*` | **+68** | +0 / +0 / +0 | **+0** |
| `review-trust-*` | **+23** | +0 / +0 / +0 | **+0** |
| `issue-merge-sched-*` | **+3** | +0 / +0 / +0 | **+0** |

측정: 실행 직전·직후 `find /tmp -maxdepth 1 -type d -name '<접두사>*' | wc -l` 차이. 전은 `origin/main` 3a21357f 그대로인 워크트리, 후는 1c11c7d4.
전 측정은 테스트 호출 수에 따라 결정적으로 정해지는 값이라 1회만 돌렸습니다(수정 전 코드를 다시 돌리면 같은 수만큼 또 쌓이기 때문입니다).
원본 출력: `.issue/575/evidence/before-tmp-count.txt`, `.issue/575/evidence/after-tmp-count.txt`, `.issue/575/evidence/release-check-after.log`.

## 변경 파일

- `skills/herdr-orch/scripts/review-display.test.mjs` — `run()` 이 만든 `review-display-*` 와 `${dir}-worktree` 를 파일 단위 `after` 에서 삭제
- `skills/herdr-orch/scripts/review-trust.test.mjs` — `setup()` 이 만든 `review-trust-*` 와 `${dir}-linked` 를 파일 단위 `after` 에서 삭제
- `skills/issue-merge/scripts/issue-merge-scheduler.test.mjs` — `world()` 정리가 빠진 테스트 2개(`other` 포함)에 `t.after(...cleanup)` 추가

## 검증

- 세 파일 `node --test`: 90개 통과 (3회)
- 전체 `sh scripts/release-check.sh`: tests=3028 pass=3026 fail=0 skipped=2
- 코드 리뷰(issue-review): 3개 파일 검토, 지적 0건

## 남은 이슈

- `release-check` 의 `platform-table` 검사가 `docs/platforms.md` 코드 트리 해시 불일치로 실패합니다. 수정 전 `main`(3a21357f)에서도 같은 실패라 이번 변경과는 관계없습니다(릴리즈 때 다시 측정하는 항목).
- 이미 `/tmp` 에 쌓인 디렉터리 정리는 이슈 범위 밖이라 손대지 않았습니다.
