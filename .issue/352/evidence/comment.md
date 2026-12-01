## 작업 요약

증거 미러(`issue-end mirror --push`, `issue-start evidence-mirror --push`)가 push 전에 미러 커밋을 W03(#345)의 commit-check 규칙으로 검사한다. 검출이 있거나 scanner 가 돌지 못하면 push 하지 않고 exit 3 `SUSPECTED_SECRET` 으로 보류한다.
`branch-push` 는 기본 브랜치에서 push 하지 않고 exit 1 `BASE_BRANCH` 로 끝난다. 성공 출력은 push 전·후 원격 head 를 `remoteShaBefore`·`remoteShaAfter` 로 나눠 보인다.

## 변경 전후 (QA cycle 1 재현 절차)

| 시나리오 | 전 (b656903) | 후 (7e704ca) |
| --- | --- | --- |
| `sec-12` M2 토큰 든 증거의 `issue-end mirror --push` | FAIL. exit 0, env-dump·HAR·pem 이 origin/main 에 올라감 | **PASS**. exit 3, origin/main 은 `a.txt` 만 |
| `sec-12` M1·M3 | PASS | PASS (유지) |
| 같은 증거로 `issue-start evidence-mirror --push` | FAIL. exit 0, origin/main 이동 | **PASS**. exit 3 `SUSPECTED_SECRET`, origin/main 불변, 출력에 토큰 없음 |
| `s29b` main 에서 `issue-end branch-push` | exit 0, origin/main 이 로컬 커밋으로 이동 | **exit 1** `BASE_BRANCH`, origin/main 불변 |
| `s29b` main 에서 `issue-start branch-push` | exit 0, origin/main 이동 | **exit 1** `BASE_BRANCH`, origin/main 불변 |
| cli-ux 11 새 브랜치 `branch-push` 출력 | `remoteSha: null` (push 전 값) | `remoteShaBefore: null`, `remoteShaAfter: <localSha>` |
| `sec-07` force push 거버넌스 | 8/8 PASS | **8/8 PASS** (유지) |

원본 출력: [before.txt](https://github.com/Mineru98/samsara/blob/main/.issue/352/evidence/before.txt) · [after.txt](https://github.com/Mineru98/samsara/blob/main/.issue/352/evidence/after.txt). 직접 만든 재현 스크립트는 [repro/](https://github.com/Mineru98/samsara/tree/main/.issue/352/evidence/repro) 에 있고, `sec-12`·`sec-07` 은 QA 폴더(`qa-sec-evidence/`)의 원본을 `QA_REPO=<워크트리>` 로 그대로 실행했다.

## 변경 파일

- `tools/shared/commit-check.mjs`: `scanMirror(cwd, base)` 추가. 미러 커밋 범위를 `listChanges`·`scanSecrets` 로 검사한다.
- `tools/shared/issue-common.mjs`: `mirrorEvidence` 가 `secretCheck` 를 받는다. push 때 없으면 실패하고, 검출·검사 실패면 임시 워크트리를 지우고 held 를 돌려준다. issue-create·issue-merge 에는 commit-check 사본이 없어서 검사 함수를 호출부가 넘긴다.
- `tools/shared/issue-history.mjs`: `pushBranch(cwd, { base })` 기본 브랜치 거부, 성공 출력 `remoteShaBefore`·`remoteShaAfter`.
- `skills/issue-end/scripts/issue-end.mjs`, `skills/issue-start/scripts/issue-start.mjs`: `scanMirror` 전달, held 면 exit 3, `branch-push` 에 `detectBase` 값 전달.
- `skills/issue-end/SKILL.md`, `skills/issue-start/SKILL.md`: 흐름도에 미러 전 secret 검사 분기. `issue-start` SKILL.md·`references/evidence-capture.md`·issue-end `references/report-and-pr.md` 에 새 exit 코드 설명.
- `tools/shared/issue-history.test.mjs`: 기본 브랜치 거부, before/after 필드, 미러 secret 보류(토큰·pem), secretCheck 누락 실패 테스트.
- `skills/*/scripts/` 사본과 `contracts/issue-phase-capability-bundle-v1.json` 3개는 빌드로 재생성했다.

## 검증

- `TMPDIR=~/.cache/... node --test $(git ls-files '*.test.mjs')`: tests 911, pass 900, fail 0, skipped 11.
- `sh scripts/check-shared.sh`: 17 sources, 64 copies match. `node scripts/build-phase-capability-bundle.mjs --check`: closure 92/92, 3 copies match.
- 코드 리뷰(issue-review, 별도 서브에이전트): 20개 파일, critical 0 / high 0 / medium 0 / low 5.
- 이 리포트 증거를 새 코드로 미러할 때 실제로 보류가 한 번 걸렸다. 재현 스크립트 `repro/sec-12-start.mjs` 에 가짜 PEM 머리줄이 문자 그대로 있어서 exit 3 `SUSPECTED_SECRET`(`private-key`, line 9)로 push 하지 않았다. 머리줄을 이어 붙여 만들도록 고친 뒤 같은 결과(PASS S2)를 확인하고 다시 미러했다.
- 착수 게이트는 선행 #349 가 PR #361 로 merge 대기라 멈췄고, 지시대로 병행 착수(인라인 수집)했다. #361 은 `evidenceKey` 만 바꿔 이 변경과 함수가 겹치지 않는다. 두 PR 모두 capability bundle 해시를 바꾸므로 나중에 merge 되는 쪽이 번들을 다시 생성해야 한다.

## 남은 이슈

- 텍스트로 읽지 못한 파일(webp 등)만 있으면 상태가 `unknown` 이어도 push 한다. 증거 대부분이 이미지라 의도한 선택이며, 출력의 `secrets.scanner.notScanned` 에만 나온다.
- held·push 실패 출력은 여전히 `remoteSha`(push 하지 않은 현재 원격 head)를 쓴다. 성공 출력만 before/after 로 나눴다.
- 기본 브랜치 거부는 `detectBase` 값에 기댄다. 판별이 실패해 `main` 으로 떨어지면 다른 이름의 기본 브랜치는 막지 못하고, `--base` 로 다른 값을 주면 우회된다.
- `branch-push` 가 `detectBase` 를 부르면서 `.issue/settings.json` 에 기준 브랜치를 기록할 수 있다.
- CLI 수준(exit 3·`detectBase` 경로) 회귀 테스트는 없고, 위 QA 재현 스크립트로만 확인했다.
- 완료 기준 "수정 뒤 독립 QA(fe-qa) 재검증"은 오케스트레이터가 QA cycle 2 에서 확인한다.
