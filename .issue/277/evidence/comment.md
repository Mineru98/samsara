## 작업 요약

#209 리뷰가 남긴 `commit-check` 지적을 고친 갱신 리포트입니다. 이전 리포트 이후 오케스트레이터 요청 두 가지를 더했습니다. 하나는 확장자 없는 루트 파일(`Makefile`, `Dockerfile`, `LICENSE`)이고, 다른 하나는 #282에서 드러난 영향 범위 glob 해석입니다. 영향 범위에 적은 경로라면 루트 파일이든 glob이든 범위 근거로 받습니다. git이 따옴표로 감싼 경로는 풀어서 실제 경로로 보고합니다. gitleaks 실패 경로 3가지가 `unknown`인 것은 테스트로 고정했습니다.

## 변경 전후

화면이 없는 CLI라 캡처 대신 재현 스크립트(`.issue/277/evidence/repro.sh`)를 돌린 출력을 남깁니다. before는 기준 커밋 `a309088`, after는 최종 커밋 `7c61d1d`에서 돌렸습니다. 원본 출력은 `before/repro.txt`, `after/repro.txt`입니다. 아래는 바뀐 줄만 모은 diff입니다.

```diff
2c2
< {"affected":["src/app"],"entries":[["README.md","documentation",false]]}
---
> {"affected":["README.md","src/app"],"entries":[["README.md","in-scope",false]]}
4c4
< {"entries":["src/a\"b.js","src/c\"d.bin"],"findings":["\"b/src/a\\\"b.js\""],"notScanned":[]}
---
> {"entries":["src/a\"b.js","src/c\"d.bin"],"findings":["src/a\"b.js"],"notScanned":["src/c\"d.bin"]}
6c6
< {"affected":[],"entries":[["Dockerfile","configuration",true],["LICENSE","documentation",false],["Makefile","configuration",true]]}
---
> {"affected":["Makefile","Dockerfile","LICENSE"],"entries":[["Dockerfile","in-scope",false],["LICENSE","in-scope",false],["Makefile","in-scope",false]]}
8c8
< {"affected":[],"entries":[["docs/a/b.md","documentation",false],["lib/x.js","unknown",true],["skills/issue-end/scripts/issue-tracker.mjs","unknown",true],["skills/issue-start/scripts/issue-tracker.mjs","unknown",true]]}
---
> {"affected":["skills/*/scripts/issue-tracker.mjs","docs/**/*.md"],"entries":[["docs/a/b.md","in-scope",false],["lib/x.js","out-of-scope",true],["skills/issue-end/scripts/issue-tracker.mjs","in-scope",false],["skills/issue-start/scripts/issue-tracker.mjs","in-scope",false]]}
```

(c) gitleaks 실패 경로 3가지는 전후 모두 같습니다. 원래 `unknown`이던 동작을 이번에 테스트로 고정했습니다.

```text
exit2 {"status":"unknown","ran":false,"detail":"gitleaks exit 2, 리포트 없음"}
exit0-noreport {"status":"unknown","ran":false,"detail":"gitleaks exit 0, 리포트 없음"}
exit1-empty {"status":"unknown","ran":false,"detail":"gitleaks exit 1 인데 리포트에 검출이 없음"}
```

완료 기준
- [x] 영향 범위의 `README.md`가 in-scope로 분류된다 (a). 확장자 없는 `Makefile`·`Dockerfile`·`LICENSE`도 in-scope다 (d)
- [x] 따옴표로 감싼 경로의 검출 결과가 실제 경로를 가리킨다 (b). 바이너리 파일도 `notScanned`에 실제 경로로 나온다
- [x] gitleaks 실패 경로 3가지가 `unknown`으로 보고되는 테스트가 있다 (`commit-check.test.mjs`)
- 추가 요청: 영향 범위 glob(`*`, `**`, `?`, `{a,b}`)을 해석한다 (e). #282의 `skills/*/scripts/issue-tracker.mjs` 사본들이 `unknown` 대신 in-scope로 분류된다

## 변경 파일

- `tools/shared/commit-check.mjs`: 원본입니다. 다음을 고쳤습니다.
  - 영향 범위의 `/` 없는 토큰을 루트 파일로 받습니다.
  - glob을 정규식 없이 경로 조각(segment) 단위로 비교합니다. 중괄호는 펼친 패턴 총수를 256개로 제한하고, 범위 항목마다 한 번만 펼칩니다.
  - C 방식으로 따옴표를 친 경로를 풉니다(`unquoteGitPath`).
  - rename의 원래 경로도 분류합니다(`fromClassification`).
- `skills/issue-start/scripts/commit-check.mjs`, `skills/issue-end/scripts/commit-check.mjs`: 빌드 사본입니다(`scripts/build-shared-modules.mjs`).
- `skills/{issue-start,issue-end,issue-merge}/contracts/issue-phase-capability-bundle-v1.json`: closure 해시를 다시 생성했습니다.
- `skills/issue-start/scripts/commit-check.test.mjs`: 다음 테스트를 더했습니다.
  - 루트 파일(확장자 있음·없음)
  - glob
  - 따옴표 경로
  - rename
  - gitleaks 실패 3종
  - 역추적 폭주와 중괄호 폭주 회귀
- `skills/issue-start/scripts/issue-start-base.test.mjs`: `affectedPaths`의 루트 파일·glob 케이스와 `checkBasePaths` 테스트를 더했습니다.
- `skills/issue-start/references/implementation.md`: 출력 설명에 두 줄을 더했습니다.

## 결정

- **rename의 원래 경로도 분류합니다.** 범위 밖 파일을 범위 안으로 옮기면 원래 경로가 사라지므로 승인 대상입니다. copy는 원본이 그대로 남아서 분류하지 않습니다.
- **`checkBasePaths`에는 영향이 없습니다.** 이 함수는 낡은 기준 브랜치를 감지하며, 어느 브랜치에도 없는 경로는 근거로 삼지 않습니다. 따라서 식별자나 glob이 영향 범위에 섞여 들어와도 오판정이 생기지 않습니다. 확장자 없는 루트 파일이 기준 브랜치에만 없으면 `BASE_PATHS_MISSING`으로 잡히는 것을 테스트로 확인했습니다. glob 항목은 이 함수가 보지 않으므로, glob으로만 적은 경로는 낡은 기준 감지 대상이 아닙니다.
- **영향 범위에 `.github` 같은 단어를 적으면 그 디렉터리를 범위로 봅니다.** 이슈 작성자가 직접 적은 경로이기 때문입니다. related(본문·`plan.md`가 언급한 경로)는 지금처럼 `/`가 있고 glob이 아닌 경로만 씁니다.
- **범위 밖 문서·테스트 무승인 통과와 `plan.md` 경로의 related 처리는 그대로 둡니다.** 지금은 보고 전용이라 유지하고, 강제 모드를 도입할 때 다시 정합니다. `plan.md`는 구현자가 직접 쓰므로, 강제 모드에서는 구현자가 범위를 스스로 넓히는 통로가 될 수 있습니다.
- **생성 산출물(공유 모듈 사본, bundle 계약 JSON)의 분류는 이번에 바꾸지 않았습니다.**
  - `commit-check`는 저장소 공통 도구라 samsara의 원본→사본 대응을 모릅니다.
  - 경로를 하드코딩하면 다른 저장소에서는 틀린 규칙이 됩니다.
  - 승인 없이 통과시키면 생성물을 손으로 고친 변경도 함께 통과합니다.
  - 이번 커밋에서는 세 계약 파일을 `approved-scope.json`으로 승인했습니다.

## 검증

- `node --test skills/*/scripts/*.test.mjs scripts/*.test.mjs`: 296개 통과.
- 새 테스트가 각 수정 직전 코드에서 실패하는 것을 확인했습니다.
  - 루트 파일, 따옴표 경로, rename, glob 테스트는 실패합니다.
  - 역추적 폭주·중괄호 폭주 회귀 테스트는 20초 안에 끝나지 않습니다(exit 124).
- `node scripts/build-shared-modules.mjs --check`: 사본 32개 일치. `node scripts/build-phase-capability-bundle.mjs --check`: closure 55/55 일치.
- 코드 리뷰(issue-review, 별도 서브에이전트): 리뷰 지적에 따라 수정한 뒤 최종 커밋 `7c61d1d`를 다시 리뷰했습니다. 결과는 critical 0 / high 0 / medium 0 / low 3입니다. 앞선 리뷰의 medium 2건(glob 정규식 역추적, 중괄호 펼침 폭증)은 이 커밋까지 모두 고쳤습니다.

## 남은 이슈

- (리뷰 low) 한 토큰이 10KB에 이를 만큼 `{}`가 깊게 반복된 범위 항목은 재귀가 깊어져 `RangeError`를 냅니다. 이때 `commit-check`는 exit 2로 멈춥니다. 승인 없이 통과시키지는 않습니다.
- (리뷰 low) `**/`가 수천 번 반복된 범위 항목은 비용이 변경 파일 수에 비례해 늘어납니다. 지수적으로 늘지는 않습니다. 범위 항목 길이에 상한을 두면 함께 막을 수 있습니다.
- (리뷰 low) 위 두 경우에 대한 회귀 테스트가 아직 없습니다.
- (이전 리뷰 low) rename이 원래 경로 때문에 승인 대상이 되어도 `classification`·`reason`은 도착 경로 기준으로 남습니다. 오케스트레이터 판단에 따라 그대로 둡니다.
- 후속 이슈 후보:
  - 강제 모드에서 "저장소가 선언한 생성물 + drift 검사 통과"를 승인 면제 근거로 받는 설계
  - 범위 밖 문서·테스트와 `plan.md` related 정책 재결정
  - 범위 항목 길이 상한
