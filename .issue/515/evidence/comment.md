## 작업 요약

`docs/operations.md` 의 "`verify` 가 라벨 누락을 보고하는 경우" 문단이 "`register` 를 다시 실행해도 보강하지 않는다"고 안내했습니다. #479 이후 `register` 는 승인된 라벨 계획으로 누락 라벨을 보강합니다. 문단을 그 실제 동작에 맞게 고쳤습니다.

## 변경 전후

문서만 바뀌어 화면 캡처는 생략했습니다. 문단 원문 전후와 검사 결과를 텍스트 증거로 남겼습니다.

| 항목 | 전 | 후 |
| --- | --- | --- |
| 재실행 동작 | 보강하지 않으므로 GitHub 에서 직접 붙인다 | `--dry-run` 의 `VERSION_LABEL_PLAN`(`repairs`·`create`)을 승인하고 `--approve-label-plan` 으로 다시 실행하면 승인된 이슈에만 붙인다 |
| 쓰기 직전 재검사 | 언급 없음 | 라벨 생성·추가 직전마다 계획을 다시 계산하고 다르면 쓰지 않고 멈춘다 |
| 완료 판정 | `verify` 만 다시 실행 | 끝에서 원격 라벨을 다시 읽어 확인된 이슈만 완료 기록, `status` 의 `PLAN_COMPLETE=1` 과 `verify` 로 확인 |
| 첫 실행이 멈추는 이유 | 언급 없음 | 라벨 없는 이슈가 생기면 그 실행이 `라벨 계획이 승인된 미리보기와 다르다` 로 멈춘다 |
| 손으로 붙인 경우 | `verify` 재실행 | ledger 가 그대로라 같은 절차로 `register` 를 다시 실행해 완료를 기록 |

근거 코드: `skills/issue-plan/scripts/issue-plan-register.mjs` 의 `versionLabelPlan`(290-297), `checkLabelPlan`(302-307), `reconcileVersionLabel`(311-336), 최종 원격 확인(462-475), `status`(56-87), `skills/issue-create/scripts/issue-create.mjs:952-960`.

증거 파일: `.issue/515/evidence/before/operations-label-recovery.txt`, `.issue/515/evidence/after/operations-label-recovery.txt`, `.issue/515/evidence/{before,after}/doc-check.txt`, `.issue/515/evidence/after/release-check.txt`.

## 변경 파일

- `docs/operations.md` — 라벨 누락 복구 문단을 승인된 재등록 경로로 교체
- `docs/platforms.md` — `scripts/platform-table.mjs` 생성기로 저장소 검사 행 재생성

## 검증

- 문단 검사(낡은 문장 부재, `--dry-run`·`VERSION_LABEL_PLAN`·`repairs`·`--approve-label-plan`·재검사·`status`·`verify` 언급): 전 FAIL, 후 PASS
- 문단의 각 문장을 코드와 대조하는 읽기 전용 독립 검토: 6개 주장 모두 코드와 일치. 지적된 빈틈(라벨 생성 실패 시 첫 실행이 멈춤)을 반영
- `node scripts/platform-table.mjs`: 전체 `*.test.mjs` 2543건 중 2541 통과, 실패 0, skip 2(pwsh 없음)
- `sh scripts/release-check.sh` (HEAD `49719e02`): `RELEASE_CHECK=pass`, 2543건 중 2541 통과, 실패 0, skip 2(pwsh 없음)
- 첫 release-check 실행에서는 `issue-plan-register.test.mjs` 프로세스가 집계 없이 exit 1로 끝났습니다(`after/release-check-run1-transient.txt`). 같은 HEAD에서 그 파일을 단독으로 다시 돌리면 103/103 통과(`after/issue-plan-register-rerun.tap`)했고 전체 재실행도 통과했습니다. 병렬 탭 부하(load 8~16) 중 일시적 종료로 보며, 커널 OOM 기록은 없어 원인은 확정하지 못했습니다
- 코드 리뷰(issue-review): 건너뜀. ocr 이 `.md` 를 리뷰 대상에서 제외해 대상 파일 0개

## 남은 이슈

- 없음
