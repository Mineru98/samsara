## 작업 요약

#209 리뷰가 남긴 `commit-check` 지적을 고쳤습니다. 영향 범위에 적은 루트 파일(`README.md`)을 범위 근거로 받고, git 이 따옴표로 감싼 경로를 풀어 검출·`notScanned` 경로가 실제 경로와 같게 했습니다. gitleaks 실패 경로 3가지가 `unknown` 인 것을 테스트로 고정했습니다.

## 변경 전후

화면이 없는 CLI 라 캡처 대신 같은 재현 스크립트(`.issue/277/evidence/repro.sh`)를 전후에 돌린 출력을 남깁니다. 원본은 `.issue/277/evidence/before/repro.txt`, `after/repro.txt` 입니다.

```diff
 ## (a) 영향 범위의 README.md 분류
-{"affected":["src/app"],"entries":[["README.md","documentation",false]]}
+{"affected":["README.md","src/app"],"entries":[["README.md","in-scope",false]]}
 ## (b) 따옴표로 감싼 경로
-{"entries":["src/a\"b.js","src/c\"d.bin"],"findings":["\"b/src/a\\\"b.js\""],"notScanned":[]}
+{"entries":["src/a\"b.js","src/c\"d.bin"],"findings":["src/a\"b.js"],"notScanned":["src/c\"d.bin"]}
 ## (c) gitleaks 실패 경로 (전후 동일, 이미 unknown 이던 동작을 테스트로 고정)
 exit2 {"status":"unknown","ran":false,"detail":"gitleaks exit 2, 리포트 없음"}
 exit0-noreport {"status":"unknown","ran":false,"detail":"gitleaks exit 0, 리포트 없음"}
 exit1-empty {"status":"unknown","ran":false,"detail":"gitleaks exit 1 인데 리포트에 검출이 없음"}
```

완료 기준
- [x] 영향 범위의 `README.md` 가 in-scope 로 분류된다 (a)
- [x] 따옴표로 감싼 경로의 검출 결과가 실제 경로를 가리킨다 (b). 바이너리도 `notScanned` 에 실제 경로로 나온다
- [x] gitleaks 실패 경로 3가지가 `unknown` 으로 보고되는 테스트가 있다 (`commit-check.test.mjs`)

## 변경 파일

- `tools/shared/commit-check.mjs` 원본. 루트 파일 이름 인식(`ROOT_FILE`, related 는 그대로 `/` 있는 경로만), C 방식 따옴표 경로 해제(`unquoteGitPath`), rename 원래 경로 분류(`fromClassification`)
- `skills/issue-start/scripts/commit-check.mjs`, `skills/issue-end/scripts/commit-check.mjs` 빌드 사본(`scripts/build-shared-modules.mjs`)
- `skills/{issue-start,issue-end,issue-merge}/contracts/issue-phase-capability-bundle-v1.json` closure 해시 재생성
- `skills/issue-start/scripts/commit-check.test.mjs` 루트 파일, 따옴표 경로(텍스트·탭·바이너리), rename, gitleaks 실패 3종 테스트
- `skills/issue-start/scripts/issue-start-base.test.mjs` `affectedPaths` 루트 파일 케이스
- `skills/issue-start/references/implementation.md` 출력 설명 두 줄

## 결정

- rename 의 원래 경로는 분류합니다. 범위 밖 `lib/core.js` 를 `src/app/core.js` 로 옮기면 원래 경로가 사라지는 변경이라 승인 대상입니다. copy 는 원본이 그대로라 분류하지 않습니다.
- `affectedPaths` 를 함께 쓰는 `checkBasePaths`(낡은 기준 브랜치 감지)는 어느 ref 에도 없는 경로를 근거로 삼지 않습니다. 그래서 루트 파일 인식이 늘어도 오판정이 생기지 않습니다.
- 범위 밖 문서·테스트 무승인 통과, plan.md 언급 경로의 related 처리는 보고 전용인 지금은 유지합니다. 강제 모드에서는 plan.md 가 구현자 스스로 범위를 넓히는 통로가 되므로 그때 다시 정해야 합니다.
- 생성 산출물(공유 모듈 사본, bundle 계약 JSON)의 분류는 이번에 바꾸지 않았습니다. `commit-check` 는 저장소 공통 도구라 samsara 의 원본→사본 대응을 모릅니다. 경로를 하드코딩하면 다른 저장소에서 틀린 규칙이 되고, 승인 없이 통과시키면 생성물을 손으로 고친 변경도 통과합니다. `.gitattributes` 의 `linguist-generated` 로 읽어도 결과는 승인 대상인 `generated` 라 부담이 줄지 않습니다. 이번 커밋은 세 계약 파일을 `approved-scope.json` 으로 승인했습니다.

## 검증

- `node --test skills/*/scripts/*.test.mjs scripts/*.test.mjs` 292개 통과
- 새 테스트 중 루트 파일·따옴표 경로·rename 3개는 변경 전 코드에서 실패하는 것을 확인
- `node scripts/build-shared-modules.mjs --check` 32개 사본 일치, `node scripts/build-phase-capability-bundle.mjs --check` closure 55/55 일치
- 코드 리뷰(issue-review, 별도 서브에이전트) 8개 파일, critical 0 / high 0 / medium 0 / low 2

## 남은 이슈

- (리뷰 low) 확장자 없는 루트 파일(`Makefile`, `Dockerfile`, `LICENSE`)은 영향 범위로 인식되지 않습니다. 반대로 `JSON.parse` 같은 식별자는 경로로 받지만 실제로 없는 경로라 분류에 영향이 없습니다.
- (리뷰 low) rename 이 원래 경로 때문에 승인 대상이 돼도 `classification`·`reason` 은 도착 경로 기준(in-scope)으로 남습니다. 승인 사유는 `fromClassification` 에만 있습니다.
- 후속 이슈 후보: 강제 모드에서 "저장소가 선언한 생성물 + drift 검사 통과" 를 승인 면제 근거로 받는 설계, 범위 밖 문서·테스트와 plan.md related 정책 재결정.
