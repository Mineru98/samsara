## 작업 요약

`issue-merge cleanup` 이 워크트리·로컬 브랜치를 지운 뒤, 안전 조건을 통과한 원격 작업 브랜치도 `git push origin --delete` 로 지웁니다.
조건은 PR `MERGED`, PR 본문·이슈 코멘트의 URL 이 브랜치를 가리키지 않음, 원격 HEAD 가 merge 된 head SHA 와 같음, `evidence/issue-*` 가 아님입니다. 걸린 조건은 `--dry-run` 의 `askReasons` 와 실제 실행의 `remoteBranchReason` 에 나옵니다.
원격 삭제는 확인한 SHA 에 `--force-with-lease` 로 묶어 확인 뒤 들어온 push 를 지우지 않습니다. 삭제 실패는 사유만 남기고 정리를 계속하며 exit code 는 그대로입니다.

## 변경 전후

화면이 없는 스크립트 변경이라 캡처 대신 같은 재현 스크립트(bare origin + 가짜 `gh`, merge 된 `feat/185-x`)의 출력을 남깁니다.

| 전 | 후 |
| --- | --- |
| `cleanup` 뒤에도 `git ls-remote origin refs/heads/feat/185-x` 가 브랜치를 돌려줌 | `remoteBranchDeleted: true`, `ls-remote` 결과 없음 |

- 전: [before/cleanup.txt](https://github.com/Mineru98/samsara/blob/main/.issue/237/evidence/before/cleanup.txt)
- 후: [after/cleanup.txt](https://github.com/Mineru98/samsara/blob/main/.issue/237/evidence/after/cleanup.txt)
- 테스트: [after/cleanup-test.txt](https://github.com/Mineru98/samsara/blob/main/.issue/237/evidence/after/cleanup-test.txt)

## 완료 기준

- [x] 조건을 통과한 브랜치는 merge 후 로컬·원격에서 모두 사라진다. `조건을 통과한 작업 브랜치는 로컬과 원격에서 모두 지운다`
- [x] 증거 URL 이 브랜치를 참조하거나 원격 HEAD 가 다르면 원격을 지우지 않고 사유를 보고한다. raw URL, `%2F` 인코딩된 blob URL, merge 뒤 추가 push 세 경우를 검사
- [x] `evidence/issue-*` 브랜치는 지워지지 않는다. 로컬 `git branch -d` 도 건너뜁니다
- [x] 원격 삭제가 실패해도 정리 흐름이 끝까지 진행된다. bare origin 의 `pre-receive` 훅으로 삭제를 거부해 확인
- [x] stub `gh` 와 bare origin 으로 테스트 4개를 추가했고 기존 cleanup 테스트 3개가 통과한다

## 변경 파일

- `skills/issue-merge/scripts/issue-merge.mjs`: `remoteBranchFacts` 추가, `cleanupFacts` 의 `askReasons`·`remoteHead`, `cmdCleanup` 의 원격 삭제와 `remoteBranchDeleted`·`remoteBranchReason`
- `skills/issue-merge/scripts/issue-merge-cleanup.test.mjs`: 원격 시나리오 테스트 4개
- `skills/issue-merge/references/verify-and-close.md`, `references/next-actions.md`, `SKILL.md`: 정리 조건·지우지 않는 것·질문·금지 항목·규칙 갱신
- `skills/*/contracts/issue-phase-capability-bundle-v1.json`: `issue-merge.mjs` 해시 재생성

## 검증

- `node --test skills/*/scripts/*.test.mjs scripts/*.test.mjs`: 187/187 통과
- `node scripts/build-phase-capability-bundle.mjs --check`: closure 43/43, 3 copies match
- 새 테스트 4개는 수정 전 `issue-merge.mjs` 에서 모두 실패하는 것을 확인
- 코드 리뷰(ocr 1.14.5 + 별도 서브에이전트) 2회. 1회차 medium 1건(evidence 로컬 브랜치 삭제)과 low 1건(lease)을 고친 뒤 2회차 critical 0 / high 0 / medium 0 / low 5

## 남은 이슈

- 실제 실행은 `--branch` 를 줄 때만 원격을 확인합니다. 빠지면 `remoteBranchReason: null` 로 남습니다.
- 증거 URL 검사가 `?ref=<브랜치>`, `compare/main...<브랜치>`, 소문자 `%2f` 형태를 놓칩니다.
- PR 이 merge 되지 않은 경우 `askReasons` 에 같은 원인이 두 문구로 실립니다.
- 실제 실행이 `evidence/issue-*`·origin 없음 같은 조기 종료 전에 `gh` 를 호출합니다.
- 원격이 이미 지워진 경우와 `gh pr view` 실패 경우의 테스트가 없습니다.
