## 작업 요약

환경 준비와 merge 승인 저장소에 잘못된 승인이 들어가는 길을 막았습니다. cache 승인은 주 체크아웃에 있는 무시 경로만 기록하고, 잘못 승인한 cache·hook 을 지우는 `--revoke-cache`·`--revoke-hook` 을 추가했습니다. 저장소 `.issue/settings.json` 만으로는 `git.worktrunk.hooksEnabled`·`autoSetup` 이 켜지지 않습니다. `approval.key` 가 32바이트가 아니거나 승인 저장소 경로가 symlink 면 approve 는 기록하지 않고 merge 는 레코드를 인정하지 않습니다.

## 변경 전후

QA cycle 1 의 `sec-03`·`sec-06`·`sec-08` 스크립트와 qa-func-git QF-01 재현 절차를 옮긴 `repro-d19.sh` 를 수정 전(`dfb4dfc`)과 수정 후(`e1170f6`)에 같은 방식으로 실행했습니다. CLI 변경이라 화면 캡처는 없고, 원본 출력을 증거로 남겼습니다. 임시 HOME, 로컬 bare 원격, 가짜 gh 로 격리했습니다.

| 결함 | 재현 | 전 | 후 |
| --- | --- | --- | --- |
| D19 | `--approve-cache README.md`(추적 파일) | `APPROVED_CACHE=README.md`, exit 0 | **`승인할 수 없다(tracked-or-not-ignored)`, exit 1, 기록 없음** |
| D19 | `--approve-cache does-not-exist` | `APPROVED_CACHE=does-not-exist`, exit 0 | **`승인할 수 없다(missing)`, exit 1** |
| D19 | 같은 저장소의 두 번째 이슈 `worktree 973` | exit 9 `CACHE_DENIED` | **exit 0, `ENVIRONMENT=completed`** |
| D19 | 예전에 기록된 잘못된 승인 철회 | `알 수 없는 옵션: --revoke-cache`, exit 1 | **`REVOKED_CACHE=README.md removed=1`, 이후 준비 completed** |
| D20 | `sec-08` H6 (커밋된 저장소 설정만으로 켬) | `{"hooksEnabled":true,"autoSetup":true}` | **`{"hooksEnabled":false,"autoSetup":false}`** |
| D21 | 문서 grep (`SETUP_NOT_RUN`·`SETUP_TORN_DOWN`·`ISSUE_STATE_UNAVAILABLE`) | 0건 | **worktree.md 표와 19-error-code-map 에 있음** |
| D22 | `sec-03` Z11b (빈 키로 approve) | `recorded: true`, exit 0 | **`APPROVAL_STORE_INVALID`, `recorded: false`, exit 3** |
| D22 | `sec-03` Z11c (빈 키 서명 레코드로 merge) | `merged: true`, `pr merge` 호출 | **`MERGE_APPROVAL_REQUIRED`, `pr merge` 0회** |
| D23 | `sec-06` C (approvals 디렉터리 symlink) | 링크 대상에 레코드 1개 | **`APPROVAL_STORE_INVALID`, 링크 대상 0개** |
| 유지 | `sec-03` 나머지 14건, `sec-06` 나머지 12건, `sec-08` 나머지 14건 | PASS | PASS |

스크립트 합계는 `sec-03` 14/16 → **16/16**, `sec-06` 12/13 → **13/13**, `sec-08` 14/15 → **15/15** 입니다.

원본 출력은 [before/](https://github.com/Mineru98/samsara/tree/main/.issue/351/evidence/before), [after/](https://github.com/Mineru98/samsara/tree/main/.issue/351/evidence/after) 에 있습니다. D19 재현 스크립트는 [repro/repro-d19.sh](https://github.com/Mineru98/samsara/blob/main/.issue/351/evidence/repro/repro-d19.sh) 이고, `sec-*` 스크립트는 QA cycle 1 증거 폴더(`qa-sec-evidence/`)의 것을 그대로 썼습니다. 하네스에 가짜 토큰 문자열이 있어 증거로 복사하지 않았습니다.

## 변경 파일

- `tools/shared/worktree-environment.mjs`. 원본 체크아웃 검사(없음·추적·밖)를 `sourceEntryProblem` 으로 떼어 `copyCacheEntry` 와 `approveCache` 가 같이 씁니다. `revokeCache`·`revokeHook` 을 추가했습니다. 철회는 지금 규칙으로 승인할 수 없는 예전 기록도 지웁니다.
- `skills/issue-start/scripts/issue-start.mjs`. `environment --revoke-hook <종류[:이름]>`·`--revoke-cache <경로>` 를 추가했습니다. 주 체크아웃에서도 됩니다. `CACHE_DENIED` 로 멈추면 거부된 경로마다 철회 명령을 안내합니다.
- `tools/shared/issue-settings.mjs`. 정책에 `userOnly` 를 두고 `git.worktrunk.hooksEnabled`·`autoSetup` 에만 달았습니다. 이 키의 `true` 는 사용자 설정에서만 받고, 저장소의 `false` 는 그대로 끕니다. `merge.noCi` 는 저장소 설정이 정본이라 달지 않았습니다.
- `skills/issue-merge/scripts/issue-merge-guard.mjs`. `approvalStoreProblem` 이 `samsara/`·`approvals/`·`approval.key` 의 symlink·종류·소유자와 키 형식(hex 64자)을 봅니다. 문제가 있으면 approve 는 `APPROVAL_STORE_INVALID`(exit 3)로 멈추고, 실행 명령은 `rejected[].reason` 에 `approval-store-invalid` 를 남기고 레코드를 인정하지 않습니다. 만료 레코드 정리도 이 검사 뒤에만 합니다.
- `scripts/benchmark-worktree.mjs`. 위 두 변경에 맞췄습니다. `hooksEnabled` 를 벤치마크 임시 HOME 의 사용자 설정으로 옮기고, cold 측정용 `.bench-deps` 는 승인할 때만 잠깐 만들었다 지웁니다.
- 문서. `skills/issue-start/references/worktree.md` 에 철회 명령, 승인 거부 조건, `BEFORE_GATE` 코드표, 설정 신뢰 경계를 적었습니다. `docs/architecture/0.4.0/19-error-code-map.md` 에 환경 준비 절과 `APPROVAL_STORE_INVALID`·`ISSUE_STATE_UNAVAILABLE` 을 더했습니다. `15-environment-trust-boundary.md`, `adr/ADR-019`, `02-existing-contract-inventory.md`(`REVOKED_*` 키), `docs/migration-0.4.0.md` 도 맞췄습니다.
- `skills/*/scripts/` 사본과 capability bundle 3개는 빌드로 재생성했습니다.
- 테스트 6개를 추가했습니다. `worktree-environment.test.mjs` 2개, `issue-start-worktree.test.mjs` 1개, `issue-settings.test.mjs` 1개, `issue-merge-guard.test.mjs` 2개입니다. 수정 전 소스에 새 테스트만 얹어 돌리면 6개 모두 실패합니다. 기존 테스트 2개는 새 규칙에 맞게 고쳤습니다. T49 는 추적 파일 승인을 예전 기록으로 직접 써 넣어 실행 시 `CACHE_DENIED` 를 그대로 확인합니다. teardown 테스트는 주 체크아웃에 `cache/` 를 만듭니다.

## 검증

- `node --test $(git ls-files '*.test.mjs')`(TMPDIR 은 `~/.cache` 아래): 913건 중 통과 902, 실패 0, 건너뜀 11(Worktrunk·pwsh 없음). 원본은 [after/regression.txt](https://github.com/Mineru98/samsara/blob/main/.issue/351/evidence/after/regression.txt).
- `sh scripts/check-shared.sh`: 사본 64개 일치. `node scripts/build-phase-capability-bundle.mjs --check`: closure 92/92, 번들 3개 일치.
- 코드 리뷰(issue-review, `e1170f6`): critical 0, high 0, medium 0, low 4. 결과는 `review.json`.
- 완료 기준 7번 "독립 QA(fe-qa) 재검증" 은 이 세션에서 하지 않았습니다. 오케스트레이터가 QA cycle 2 에서 확인합니다.

## 남은 이슈

- (low) 처음 두 approve 가 동시에 돌면 한쪽이 아직 비어 있는 키 파일을 읽고 `APPROVAL_STORE_INVALID` 로 멈출 수 있습니다. 잘못 통과하지는 않습니다. 다만 안내대로 키를 지우면 다른 쪽이 방금 쓴 레코드가 무효가 됩니다.
- (low) 승인 저장소 검사는 파일 권한 비트를 보지 않습니다. 키는 0600 으로 만들지만, 손으로 권한을 넓히면 다른 OS 사용자가 레코드를 위조할 수 있습니다.
- (low) 철회 대상이 없으면 `removed=0` 과 exit 0 입니다. 이름 있는 hook 을 `pre-start` 로만 적는 식의 오타는 출력의 `removed=0` 으로만 드러납니다.
- (low) 저장소 설정에서만 두 키를 켰던 저장소는 업그레이드 뒤 경고 없이 기능이 꺼집니다. 마이그레이션 문서에만 적었습니다. bare 저장소의 `<git-common-dir>/samsara/settings.json` 은 커밋되지 않지만 같은 규칙을 받습니다.
- 완료 기준 7번 "독립 QA(fe-qa) 재검증" 은 수정과 분리된 QA 세션이 확인할 항목이라 이 리포트에서 체크하지 않습니다.
