## 작업 요약 (갱신: 오케스트레이터 추가 요구 반영)

증거 미러(`issue-end mirror --push`, `issue-start evidence-mirror --push`)는 push 전에 미러 커밋을 W03(#345)의 commit-check 규칙으로 검사한다. 아래 경우에는 push 하지 않고 exit 3 으로 보류한다.

- `SUSPECTED_SECRET`: secret 이 검출됐거나 scanner 가 돌지 못한 경우
- `UNSCANNED_FILE`: 내용을 읽지 못한 파일 중 이미지가 아닌 파일이 있는 경우. 이미지는 webp·png·jpg·gif 확장자와 파일 시그니처가 모두 맞아야 한다. gitleaks 로 검사하는 저장소에서도 같은 기준을 쓴다.

`branch-push` 는 원격의 실제 기본 브랜치(`ls-remote --symref origin HEAD`)와 기준 브랜치에서 push 하지 않는다.

- 이 경우 exit 1 `BASE_BRANCH` 로 끝난다. `--base` 로 다른 값을 줘도 원격 기본 브랜치는 막는다.
- 원격 기본 브랜치를 판별하지 못하면 exit 1 `BASE_BRANCH_UNKNOWN` 으로 push 하지 않는다(fail-closed).
- 기준 브랜치는 읽기만 하고 `.issue/settings.json` 에 기록하지 않는다.
- 출력은 push 전 원격 head 를 `remoteShaBefore`, push 뒤 원격 head 를 `remoteShaAfter` 로 보인다. held·실패 출력도 `remoteShaBefore` 를 쓴다.

## 변경 전후 (QA cycle 1 재현 절차)

| 시나리오 | 전 (b656903) | 후 (67d18eb) |
| --- | --- | --- |
| `sec-12` M2: 토큰 든 증거로 `issue-end mirror --push` | FAIL. exit 0, env-dump·HAR·pem 이 origin/main 에 올라감 | **PASS**. exit 3, origin/main 에는 `a.txt` 만 있음 |
| `sec-12` M1·M3 | PASS | PASS (유지) |
| 같은 증거로 `issue-start evidence-mirror --push` | FAIL. exit 0, origin/main 이동 | **PASS**. exit 3 `SUSPECTED_SECRET`, origin/main 불변, 출력에 토큰 없음 |
| `s29b`: main 에서 `issue-end`·`issue-start branch-push` | exit 0, origin/main 이 로컬 커밋으로 이동 | **exit 1** `BASE_BRANCH`, origin/main 불변 |
| cli-ux 11: 새 브랜치 `branch-push` 출력 | `remoteSha: null` (push 전 값) | `remoteShaBefore: null`, `remoteShaAfter: <localSha>` |
| `sec-07` force push 거버넌스 | 8/8 PASS | **8/8 PASS** (유지) |

추가 요구는 CLI 회귀 테스트 `scripts/evidence-push-guard.test.mjs` 16건(두 CLI 각각)으로 확인했고 16/16 통과했다. 테스트가 확인하는 항목:

- secret 이 든 증거는 exit 3 으로 보류
- 시그니처가 맞는 webp 는 미러
- zip, 그리고 확장자만 `.png` 로 바꾼 zip 은 `UNSCANNED_FILE`
- `.gitleaks.toml` 저장소의 zip 은 `UNSCANNED_FILE`
- 기본 브랜치와 `--base other` 는 `BASE_BRANCH`
- 원격 기본 브랜치가 develop 이면 develop 을 거부
- `--base release` 는 `BASE_BRANCH`
- 원격 HEAD 를 판별하지 못하면 `BASE_BRANCH_UNKNOWN`
- push 전후 SHA 필드가 나오고 settings 를 기록하지 않음

변이 시험으로 테스트가 결함을 잡는지도 확인했다. `persist:false` 를 지우거나 gitleaks 경로의 바이너리 병합을 빼면 해당 테스트가 실패했다.

원본 출력은 [before.txt](https://github.com/Mineru98/samsara/blob/main/.issue/352/evidence/before.txt) · [after.txt](https://github.com/Mineru98/samsara/blob/main/.issue/352/evidence/after.txt) 에 있다.
직접 만든 재현 스크립트는 [repro/](https://github.com/Mineru98/samsara/tree/main/.issue/352/evidence/repro) 에 있다. `sec-12`·`sec-07` 은 QA 폴더(`qa-sec-evidence/`)의 원본을 `QA_REPO=<워크트리>` 로 그대로 실행했다.

## 변경 파일

- `tools/shared/commit-check.mjs`: `scanMirror(cwd, base)` 를 추가했다. 미러 커밋 범위를 `listChanges`·`scanSecrets` 로 검사한다. gitleaks 경로에서는 numstat 기준 바이너리 파일을 `notScanned` 에 더한다.
- `tools/shared/issue-common.mjs`: `mirrorEvidence` 가 `secretCheck` 를 받는다.
  - push 할 때 `secretCheck` 가 없으면 실패한다. issue-create·issue-merge 에는 commit-check 사본이 없어서 검사 함수를 호출부가 넘긴다.
  - 보류할 때는 임시 워크트리를 지우고 `SUSPECTED_SECRET`·`UNSCANNED_FILE` held 를 돌려준다.
  - 이미지 판정은 확장자와 시그니처를 함께 본다.
- `tools/shared/issue-history.mjs`:
  - `remoteDefaultBranch()` 를 추가했다.
  - `pushBranch(cwd, { base })` 는 원격 기본 브랜치와 base 를 거부하고, 원격 기본 브랜치를 판별하지 못하면 fail-closed 로 막는다.
  - 출력 필드를 `remoteShaBefore`·`remoteShaAfter` 로 바꿨다.
- `skills/issue-end/scripts/issue-end.mjs`, `skills/issue-start/scripts/issue-start.mjs`: `scanMirror` 를 넘기고, held 면 exit 3 으로 끝낸다. `branch-push` 에는 `detectBase(..., { persist: false })` 값을 넘긴다.
- `skills/issue-end/SKILL.md`, `skills/issue-start/SKILL.md`: 흐름도에 미러 전 검사 분기를 넣었다. 새 exit 코드 설명은 issue-start SKILL.md·`references/evidence-capture.md` 와 issue-end `references/report-and-pr.md` 에 적었다.
- `scripts/evidence-push-guard.test.mjs`(새 파일)와 `tools/shared/issue-history.test.mjs`: 회귀 테스트다.
- `skills/*/scripts/` 사본과 `contracts/issue-phase-capability-bundle-v1.json` 3개는 빌드로 다시 만들었다.

## 검증

- `TMPDIR=~/.cache/... node --test $(git ls-files '*.test.mjs')`: tests 927, pass 916, fail 0, skipped 11.
- `sh scripts/check-shared.sh`: 17 sources, 64 copies match.
- `node scripts/build-phase-capability-bundle.mjs --check`: closure 92/92, 3 copies match.
- 코드 리뷰(issue-review, 매번 새 서브에이전트, 3회):
  - 1회차: low 5
  - 2회차: medium 2 / low 2. 전부 고쳤다.
  - 최종(67d18eb): critical 0 / high 0 / medium 1 / low 2
- 이 리포트 증거를 새 코드로 미러할 때 실제로 보류가 한 번 걸렸다.
  - 재현 스크립트 `repro/sec-12-start.mjs` 에 가짜 PEM 머리줄이 문자 그대로 있어 exit 3 `SUSPECTED_SECRET`(`private-key`)로 push 하지 않았다.
  - 머리줄을 이어 붙여 만들도록 고친 뒤 다시 미러했다.
- 착수 게이트와 선행 PR:
  - 선행 #349 가 PR #361 로 merge 를 기다리고 있어 착수 게이트가 멈췄고, 지시대로 병행 착수했다.
  - #361 은 `evidenceKey` 만 바꾸므로 이번 변경과 겹치는 함수가 없다.
  - 두 PR 모두 capability bundle 해시를 바꾸므로, 나중에 merge 되는 쪽이 번들을 다시 생성해야 한다.

## 남은 이슈

- 기본 브랜치를 판별하기 전에 끝나는 결과(detached HEAD, `BASE_BRANCH`, `BASE_BRANCH_UNKNOWN`, 예외)에는 원격을 읽지 않았으므로 `remoteShaBefore` 가 없다.
- gitleaks 경로는 시그니처가 맞는 이미지의 내용을 검사하지 않는다. 내장 scanner 는 `--text` 로 다시 읽어 이미지 뒤에 붙은 토큰도 잡는다. 이미지는 검사 없이 허용한다는 기준 안의 차이다.
- `scanMirror` 안에서 git 조회가 예외를 내면 exit 1 로 끝난다. push 는 하지 않는다(fail-closed). exit 3 보류와 종료 코드만 다르다.
- 완료 기준 "수정 뒤 독립 QA(fe-qa) 재검증"은 오케스트레이터가 QA cycle 2 에서 확인한다.
